"""Encryption for settings and contact records, independent of session signing."""
import base64
import hashlib
import logging

from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException
from sqlalchemy import select

from .app_brand import APP_NAME
from .config import Settings, get_settings

PREFIX = "v2:"
logger = logging.getLogger(__name__)


def _cipher(secret: str, purpose: str) -> Fernet:
    if not secret or secret == Settings.model_fields["session_secret"].default:
        raise HTTPException(503, f"Настройте ключ шифрования {APP_NAME}")
    key = hashlib.sha256(f"{purpose}:{secret}".encode()).digest()
    return Fernet(base64.urlsafe_b64encode(key))


def encrypt(value: bytes, purpose: str) -> str:
    settings = get_settings()
    secret = settings.corelab_data_secret or settings.session_secret
    prefix = PREFIX if settings.corelab_data_secret else ""
    return prefix + _cipher(secret, purpose).encrypt(value).decode()


def decrypt(value: str, purpose: str) -> bytes:
    settings = get_settings()
    if value.startswith(PREFIX):
        return _cipher(settings.corelab_data_secret, purpose).decrypt(value[len(PREFIX):].encode())
    return _cipher(settings.session_secret, purpose).decrypt(value.encode())


def rotate_legacy_data(db):
    if not get_settings().corelab_data_secret:
        return
    from .models import AIProviderSetting, BuildOrderContact, Organization, P1SyncSetting

    fields = ((AIProviderSetting, AIProviderSetting.encrypted_api_key, "corelab-ai-settings-v1"),
              (P1SyncSetting, P1SyncSetting.encrypted_token, "corelab-ai-settings-v1"),
              (BuildOrderContact, BuildOrderContact.ciphertext, "corelab-order-contact-v1"),
              (Organization, Organization.bitrix_webhook_ciphertext, "bitrix-sale-webhook-v1"))
    for model, field, purpose in fields:
        query = select(model).where(field.is_not(None), field != "", ~field.startswith(PREFIX)).with_for_update()
        for row in db.scalars(query):
            try:
                value = decrypt(getattr(row, field.key), purpose)
            except InvalidToken:
                logger.warning("Unreadable legacy encrypted data in %s", model.__tablename__)
                continue
            setattr(row, field.key, encrypt(value, purpose))
