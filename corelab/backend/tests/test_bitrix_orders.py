from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from app.bitrix_orders import export_summary, customer_comment, Client, ExportError, basket, export_step, flatten, order_city, order_fields


def test_promo_basket():
    snapshot = dict(total=213454, promotionTotal=213454, parts=[
        dict(skuOver="123", name="RAM", price=213454, bonusPrice=213454, quantity=2)])
    links = {"items": {"123": "https://over-shop.kz/catalog/ram/456/"}}
    items = basket(snapshot, links)
    job = SimpleNamespace(order_id=1, payload=snapshot)
    row = order_fields(job, "over-ai-1", "Астана", items, payment_method="Удалённая оплата Kaspi")["order"]["basketItems"][0]
    assert row["price"] == "106727" and row["quantity"] == 2
    snapshot["parts"][0]["bonusPrice"] = 229520
    with pytest.raises(ExportError):
        basket(snapshot, links)


@pytest.mark.parametrize("payload,expected", [
    ({"city": "Астана"}, "current_region=20923; current_location=88"),
    ({"city": "Павлодар"}, "current_region=20924; current_location=65"),
    ({"city": "Алматы"}, "current_region=20922; current_location=17"),
    ({"city": "Астана", "intercityDelivery": True, "deliveryCity": "Семей"},
     "current_region=20922; current_location=17"),
])
def test_region_on_preview_and_save(payload, expected):
    client = Client("/rest/6369/example-token", order_city(payload))
    with patch("app.bitrix_orders.HTTPSConnection") as connection:
        response = connection.return_value.getresponse.return_value
        response.status = 200
        response.read.return_value = b'{"result":{}}'
        for method in ("sale.order.tryModify", "sale.order.modify"):
            client.call(method, fields={"order": {"userId": 6369}})
            assert connection.return_value.request.call_args.args[3]["Cookie"] == expected


def sample():
    return {'city': 'Алматы', 'total': 7299, 'parts': [{'skuOver': '88945680', 'name': 'Fan', 'quantity': 3, 'price': 7299}]}


def test_quantity_and_unit_price_and_exact_mapping():
    items = basket(sample(), {'items': {'88945680': 'https://over-shop.kz/catalog/fans/69352/'}})
    assert items[0]['quantity'] == 3
    assert Decimal(items[0]['price']) == Decimal('2433')
    assert items[0]['productId'] == 69352
    with pytest.raises(ExportError):
        basket(sample(), {'items': {'88945680': 'https://another-shop.kz/catalog/fans/69352/'}})
    assert ('fields[quantity]', '3') in flatten({'fields': {'quantity': 3}})
    assert ('select[0]', 'id') in flatten({'select': ['id']})


class Remote:
    def __init__(self):
        self.order = self.preview = self.disconnect = None
        self.rows = []
        self.creates = self.previews = 0
        self.corrupt = None

    def call(self, method, **params):
        if method == 'sale.order.list':
            return {'orders': [self.order] if self.order else []}
        if method == 'sale.order.tryModify':
            self.previews += 1
            self.preview = params['fields']
            fields = self.preview['order']
            assert 'id' not in fields
            assert fields['userId'] == 6369 and fields['xmlId'] == 'over-ai-42'
            self.comments = fields['comments']
            self.props = {str(i*7): dict(p, code={24:'REGION',6:'LOCATION',1:'FIO'}[p['orderPropsId']])
                          for i,p in enumerate(fields['propertyValues'])}
            self.rows = [dict(row, productXmlId='f6474142-cbe9-11ef-b10d-a8a1595902d2',
                              catalogXmlId='f598e3d5-a1e5-4577-9b6e-c7d70b130f87')
                         for row in fields['basketItems']]
            self.result = {**fields, 'price': 7299, 'propertyValues': self.props, 'basketItems': self.rows}
            if self.corrupt:
                self.corrupt(self.result)
            return {'order': self.result}
        if method == 'sale.order.modify':
            assert params['fields'] == self.preview
            self.creates += 1
            self.order = dict(self.result, id=123, accountNumber='456')
            if self.disconnect == 'order':
                raise TimeoutError()
            return {'order': self.order}
        if method == 'sale.order.get':
            if self.disconnect == 'read':
                raise TimeoutError()
            return {'order': self.order}
        raise AssertionError(method)


def job():
    return SimpleNamespace(order_id=42, remote_id=None, payload=sample(), operation='', state='queued', error=None, due_at=0)


