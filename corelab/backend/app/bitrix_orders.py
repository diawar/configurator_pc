"""Durable order export. Ambiguous writes are reconciled, never blindly repeated."""
from datetime import date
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
from .models import AuditLog, BitrixOrderExport, BuildOrder, BuildOrderContact, Organization
from .product_links import lookup


class ExportError(Exception):
    pass


# OVER, site s1, individual customer. LOCATION is a string with leading zeros.
LOCATIONS = {"Алматы": "0000000278", "Павлодар": "0000000335", "Астана": "0000000363"}
# Aspro's city chooser uses data-id and data-locid, distinct from order LOCATION.
STOREFRONT = {"Алматы": (20922, 17), "Астана": (20923, 88), "Павлодар": (20924, 65)}


def order_city(payload):
    if payload.get("intercityDelivery") or payload.get("deliveryCity") or payload.get("city") == "Другой город":
        return "Алматы"
    city = payload.get("city")
    if city not in LOCATIONS:
        raise ExportError("Не определён город заказа Битрикс")
    return city


def city_properties(city):
    return {"REGION": (24, city), "LOCATION": (6, LOCATIONS[city])}


def collection(rows):
    # REST serializes sparsely indexed collections as JSON objects.
    return list(rows.values()) if isinstance(rows, dict) else rows or []


def check_city(order, city):
    for code, (prop_id, value) in city_properties(city).items():
        rows = [row for row in collection(order.get("propertyValues"))
                if row.get("code") == code or str(row.get("orderPropsId")) == str(prop_id)]
        if (len(rows) != 1 or rows[0].get("code") != code
                or str(rows[0].get("orderPropsId")) != str(prop_id)):
            raise ExportError("Не подтверждено свойство города Битрикс: " + code)
        if rows[0].get("value") != value:
            raise ExportError("Город в Битрикс не совпадает с расчётом: " + code)


def flatten(value, prefix=""):
    if isinstance(value, dict):
        return [(k, v) for key, item in value.items()
                for k, v in flatten(item, f"{prefix}[{key}]" if prefix else key)]
    if isinstance(value, list):
        return [(k, v) for i, item in enumerate(value) for k, v in flatten(item, f"{prefix}[{i}]")]
    return [(prefix, str(value))]


class Client:
    def __init__(self, path, city):
        self.path = webhook_path("https://" + HOST + path)
        region, location = STOREFRONT[city]
        self.storefront = f"current_region={region}; current_location={location}"

    def call(self, method, **params):
        connection = HTTPSConnection(HOST, timeout=15)
        try:
            connection.request("POST", self.path + "/" + method + ".json",
                               urlencode(flatten(params)), {"Content-Type": "application/x-www-form-urlencoded",
                                                            "Cookie": self.storefront})
            response = connection.getresponse()
            raw = response.read(1024 * 1024 + 1)
            if len(raw) > 1024 * 1024:
                raise ExportError("Слишком большой ответ Битрикс")
            data = json.loads(raw)
            if response.status != 200 or data.get("error") or "result" not in data:
                # Never persist provider descriptions, which may contain credentials or customer data.
                if method == "sale.order.tryModify" and "недостаточное количество" in str(data.get("error_description", "")).lower():
                    raise ExportError("Недостаточно товара в Битриксе. Заказ не создан")
                code = str(data.get("error", response.status))
                raise ExportError("Битрикс отклонил запрос " + method + " (" + re.sub(r"[^A-Za-z0-9_-]", "", code)[:40] + ")")
            if data.get("next") is not None:
                raise ExportError("Неоднозначный результат поиска Битрикс")
            return data["result"]
        finally:
            connection.close()


def subtotal(items):
    return sum((Decimal(item["price"]) * item["quantity"] for item in items), Decimal(0))


def basket(snapshot, links, *, missing=None):
    items = []
    if "promotionTotal" in snapshot and (snapshot["total"] != snapshot["promotionTotal"] or
            any(p.get("bonusPrice") != p["price"] for p in snapshot["parts"])):
        raise ExportError("Цена заказа не совпадает с подтверждённой акционной ценой")
    for part in snapshot["parts"]:
        url = lookup(links, str(part["skuOver"]))
        match = re.fullmatch(r"https://over-shop\.kz/catalog/[^?#]+/([1-9][0-9]*)/", url or "")
        quantity = part["quantity"]
        if type(quantity) is not int or not 1 <= quantity <= 20:
            raise ExportError("Некорректное количество")
        unit = Decimal(str(part["price"])) / quantity
        if unit != unit.quantize(Decimal(".01")):
            raise ExportError("Цена за единицу требует округления")
        item = dict(sku=str(part["skuOver"]), quantity=quantity, price=str(unit),
                    name=part["name"], module="catalog", currency="KZT")
        if not match:
            if url or missing is None:
                raise ExportError("Нет однозначного товара OVER для SKU " + item["sku"])
            missing.append(dict(item, reason="нет в sku.xml"))
            continue
        items.append(dict(item, productId=int(match[1])))
    if not items:
        raise ExportError("Нет проверенных товаров для передачи в Битрикс. Проверьте sku.xml")
    if subtotal(items) + subtotal(missing or []) != Decimal(str(snapshot["total"])):
        raise ExportError("Сумма позиций не совпадает с расчётом")
    return items


