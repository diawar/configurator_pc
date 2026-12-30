import hashlib,hmac,json,os,time
from urllib.parse import parse_qs, unquote, urlencode, urlsplit
from types import SimpleNamespace
from concurrent.futures import ThreadPoolExecutor
import pytest
from fastapi import FastAPI,Depends,HTTPException,Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine,select,text,func
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker
from pydantic import SecretStr
from app import tenant
from app.db import Base,get_db
from app.models import Organization,User,BuildOrder,BuildOrderContact,BuildOrderTelegramDelivery,AuditLog
from app.config import get_settings
from app.order_views import order_router
from app.manager_telegram import manager_telegram_router
from app.mini_views import mini_router

@pytest.fixture(scope='module')
def engine():
    source=make_url(os.environ['DATABASE_URL'])
    admin=create_engine(source.set(database='postgres'),isolation_level='AUTOCOMMIT')
    with admin.connect() as c:
        if not c.scalar(text("SELECT 1 FROM pg_database WHERE datname='corelab_orders_test'")):c.execute(text('CREATE DATABASE corelab_orders_test'))
    admin.dispose();e=create_engine(source.set(database='corelab_orders_test'));yield e;e.dispose()

@pytest.fixture
def api(engine):
    Base.metadata.create_all(engine);factory=sessionmaker(engine,expire_on_commit=False)
    def database():
        with factory() as db:yield db
    def admin(request:Request,db=Depends(get_db)):
        role=request.headers.get('X-Test-Role','')
        if role not in ('admin','chief_admin','platform_admin','manager'):raise HTTPException(403)
        org=int(request.headers.get('X-Test-Org','1'));db.info['organization_id']=org
        return SimpleNamespace(id=int(request.headers.get('X-Test-User',org)),organization_id=org,role=role)
    def csrf(request: Request):
        if request.headers.get('X-CSRF-Token')!='test':raise HTTPException(403)
    app=FastAPI()
    app.include_router(order_router(admin,csrf))
    app.include_router(manager_telegram_router(admin,csrf))
    app.include_router(mini_router())
    app.dependency_overrides[get_db]=database
    with factory() as db:
        for i in (1,2):db.add(Organization(id=i,name=f'Shop {i}',short_name=f'Shop {i}',mini_app_enabled=True))
        db.flush()
        for i in (1,2):db.add(User(id=i,username=f'user{i}',password_hash='fake',organization_id=i,role='admin'))
        db.add(User(id=3,username='second_manager',password_hash='fake',organization_id=1,role='admin'))
        db.commit()
    yield TestClient(app),factory
    Base.metadata.drop_all(engine)

def payload():
    return {'idempotency_key':'a'*64,'intent_hash':'b'*64,'name':'Тестовый клиент','contact':'orders-test@example.invalid','consent':True,'build_consent':True,'consent_version':'order-contact-v1','payment_method':'Удалённая оплата Kaspi',
    'snapshot':{'city':'Алматы','purpose':'Для офиса','total':167784,'parts':[{'skuOver':'1','name':'Ryzen CPU','quantity':1,'price':167784}],
        'pickupBranch':{'code':'ALP','name':'Филиал','readyDate':'2026-11-20'},'createdAt':'2026-11-16T13:00:00Z','calculatedAt':'2026-11-16T12:00:00Z','expiresAt':'2026-11-17T12:00:00Z','assemblyBusinessDays':2,'arrivalDate':'2026-11-18'}}

def signed(data,org=1):
    raw=json.dumps(data,ensure_ascii=False,separators=(',',':')).encode();stamp=str(int(time.time()));digest=hashlib.sha256(raw).hexdigest()
    auth=hmac.new(get_settings().session_secret.encode(),f'{stamp}:{org}:{digest}'.encode(),hashlib.sha256).hexdigest()
    return {'content':raw,'headers':{'Content-Type':'application/json','X-CoreLab-AI-Timestamp':stamp,'X-CoreLab-AI-Auth':auth}}


def test_bitrix_cancel_sync_is_read_only_and_keeps_history(api, monkeypatch):
    from app import bitrix_orders as sync
    from app.models import BitrixOrderExport
    client, factory = api
    snapshot = payload()['snapshot']
    snapshot['tracking'] = {'attempt': 1, 'preferences': {'turns': [{'role':'user','text':'ПК'}]}}
    with factory() as db:
        row = BuildOrder(organization_id=1, idempotency_key='a'*64, payload_hash='b'*64,
                         payment_method='В рассрочку', consent_version='quote-v1;order-contact-v2',
                         snapshot=snapshot, status='in_progress', assigned_user_id=1)
        db.add(row)
        db.flush()
        oid = row.id
        db.add(BitrixOrderExport(order_id=oid, payload=snapshot, remote_id=123, remote_number='456', state='sent'))
        db.commit()
    calls = []
    remote = dict(id='123', userId='6369', xmlId='wrong', canceled='Y')
    def get(self, method, **params):
        calls.append((method, params))
        return {'order': remote}
    monkeypatch.setattr(sync.Client, 'call', get)
    monkeypatch.setattr(sync, 'decrypt', lambda *_: b'/rest/6369/example-token')
    now = int(time.time())
    monkeypatch.setattr(sync, 'time', SimpleNamespace(time=lambda: now))
    sync.check_bitrix_cancellation(factory)
    with factory() as db:
        assert db.get(BuildOrder, oid).status == 'in_progress'
        assert db.get(BitrixOrderExport, oid).remote_status['checkFailed']
    remote.update(xmlId=f'over-ai-{oid}', canceled='N', payed='Y')
    now += 900
    sync.check_bitrix_cancellation(factory)
    with factory() as db:
        assert db.get(BitrixOrderExport, oid).check_at == now + 900
        assert db.get(BitrixOrderExport, oid).remote_status['paid'] is True
        assert db.get(BuildOrder, oid).status == 'in_progress'
    remote.update(canceled='Y', dateCanceled='2026-12-16T15:00:00+05:00', reasonCanceled='Отказ клиента')
    now += 899
    sync.check_bitrix_cancellation(factory)
    assert len(calls) == 2
    now += 1
    sync.check_bitrix_cancellation(factory)
    now += 1800
    sync.check_bitrix_cancellation(factory)
    assert calls == [('sale.order.get', {'id':123})]*3
    with factory() as db:
        assert db.get(BuildOrder, oid).snapshot == snapshot
        job = db.get(BitrixOrderExport, oid)
        assert job.check_at is None and job.state == 'sent' and job.attempts == 0
    headers = {'X-Test-Role':'admin'}
    url = '/api/v1/admin/orders'
    items = client.get(url+'?status=cancelled', headers=headers).json()['items']
    assert [r['id'] for r in items] == [oid]
    assert items[0]['bitrix']['remoteStatus'] == {'cancelled':True}
    detail = client.get(f'{url}/{oid}', headers=headers).json()
    assert detail['bitrix']['remoteStatus']['reasonCanceled'] == 'Отказ клиента'
    assert detail['bitrix']['remoteStatus']['dateCanceled'] == remote['dateCanceled']


