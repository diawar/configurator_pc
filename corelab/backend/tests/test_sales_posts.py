import time
from base64 import b64encode
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import Mock
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
from PIL import Image
from app.db import get_db
from app.models import BuildOrder, BitrixOrderExport, ScheduledPost
from app import telegram_posts as posts, telegram_publishing, sales_analytics
from app.order_views import MANAGER_ORDER, AUTOMATIC_CALCULATION
from test_orders import api, engine, payload


def client_for(factory):
    def session():
        with factory() as db:
            yield db
    def csrf(request: Request):
        if request.headers.get("X-CSRF-Token") != "test":
            raise HTTPException(403)
    def admin():
        return SimpleNamespace(organization_id=1, id=1)
    app = FastAPI()
    app.include_router(posts.telegram_posts_router(admin, csrf))
    app.include_router(sales_analytics.analytics_router(admin))
    app.dependency_overrides[get_db] = session
    return TestClient(app)


def add(db, status, consent=MANAGER_ORDER, org=1):
    row = BuildOrder(organization_id=org, idempotency_key=str(time.time_ns()), payload_hash='b'*64,
                     payment_method='В рассрочку', consent_version=consent, snapshot=payload()['snapshot'], status=status)
    db.add(row)
    db.flush()
    return row.id


def test_sales(api):
    _, factory = api
    with factory() as db:
        add(db, 'completed', org=2)
        paid = add(db, 'completed')
        db.add(BitrixOrderExport(order_id=paid, payload={}, remote_status={'paid':True}))
        add(db, 'build_error', AUTOMATIC_CALCULATION)
        add(db, 'build_ready', AUTOMATIC_CALCULATION)
        local = add(db, 'cancelled')
        record = db.get(BuildOrder,local)
        record.snapshot = {**record.snapshot, 'cancellationReason':'Срок или доставка'}
        oid = add(db, 'cancelled')
        db.add(BitrixOrderExport(order_id=oid, payload={}, remote_status={'reasonCanceled':'Высокая цена +77000000000'}))
        db.commit()
    client = client_for(factory)
    url = '/api/v1/admin/sales-analytics'
    report = client.get(url).json()
    assert report['counts']['calculations'] == 5 and report['counts']['ready'] == 4
    assert report['counts']['submitted'] == 3 and report['counts']['completed'] == 1
    assert report['counts']['paid'] == 1
    assert report['reasons'] == {'Цена или бюджет':1, 'Срок или доставка':1}
    assert '77000000000' not in str(report)
    assert client.get(url+'?city=Астана').json()['counts']['calculations'] == 0


def test_scheduled(api, monkeypatch):
    _, factory = api
    with factory() as db:
        oid = add(db, 'new')
        db.commit()
    client = client_for(factory)
    photo = BytesIO()
    Image.new('RGB', (1080,1080)).save(photo,'JPEG')
    post = dict(order_id=oid,city='Алматы',club_price='42000',caption='ПК',photo=b64encode(photo.getvalue()).decode())
    latest = dict(available=True,club_price='42000',parts=[{'sku':'1','quantity':1}])
    monkeypatch.setattr(posts,'current_calculation',lambda *_:latest)
    monkeypatch.setattr(posts,'publishing_token',lambda _: 'example')
    send = Mock(return_value=102)
    monkeypatch.setattr(telegram_publishing,'send_photo',send)
    url='/api/v1/admin/telegram-posts/schedule'
    path=url+'?due_at='+str(int(time.time())+600)
    assert client.post(path,json=post).status_code==403
    client.headers['X-CSRF-Token']='test'
    def schedule():
        response=client.post(path,json=post)
        assert response.status_code==200,response.text
        return response.json()['id']
    def run(ident):
        with factory() as db:
            db.get(ScheduledPost,ident).due_at=int(time.time())-1
            db.commit()
        posts.send_scheduled(factory)
        return client.get(url).json()['items'][0]['state']
    ident=schedule()
    assert client.post(path,json=post).status_code==409
    posts.send_scheduled(factory)
    send.assert_not_called()
    assert client.delete(url+'/'+str(ident)).status_code==200
    ident=schedule()
    latest['club_price']='43000'
    assert run(ident)=='blocked'
    latest['club_price']='42000'
    ident=schedule()
    latest['parts'][0]['quantity']=2
    assert run(ident)=='blocked'
    ident=schedule()
    latest['available']=False
    assert run(ident)=='blocked'
    latest['available']=True
    send.assert_not_called()
    assert run(schedule())=='published'
    posts.send_scheduled(factory)
    send.assert_called_once()
    assert client.post(path,json=post).status_code==409
