"""Durable order export. Ambiguous writes are reconciled, never blindly repeated."""
from decimal import Decimal
from http.client import HTTPSConnection
import json
import re
import time
from urllib.parse import urlencode

from sqlalchemy import select

from .bitrix_settings import HOST, PURPOSE, webhook_path
from .data_encryption import decrypt
from .db import SessionLocal
from .models import BitrixOrderExport, BuildOrder, Organization
from .product_links import lookup


class ExportError(Exception):
    pass


# OVER, site s1, individual customer. LOCATION is a string with leading zeros.
LOCATIONS = {"Алматы": "0000000278", "Павлодар": "0000000335", "Астана": "0000000363"}


def order_city(payload):
    if payload.get("intercityDelivery") or payload.get("deliveryCity") or payload.get("city") == "Другой город":
        return "Алматы"
    city = payload.get("city")
    if city not in LOCATIONS:
        raise ExportError("Не определён город заказа Битрикс")
    return city


def city_properties(city):
    return {"REGION": (24, city), "LOCATION": (6, LOCATIONS[city])}


def check_city(order, city, *, update=None):
    changes = []
    for code, (prop_id, value) in city_properties(city).items():
        rows = [row for row in order.get("propertyValues") or []
                if row.get("code") == code or str(row.get("orderPropsId")) == str(prop_id)]
        if (len(rows) != 1 or rows[0].get("code") != code
                or str(rows[0].get("orderPropsId")) != str(prop_id)):
            raise ExportError("Не подтверждено свойство города Битрикс: " + code)
        row = rows[0]
        if row.get("value") != value:
            if not update or not row.get("id"):
                raise ExportError("Город в Битрикс не совпадает с расчётом: " + code)
            changes.append((row["id"], value))
    for row_id, value in changes:
        update.call("sale.propertyvalue.update", id=row_id, fields={"value": value})
    if changes:
        check_city(update.call("sale.order.get", id=order["id"])["order"], city)


def flatten(value, prefix=""):
    if isinstance(value, dict):
        return [(k, v) for key, item in value.items()
                for k, v in flatten(item, f"{prefix}[{key}]" if prefix else key)]
    if isinstance(value, list):
        return [(k, v) for i, item in enumerate(value) for k, v in flatten(item, f"{prefix}[{i}]")]
    return [(prefix, str(value))]


class Client:
    def __init__(self, path):
        self.path = webhook_path("https://" + HOST + path)

    def call(self, method, **params):
        connection = HTTPSConnection(HOST, timeout=15)
        try:
            connection.request("POST", self.path + "/" + method + ".json",
                               urlencode(flatten(params)), {"Content-Type": "application/x-www-form-urlencoded"})
            response = connection.getresponse()
            raw = response.read(1024 * 1024 + 1)
            if len(raw) > 1024 * 1024:
                raise ExportError("Слишком большой ответ Битрикс")
            data = json.loads(raw)
            if response.status != 200 or data.get("error") or "result" not in data:
                # Never persist provider descriptions, which may contain credentials or customer data.
                code = str(data.get("error", response.status))
                raise ExportError("Битрикс отклонил запрос " + method + " (" + re.sub(r"[^A-Za-z0-9_-]", "", code)[:40] + ")")
            if data.get("next") is not None:
                raise ExportError("Неоднозначный результат поиска Битрикс")
            return data["result"]
        finally:
            connection.close()


def basket(snapshot, links):
    items = []
    for part in snapshot["parts"]:
        url = lookup(links, str(part["skuOver"]))
        match = re.fullmatch(r"https://over-shop\.kz/catalog/[^?#]+/([1-9][0-9]*)/", url or "")
        if not match:
            raise ExportError("Нет однозначного товара OVER для SKU " + str(part["skuOver"]))
        quantity = part["quantity"]
        if type(quantity) is not int or not 1 <= quantity <= 20:
            raise ExportError("Некорректное количество")
        unit = Decimal(str(part["price"])) / quantity
        if unit != unit.quantize(Decimal(".01")):
            raise ExportError("Цена за единицу требует округления")
        items.append(dict(productId=int(match[1]), quantity=quantity, price=str(unit),
                          name=part["name"], module="catalog", currency="KZT"))
    if not items or sum(Decimal(i["price"]) * i["quantity"] for i in items) != Decimal(str(snapshot["total"])):
        raise ExportError("Сумма позиций не совпадает с расчётом")
    return items


def enqueue(db, order):
    if order.organization_id != 1 or order.website_order_number:
        return
    org = db.get(Organization, order.organization_id)
    if not org.bitrix_webhook_ciphertext or db.get(BitrixOrderExport, order.id):
        return
    payload = {k: order.snapshot[k] for k in ('parts','total','city','intercityDelivery','deliveryCity','pickupBranch','readyDate') if k in order.snapshot}
    job = BitrixOrderExport(order_id=order.id, payload=payload, due_at=int(time.time()))
    db.add(job)
    return job