def enqueue(db, order):
    if order.organization_id != 1 or order.website_order_number:
        return
    org = db.get(Organization, order.organization_id)
    if not org.bitrix_webhook_ciphertext or db.get(BitrixOrderExport, order.id):
        return
    payload = {k: order.snapshot[k] for k in ('parts','total','city','intercityDelivery','deliveryCity','pickupBranch','readyDate') if k in order.snapshot}
    club = order.snapshot.get("clubPricing") or {}
    if club.get("promotion") and order.payment_method in ("Полная оплата", "Удалённая оплата Kaspi", "Удалённая оплата картой"):
        payload["promotionTotal"] = club["total"]
    job = BitrixOrderExport(order_id=order.id, payload=payload, due_at=int(time.time()))
    db.add(job)
    return job


PROVIDER = r"\Bitrix\Catalog\Product\CatalogProvider"


COMMENT_CONSENT = "order-contact-v2"
BUYER_NAME = "Over AI Конфигуратор ПК"


def customer_comment(db, order):
    # Never copy personal data into the retry queue or export logs.
    if order.organization_id != 1 or order.consent_version != "quote-v1;" + COMMENT_CONSENT:
        return ""
    contact = db.get(BuildOrderContact, order.contact_id) if order.contact_id else None
    if (not contact or contact.organization_id != order.organization_id
            or not contact.ciphertext or contact.expires_at <= time.time()):
        return ""
    data = json.loads(decrypt(contact.ciphertext, "corelab-order-contact-v1"))
    # Avoid HTML and bracketed service markers interpreted by the 1C import.
    def clean(value):
        return " ".join(re.sub(r"[\[\]<>]", " ", value).split())
    return "\n".join(filter(None, (clean(data["name"]), clean(data["contact"]))))


def order_fields(job, key, city, items, contact="", *, payment_method=None, missing=()):
    ready = job.payload.get("readyDate")
    if ready:
        ready = date.fromisoformat(ready).strftime("%d.%m.%Y")
    lines = (f"№{job.order_id}", contact.strip(), job.payload.get("deliveryCity") or city,
             payment_method, ready)
    return {"order": {
        "lid": "s1", "currency": "KZT", "personTypeId": 1, "userId": 6369, "xmlId": key,
        "comments": partial_note(items, missing) + "\n".join(filter(None, lines)),
        "propertyValues": [{"orderPropsId": pid, "value": val}
                           for pid, val in (*city_properties(city).values(), (1, BUYER_NAME))],
        "basketItems": [
            {"productId": item["productId"], "quantity": item["quantity"], "price": item["price"],
             "currency": item["currency"], "module": "catalog", "productProviderClass": PROVIDER,
             "xmlId": f"{key}:{i}"} for i, item in enumerate(items)
        ],
    }}


def partial_note(items, missing):
    if not missing:
        return ""
    def tenge(value):
        return f"{value:,.2f}".replace(",", " ").removesuffix(".00").replace(".", ",") + " ₸"
    lines = ["ВНИМАНИЕ! Неполный заказ. До оплаты и отгрузки добавьте вручную:",
             f"Полный итог сборки {tenge(subtotal(items) + subtotal(missing))}. "
             f"В заказе {tenge(subtotal(items))}. Не добавлено на {tenge(subtotal(missing))}."]
    for item in missing:
        title = " ".join(re.sub(r"[\[\]<>]", " ", item["name"]).split())
        lines.append(f"SKU {item['sku']} · {title} · {item['quantity']} шт. × "
                     f"{tenge(Decimal(item['price']))} = {tenge(subtotal([item]))} · {item['reason']}")
    return "\n".join(lines) + "\n"


