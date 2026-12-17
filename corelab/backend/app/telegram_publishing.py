"""Dedicated publisher for the OVER customer channel."""
from base64 import b64decode
from binascii import Error as Base64Error
import hashlib
from io import BytesIO
import json
from urllib.request import Request as TelegramRequest
from uuid import uuid4

from cryptography.fernet import InvalidToken
from fastapi import HTTPException, Request
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationError
from sqlalchemy import delete
from sqlalchemy.dialects.postgresql import insert

from .data_encryption import decrypt
from .mini_integration import TOKEN, telegram_call, telegram_response
from .models import TelegramChannelPublication


CHANNEL = "@over_shop_kz"
PUBLISHER = "over_pc_posts_bot"
MINI_APP_URL = "https://t.me/over_pc_configurator_bot?startapp"
APP_BUTTON = {"text": "Подобрать ПК", "url": MINI_APP_URL}
TOKEN_PURPOSE = "telegram-channel-publishing-v1:over_shop_kz"
MAX_PHOTO = 690_000
MAX_ENCODED_PHOTO = (MAX_PHOTO + 2) // 3 * 4
CONFIRMED_REJECTIONS = {400, 401, 403, 404, 429}


class TokenInput(BaseModel):
    token: SecretStr


class PostInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    order_id: int = Field(ge=1, le=2147483647, strict=True)
    city: str = Field(min_length=1, max_length=120)
    loan_price: str = Field(pattern=r"^[0-9]{1,16}(?:\.[0-9]{1,2})?$")
    slide_hash: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    winter_until: int | None = Field(default=None, strict=True, gt=0)
    caption: str = Field(min_length=1, max_length=1024)
    photo: str = Field(min_length=4, max_length=MAX_ENCODED_PHOTO)


async def read_post(request: Request):
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_ENCODED_PHOTO + 16_384:
            raise HTTPException(413, "Обложка получилась слишком большой.")
        data.extend(chunk)
    try:
        return PostInput.model_validate_json(data)
    except ValidationError:
        raise HTTPException(422, "Проверьте подпись, цену и обложку публикации.") from None


def photo_bytes(post):
    try:
        raw = b64decode(post.photo, validate=True)
        if len(raw) > MAX_PHOTO:
            raise ValueError()
        with Image.open(BytesIO(raw), formats=["JPEG"]) as image:
            if image.size != (1080, 1080):
                raise ValueError()
            image.load()
    except (Base64Error, ValueError, OSError, Image.DecompressionBombError):
        raise HTTPException(422, "Нужна обложка JPEG размером 1080 × 1080.") from None
    return raw


def publishing_token(org):
    try:
        return decrypt(org.telegram_posts_token, TOKEN_PURPOSE).decode() if org.telegram_posts_token else None
    except (InvalidToken, ValueError):
        raise HTTPException(409, "Сохраните токен бота заново.") from None


def publisher_identity(token):
    if not TOKEN.fullmatch(token):
        raise HTTPException(422, "Вставьте полный токен из BotFather.")
    try:
        bot = telegram_call(token, "getMe")
    except HTTPException as error:
        if error.status_code in (401, 404):
            raise HTTPException(422, "Telegram отклонил токен. Проверьте его в BotFather.") from None
        raise
    if (not isinstance(bot, dict) or type(bot.get("id")) is not int or bot.get("is_bot") is not True
            or str(bot.get("username", "")).lower() != PUBLISHER):
        raise HTTPException(422, f"Нужен токен бота @{PUBLISHER}.")
    return bot["id"]


def can_publish(token, bot_id):
    try:
        member = telegram_call(token, "getChatMember", {"chat_id": CHANNEL, "user_id": bot_id})
    except HTTPException as error:
        if error.status_code in (400, 403, 404):
            return False
        raise
    return (isinstance(member, dict) and member.get("status") == "administrator"
            and member.get("can_post_messages") is True)


