"""Moonshot dialogue API adapter and provider selection."""
import logging
import random
import re
import time
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime

import httpx
from fastapi import HTTPException
from sqlalchemy import select

from .models import AIProviderSetting, Organization

KIMI_MODEL_DEFAULT = "kimi-k2.6"
BASE_URL = "https://api.moonshot.ai/v1"
logger = logging.getLogger(__name__)




def active_provider(db, organization_id, *, include_disabled=False):
    # Saving/selecting a provider makes it current; old credentials remain available.
    if not include_disabled and db.scalar(select(Organization.ai_enabled).where(Organization.id == organization_id)) is not True:
        return None
    return db.scalar(select(AIProviderSetting).where(
        AIProviderSetting.organization_id == organization_id,
        AIProviderSetting.provider.in_(["openai", "kimi", "openrouter"]),
    ).order_by(AIProviderSetting.updated_at.desc(), AIProviderSetting.provider).limit(1))


def _retry_after(value):
    try:
        if re.fullmatch(r"[0-9]{1,5}", value):
            seconds = int(value)
        else:
            seconds = max(0, int((parsedate_to_datetime(value) - datetime.now(timezone.utc)).total_seconds()) + 1)
        return seconds if seconds <= 86400 else None
    except (ValueError, TypeError, OverflowError):
        return None


def request(api_key, path, payload=None, method="POST", timeout_seconds=120):
    # One recovery layer for dialogue/planning/audit. Connection establishment
    # failures get one retry; no body was sent. Explicit rejections get at most two.
    deadline = time.monotonic() + timeout_seconds
    waited = 0
    for attempt in range(3):
        try:
            return _request_once(api_key, path, payload, method, max(0.01, deadline - time.monotonic()))
        except HTTPException as exc:
            headers = exc.headers or {}
            kind = headers.get("X-CoreLab-Kimi-Error", "")
            transient = kind in {"connection_failed", "rate_limit_reached_error", "rate_limit_reached", "rate_limit_exceeded",
                                 "engine_overloaded_error", "engine_overloaded"} or headers.get("X-CoreLab-Kimi-Status") in {"500", "503"}
            # Prevent a second retry loop in an internal API client.
            exc.headers = {**headers, "X-CoreLab-AI-Retry-Handled": "1"}
            if not transient or headers.get("X-CoreLab-Kimi-Limit") == "TPD" or attempt == 2 or (kind == "connection_failed" and attempt >= 1) or path != "/chat/completions":
                raise
            retry = _retry_after(headers.get("Retry-After", ""))
            wait = max(2 ** attempt, retry or 0) + random.uniform(0, 0.25)
            # Long/daily limits are returned to the caller rather than tying up a worker.
            max_wait = 121 if headers.get("X-CoreLab-Kimi-Limit") == "RPM" else 20
            if waited + wait > max_wait or wait + 1 >= deadline - time.monotonic():
                raise
            logger.warning("Kimi retry scheduled: attempt=%s delay_seconds=%.2f reason=%s",
                           attempt + 1, wait, kind or headers.get("X-CoreLab-Kimi-Status"))
            time.sleep(wait)
            waited += wait