def verify_order(order, job, key, city, items, *, check_buyer=True, missing=(), bad_guids=None):
    if int(order["userId"]) != 6369 or order.get("xmlId") != key:
        raise ExportError("Не подтверждён покупатель или ключ заказа Битрикс")
    if order.get("canceled") == "Y":
        raise ExportError("Заказ в Битриксе отменён")
    check_city(order, city)
    if check_buyer:
        buyers = [row for row in collection(order.get("propertyValues"))
                  if row.get("code") == "FIO" or str(row.get("orderPropsId")) == "1"]
        if (len(buyers) != 1 or buyers[0].get("code") != "FIO"
                or str(buyers[0].get("orderPropsId")) != "1" or buyers[0].get("value") != BUYER_NAME):
            raise ExportError("Не подтверждено имя контрагента Битрикс")
    rows = collection(order.get("basketItems"))
    by_key = {row.get("xmlId"): row for row in rows}
    if not items or len(rows) != len(items) or set(by_key) != {f"{key}:{i}" for i in range(len(items))}:
        raise ExportError("Состав заказа в Битрикс изменён или неполон. Требуется сверка")
    for i, item in enumerate(items):
        row = by_key[f"{key}:{i}"]
        identity = r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}'
        if (row.get('module') != 'catalog'
                or not re.fullmatch(identity, str(row.get('catalogXmlId') or ''))
                or row.get('productProviderClass', '').lstrip('\\') != 'Bitrix\\Catalog\\Product\\CatalogProvider'):
            raise ExportError('Не подтверждены идентификаторы товара для обмена с 1С. Требуется сверка')
        if not re.fullmatch(identity + '(?:#' + identity + ')?', str(row.get('productXmlId') or '')):
            if bad_guids is None:
                raise ExportError('Не подтверждены идентификаторы товара для обмена с 1С. Требуется сверка')
            bad_guids.add(i)
        if (int(row["productId"]) != item["productId"] or Decimal(str(row["quantity"])) != item["quantity"]
                or Decimal(str(row["price"])) != Decimal(item["price"])):
            raise ExportError("Цена или количество в Битрикс не совпадает с расчётом")
    if missing and " ".join(partial_note(items, missing).split()) not in " ".join((order.get("comments") or "").split()):
        raise ExportError("Битрикс не подтвердил комментарий с недостающими товарами")
    if (Decimal(str(order["price"])) != subtotal(items)
            or subtotal(items) + subtotal(missing) != Decimal(str(job.payload["total"]))):
        raise ExportError("Итог Битрикс не совпадает с расчётом")


def export_step(job, client, items, persist, *, get_comment=None, missing=None, payment_method=None):
    """Preview without saving, create in one write, reconcile retries read-only."""
    plan = job.payload.get("partialExport")
    if plan:
        items, missing = plan["items"], plan["missing"]
    missing = list(missing or [])
    city = order_city(job.payload)
    key = job.payload.get("bitrixTestKey") or f"over-ai-{job.order_id}"
    remote = client.call("sale.order.list", filter={"xmlId": key}, select=["id", "accountNumber", "userId"])["orders"]
    if len(remote) > 1:
        raise ExportError("Найдено несколько заказов с одним ключом")
    if remote:
        order = remote[0]
    else:
        if job.payload.get("bitrixTestKey"):
            raise ExportError("Пробный заказ с таким ключом не найден. Новый заказ не создавался")
        if job.operation or job.remote_id:
            raise ExportError("Ответ на создание потерян. Повтор заблокирован до сверки заказа")
        if not items:
            raise ExportError("Нельзя создать пустой заказ")
        contact = get_comment() if get_comment else ""
        fields = order_fields(job, key, city, items, contact, payment_method=payment_method, missing=missing)
        preview = client.call("sale.order.tryModify", fields=fields)["order"]
        bad = set()
        verify_order(preview, job, key, city, items, missing=missing, bad_guids=bad)
        if bad:
            if len(bad) == len(items):
                raise ExportError("Нет товаров с подтверждённым GUID для 1С. Заказ не создан")
            missing.extend(dict(items[i], reason="не подтверждён GUID для 1С") for i in sorted(bad))
            items = [item for i, item in enumerate(items) if i not in bad]
            fields = order_fields(job, key, city, items, contact, payment_method=payment_method, missing=missing)
            preview = client.call("sale.order.tryModify", fields=fields)["order"]
            verify_order(preview, job, key, city, items, missing=missing)
        if missing:
            # Persist the exact selection before the write, without the customer comment.
            job.payload = {**job.payload, "partialExport": {"items": items, "missing": missing}}
        job.operation = "create"
        persist()
        order = client.call("sale.order.modify", fields=fields)["order"]
    if int(order["userId"]) != 6369 or (job.remote_id and int(order["id"]) != int(job.remote_id)):
        raise ExportError("Заказ принадлежит другому покупателю или изменился его номер")
    job.remote_id = int(order["id"])
    job.remote_number = str(order.get("accountNumber") or job.remote_id)
    persist()
    confirmed = client.call("sale.order.get", id=job.remote_id)["order"]
    verify_order(confirmed, job, key, city, items, check_buyer=not remote or bool(job.operation), missing=missing)
    job.operation = ""
    job.state = "sent"
    job.check_at = int(time.time()) + CHECK_INTERVAL
    job.error = None
    job.due_at = None
    persist()