def test_new_checkout_comment_uses_encrypted_contact_without_copying_to_snapshot(api):
    from app.bitrix_orders import customer_comment
    client, factory = api
    body = dict(payload(), consent_version='order-contact-v2')
    receipt = client.post('/api/v1/internal/orders', **signed(body)).json()
    with factory() as db:
        row = db.get(BuildOrder, receipt['id'])
        assert body['contact'] not in str(row.snapshot)
        assert body['contact'] in customer_comment(db, row)


def test_staff_telegram_link_and_private_order_notices(api, monkeypatch):
    from app import manager_telegram, order_telegram

    client, factory = api
    alias = 'test_over_bot'
    monkeypatch.setattr(get_settings(), 'telegram_bots_json',
                        SecretStr(json.dumps({alias: {'token': 'test-only', 'organization_id': 1}})))
    with factory() as db:
        db.add_all(User(id=i, username=f'manager{i}', password_hash='fake', organization_id=1, role='manager')
                   for i in (4, 5))
        db.add(User(id=6, username='over_admin', password_hash='fake', organization_id=1, role='chief_admin'))
        db.commit()
    profile = '/api/v1/admin/manager-telegram'
    internal = '/api/v1/internal/mini-app/telegram'
    orders = '/api/v1/internal/orders'
    headers = {'X-Test-Role': 'manager', 'X-Test-User': '4', 'Origin': 'https://admin.example.lan'}
    assert client.post(profile, headers=headers).status_code == 403
    headers['X-CSRF-Token'] = 'test'
    assert client.post(profile, headers={**headers, 'X-Test-Role': 'platform_admin'}).status_code == 403

    def link(user_id, chat_id, role='manager'):
        staff = {**headers, 'X-Test-User': str(user_id), 'X-Test-Role': role}
        issued = client.post(profile, headers=staff)
        assert issued.status_code == 200, issued.text
        url = urlsplit(issued.json()['url'])
        assert (url.hostname, url.path) == ('t.me', f'/{alias}')
        code = parse_qs(url.query)['start'][0].removeprefix('manager_')
        request = {'operation': 'manager_link', 'alias': alias, 'data': {'code': code, 'chat_id': chat_id}}
        assert client.post(internal, json=request).status_code == 403
        assert client.post(internal + '?organization_id=2', **signed(request, org=2)).status_code == 404
        assert client.post(internal, **signed(request)).json() == {'status': 'linked'}
        request['data']['chat_id'] += 1
        assert client.post(internal, **signed(request)).json() == {'status': 'expired'}
        assert client.get(profile, headers=staff).json() == {'available': True, 'linked': True}
        return staff
    link(4, 914)
    link(5, 915)
    company_admin = link(6, 916, 'chief_admin')

    saved = payload()
    for field in ('name', 'contact', 'consent'):
        del saved[field]
    saved.update(consent_version='calculation-only-v1', payment_method='Оплата на сайте OVER',
                 idempotency_key='e'*64, quote_hash='d'*64)
    calculation = client.post(orders, **signed(saved))
    assert calculation.status_code == 200, calculation.text
    submitted = client.post(orders, **signed(payload()))
    assert submitted.status_code == 200, submitted.text
    order_id = submitted.json()['id']
    assert client.post(orders, **signed(payload())).json()['id'] == order_id
    with factory() as db:
        deliveries = db.scalars(select(BuildOrderTelegramDelivery)).all()
        assert {(row.order_id, row.kind) for row in deliveries} == {
            (order_id, 'mgr:4'), (order_id, 'mgr:5'), (order_id, 'mgr:6'),
        }

    sent = []
    monkeypatch.setattr(manager_telegram, 'telegram_call', lambda _token, method, data: sent.append((method, data)))
    for _ in range(3):
        order_telegram.deliver_pending_order(factory)
    assert {data['chat_id'] for _, data in sent} == {914, 915, 916}
    assert len(sent) == 3
    for method, data in sent:
        assert method == 'sendMessage'
        assert f'Новая заявка №{order_id}' in data['text']
        assert '167 784 ₸' in data['text'] and 'orders-test' not in data['text']
        assert data['reply_markup']['inline_keyboard'][0][0]['url'] == f'https://admin.example.lan/admin/orders?order={order_id}'

    resume = {'token': calculation.json()['resume_token'], 'handoff': payload()['snapshot'],
              'manager': {key: payload()[key] for key in ('name', 'contact', 'consent', 'payment_method')}}
    promoted = client.post(orders+'/resume', **signed(resume))
    assert promoted.json()['id'] == calculation.json()['id']
    assert client.delete(profile, headers=headers).json() == {'linked': False}
    assert client.delete(profile, headers=company_admin).json() == {'linked': False}
    for _ in range(3):
        order_telegram.deliver_pending_order(factory)
    assert [data['chat_id'] for _, data in sent].count(914) == 1
    assert [data['chat_id'] for _, data in sent].count(915) == 2
    assert [data['chat_id'] for _, data in sent].count(916) == 1