@pytest.mark.parametrize('disconnect', ['order', 'read', None])
def test_resume_after_disconnect_never_duplicates(disconnect):
    remote = Remote()
    remote.disconnect = disconnect
    entry = job()
    items = [{'productId': 69352, 'quantity': 3, 'price': '2433', 'name': 'Fan', 'currency': 'KZT', 'module': 'catalog'}]
    saved = []
    persist = lambda: saved.append(entry.operation)
    if disconnect:
        with pytest.raises(TimeoutError):
            export_step(entry, remote, items, persist)
        assert entry.operation
        remote.disconnect = None
    export_step(entry, remote, items, persist)
    export_step(entry, remote, items, persist)
    assert remote.creates == remote.previews == 1
    assert entry.state == 'sent'
    assert entry.remote_number == '456'
    assert 'create' in saved and entry.operation == ''


def test_ambiguous_absent_order_is_not_recreated():
    entry = job()
    entry.operation = 'create'
    remote = Remote()
    with pytest.raises(ExportError, match='Повтор заблокирован'):
        export_step(entry, remote, [], lambda: None)
    assert remote.creates == 0


def test_modified_basket_is_not_overwritten():
    remote, entry = Remote(), job()
    items = basket(sample(), {'items': {'88945680': 'https://over-shop.kz/catalog/fans/69352/'}})
    export_step(entry, remote, items, lambda: None)
    remote.rows.append({'xmlId': 'manual-item'})
    with pytest.raises(ExportError, match='изменён'):
        export_step(entry, remote, items, lambda: None)
    assert remote.creates == 1


@pytest.mark.parametrize('field,value', [('productXmlId', ''), ('productXmlId', 'over-p1-auto-123'),
    ('catalogXmlId', ''), ('productProviderClass', ''), ('module', '1c_exchange')])
def test_missing_commerceml_identity_is_not_reported_sent(field, value):
    remote = Remote()
    entry = job()
    items = [{'productId': 69352, 'quantity': 3, 'price': '2433', 'currency': 'KZT'}]
    export_step(entry, remote, items, lambda: None)
    remote.rows[0][field] = value
    entry.state = 'queued'
    with pytest.raises(ExportError, match='идентификаторы'):
        export_step(entry, remote, items, lambda: None)
    assert entry.state != 'sent'
    assert remote.creates == 1


@pytest.mark.parametrize('payload,region,location', [
    ({'city': 'Астана'}, 'Астана', '0000000363'),
    ({'city': 'Павлодар'}, 'Павлодар', '0000000335'),
    ({'city': 'Алматы'}, 'Алматы', '0000000278'),
    ({'city': 'Другой город'}, 'Алматы', '0000000278'),
    ({'city': 'Астана', 'intercityDelivery': True, 'deliveryCity': 'Семей'}, 'Алматы', '0000000278'),
    ({'city': 'Павлодар', 'deliveryCity': 'Семей'}, 'Алматы', '0000000278'),
])
def test_region_and_location_before_basket(payload, region, location):
    remote, entry = Remote(), job()
    entry.payload.update(payload)
    items = basket(entry.payload, {'items': {'88945680': 'https://over-shop.kz/catalog/fans/69352/'}})
    for _ in range(2):
        export_step(entry, remote, items, lambda: None)
    assert [p['value'] for p in remote.props.values()] == [region, location, 'Over AI Конфигуратор ПК']
    assert remote.rows[0]["quantity"] == 3
    assert remote.creates == remote.previews == 1
    assert remote.comments.splitlines() == ['№42', payload.get('deliveryCity', region)]


@pytest.mark.parametrize("corrupt", [
    lambda o: o["propertyValues"]["0"].update(value="Алматы"),
    lambda o: o["propertyValues"]["7"].update(value="0000000278"),
    lambda o: o["propertyValues"]["14"].update(value=""),
    lambda o: o["basketItems"].clear(),
    lambda o: o["basketItems"][0].update(quantity=1),
    lambda o: o["basketItems"][0].update(productXmlId=""),
    lambda o: o.update(price=0),
])
def test_bad_preview_never_writes(corrupt):
    remote, entry = Remote(), job()
    entry.payload['city'] = 'Астана'
    remote.corrupt = corrupt
    items = basket(sample(), {'items': {'88945680': 'https://over-shop.kz/catalog/fans/69352/'}})
    with pytest.raises(ExportError):
        export_step(entry, remote, items, lambda: None)
    assert remote.creates == 0 and not entry.operation and entry.state != 'sent'