def _request_once(api_key, path, payload=None, method="POST", timeout_seconds=120):
    started_at = time.monotonic()
    try:
        response = httpx.request(method, BASE_URL + path,
                                headers={"Authorization": f"Bearer {api_key}"},
                                json=payload, timeout=httpx.Timeout(timeout_seconds, connect=min(15, timeout_seconds)))
    except httpx.TimeoutException as exc:
        logger.warning("Kimi request timed out: path=%s elapsed_seconds=%.1f limit_seconds=%s error_type=%s",
                       path, time.monotonic() - started_at, timeout_seconds, type(exc).__name__)
        if path == "/tools/search_pro":
            message = "Kimi Search не завершил поиск за отведённое время"
        else:
            message = "Kimi не завершил генерацию за отведённое время"
        raise HTTPException(504, message, headers={"X-CoreLab-Kimi-Error": "connection_failed"}
                            if path == "/chat/completions" and isinstance(exc, httpx.ConnectTimeout) else None) from exc
    except httpx.HTTPError as exc:
        logger.warning("Kimi transport failed: path=%s error_type=%s elapsed_seconds=%.1f",
                       path, type(exc).__name__, time.monotonic() - started_at)
        raise HTTPException(502, "Не удалось связаться с Kimi",
                            headers={"X-CoreLab-AI-Transport": "interrupted"}
                            if path == "/chat/completions" and isinstance(exc, httpx.RemoteProtocolError) else
                            {"X-CoreLab-Kimi-Error": "connection_failed"}
                            if path == "/chat/completions" and isinstance(exc, httpx.ConnectError) else None) from exc
    if response.status_code >= 400:
        request_id = response.headers.get("x-request-id", response.headers.get("request-id", ""))
        if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", request_id):
            request_id = "unspecified"
        logger.warning("Kimi HTTP error: path=%s status=%s request_id=%s elapsed_seconds=%.1f",
                       path, response.status_code, request_id, time.monotonic() - started_at)
        if response.status_code in (401, 403):
            raise HTTPException(422, "Kimi отклонил ключ или доступ к сервису")
        if response.status_code == 402:
            raise HTTPException(402, "Kimi: недостаточно средств на API")
        if response.status_code == 429:
            # Do not log raw provider messages: they can contain request data.
            error_code = "unspecified"
            dimension = "unspecified"
            try:
                error = response.json().get("error", {})
                candidate = error.get("type") or error.get("code")
                if candidate in {"rate_limit_reached", "rate_limit_exceeded", "insufficient_quota",
                                 "insufficient_balance", "exceeded_current_quota", "engine_overloaded",
                                 "rate_limit_reached_error", "engine_overloaded_error", "exceeded_current_quota_error"}:
                    error_code = candidate
                message = error.get("message")
                if isinstance(message, str):
                    match = re.search(r"\b(TPD|TPM|RPM|concurrency)\b", message, re.IGNORECASE)
                    if match:
                        dimension = match.group(1).upper()
            except (ValueError, AttributeError, TypeError):
                pass
            if error_code == "insufficient_balance":
                raise HTTPException(402, "Kimi: недостаточно средств на API")
            retry_seconds = _retry_after(response.headers.get("Retry-After", ""))
            # A confirmed RPM rejection can outlive a gateway's generic 1s hint.
            # Keep the shared lease while allowing a full minute window to clear.
            if dimension == "RPM":
                retry_seconds = max(60, retry_seconds or 0)
            retry_after = str(retry_seconds) if retry_seconds is not None else "unspecified"
            logger.warning("Kimi request limited: code=%s retry_after_seconds=%s dimension=%s", error_code, retry_after, dimension)
            raise HTTPException(429, "Kimi ограничил запрос: проверьте лимит или баланс",
                                headers={"X-CoreLab-Kimi-Error": error_code,
                                         "X-CoreLab-Kimi-Limit": dimension,
                                         **({"Retry-After": retry_after} if retry_seconds is not None else {})})
        raise HTTPException(502, f"Kimi вернул ошибку ({response.status_code})",
                            headers={"X-CoreLab-Kimi-Status": str(response.status_code),
                                     **({"Retry-After": str(retry)} if (retry := _retry_after(response.headers.get("Retry-After", ""))) is not None else {})})
    try:
        result = response.json()
        if not isinstance(result, dict):
            raise ValueError()
        return result
    except ValueError as exc:
        logger.warning("Kimi invalid JSON response: path=%s status=%s elapsed_seconds=%.1f",
                       path, response.status_code, time.monotonic() - started_at)
        raise HTTPException(502, "Kimi вернул некорректный ответ") from exc


def verify_model_access(api_key, model_id):
    result = request(api_key, "/models", method="GET")
    if not any(isinstance(row, dict) and row.get("id") == model_id for row in result.get("data", [])):
        raise HTTPException(422, "Ключ Kimi работает, но указанная модель недоступна аккаунту")
    return True