def send_photo(token, caption, photo, *, chat=CHANNEL, slide=None, personal_test=False):
    if personal_test and (type(chat) is not int or chat <= 0):
        raise HTTPException(403, "Тест доступен только в личном чате.")
    boundary = uuid4().hex
    keyboard = {"inline_keyboard": [[APP_BUTTON]]}
    fields = {"chat_id": str(chat)}
    files = {"photo": photo}
    if slide:
        fields["media"] = json.dumps([
            {"type": "photo", "media": "attach://cover", "caption": caption},
            {"type": "photo", "media": "attach://advantages"},
        ], ensure_ascii=False)
        files = {"cover": photo, "advantages": slide}
    else:
        fields["caption"] = caption
        if chat == CHANNEL or personal_test:
            fields["reply_markup"] = json.dumps(keyboard, ensure_ascii=False)
    body = b"".join(
        f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n'.encode()
        for key, value in fields.items()
    )
    for key, image in files.items():
        body += (f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"; filename="{key}.jpg"\r\n'
                 "Content-Type: image/jpeg\r\n\r\n").encode() + image + b"\r\n"
    body += f"--{boundary}--\r\n".encode()
    method = "sendMediaGroup" if slide else "sendPhoto"
    request = TelegramRequest(f"https://api.telegram.org/bot{token}/{method}", data=body,
                              headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    result = telegram_response(request, timeout=18)
    if slide:
        result = result[0] if isinstance(result, list) and len(result) == 2 else None
    message_id = result.get("message_id") if isinstance(result, dict) else None
    if type(message_id) is not int or message_id <= 0:
        raise HTTPException(502, "Telegram не вернул номер публикации.")
    if slide and (chat == CHANNEL or personal_test):
        # sendMediaGroup has no reply_markup. Never retry an accepted album for a failed button.
        try:
            telegram_call(token, "sendMessage", {
                "chat_id": chat, "text": "Соберите ПК под свои задачи и бюджет.",
                "disable_notification": True, "reply_markup": keyboard,
            })
        except HTTPException:
            if personal_test:
                raise HTTPException(502, "Альбом доставлен, но кнопка не отправлена.") from None
            import logging
            logging.getLogger(__name__).warning("Telegram album %s published without Mini App button", message_id)
    return message_id


def post_hash(post, photo):
    identity = json.dumps([post.order_id, post.city, post.caption], ensure_ascii=False).encode()
    if post.slide_hash:
        identity += post.slide_hash.encode()
    return hashlib.sha256(identity + b"\0" + photo).hexdigest()


def receipt_result(receipt):
    if not receipt or not receipt.message_id:
        raise HTTPException(409, "Telegram ещё не подтвердил отправку. Проверьте канал перед новой публикацией.")
    return {"message_id": receipt.message_id, "url": f"https://t.me/{CHANNEL[1:]}/{receipt.message_id}"}


def deliver_post(db, organization_id, content_hash, token, caption, photo, slide=None):
    key = (organization_id, content_hash)
    statement = insert(TelegramChannelPublication).values(organization_id=organization_id, content_hash=content_hash)
    claimed = db.scalar(statement.on_conflict_do_nothing().returning(TelegramChannelPublication.content_hash))
    # Record the attempt before calling Telegram. An uncertain result must never be sent again automatically.
    db.commit()
    if not claimed:
        return receipt_result(db.get(TelegramChannelPublication, key))
    try:
        message_id = send_photo(token, caption, photo, slide=slide) if slide else send_photo(token, caption, photo)
    except HTTPException as error:
        if error.status_code in CONFIRMED_REJECTIONS:
            db.execute(delete(TelegramChannelPublication).where(
                TelegramChannelPublication.organization_id == organization_id,
                TelegramChannelPublication.content_hash == content_hash,
            ))
            db.commit()
            raise HTTPException(error.status_code, "Telegram отклонил публикацию. Проверьте права бота и повторите.") from None
        raise HTTPException(503, "Отправка не подтверждена. Проверьте канал перед новой публикацией.") from None
    receipt = db.get(TelegramChannelPublication, key)
    receipt.message_id = message_id
    db.commit()
    return {"message_id": message_id, "url": f"https://t.me/{CHANNEL[1:]}/{message_id}"}