def test_durable_idempotent_encrypted_and_tenant_scoped(api):
    client,factory=api;p=payload();r=client.post('/api/v1/internal/orders',**signed(p));assert r.status_code==200,r.text
    oid=r.json()['id'];assert client.post('/api/v1/internal/orders',**signed(p)).json()['id']==oid
    p['name']='Другой';p['intent_hash']='c'*64
    assert client.post('/api/v1/internal/orders',**signed(p)).status_code==409
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(BuildOrder))==1
        encrypted=db.scalar(select(BuildOrderContact)).ciphertext
        assert 'orders-test' not in encrypted and 'Тестовый' not in encrypted
        assert 'orders-test' not in json.dumps(db.scalar(select(BuildOrder)).snapshot)
    assert client.get('/api/v1/admin/orders').status_code==403
    assert client.get(f'/api/v1/admin/orders/{oid}',headers={'X-Test-Role':'admin','X-Test-Org':'2'}).status_code==404
    headers={'X-Test-Role':'admin'}
    assert client.get('/api/v1/admin/orders',headers=headers).json()['items'][0]['id']==oid
    detail=client.get(f'/api/v1/admin/orders/{oid}',headers=headers)
    assert detail.json()['customer'] is None and detail.json()['can_view_customer'] is False
    assert detail.headers['cache-control']=='no-store'
    assert client.patch(f'/api/v1/admin/orders/{oid}',headers=headers,json={'status':'in_progress'}).status_code==403
    headers['X-CSRF-Token']='test'
    assert client.patch(f'/api/v1/admin/orders/{oid}',headers=headers,json={'status':'completed'}).status_code==409
    assert client.patch(f'/api/v1/admin/orders/{oid}',headers=headers,json={'status':'in_progress'}).json()['assigned_user_id']==1
    detail=client.get(f'/api/v1/admin/orders/{oid}',headers=headers).json()
    assert detail['can_view_customer'] is True and detail['customer']['contact']=='orders-test@example.invalid'
    assert client.patch(f'/api/v1/admin/orders/{oid}',headers=headers,json={'status':'paid'}).status_code==422
    assert client.post('/api/v1/internal/orders',json=payload()).status_code==403


@pytest.mark.parametrize('intercity', [False, True])
def test_over_shop_checkout_is_visible_as_one_new_order_and_returns_saved_link(api, intercity):
    client, factory = api
    data = payload()
    data['payment_method'] = 'Оплата на сайте OVER'
    data['consent_version'] = 'order-site-v1'
    for key in ('name', 'contact', 'consent'):
        del data[key]
    route = '/api/v1/internal/orders'
    assert client.post(route, **signed(data)).status_code == 422
    data['snapshot']['checkoutUrl'] = 'https://over-shop.kz/konfigurator/?b=cpu-73210'
    if intercity:
        data['snapshot']['intercityDelivery'] = True
        data['snapshot']['deliveryTerms'] = 'Укажите город доставки при оформлении на сайте OVER.'
    assert client.post(route + '?organization_id=2', **signed(data, org=2)).status_code == 422
    created = client.post(route, **signed(data))
    assert created.status_code == 200, created.text
    assert created.json()['status'] == 'new'
    query = parse_qs(urlsplit(created.json()['checkout_url']).query)
    assert query == {
        'b': ['cpu-73210'], 'utm_source': ['over_miniapp'], 'utm_medium': ['referral'],
        'utm_campaign': ['pc_configurator'], 'quote_ref': query['quote_ref'],
    }
    assert len(query['quote_ref'][0]) == 32
    assert client.post(route, **signed(data)).json() == created.json()
    receipt = {key: data[key] for key in ('idempotency_key', 'intent_hash')}
    assert client.post(route + '/receipt', **signed(receipt)).json() == created.json()
    orders = client.get('/api/v1/admin/orders', headers={'X-Test-Role': 'admin'}).json()['items']
    assert len(orders) == 1
    assert orders[0]['status'] == 'new'
    assert orders[0]['tracking_status'] == 'website_handoff'
    assert orders[0]['payment_method'] == 'Оплата на сайте OVER'
    assert orders[0]['total'] == data['snapshot']['total']
    assert orders[0]['city'] == ('Другой город' if intercity else 'Алматы')
    detail = client.get(f"/api/v1/admin/orders/{created.json()['id']}", headers={'X-Test-Role': 'admin'}).json()
    assert detail['customer'] is None
    assert detail['consent_version'] == 'quote-v1;order-site-v1'
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(BuildOrderContact)) == 0


def website_signature(data, secret, *, timestamp=None):
    raw = json.dumps(data, separators=(',', ':')).encode()
    stamp = str(timestamp if timestamp is not None else int(time.time()))
    signature = hmac.new(secret.encode(), stamp.encode() + b'.' + raw, hashlib.sha256).hexdigest()
    return {'content': raw, 'headers': {
        'Content-Type': 'application/json', 'X-Over-Shop-Timestamp': stamp, 'X-Over-Shop-Signature': signature,
    }}