CHECK_INTERVAL = 15 * 60


def export_summary(job, *, detail=False):
    if not job:
        return None
    plan = job.payload.get("partialExport")
    remote = getattr(job, "remote_status", None) or {}
    return {"remoteStatus": remote if detail else {"cancelled": remote.get("cancelled", False)},
            "state": job.state, "number": job.remote_number, "id": job.remote_id,
            "warning": partial_note(plan["items"], plan["missing"]) if plan else None,
            "error": job.error, "attempts": job.attempts,
            "url": f"https://over-shop.kz/bitrix/admin/sale_order_view.php?ID={job.remote_id}&lang=ru" if job.remote_id else None}


def read_remote_status(client, remote_id, key):
    remote = client.call("sale.order.get", id=remote_id)["order"]
    if (str(remote.get("id")) != str(remote_id) or str(remote.get("userId")) != "6369"
            or remote.get("xmlId") != key or remote.get("canceled") not in ("Y", "N")):
        raise ExportError("Не подтверждён статус заказа Битрикса")
    status = {"cancelled": remote["canceled"] == "Y", "checkedAt": int(time.time())}
    if remote.get("payed") in ("Y", "N"):
        status["paid"] = remote["payed"] == "Y"
    if status["cancelled"]:
        for field in ("dateCanceled", "reasonCanceled"):
            value = remote.get(field)
            if isinstance(value, str) and value.strip():
                status[field] = value.strip()[:500]
    return status


def check_bitrix_cancellation(session_factory=SessionLocal):
    # Only a confirmed export may enter this read-only queue. Never retry a sale write here.
    now = int(time.time())
    with session_factory() as db:
        db.info["organization_id"] = 1
        job = db.scalar(select(BitrixOrderExport).join(BuildOrder).where(
            BuildOrder.organization_id == 1, BuildOrder.status != "cancelled",
            BitrixOrderExport.state == "sent", BitrixOrderExport.remote_id.is_not(None),
            BitrixOrderExport.check_at <= now,
        ).order_by(BitrixOrderExport.check_at, BitrixOrderExport.order_id)
            .with_for_update(of=BitrixOrderExport, skip_locked=True).limit(1))
        if not job:
            return
        order_id, remote_id = job.order_id, job.remote_id
        key = job.payload.get("bitrixTestKey") or f"over-ai-{order_id}"
        city_payload = job.payload
        secret = db.scalar(select(Organization.bitrix_webhook_ciphertext).where(Organization.id == 1))
        lease = now + 120
        job.check_at = lease
        db.commit()
        try:
            client = Client(decrypt(secret, PURPOSE).decode(), order_city(city_payload))
            status = read_remote_status(client, remote_id, key)
        except Exception:
            # No provider response, secret or exception text in the admin UI or logs.
            status = None

        order = db.get(BuildOrder, order_id, with_for_update=True, populate_existing=True)
        job = db.get(BitrixOrderExport, order_id, with_for_update=True, populate_existing=True)
        if (not order or not job or job.check_at != lease or job.remote_id != remote_id
                or job.state != "sent" or order.status == "cancelled"):
            return
        job.check_at = now + CHECK_INTERVAL
        if status is None:
            job.remote_status = {**(job.remote_status or {}), "checkFailed": True}
        else:
            job.remote_status = status
            if status["cancelled"]:
                job.check_at = None
                db.add(AuditLog(organization_id=order.organization_id, action="order.status_changed",
                                object_type="build_order", object_id=str(order.id),
                                details={"status": "cancelled", "previous_status": order.status,
                                         "source": "bitrix", "remote_id": remote_id}))
                order.status = "cancelled"
        db.commit()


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
            missing = []
            plan = job.payload.get("partialExport")
            items = plan["items"] if plan else basket(job.payload, org.product_links, missing=missing)
            path = decrypt(org.bitrix_webhook_ciphertext, PURPOSE).decode()
            def persist():
                if job.state != 'sent':
                    job.due_at = int(time.time()) + 600
                db.commit()
            export_step(job, Client(path, order_city(job.payload)), items, persist,
                        get_comment=lambda: customer_comment(db, order), missing=missing, payment_method=order.payment_method)
        except Exception as exc:
            job.state = "error"
            job.error = str(exc) if isinstance(exc, ExportError) else "Нет подтверждённого ответа Битрикс"
            job.due_at = int(time.time()) + 60 if job.attempts < 5 else None
            db.commit()
