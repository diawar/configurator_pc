from types import SimpleNamespace
from unittest.mock import Mock
from PIL import Image
import pytest
from sqlalchemy import select
from app import post_reviews as reviews, telegram_posts as posts, telegram_publishing as publishing
from app.models import ScheduledPost, User
from test_orders import api, engine
from test_sales_posts import client_for, add


@pytest.mark.parametrize("outcome", ["approved", "price", "club_price", "replace", "reject", "timeout", "disable"])
def test_private_review(api, monkeypatch, outcome):
    _, factory = api
    with factory() as db:
        db.get(User, 1).role = "chief_admin"
        db.get(reviews.Organization, 1).product_links = {"items": {"3": "https://over-shop.kz/catalog/komplektuyushchie_pk/korpusa/123/"}}
        oid = add(db, "new")
        db.commit()
    calc = dict(id=oid, city="Павлодар", purpose="gaming", available=True, loan_price="420000", club_price="360000",
                new_year={"name":"Новогодняя акция","percent":7,"until":int(reviews.time.time())+8*86400},
                parts=[dict(name=name, quantity=1, sku=str(i)) for i, name in enumerate([
                    "Процессор AMD Ryzen 5 5500", "Видеокарта RTX 5060 8GB", "SSD NVMe 1TB", "Корпус Test"])])
    monkeypatch.setattr("app.post_case.fetch", lambda *_: b'<meta property="og:image" content="/upload/iblock/abc/case.webp">')
    monkeypatch.setattr("app.post_case.cutout", lambda _: Image.new("RGBA", (300, 400), "black"))
    monkeypatch.setattr(reviews, "power_checked", lambda db, options: options)
    monkeypatch.setattr(posts, "current_calculation", lambda *_: calc)
    monkeypatch.setattr(posts, "publishing_token", lambda _: "test")
    monkeypatch.setattr(reviews, "publishing_token", lambda _: "test")
    queue = []
    def telegram(token, method, *args):
        if method == "getUpdates":
            updates = list(queue)
            queue.clear()
            return updates
        return {"message_id": 77}
    monkeypatch.setattr(reviews, "telegram_call", telegram)
    cover = Mock(return_value=b"\xff\xd8cover")
    monkeypatch.setattr(reviews, "render_cover", cover)
    preview, channel = Mock(return_value=42), Mock(return_value=200)
    monkeypatch.setattr(reviews, "send_photo", preview)
    monkeypatch.setattr(publishing, "send_photo", channel)
    client = client_for(factory)
    url = "/api/v1/admin/telegram-posts/automation"
    assert client.post(url + "/link").status_code == 403
    client.headers["X-CSRF-Token"] = "test"
    code = client.post(url + "/link").json()["url"].split("=")[1]
    def msg(uid):
        return {"chat": {"id": uid, "type": "private"}, "from": {"id": uid}, "message_id": 77}
    queue.append({"update_id": 1, "message": {**msg(88), "text": "/start " + code}})
    reviews.review_tick(factory)
    assert client.get(url).json()["linked"]
    plan = dict(enabled=True, layout="arena", types=["any"]*7, budgets=[500000]*7)
    assert client.put(url, json=plan).status_code == 200
    assert client.post(url + "/prepare").status_code == 200
    reviews.review_tick(factory)
    preview.assert_called_once()
    assert cover.call_args.kwargs["layout"] == "arena"
    assert cover.call_args.args[0]["club_price"] == "360000"
    assert preview.call_args.kwargs["chat"] == 88 and preview.call_args.kwargs["slide"]
    assert "Клубная цена при полной оплате — 360 000 ₸" in preview.call_args.args[1]
    assert "новогодняя скидка −7%" in preview.call_args.args[1]
    with factory() as db:
        row = db.scalar(select(ScheduledPost))
        assert row.state == "review"
        code, due = row.draft["review"], row.due_at
    if outcome == "replace":
        assert client.post(url + "/prepare", json={"order_id": oid}).status_code == 200
        reviews.review_tick(factory)
        with factory() as db:
            previous, replacement = db.scalars(select(ScheduledPost).order_by(ScheduledPost.id)).all()
            assert previous.state == "blocked"
            assert replacement.state == "review"
            assert replacement.due_at == due and replacement.order_id == oid
            assert replacement.draft["review"] != code
        assert preview.call_count == 2
        channel.assert_not_called()
        return

    def click(uid, action="yes"):
        queue.append({"update_id": 2, "callback_query": {"id": "1", "from": {"id": uid},
                      "message": msg(uid), "data": action + ":" + code}})
        reviews.review_tick(factory)
    click(89)
    with factory() as db:
        assert db.scalar(select(ScheduledPost)).state == "review"
    if outcome != "timeout":
        click(88, "no" if outcome == "reject" else "yes")
    if outcome == "price":
        calc["loan_price"] = "440000"
    if outcome == "club_price":
        calc["club_price"] = "365000"
    if outcome == "disable":
        client.put(url, json={**plan, "enabled": False})
    monkeypatch.setattr(posts, "time", SimpleNamespace(time=lambda: due+1))
    posts.send_scheduled(factory)
    posts.send_scheduled(factory)
    if outcome == "approved":
        channel.assert_called_once()
        assert channel.call_args.kwargs["slide"] == preview.call_args.kwargs["slide"]
        assert channel.call_args.args[1:] == preview.call_args.args[1:]
    else:
        channel.assert_not_called()