def test_saved_quote_is_promoted_once_and_confirmed_by_the_website(api, monkeypatch):
    client, factory = api
    secret = 'over-order-webhook-test-secret-32-bytes'
    monkeypatch.setattr(get_settings(), 'over_shop_webhook_secret', SecretStr(secret))
    route = '/api/v1/internal/orders'
    callback = route + '/over-shop-confirmation'
    listing = '/api/v1/admin/orders'
    admin = {'X-Test-Role': 'admin', 'X-CSRF-Token': 'test'}

    calculation = payload()
    for key in ('name', 'contact', 'consent'):
        del calculation[key]
    calculation.update(payment_method='Оплата на сайте OVER', consent_version='calculation-only-v1', quote_hash='d'*64)
    first = client.post(route, **signed(calculation))
    assert first.status_code == 200, first.text
    oid = first.json()['id']
    assert 'checkout_url' not in first.json()
    details = client.get(f'{listing}/{oid}', headers=admin).json()
    assert details['tracking_status'] == 'calculation_only'
    assert details['customer'] is None
    confirmation = {'quote_ref': details['quote_ref'], 'order_number': 'OVER-5042'}
    assert client.post(callback, **website_signature(confirmation, secret)).status_code == 404
    assert client.patch(f'{listing}/{oid}', headers=admin, json={'status':'in_progress'}).status_code == 409

    handoff = {**calculation, 'consent_version': 'order-site-v1', 'intent_hash': 'e'*64,
               'snapshot': {**calculation['snapshot'], 'checkoutUrl': 'https://over-shop.kz/konfigurator/?b=cpu-73210'}}
    receipt = {key: handoff[key] for key in ('idempotency_key', 'intent_hash', 'quote_hash')}
    assert client.post(route + '/receipt', **signed(receipt)).status_code == 404
    assert client.post(route + '/receipt', **signed({**receipt, 'quote_hash':'f'*64})).status_code == 409
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(lambda data: client.post(route, **signed(data)), [handoff, calculation, handoff]))
    assert all(r.status_code == 200 and r.json()['id'] == oid for r in results), [r.text for r in results]
    assert results[0].json() == results[2].json()
    assert parse_qs(urlsplit(results[0].json()['checkout_url']).query)['quote_ref'] == [confirmation['quote_ref']]
    assert client.get(listing + '?status=calculation_only', headers=admin).json()['items'] == []
    assert client.get(listing + '?status=website_handoff', headers=admin).json()['items'][0]['id'] == oid

    assert client.post(callback, json=confirmation).status_code == 403
    assert client.post(callback, **website_signature(confirmation, 'different-key')).status_code == 403
    assert client.post(callback, **website_signature(confirmation, secret, timestamp=int(time.time())-301)).status_code == 403
    for _ in range(2):
        received = client.post(callback, **website_signature(confirmation, secret))
        assert received.status_code == 200, received.text
        assert received.json() == {'status': 'website_order_placed'}
    assert client.post(callback, **website_signature({**confirmation, 'order_number':'OVER-5043'}, secret)).status_code == 409
    other = client.post(route, **signed({**handoff, 'idempotency_key': 'f'*64})).json()
    other_ref = parse_qs(urlsplit(other['checkout_url']).query)['quote_ref'][0]
    assert client.post(callback, **website_signature({**confirmation, 'quote_ref':other_ref}, secret)).status_code == 409
    assert client.post(route, **signed(calculation)).json()['id'] == oid
    rows = client.get(listing + '?status=website_order_placed', headers=admin).json()['items']
    assert [(row['id'], row['website_order_number']) for row in rows] == [(oid, 'OVER-5042')]
    assert client.get(listing + '?status=website_order_placed', headers={**admin, 'X-Test-Org':'2'}).json()['items'] == []
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(BuildOrder)) == 2
        assert db.scalar(select(func.count()).select_from(BuildOrderContact)) == 0
        assert db.scalar(select(func.count()).select_from(AuditLog).where(AuditLog.action=='order.website_order_placed')) == 1


@pytest.mark.parametrize("end_time,deadline", [(None, "30.12.2026 включительно"), ("19:00", "30.12.2026 19:00")])
def test_promotion_pdf(api, monkeypatch, end_time, deadline):
    monkeypatch.setattr(get_settings(), "corelab_data_secret", "test-promotion-encryption-only-123456")
    from io import BytesIO
    from pypdf import PdfReader
    client, _ = api
    order = payload()
    order["snapshot"]["clubPricing"] = dict(total=167784, promotion=dict(
        name="Зимняя акция", theme="new_year", percent=7, end="2026-12-30", end_time=end_time, base=180413))
    route = '/api/v1/internal/orders'
    assert client.post(route, **signed(order)).status_code in (200, 201)
    pdf = client.post(route+'/pdf', **signed({"idempotency_key": order["idempotency_key"]}))
    text = " ".join(" ".join(p.extract_text().split()) for p in PdfReader(BytesIO(pdf.content)).pages)
    assert "С НОВЫМ ГОДОМ!" in text
    assert "Зимняя акция" in text and deadline in text and "180 413" in text and "167 784" in text


def test_website_handoff_resumes_as_the_same_manager_request(api, monkeypatch):
    from io import BytesIO
    from pypdf import PdfReader

    client, factory = api
    secret = 'over-order-webhook-test-secret-32-bytes'
    monkeypatch.setattr(get_settings(), 'over_shop_webhook_secret', SecretStr(secret))
    route = '/api/v1/internal/orders'
    original = payload()
    original['snapshot']['parts'].append({'skuOver':'2','name':'ОЗУ Kingston','quantity':2,'price':80000})
    original['snapshot']['total'] += 80000
    manager = {key: original[key] for key in ('name', 'contact', 'consent', 'payment_method')}
    handoff = {key:value for key,value in original.items() if key not in ('name','contact','consent')}
    handoff.update(payment_method='Оплата на сайте OVER', consent_version='order-site-v1',
                   snapshot={**original['snapshot'],'checkoutUrl':'https://over-shop.kz/konfigurator/?b=cpu-73210'})
    created = client.post(route, **signed(handoff)).json()
    oid = created['id']
    key = {'idempotency_key':original['idempotency_key']}
    assert client.post(route+'/legacy-resume?organization_id=2', **signed(key,org=2)).status_code == 404
    access = client.post(route+'/legacy-resume', **signed(key))
    assert access.status_code == 200, access.text
    token = access.json()['resume_token']
    quote = client.post(route+'/resume', **signed({'token':token})).json()
    assert quote['id'] == oid and 'snapshot' in quote and 'checkout_url' not in quote
    request = {'token':token,'handoff':original['snapshot'],'manager':manager}
    promoted = client.post(route+'/resume', **signed(request))
    assert promoted.json() == {'id':oid,'status':'new'}
    assert client.post(route+'/resume', **signed(request)).json()['manager_submitted'] is True
    assert client.post(route+'/legacy-resume', **signed(key)).json()['resume_token'] == token
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(BuildOrder)) == 1
        assert db.scalar(select(func.count()).select_from(BuildOrderContact)) == 1
        assert db.get(BuildOrder, oid).snapshot['parts'][1]['quantity'] == 2
    document = client.post(route+'/pdf', **signed(key))
    assert document.status_code == 200, document.text
    pdf_text = ' '.join(' '.join(page.extract_text().split()) for page in PdfReader(BytesIO(document.content)).pages)
    assert 'ОЗУ Kingston 2 80 000' in pdf_text
    note = {'quote_ref':token.split('.')[0],'order_number':'OVER-42'}
    assert client.post(route+'/over-shop-confirmation', **website_signature(note,secret)).status_code == 200
    assert client.post(route+'/resume', **signed(request)).json() == {'completed':True,'id':oid}