@pytest.mark.parametrize("value", ["+7 700 000 00 00", "test@example.invalid"])
@pytest.mark.parametrize("payment", ["Рассрочка Kaspi", "Удалённая оплата картой", "В рассрочку", "Удалённая оплата Kaspi"])
def test_customer_in_comments_only(value, payment):
    entry, remote = job(), Remote()
    entry.payload.update(readyDate="2026-12-18", pickupBranch={"address": "Адрес склада"})
    order = SimpleNamespace(organization_id=1, contact_id=4, consent_version="quote-v1;order-contact-v2")
    contact = SimpleNamespace(organization_id=1, ciphertext="encrypted", expires_at=4102444800)
    db = SimpleNamespace(get=lambda model, key: contact)
    items = basket(sample(), {'items': {'88945680': 'https://over-shop.kz/catalog/fans/69352/'}})
    import json
    with patch("app.bitrix_orders.decrypt", return_value=json.dumps({"name": "Клиент Тест", "contact": value})) as decrypt:
        for _ in range(2):
            export_step(entry, remote, items, lambda: None, get_comment=lambda: customer_comment(db, order), payment_method=payment)
        decrypt.assert_called_once()
    assert remote.comments == f"№42\nКлиент Тест\n{value}\nАлматы\n{payment}\n18.12.2026"
    assert value not in str(entry.payload) and value not in str(remote.props)
    assert remote.creates == 1


@pytest.mark.parametrize("version,org,expiry", [("v1", 1, 4102444800), ("v2", 2, 4102444800), ("v2", 1, 0)])
def test_no_export_of_legacy_foreign_or_expired_contacts(version, org, expiry):
    order = SimpleNamespace(organization_id=1, contact_id=4, consent_version="quote-v1;order-contact-" + version)
    contact = SimpleNamespace(organization_id=org, ciphertext="encrypted", expires_at=expiry)
    with patch("app.bitrix_orders.decrypt") as decrypt:
        assert customer_comment(SimpleNamespace(get=lambda model, key: contact), order) == ""
        decrypt.assert_not_called()


def test_partial_order_and_retry():
    entry, remote = job(), Remote()
    entry.payload['parts'].extend([
        dict(skuOver='88945818', name='Patriot', price=25729, quantity=1),
        dict(skuOver='52833', name='ASRock', price=42870, quantity=1)])
    entry.payload['total'] += 68599
    links = {'items': {'88945680': 'https://over-shop.kz/catalog/fans/69352/',
                       '52833': 'https://over-shop.kz/catalog/board/29955/'}}
    missing = []
    items = basket(entry.payload, links, missing=missing)
    def preview(o):
        if len(o['basketItems']) == 2:
            o['basketItems'][1]['productXmlId'] = '52833'
            o['price'] += 42870
    remote.corrupt = preview
    remote.disconnect = 'order'
    with pytest.raises(TimeoutError):
        export_step(entry, remote, items, lambda: None, missing=missing, payment_method='Рассрочка Kaspi',
                    get_comment=lambda: 'private@example.invalid\n')
    assert 'private@example.invalid' not in str(entry.payload)
    export_step(entry, remote, [], lambda: None)
    assert entry.state == 'sent' and remote.creates == 1 and remote.previews == 2
    assert len(remote.rows) == 1 and remote.rows[0]['quantity'] == 3
    entry.attempts = 2
    warning = export_summary(entry)['warning']
    assert remote.comments.startswith(warning)
    assert remote.comments.endswith('№42\nprivate@example.invalid\nАлматы\nРассрочка Kaspi')
    assert 'Patriot · 1 шт. × 25 729 ₸ = 25 729 ₸' in warning
    assert 'ASRock · 1 шт. × 42 870 ₸ = 42 870 ₸' in warning
    for text in ['SKU 88945818', 'SKU 52833', '75 898 ₸', '7 299 ₸', '68 599 ₸', 'нет в sku.xml', 'GUID']:
        assert text in warning


def test_partial_without_comment_never_saved():
    remote, entry = Remote(), job()
    entry.payload['parts'].append(dict(skuOver='123', name='RAM', price=1000, quantity=1))
    entry.payload['total'] += 1000
    missing = []
    items = basket(entry.payload, {'items': {'88945680': 'https://over-shop.kz/catalog/fans/69352/'}}, missing=missing)
    remote.corrupt = lambda o: o.update(comments='')
    with pytest.raises(ExportError, match='комментарий'):
        export_step(entry, remote, items, lambda: None, missing=missing)
    assert not remote.creates
    with pytest.raises(ExportError, match='Нет проверенных'):
        basket(entry.payload, {}, missing=[])
