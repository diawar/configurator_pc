from functools import lru_cache
from ipaddress import IPv4Network, ip_address
import re
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


PRIVATE_WINDOWS_NETWORKS = tuple(map(IPv4Network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))
PRIVATE_DNS = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:internal|lan|corp)")


class Settings(BaseSettings):
    database_url: str = "postgresql+psycopg://corelab:local@localhost/corelab"
    session_secret: str = "development-only-secret-change-this-before-use"
    corelab_session_signing_secret: str = ""
    corelab_internal_secret: str = ""
    corelab_data_secret: str = ""
    over_shop_webhook_secret: SecretStr = SecretStr("")
    mini_app_public_url: str = ""
    admin_username: str = "over_admin"
    admin_password: str = ""
    app_env: str = "local"
    corelab_admin_origin: str = ""
    admin_mfa_required: bool = False
    cors_origins: str = "http://localhost:5173"
    ai_requests_per_minute: int = Field(default=30, ge=1, le=10000)
    ai_requests_per_day: int = Field(default=500, ge=1, le=1000000)
    ai_max_concurrent: int = Field(default=2, ge=1, le=100)
    ai_queue_max_pending: int = Field(default=32, ge=1, le=1000)
    customer_build_queue_limit: int = Field(default=50, ge=1, le=200)
    ai_queue_wait_seconds: int = Field(default=120, ge=1, le=120)
    # alias -> {token, organization_id?}; absent organization_id means shared bot.
    telegram_bots_json: SecretStr = SecretStr("{}")

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    @model_validator(mode="after")
    def validate_windows_private_origin(self):
        if self.app_env != "windows_private":
            return self
        origin = urlsplit(self.corelab_admin_origin)
        host = origin.hostname or ""
        if (origin.scheme != "https" or origin.username is not None or origin.password is not None
                or origin.path not in ("", "/") or origin.query or origin.fragment or not host):
            raise ValueError("Windows private mode requires an exact internal HTTPS CORELAB_ADMIN_ORIGIN")
        try:
            address = ip_address(host)
        except ValueError:
            is_private = bool(PRIVATE_DNS.fullmatch(host))
        else:
            is_private = any(address in network for network in PRIVATE_WINDOWS_NETWORKS)
        if not is_private or origin.port == 0:
            raise ValueError("Windows private mode requires an RFC 1918 address or an internal DNS name")
        return self

    @property
    def require_admin_mfa(self):
        return self.admin_mfa_required or self.app_env not in ("local", "windows_private")

    @property
    def internal_signing_secret(self):
        return self.corelab_internal_secret or self.session_secret

    @property
    def browser_signing_secret(self):
        return self.corelab_session_signing_secret or self.session_secret


@lru_cache
def get_settings():
    settings = Settings()
    if settings.app_env != "local":
        keys = (settings.session_secret, settings.corelab_session_signing_secret,
                settings.corelab_internal_secret, settings.corelab_data_secret)
        unsafe = {Settings.model_fields["session_secret"].default,
                  "replace-with-a-random-secret-at-least-32-characters"}
        if any(len(key) < 32 or key in unsafe for key in keys) or len(set(keys)) != len(keys):
            raise RuntimeError("Configure four distinct CoreLab signing and encryption secrets (32 characters minimum)")
    return settings
