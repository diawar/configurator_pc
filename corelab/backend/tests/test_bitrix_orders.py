from decimal import Decimal
from types import SimpleNamespace

import pytest

from app.bitrix_orders import ExportError, basket, export_step, flatten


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
        self.order = None
        self.rows = []
        self.creates = self.adds = 0
        self.disconnect = None
        self.props = [{'id': 101, 'orderPropsId': 24, 'code': 'REGION', 'value': 'Алматы'},
                      {'id': 102, 'orderPropsId': 6, 'code': 'LOCATION', 'value': '0000000278'}]
        self.updates = []

    def call(self, method, **params):
        if method == 'sale.order.list':
            return {'orders': [self.order] if self.order else []}
        if method == 'sale.order.add':
            self.comments = params['fields']['comments']
            self.creates += 1
            self.order = {'id': 123, 'accountNumber': '456', 'userId': 6369}
            assert params['fields']['userId'] == 6369
            assert params['fields']['xmlId'] == 'over-ai-42'
            if self.disconnect == 'order':
                raise TimeoutError()
            return {'order': self.order}
        if method == 'sale.basketitem.list':
            return {'basketItems': self.rows}
        if method == 'sale.basketitem.addCatalogProduct':
            self.adds += 1
            assert 'name' not in params['fields'] and 'module' not in params['fields']
            row = {**params['fields'], 'id': 678, 'module': 'catalog',
                   'productXmlId': 'f6474142-cbe9-11ef-b10d-a8a1595902d2',
                   'catalogXmlId': 'f598e3d5-a1e5-4577-9b6e-c7d70b130f87',
                   'productProviderClass': '\\Bitrix\\Catalog\\Product\\CatalogProvider'}
            self.rows.append(row)
            if self.disconnect == 'basket':
                raise TimeoutError()
            return {'basketItem': row}
        if method == 'sale.propertyvalue.update':
            assert not self.rows
            self.updates.append(params['id'])
            next(p for p in self.props if p['id'] == params['id']).update(params['fields'])
            return {}
        if method == 'sale.order.get':
            return {'order': {**self.order, 'price': 7299, 'propertyValues': self.props}}
        raise AssertionError(method)


def job():
    return SimpleNamespace(order_id=42, payload=sample(), operation='', state='queued', error=None, due_at=0)


@pytest.mark.parametrize('disconnect', ['order', 'basket', None])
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
    assert remote.creates == remote.adds == 1
    assert entry.state == 'sent'
    assert entry.remote_number == '456'
    assert 'create' in saved and 'over-ai-42:0' in saved


def test_ambiguous_absent_order_is_not_recreated():
    entry = job()
    entry.operation = 'create'
    remote = Remote()
    with pytest.raises(ExportError, match='Повтор заблокирован'):
        export_step(entry, remote, [], lambda: None)
    assert remote.creates == 0


def test_modified_basket_is_not_overwritten():
    remote = Remote()
    remote.order = {'id': 123, 'userId': 6369}
    remote.rows = [{'xmlId': 'manual-item'}]
    with pytest.raises(ExportError, match='изменён'):
        export_step(job(), remote, [], lambda: None)
    assert remote.adds == 0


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
    assert remote.adds == 1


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
    assert [p['value'] for p in remote.props] == [region, location]
    assert remote.updates == ([] if region == 'Алматы' else [101, 102])
    assert remote.creates == remote.adds == 1
    if 'deliveryCity' in payload:
        assert 'Семей' in remote.comments


def test_wrong_region_stops_basket_if_update_ignored():
    remote, entry = Remote(), job()
    entry.payload['city'] = 'Астана'
    call = remote.call
    remote.call = lambda method, **kw: {} if method == 'sale.propertyvalue.update' else call(method, **kw)
    with pytest.raises(ExportError, match='Город'):
        export_step(entry, remote, [], lambda: None)
    assert not remote.adds and entry.state != 'sent'