def test_calculation_pdf_contains_durable_token_and_reopen_keeps_the_same_order(api, monkeypatch):
    from io import BytesIO
    from pypdf import PdfReader

    client, _ = api
    monkeypatch.setattr(get_settings(), 'mini_app_public_url', 'https://mini.example/mini-app/')
    route = '/api/v1/internal/orders'
    details = '/api/v1/admin/orders'
    admin = {'X-Test-Role': 'admin'}
    calculation = payload()
    for key in ('name', 'contact', 'consent'):
        del calculation[key]
    calculation.update(payment_method='Оплата на сайте OVER', consent_version='calculation-only-v1', quote_hash='d'*64)
    started_at = int(time.time() * 1000) - 86400000
    calculation['snapshot']['pickupBranch'].update(code='OVER_ALP', name='OVER ALP')
    calculation['snapshot']['journey'] = {'startedAt': started_at, 'firstOfferMs': 12000, 'totalMs': 21000}
    first = client.post(route, **signed(calculation))
    assert first.status_code == 200, first.text
    oid, token = first.json()['id'], first.json()['resume_token']
    assert client.post(route + '/resume', **signed({'token': token})).json()['snapshot']['total'] == 167784
    bad = token[:-1] + ('0' if token[-1] != '0' else '1')
    assert client.post(route + '/resume', **signed({'token': bad})).status_code == 404
    assert client.post(route + '/resume?organization_id=2', **signed({'token': token}, org=2)).status_code == 404
    pdf = client.post(route + '/pdf', **signed({'resume_token': token}))
    assert pdf.status_code == 200, pdf.text
    reader = PdfReader(BytesIO(pdf.content))
    urls = [a.get_object()['/A']['/URI'] for page in reader.pages for a in page.get('/Annots', [])]
    assert urls and all(url == 'https://mini.example/mini-app/#resume='+token for url in urls)
    name = 'Over AI Конфигуратор ПК'
    page_text = reader.pages[0].extract_text()
    assert page_text.count(name) >= 3
    assert f'Ссылка для оформления в {name}' in page_text
    assert 'Адрес получения: г. Алматы, проспект Абылай хана, 7' in page_text
    assert 'OVER ALP' not in page_text
    assert reader.metadata.author == name
    assert reader.metadata.title.startswith(name)
    assert unquote(pdf.headers['Content-Disposition']).endswith(f"filename*=UTF-8''{name} - {oid}.pdf")
    assert client.get(f'{details}/{oid}', headers=admin).json()['snapshot']['journey']['firstOfferMs'] == 12000

    fresh = {**calculation['snapshot'], 'checkoutUrl':'https://over-shop.kz/konfigurator/?b=cpu-73210'}
    changed_parts = [{**fresh['parts'][0], 'skuOver':'other'}]
    assert client.post(route + '/resume', **signed({'token': token, 'handoff': {**fresh, 'parts': changed_parts}})).status_code == 409
    confirmed = client.post(route + '/resume', **signed({'token': token, 'handoff': fresh}))
    assert confirmed.status_code == 200 and confirmed.json()['id'] == oid
    assert parse_qs(urlsplit(confirmed.json()['checkout_url']).query)['quote_ref'] == [token.split('.')[0]]
    assert client.post(route + '/resume', **signed({'token': token, 'handoff': fresh})).json() == confirmed.json()
    row = client.get(f'{details}/{oid}', headers=admin).json()
    assert row['tracking_status'] == 'website_handoff'
    assert row['snapshot']['journey']['firstOfferMs'] == 12000
    assert row['snapshot']['journey']['totalMs'] >= 86400000


def test_telegram_pdf_for_calculation_and_checkout_survives_retries(api, monkeypatch):
    from app import order_telegram

    client, factory = api
    route = '/api/v1/internal/orders'
    alias, chat_id, token = 'over_test_bot', 123456789, 'test-token-for-calculations'
    monkeypatch.setattr(get_settings(), 'telegram_bots_json',
                        SecretStr(json.dumps({alias: {'token': token, 'organization_id': 1}})))
    monkeypatch.setattr(get_settings(), 'mini_app_public_url', 'https://mini.example/mini-app/')
    init = {'auth_date': str(int(time.time())), 'user': json.dumps({'id': chat_id})}
    key = hmac.new(b'WebAppData', token.encode(), hashlib.sha256).digest()
    signature = hmac.new(key, '\n'.join(f'{name}={value}' for name, value in sorted(init.items())).encode(),
                         hashlib.sha256).hexdigest()
    telegram = {'alias': alias, 'init_data': urlencode({**init, 'hash': signature})}
    calculation = payload()
    for field in ('name', 'contact', 'consent'):
        calculation.pop(field)
    calculation.update(payment_method='Оплата на сайте OVER', consent_version='calculation-only-v1',
                       quote_hash='d'*64, telegram=telegram)
    response = client.post(route, **signed(calculation))
    assert response.status_code == 200, response.text
    receipt = response.json()
    assert client.post(route, **signed(calculation)).json() == receipt
    handoff = {**calculation['snapshot'], 'checkoutUrl': 'https://over-shop.kz/konfigurator/?b=cpu-73210'}
    resume = {'token': receipt['resume_token'], 'handoff': handoff, 'telegram': telegram}
    response = client.post(route + '/resume', **signed(resume))
    assert response.status_code == 200 and response.json()['id'] == receipt['id']
    assert client.post(route + '/resume', **signed(resume)).json() == response.json()
    forged = {**calculation, 'idempotency_key': 'e'*64, 'telegram': {**telegram, 'init_data': telegram['init_data'] + 'bad'}}
    assert client.post(route, **signed(forged)).status_code == 200
    with factory() as db:
        queued = db.scalars(select(BuildOrderTelegramDelivery).order_by(BuildOrderTelegramDelivery.id)).all()
        assert [item.kind for item in queued] == ['calculation', 'order']
        assert queued[0].payload['resume_link'].endswith(receipt['resume_token'])
    delivered = []
    def send(bot_token, to, order_id, caption, pdf):
        assert bot_token == token and to == chat_id and order_id == receipt['id']
        assert pdf.startswith(b'%PDF')
        if caption.startswith('Расчёт') and not delivered:
            delivered.append('retry')
            raise HTTPException(429)
        delivered.append(caption)
    monkeypatch.setattr(order_telegram, 'telegram_order_document', send)
    now = int(time.time()) + 1
    for offset in (0, 0, 16, 30):
        order_telegram.deliver_pending_order(factory, now=lambda: now + offset)
    assert delivered == ['retry', f"Заявка №{receipt['id']} сохранена.", f"Расчёт №{receipt['id']} сохранён."]
    with factory() as db:
        assert all(item.payload is None and item.due_at is None for item in db.scalars(select(BuildOrderTelegramDelivery)))


