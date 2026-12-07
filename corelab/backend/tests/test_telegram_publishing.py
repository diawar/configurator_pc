from base64 import b64encode
from io import BytesIO
from unittest.mock import Mock

from fastapi import HTTPException
from PIL import Image
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app import telegram_publishing as publishing
from app.models import TelegramChannelPublication


@pytest.fixture
def db():
    engine = create_engine("sqlite+pysqlite://")
    TelegramChannelPublication.__table__.create(engine)
    with Session(engine) as session:
        yield session
    engine.dispose()


def test_checks_bot_identity_and_channel_rights_without_sending(monkeypatch):
    telegram = Mock(side_effect=[
        {"id": 17, "is_bot": True, "username": "over_pc_posts_bot"},
        {"status": "administrator", "can_post_messages": True},
        {"status": "administrator", "can_post_messages": False},
        {"id": 19, "is_bot": True, "username": "other_bot"},
    ])
    monkeypatch.setattr(publishing, "telegram_call", telegram)
    token = "123456:" + "a" * 30
    assert publishing.publisher_identity(token) == 17
    assert publishing.can_publish(token, 17)
    assert not publishing.can_publish(token, 17)
    with pytest.raises(HTTPException) as denied:
        publishing.publisher_identity(token)
    assert denied.value.status_code == 422
    assert {call.args[1] for call in telegram.call_args_list} == {"getMe", "getChatMember"}
    assert telegram.call_args_list[1].args[2] == {"chat_id": "@over_shop_kz", "user_id": 17}


def test_photo_uses_over_channel_and_configurator_button(monkeypatch):
    sent = Mock(return_value={"message_id": 92})
    monkeypatch.setattr(publishing, "telegram_response", sent)
    photo = BytesIO()
    Image.new("RGB", (1080, 1080)).save(photo, "JPEG")
    data = publishing.PostInput(order_id=8, city="Алматы", club_price="42.00", caption="Готовый ПК",
                                photo=b64encode(photo.getvalue()).decode())
    assert publishing.send_photo("test", data.caption, publishing.photo_bytes(data)) == 92
    request = sent.call_args.args[0]
    assert request.full_url.endswith("/sendPhoto")
    assert b"@over_shop_kz" in request.data
    assert publishing.MINI_APP_URL.encode() in request.data
    assert b'name="photo"' in request.data


def test_existing_receipt_prevents_sending_again(db, monkeypatch):
    send = Mock(return_value=92)
    monkeypatch.setattr(publishing, "send_photo", send)
    args = (db, 1, "a" * 64, "token", "Пост", b"photo")
    assert publishing.deliver_post(*args) == {"message_id": 92, "url": "https://t.me/over_shop_kz/92"}
    assert publishing.deliver_post(*args)["message_id"] == 92
    send.assert_called_once()


def test_uncertain_delivery_cannot_be_retried_and_confirmed_rejection_can(db, monkeypatch):
    send = Mock(side_effect=[HTTPException(503), HTTPException(403), 93])
    monkeypatch.setattr(publishing, "send_photo", send)
    args = (db, 1, "a" * 64, "token", "Пост", b"photo")
    with pytest.raises(HTTPException) as unavailable:
        publishing.deliver_post(*args)
    assert unavailable.value.status_code == 503
    with pytest.raises(HTTPException) as pending:
        publishing.deliver_post(*args)
    assert pending.value.status_code == 409
    send.assert_called_once()
    different = (db, 1, "b" * 64, "token", "Другой пост", b"photo")
    with pytest.raises(HTTPException) as rejected:
        publishing.deliver_post(*different)
    assert rejected.value.status_code == 403
    assert publishing.deliver_post(*different)["message_id"] == 93
