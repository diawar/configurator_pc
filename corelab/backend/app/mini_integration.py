"""Store Telegram credentials and perform the limited Telegram calls used by the Mini App."""

import ipaddress
import json
import re
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit, urlunsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import select

from .config import get_settings
from .data_encryption import decrypt, encrypt
from .models import MiniAppIntegration

TOKEN = re.compile(r"[0-9]{5,20}:[A-Za-z0-9_-]{20,100}")
BOT_NAME = re.compile(r"[A-Za-z0-9_]{5,32}")


def environment_bots():
    try:
        data = json.loads(get_settings().telegram_bots_json.get_secret_value())
    except ValueError:
        return {}
    if not isinstance(data, dict):
        return {}
    return {alias: bot for alias, bot in data.items()
            if isinstance(bot, dict) and isinstance(bot.get("token"), str) and bot["token"]}


def token_purpose(organization_id):
    return f"pc-configurator-telegram-bot-v1:{organization_id}"


def managed_bot(row):
    return {"token": decrypt(row.bot_token_ciphertext, token_purpose(row.organization_id)).decode(),
            "organization_id": row.organization_id}


def bot_entry(db, alias):
    row = db.scalar(select(MiniAppIntegration).where(MiniAppIntegration.bot_username == alias.lower()))
    if row and row.bot_token_ciphertext:
        return managed_bot(row)
    entry = environment_bots().get(alias)
    if entry and entry.get("organization_id"):
        settings = db.get(MiniAppIntegration, entry["organization_id"])
        if settings and settings.bot_token_ciphertext:
            return None
    return entry


def public_url(row):
    return (row.public_url if row else None) or get_settings().mini_app_public_url or None


def integration_metadata(row, organization_id):
    legacy = {alias: bot for alias, bot in environment_bots().items()
              if bot.get("organization_id") in (None, organization_id)}
    if row and row.bot_token_ciphertext:
        aliases = [alias for alias, bot in legacy.items() if bot.get("organization_id") is None]
        aliases.append(row.bot_username)
        preferred = row.bot_username
        source = "settings"
    else:
        aliases = list(legacy)
        preferred = next((alias for alias, bot in legacy.items() if bot.get("organization_id") == organization_id), None)
        source = "environment" if preferred else None
    return {"aliases": aliases, "bot_username": preferred, "token_configured": preferred is not None,
            "token_source": source, "public_url": public_url(row)}


def validate_public_url(value):
    if not isinstance(value, str) or len(value) > 1024 or any(character.isspace() for character in value):
        raise ValueError()
    url = urlsplit(value)
    host = url.hostname
    if (url.scheme != "https" or not host or url.username is not None or url.password is not None
            or url.query or url.fragment or url.path not in ("", "/", "/mini-app", "/mini-app/")):
        raise ValueError()
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        if "." not in host or host.endswith((".local", ".lan", ".internal", ".corp")):
            raise
    else:
        if not address.is_global:
            raise ValueError()
    port = url.port
    if port == 0:
        raise ValueError()
    authority = f"[{host}]" if ":" in host else host.encode("idna").decode()
    if port not in (None, 443):
        authority += f":{port}"
    return urlunsplit(("https", authority, "/mini-app/", "", ""))


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def telegram_call(token, method, payload=None, *, timeout=6):
    body = json.dumps(payload or {}, separators=(",", ":")).encode()
    request = Request(f"https://api.telegram.org/bot{token}/{method}", data=body,
                      headers={"Content-Type": "application/json"})
    return telegram_response(request, timeout)


def telegram_order_document(token, chat_id, order_id, caption, pdf):
    boundary = uuid4().hex
    fields = {"chat_id": str(chat_id), "caption": caption}
    body = b"".join(
        f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
        for name, value in fields.items()
    )
    body += (
        f'--{boundary}\r\nContent-Disposition: form-data; name="document"; filename="pc-configuration-{order_id}.pdf"\r\n'
        'Content-Type: application/pdf\r\n\r\n'
    ).encode() + pdf + f"\r\n--{boundary}--\r\n".encode()
    request = Request(f"https://api.telegram.org/bot{token}/sendDocument", data=body,
                      headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    return telegram_response(request, timeout=10)


def telegram_response(request, timeout):
    try:
        with build_opener(NoRedirect()).open(request, timeout=timeout) as response:
            result = json.load(response)
    except HTTPError as error:
        status = error.code if error.code in (400, 401, 403, 404, 409, 429) else 502
        raise HTTPException(status, "Ошибка запроса к Telegram.") from None
    except (URLError, TimeoutError, ValueError):
        raise HTTPException(503, "Telegram временно недоступен.") from None
    if not isinstance(result, dict) or result.get("ok") is not True:
        raise HTTPException(502, "Telegram отклонил запрос.")
    return result.get("result")


def verify_token(token):
    try:
        bot = telegram_call(token, "getMe")
    except HTTPException as error:
        if error.status_code in (401, 404):
            raise HTTPException(422, "Telegram отклонил токен. Проверьте его в BotFather.") from None
        raise
    alias = bot.get("username", "") if isinstance(bot, dict) else ""
    if not isinstance(alias, str) or not BOT_NAME.fullmatch(alias) or bot.get("is_bot") is not True:
        raise HTTPException(422, "Telegram не подтвердил токен бота.")
    return alias.lower()


def configured_token(token, organization_id):
    if not isinstance(token, str) or not TOKEN.fullmatch(token):
        raise HTTPException(422, "Вставьте токен бота целиком.")
    alias = verify_token(token)
    existing = environment_bots().get(alias)
    if existing and existing.get("organization_id") != organization_id:
        raise HTTPException(409, "Этот бот уже используется в другой конфигурации.")
    return alias, encrypt(token.encode(), token_purpose(organization_id))


def telegram_operation(db, organization_id, operation, alias, data):
    if not isinstance(alias, str) or not isinstance(data, dict):
        raise HTTPException(422, "Неверный запрос Telegram.")
    bot = bot_entry(db, alias)
    if not bot or bot.get("organization_id") not in (None, organization_id):
        raise HTTPException(404, "Бот организации недоступен.")
    token = bot["token"]
    db.rollback()
    if operation == "manager_link":
        from .manager_telegram import claim_manager_link
        return claim_manager_link(db, organization_id, alias, data)
    if operation == "verify":
        from .mini_auth import validate_init_data
        if not isinstance(data.get("init_data"), str):
            raise HTTPException(422, "Нет данных Telegram.")
        verified = validate_init_data(data["init_data"], token, max_age=3600)
        return {"id": json.loads(verified["user"])["id"]}
    if operation == "menu":
        menu = telegram_call(token, "getChatMenuButton", data)
        return {"menu": menu if isinstance(menu, dict) else None}
    if operation == "poll":
        payload = {"timeout": 25, "allowed_updates": ["message"]}
        if type(data.get("offset")) is int:
            payload["offset"] = data["offset"]
        return {"updates": telegram_call(token, "getUpdates", payload, timeout=34)}
    if operation == "notify":
        telegram_call(token, "sendMessage", data)
        return {"sent": True}
    if operation == "prepare":
        result = telegram_call(token, "savePreparedInlineMessage", data)
        return {"message_id": result.get("id") if isinstance(result, dict) else None}
    raise HTTPException(422, "Неизвестное действие Telegram.")