def test_calculation_link_creates_one_manager_request_with_encrypted_contacts(api):
    client, factory = api
    route = '/api/v1/internal/orders'
    p = payload()
    manager = {key: p.pop(key) for key in ('name', 'contact', 'consent')}
    manager['payment_method'] = p['payment_method']
    p['consent_version'] = 'calculation-only-v1'
    p['quote_hash'] = 'c'*64
    p['snapshot']['intercityDelivery'] = True
    saved = client.post(route, **signed(p))
    assert saved.status_code == 200, saved.text
    oid, token = saved.json()['id'], saved.json()['resume_token']
    handoff = {**p['snapshot'], 'deliveryCity': 'Шымкент'}
    data = {'token': token, 'handoff': handoff, 'manager': manager}
    first = client.post(route+'/resume', **signed(data))
    assert first.status_code == 200, first.text
    assert first.json() == {'id': oid, 'status': 'new'}
    repeated = client.post(route+'/resume', **signed(data))
    assert repeated.json()['manager_submitted'] is True
    assert 'checkout_url' not in repeated.json()
    assert client.post(route+'/resume?organization_id=2', **signed({'token': token}, org=2)).status_code == 404
    orders = client.get('/api/v1/admin/orders?status=new&assignment=free', headers={'X-Test-Role':'admin'}).json()['items']
    assert [(order['id'],order['city']) for order in orders] == [(oid,'Шымкент')]
    with factory() as db:
        row = db.get(BuildOrder, oid)
        assert row.snapshot['deliveryCity'] == 'Шымкент'
        assert row.payment_method == manager['payment_method']
        assert row.consent_version == 'quote-v1;order-contact-v1'
        assert manager['contact'] not in json.dumps(row.snapshot)
        assert db.scalar(select(func.count()).select_from(BuildOrderContact)) == 1
        assert db.scalar(select(func.count()).select_from(BuildOrder)) == 1

def test_automatic_calculation_tracks_failure_retry_step_and_promotes_one_row(api):
    from app.calculation_tracking import calculation_key

    client, factory = api
    route = '/api/v1/internal/orders'
    profile = {'calculationId':'f'*48,'calculationAttempt':1,'city':'Алматы','purpose':'Для игр','budget':180000}
    headers = {'X-Test-Role':'admin'}
    p = payload()

    def track(event, request=profile, output=None):
        result = client.post(route+'/calculation', **signed({'event':event,'request':request,'output':output}))
        assert result.status_code == 200, result.text

    def item(status):
        items = client.get('/api/v1/admin/orders?status='+status, headers=headers).json()['items']
        assert len(items) == 1
        return items[0]

    track('start')
    oid = item('build_running')['id']
    with factory() as db:
        row = db.get(BuildOrder, oid)
        row.snapshot = {**row.snapshot, 'tracking': {**row.snapshot['tracking'],'activeUntil':1}}
        db.commit()
    assert item('build_unfinished')['failure_reason'] == 'calculation_interrupted'
    track('result', output={'status':503,'payload':{'error':'corelab_catalog_unavailable'}})
    assert item('build_error')['failure_reason'] == 'corelab_catalog_unavailable'
    second = {**profile,'calculationAttempt':2}
    track('start', second)
    track('result', second, {'status':422,'payload':{'error':'budget_too_low'}})
    assert item('build_no_fit')['id'] == oid
    third = {**profile,'calculationAttempt':3}
    track('start', third)
    track('result', third, {'status':200,'payload':{'build':p['snapshot']}})
    track('result', second, {'status':503,'payload':{'error':'build_timeout'}})
    track('step', {**third,'step':'contact','stepVersion':int(time.time()*1000)})
    revised = {**p['snapshot'],'total':160000,'parts':[{**p['snapshot']['parts'][0],'price':160000}]}
    track('revise', third, {'status':200,'payload':{'build':revised}})
    recorded = item('build_ready')
    assert (recorded['id'],recorded['last_step'],recorded['total']) == (oid,'contact',160000)
    assert client.get('/api/v1/admin/orders?assignment=free',headers=headers).json()['items'] == []
    with factory() as db:
        row = db.get(BuildOrder, oid)
        row.snapshot = {**row.snapshot, '_telegram_chat':'test-binding'}
        db.commit()
    p['idempotency_key'] = calculation_key(1, profile['calculationId'])
    p['quote_hash'] = 'c'*64
    saved = {key:value for key,value in p.items() if key not in ('name','contact','consent')}
    saved['consent_version'] = 'calculation-only-v1'
    assert client.post(route, **signed(saved)).json()['id'] == oid
    assert item('calculation_only')['last_step'] == 'saved'
    p['intent_hash'] = 'd'*64
    assert client.post(route, **signed(p)).json()['id'] == oid
    track('start', {**third,'calculationAttempt':4})
    assert item('new')['last_step'] == 'submitted'
    assert client.get('/api/v1/admin/orders',headers=headers).json()['items'][0]['id'] == oid
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(BuildOrder)) == 1
        assert db.get(BuildOrder, oid).snapshot['_telegram_chat'] == 'test-binding'