def test_only_personal_chat(api, monkeypatch):
    from app import manager_telegram, order_telegram
    from app.models import ManagerTelegramLink
    from io import BytesIO
    from PIL import Image
    from base64 import b64encode
    _, factory = api
    with factory() as db:
        db.get(User, 1).role = "chief_admin"
        db.add(ManagerTelegramLink(user_id=1, chat_id=71234, bot_username="staff", code_hash="test", expires_at=0))
        db.commit()
    monkeypatch.setattr(manager_telegram, "_available_bot", lambda *_: "staff")
    monkeypatch.setattr(order_telegram, "organization_bot", lambda *_: {"token": "fake"})
    monkeypatch.setattr(posts, "current_calculation", lambda *_: {})
    send = Mock(return_value=72)
    monkeypatch.setattr(publishing, "send_photo", send)
    client = client_for(factory)
    photo = BytesIO()
    Image.new("RGB", (1080,1080)).save(photo, "JPEG")
    body = dict(order_id=1, city="Алматы", loan_price="42000", caption="ПК", photo=b64encode(photo.getvalue()).decode())
    url = "/api/v1/admin/telegram-posts/test"
    assert client.post(url, json=body).status_code == 403
    client.headers["X-CSRF-Token"] = "test"
    assert client.post(url, json={**body,"chat_id":"@over_shop_kz"}).status_code == 422
    assert client.post(url, json=body).json() == {"message_id":72}
    send.assert_called_once()
    assert send.call_args.kwargs == dict(chat=71234, slide=None, personal_test=True)


def test_album(monkeypatch):
    button = Mock()
    monkeypatch.setattr(publishing, "telegram_call", button)
    response = Mock(return_value=[{"message_id": 22}, {"message_id": 23}])
    monkeypatch.setattr(publishing, "telegram_response", response)
    assert publishing.send_photo("fake", "caption", b"image1", slide=b"image2") == 22
    request = response.call_args.args[0]
    assert request.full_url.endswith("/sendMediaGroup")
    assert b"image1" in request.data and b"image2" in request.data and b"reply_markup" not in request.data
    assert button.call_args.args[1] == "sendMessage"
    payload = button.call_args.args[2]
    assert payload["disable_notification"] and payload["chat_id"] == "@over_shop_kz"
    assert payload["reply_markup"]["inline_keyboard"] == [
        [{"text": "Подобрать ПК", "url": "https://t.me/over_pc_configurator_bot?startapp"}]]
    publishing.send_photo("fake", "caption", b"image1", slide=b"image2", chat=88)
    button.assert_called_once()
    button.side_effect = publishing.HTTPException(403)
    assert publishing.send_photo("fake", "caption", b"image1", slide=b"image2") == 22