def export_step(job, client, items, persist):
    """Persist intent before each non-idempotent call. Reconcile it after disconnect."""
    city = order_city(job.payload)
    delivery = job.payload.get("deliveryCity")
    delivery_note = f"Город доставки клиента: {delivery}. " if delivery else ""
    key = job.payload.get("bitrixTestKey") or f"over-ai-{job.order_id}"
    remote = client.call("sale.order.list", filter={"xmlId": key}, select=["id", "accountNumber", "userId"])["orders"]
    if len(remote) > 1:
        raise ExportError("Найдено несколько заказов с одним ключом")
    if not remote:
        if job.payload.get('bitrixTestKey'):
            raise ExportError('Пробный заказ с таким ключом не найден. Новый заказ не создавался')
        if job.operation:
            raise ExportError("Ответ на создание потерян. Повтор заблокирован до сверки заказа")
        job.operation = "create"
        persist()
        result = client.call("sale.order.add", fields=dict(lid="s1", currency="KZT", personTypeId=1,
            userId=6369, xmlId=key, comments=f"Over AI Конфигуратор ПК. Заявка №{job.order_id}. "
            f"https://pc-configurator-admin.overclockers.kz/admin/orders?order={job.order_id}\n"
            f"Город: {city}. {delivery_note}"
            f"Получение: {job.payload.get('pickupBranch', {}).get('address', '')}. "
            f"Готовность: {job.payload.get('readyDate', '')}. Способ оплаты согласует менеджер."))
        remote = [result["order"]]
    order = remote[0]
    if int(order["userId"]) != 6369:
        raise ExportError("Заказ принадлежит другому покупателю")
    job.remote_id = int(order["id"])
    job.remote_number = str(order.get("accountNumber") or job.remote_id)
    if job.operation == "create":
        job.operation = ""
    persist()
    rows = client.call("sale.basketitem.list", filter={"orderId": job.remote_id})["basketItems"]
    expected = {f"{key}:{i}" for i in range(len(items))}
    if any(r.get("xmlId") not in expected for r in rows):
        raise ExportError("Состав заказа в Битрикс изменён. Автоматическая перезапись запрещена")
    # Correct defaults only on a new, empty order. Never reroute an existing basket.
    details = client.call("sale.order.get", id=job.remote_id)["order"]
    editable = not (rows or details.get("basketItems") or job.payload.get("bitrixTestKey")
                    or details.get("canceled") == "Y" or details.get("payed") == "Y")
    check_city(details, city, update=client if editable else None)
    for i, item in enumerate(items):
        item_key = f"{key}:{i}"
        matches = [r for r in rows if r.get("xmlId") == item_key]
        if len(matches) > 1:
            raise ExportError("Повтор позиции в Битрикс")
        if not matches:
            if job.operation:
                raise ExportError("Ответ на добавление позиции потерян. Требуется сверка")
            job.operation = item_key
            persist()
            # The catalog method fills CommerceML identities and the product provider.
            # Arbitrary basket rows can display correctly but import as another item in 1C.
            fields = {k: item[k] for k in ('productId', 'quantity', 'currency', 'price')}
            row = client.call("sale.basketitem.addCatalogProduct", fields={**fields, "orderId": job.remote_id, "xmlId": item_key})["basketItem"]
        else:
            row = matches[0]
        identity = r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}'
        if (row.get('module') != 'catalog'
                or not re.fullmatch(identity + '(?:#' + identity + ')?', str(row.get('productXmlId') or ''))
                or not re.fullmatch(identity, str(row.get('catalogXmlId') or ''))
                or row.get('productProviderClass', '').lstrip('\\') != 'Bitrix\\Catalog\\Product\\CatalogProvider'):
            raise ExportError('Не подтверждены идентификаторы товара для обмена с 1С. Требуется сверка')
        if (int(row["productId"]) != item["productId"] or Decimal(str(row["quantity"])) != item["quantity"]
                or Decimal(str(row["price"])) != Decimal(item["price"])):
            raise ExportError("Цена или количество в Битрикс не совпадает с расчётом")
        if job.operation == item_key:
            job.operation = ""
        persist()
    confirmed = client.call("sale.order.get", id=job.remote_id)["order"]
    check_city(confirmed, city)
    if Decimal(str(confirmed["price"])) != Decimal(str(job.payload["total"])):
        raise ExportError("Итог Битрикс не совпадает с расчётом")
    if job.payload.get('bitrixTestKey'):
        client.call('sale.order.update', id=job.remote_id, fields={'comments':
            f'ТЕСТ Over AI. Владелец отменит заказ после проверки. Заявка №{job.order_id}. '
            f'https://pc-configurator-admin.overclockers.kz/admin/orders?order={job.order_id}'})
    job.state = "sent"
    job.error = None
    job.due_at = None
    persist()


def export_summary(job):
    if not job:
        return None
    return {"state": job.state, "number": job.remote_number, "id": job.remote_id,
            "error": job.error, "attempts": job.attempts,
            "url": f"https://over-shop.kz/bitrix/admin/sale_order_view.php?ID={job.remote_id}&lang=ru" if job.remote_id else None}


def deliver_pending_bitrix(session_factory=SessionLocal):
    with session_factory() as db:
        job = db.scalar(select(BitrixOrderExport).where(BitrixOrderExport.due_at <= int(time.time()))
                        .order_by(BitrixOrderExport.due_at).with_for_update(skip_locked=True).limit(1))
        if job is None:
            return
        order = db.get(BuildOrder, job.order_id)
        if order.status == 'cancelled':
            job.due_at = None
            job.state = 'cancelled'
            db.commit()
            return
        org = db.get(Organization, order.organization_id)
        db.info["organization_id"] = order.organization_id
        job.due_at = int(time.time()) + 600
        job.attempts += 1
        db.commit()  # Claim lease covers all bounded network calls, also across application workers.
        try:
            items = basket(job.payload, org.product_links)
            path = decrypt(org.bitrix_webhook_ciphertext, PURPOSE).decode()
            def persist():
                if job.state != 'sent':
                    job.due_at = int(time.time()) + 600
                db.commit()
            export_step(job, Client(path), items, persist)
        except Exception as exc:
            job.state = "error"
            job.error = str(exc) if isinstance(exc, ExportError) else "Нет подтверждённого ответа Битрикс"
            job.due_at = int(time.time()) + 60 if job.attempts < 5 else None
            db.commit()