def test_urgent_flag_is_visible_in_saved_order(api):
    client, _ = api
    data = payload()
    data['snapshot']['urgent'] = True
    data['snapshot']['sameDayAssembly'] = True
    created = client.post('/api/v1/internal/orders', **signed(data))
    assert created.status_code == 200
    order_id = created.json()['id']
    headers = {'X-Test-Role': 'admin'}
    row = client.get('/api/v1/admin/orders', headers=headers).json()['items'][0]
    assert (row['total'], row['pickup_branch'], row['ready_date'], row['urgent']) == (167784, 'Филиал', '2026-11-20', True)
    assert 'customer' not in row
    detail = client.get(f'/api/v1/admin/orders/{order_id}', headers=headers).json()
    assert detail['urgent'] is True
    assert detail['snapshot']['sameDayAssembly'] is True


def test_concurrent_submission_and_contact_expiry(api,monkeypatch):
    client,factory=api;p=payload()
    with ThreadPoolExecutor(max_workers=3) as pool:results=list(pool.map(lambda _:client.post('/api/v1/internal/orders',**signed(p)),range(3)))
    assert all(r.status_code==200 for r in results),[r.text for r in results]
    assert len({r.json()['id'] for r in results})==1
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(BuildOrderContact))==1
        db.scalar(select(BuildOrderContact)).expires_at=int(time.time())-1;db.commit()
    from app import validity_worker
    monkeypatch.setattr(validity_worker,'SessionLocal',factory);validity_worker.sweep()
    oid=results[0].json()['id'];url=f'/api/v1/admin/orders/{oid}'
    headers={'X-Test-Role':'admin','X-CSRF-Token':'test'}
    assert client.patch(url,headers=headers,json={'status':'in_progress'}).status_code==200
    details=client.get(url,headers=headers).json()
    assert details['can_view_customer'] is True and details['customer'] is None
    with factory() as db:assert db.scalar(select(BuildOrderContact)).ciphertext==''


def test_pdf_access_and_required_quote_dates(api):
    from pypdf import PdfReader
    from io import BytesIO
    client,_=api;p=payload();oid=client.post('/api/v1/internal/orders',**signed(p)).json()['id']
    url=f'/api/v1/admin/orders/{oid}'
    manager={'X-Test-Role':'admin','X-CSRF-Token':'test'}
    def pdf_text(r):
        assert r.status_code==200,r.text
        assert r.headers['cache-control']=='no-store'
        return '\n'.join(page.extract_text() for page in PdfReader(BytesIO(r.content)).pages)
    assert client.get(url+'/pdf',headers={'X-Test-Role':'admin','X-Test-Org':'2'}).status_code==404
    for stage in ('new','in_progress','released'):
        if stage!='new':
            status='in_progress' if stage=='in_progress' else 'new'
            assert client.patch(url,headers=manager,json={'status':status}).status_code==200
        pdf=pdf_text(client.get(url+'/pdf',headers=manager))
        assert '16.11.2026 17:00' in pdf and '17.11.2026 17:00' in pdf and '20.11.2026' in pdf
        assert ('orders-test@example.invalid' in pdf)==(stage=='in_progress')
        assert ('Тестовый клиент' in pdf)==(stage=='in_progress')
        if stage=='in_progress':
            for role in ('admin','chief_admin','platform_admin'):
                other=pdf_text(client.get(url+'/pdf?audience=manager',headers={'X-Test-Role':role,'X-Test-User':'3'}))
                assert 'orders-test@example.invalid' not in other and 'Тестовый клиент' not in other
            customer_copy=pdf_text(client.post('/api/v1/internal/orders/pdf',**signed({'idempotency_key':'a'*64})))
            assert 'orders-test@example.invalid' not in customer_copy and 'Тестовый клиент' not in customer_copy
    assert client.post('/api/v1/internal/orders/pdf',**signed({'idempotency_key':'c'*64})).status_code==404


def test_pdf_preview_does_not_create_an_order(api):
    client,factory=api;p=payload()
    r=client.post('/api/v1/internal/orders/preview-pdf',**signed({'snapshot':p['snapshot'],'payment_method':p['payment_method']}))
    assert r.status_code==200,r.text
    from pypdf import PdfReader
    from io import BytesIO
    assert 'Расчёт без заявки' in '\n'.join(x.extract_text() for x in PdfReader(BytesIO(r.content)).pages)
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(BuildOrder))==0
        assert db.scalar(select(func.count()).select_from(BuildOrderContact))==0
    p['build_consent']=False
    assert client.post('/api/v1/internal/orders',**signed(p)).status_code==422


def test_preview_includes_every_offer_and_order_pdf_only_selected(api):
    from copy import deepcopy
    from io import BytesIO
    from pypdf import PdfReader
    client,factory=api
    order=payload()
    offers=[deepcopy(order['snapshot']) for _ in range(3)]
    for i,s in enumerate(offers,1):
        s['parts'][0]['name']=f'Test CPU {i}'
        s['parts'][0]['price']=s['total']=100000*i
        if i < 3:
            s['memoryTradeoff']=f'Вариант {i}: DDR4‑2400 с задержкой 12,5 нс.'
    preview=client.post('/api/v1/internal/orders/preview-pdf',**signed({'snapshots':offers,'payment_method':'В рассрочку'}))
    assert preview.status_code==200
    pages=PdfReader(BytesIO(preview.content)).pages
    assert len(pages)==3
    for i,page in enumerate(pages,1):
        text=page.extract_text()
        assert f'Вариант {i} из 3' in text and f'Test CPU {i}' in text
        assert ('Преимущества этой сборки' in text) == (i < 3)
        if i < 3:
            assert f'Вариант {i}: DDR4-2400 с задержкой 12,5 нс.' in text
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(BuildOrder))==0
    order['snapshot']=offers[1]
    assert client.post('/api/v1/internal/orders',**signed(order)).status_code==200
    response=client.post('/api/v1/internal/orders/pdf',**signed({'idempotency_key':order['idempotency_key']}))
    assert response.status_code==200
    text=' '.join(page.extract_text() for page in PdfReader(BytesIO(response.content)).pages)
    assert 'Test CPU 2' in text and 'Test CPU 1' not in text and 'Test CPU 3' not in text
    assert 'Вариант 2: DDR4-2400 с задержкой 12,5 нс.' in text


