"""TOTP enrollment and one-use recovery codes for privileged users."""
import base64
import hashlib
import hmac
import re
import secrets
import time

from itsdangerous import BadData, URLSafeTimedSerializer

from .config import get_settings
from .data_encryption import decrypt, encrypt
from .security import password_fingerprint

PURPOSE = "corelab-admin-totp"


def _signer():
    return URLSafeTimedSerializer(get_settings().browser_signing_secret, salt="corelab-mfa-enrollment-v1")


def _code(secret, step):
    digest = hmac.digest(base64.b32decode(secret), step.to_bytes(8, "big"), hashlib.sha1)
    offset = digest[-1] & 15
    number = int.from_bytes(digest[offset:offset + 4], "big") & 0x7fffffff
    return f"{number % 1000000:06d}"


def _matching_step(secret, code):
    if not isinstance(code, str) or not re.fullmatch(r"[0-9]{6}", code):
        return None
    current = int(time.time()) // 30
    for step in (current, current - 1, current + 1):
        if hmac.compare_digest(_code(secret, step), code):
            return step
    return None


def start(user):
    secret = base64.b32encode(secrets.token_bytes(20)).decode()
    enrollment = _signer().dumps({"id": user.id, "password": password_fingerprint(user.password_hash), "secret": secret})
    return {"secret": secret, "enrollment": enrollment}


def _recovery_hash(code: str):
    return hashlib.sha256(code.encode()).hexdigest()


def finish(user, enrollment, code):
    try:
        payload = _signer().loads(enrollment, max_age=600)
    except BadData:
        return None
    if not isinstance(payload, dict) or payload.get("id") != user.id or payload.get("password") != password_fingerprint(user.password_hash):
        return None
    step = _matching_step(payload["secret"], code)
    if step is None:
        return None
    codes = [secrets.token_hex(12).upper() for _ in range(8)]
    user.mfa_secret_ciphertext = encrypt(payload["secret"].encode(), PURPOSE)
    user.mfa_last_step = step
    user.mfa_recovery_hashes = [_recovery_hash(code) for code in codes]
    return codes


def verify(user, code):
    if re.fullmatch(r"[0-9a-fA-F]{24}", code):
        digest = _recovery_hash(code.upper())
        hashes = user.mfa_recovery_hashes or []
        for index, saved in enumerate(hashes):
            if hmac.compare_digest(saved, digest):
                user.mfa_recovery_hashes = hashes[:index] + hashes[index + 1:]
                return True
        return False
    secret = decrypt(user.mfa_secret_ciphertext, PURPOSE).decode()
    step = _matching_step(secret, code)
    if step is None or (user.mfa_last_step is not None and step <= user.mfa_last_step):
        return False
    user.mfa_last_step = step
    return True