def test_two_managers_claim_release_and_handoff(api):
    client,_=api
    oid=client.post('/api/v1/internal/orders',**signed(payload())).json()['id']
    url=f'/api/v1/admin/orders/{oid}'
    def headers(uid):
        return {'X-Test-Role':'admin','X-Test-User':str(uid),'X-CSRF-Token':'test'}
    def change(uid,status):
        return client.patch(url,headers=headers(uid),json={'status':status})
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses=list(pool.map(lambda uid:change(uid,'in_progress'),(1,3)))
    assert sorted(r.status_code for r in responses)==[200,409]
    winner=next(r.json()['assigned_user_id'] for r in responses if r.status_code==200)
    other=3 if winner==1 else 1
    detail=client.get(url,headers=headers(other)).json()
    assert detail['assigned_username'] in ('user1','second_manager')
    assert detail['customer'] is None and detail['can_view_customer'] is False
    assert client.get(url,headers={**headers(other),'X-Test-Role':'chief_admin'}).json()['customer'] is None
    assert client.get('/api/v1/admin/orders?assignment=mine',headers=headers(other)).json()['items']==[]
    assert change(winner,'in_progress').status_code==200
    for status in ('completed','cancelled','new'):
        assert change(other,status).status_code==409
    assert change(winner,'new').json()['assigned_user_id'] is None
    assert client.get(url,headers=headers(winner)).json()['customer'] is None
    assert client.get('/api/v1/admin/orders?assignment=free',headers=headers(other)).json()['items'][0]['id']==oid
    assert change(other,'in_progress').json()['assigned_to_me']
    assert change(other,'completed').json()['status']=='completed'
    assert client.get(url,headers=headers(other)).json()['customer']['contact']=='orders-test@example.invalid'
    assert client.get(url,headers=headers(winner)).json()['customer'] is None


def test_cancelling_an_unclaimed_order_does_not_assign_it_or_open_contacts(api):
    client,_=api
    oid=client.post('/api/v1/internal/orders',**signed(payload())).json()['id']
    url=f'/api/v1/admin/orders/{oid}'
    headers={'X-Test-Role':'admin','X-CSRF-Token':'test'}
    response=client.patch(url,headers=headers,json={'status':'cancelled','cancellation_reason':'Цена или бюджет'})
    assert response.status_code==200 and response.json()['assigned_user_id'] is None
    assert client.get(url,headers=headers).json()['snapshot']['cancellationReason']=='Цена или бюджет'
    assert client.get(url,headers=headers).json()['customer'] is None


def test_confirmed_quote_accepts_bonus_prices_with_two_decimals():
    from app.order_views import OrderInput
    from app.order_pdf import money
    snapshot = {"parts": [{"price": 1299.95, "quantity": 1}, {"price": 500.02, "quantity": 1}],
                "total": 1799.97, "pickupBranch": {"code": "PAV"}}
    assert OrderInput.verified_snapshot(snapshot) == snapshot
    assert money(snapshot["total"]) == "1 799,97 ₸"


def test_staff_pdf_requires_a_fresh_confirmation_after_each_failure(api, monkeypatch):
    from datetime import datetime, timedelta, timezone
    from app import order_views, order_telegram
    from app.calculation_tracking import AUTOMATIC_CALCULATION
    from app.data_encryption import encrypt

    client, factory = api
    for module in (order_views, order_telegram):
        monkeypatch.setattr(module, 'organization_bot', lambda *_: {'token': 'test'})
    sent = []

    def send(token, chat_id, order_id, caption, pdf):
        sent.append((chat_id, order_id))
        if len(sent) <= 2:
            raise HTTPException(503)

    monkeypatch.setattr(order_telegram, 'telegram_order_document', send)
    with factory() as db:
        for i in (118, 121):
            snapshot = payload()['snapshot']
            snapshot['expiresAt'] = (datetime.now(timezone.utc) + timedelta(hours=12)).isoformat()
            if i == 118:
                snapshot['_telegram_chat'] = encrypt(json.dumps({'alias':'test','id':218}).encode(), 'quote-chat:1:118')
                snapshot['parts'] = []
            db.add(BuildOrder(id=i, organization_id=1, idempotency_key=str(i).zfill(64), payload_hash='b'*64,
                              consent_version=AUTOMATIC_CALCULATION if i == 118 else order_views.SAVED_CALCULATION,
                              status='build_no_fit' if i == 118 else 'new', payment_method='Оплата на сайте OVER',
                              snapshot=snapshot))
        db.commit()
    url = '/api/v1/admin/orders/118'
    headers = {'X-Test-Role':'chief_admin','X-CSRF-Token':'test'}

    def submit(**extra):
        return client.post(url + '/telegram', headers=headers, json={'calculation_id':121, **extra})

    assert submit().json() == {'state':'queued'}
    order_telegram.deliver_pending_order(factory)
    detail = client.get(url, headers=headers).json()
    assert detail['telegram_retry_attempt'] == 1
    assert detail['telegram_calculation_id'] == 121
    with factory() as db:
        # Simulate a failed delivery left behind by a previous worker version.
        delivery = db.scalar(select(BuildOrderTelegramDelivery).where(BuildOrderTelegramDelivery.kind == 'staff_pdf'))
        delivery.payload = {'state':'error'}
        db.commit()
    assert client.get(url, headers=headers).json()['telegram_calculation_id'] == 121
    assert submit().json() == {'state':'error'}
    assert submit(retry_attempt=1, calculation_id=118).status_code == 409
    assert submit(retry_attempt=1).json() == {'state':'queued'}
    assert submit(retry_attempt=1).json() == {'state':'queued'}
    order_telegram.deliver_pending_order(factory)
    assert submit(retry_attempt=1).status_code == 409
    assert submit(retry_attempt=2).json() == {'state':'queued'}
    order_telegram.deliver_pending_order(factory)
    assert submit(retry_attempt=2).json() == {'state':'sent'}
    order_telegram.deliver_pending_order(factory)
    assert sent == [(218, 121)] * 3
