import json

import httpx
import pytest
from fastapi import HTTPException
from sqlalchemy import select

from app import kimi, main
from app.models import AIProviderSetting, AuditLog, User
from test_catalog_views import catalog_client
from test_property_views import csrf


def test_kimi_credentials_selection_and_deletion(catalog_client, monkeypatch):
    client, db = catalog_client
    user = db.scalar(select(User))
    user.role = "chief_admin"
    db.commit()
    main.app.dependency_overrides[main.chief_admin_user] = lambda: user
    headers = csrf(client)
    secret = "sk-kimi-test-01234567890123456789"
    for provider, model in [("openai", "gpt-5.5"), ("kimi", "kimi-k2.5")]:
        response = client.put(f"/api/v1/admin/settings/{provider}",
                              json={"api_key": secret, "model_id": model}, headers=headers)
        assert response.status_code == 200
        assert secret not in response.text
        assert secret not in db.get(AIProviderSetting, (1, provider)).encrypted_api_key
    assert client.get("/api/v1/admin/settings/ai/active").json()["provider"] == "kimi"
    assert client.get("/api/v1/admin/settings/kimi").json()["model_id"] == "kimi-k2.5"
    called = []
    def generate(key, path, payload):
        assert path == "/chat/completions"
        called.append((key, payload["model"]))
        return {"choices": [{"finish_reason": "stop", "message": {"content": '{"reply":"OK"}'}}]}
    monkeypatch.setattr("app.dialogue_views.kimi_request", generate)
    assert client.post("/api/v1/admin/settings/kimi/test", json={}, headers=headers).status_code == 200
    assert called == [(secret, "kimi-k2.5")]
    assert client.post("/api/v1/admin/settings/ai/openai/activate", json={}, headers=headers).status_code == 200
    assert kimi.active_provider(db, 1).provider == "openai"
    assert kimi.active_provider(db, 999) is None
    assert client.delete("/api/v1/admin/settings/kimi", headers=headers).status_code == 200
    assert db.get(AIProviderSetting, (1, "openai")) is not None
    assert all(secret not in str(log.details) for log in db.scalars(select(AuditLog)))


def test_kimi_write_requires_admin_and_csrf(catalog_client):
    client, db = catalog_client
    user = db.scalar(select(User))
    main.app.dependency_overrides.pop(main.admin_user)
    main.app.dependency_overrides[main.current_user] = lambda: user
    body = {
        "api_key": "sk-test-01234567890123456789", "model_id": "kimi-k2.5",
    }
    user.role = "chief_admin"
    assert client.put("/api/v1/admin/settings/kimi", json=body).status_code == 403
    user.role = "manager"
    headers = csrf(client)
    assert client.put("/api/v1/admin/settings/kimi", json=body, headers=headers).status_code == 403
    assert client.post("/api/v1/admin/settings/ai/kimi/activate", json={}, headers=headers).status_code == 403


def test_kimi_errors_do_not_expose_credentials(monkeypatch):
    monkeypatch.setattr(kimi.httpx, "request", lambda *a, **k: httpx.Response(401, text="secret-key"))
    with pytest.raises(HTTPException) as error:
        kimi.request("secret-key", "/models", method="GET")
    assert "secret-key" not in error.value.detail


def test_kimi_model_access_checks_requested_id(monkeypatch):
    monkeypatch.setattr(kimi, "request", lambda *a, **k: {"data": [{"id": "kimi-k2.5"}]})
    assert kimi.verify_model_access("secret", "kimi-k2.5")
    with pytest.raises(HTTPException):
        kimi.verify_model_access("secret", "unknown")


@pytest.mark.parametrize("failure,expected", [
    ("transport", "Kimi transport failed: path=/chat/completions error_type=ConnectError"),
    ("interrupted", "Kimi transport failed: path=/chat/completions error_type=RemoteProtocolError"),
    ("http", "Kimi HTTP error: path=/chat/completions status=503"),
    ("json", "Kimi invalid JSON response: path=/chat/completions status=200"),
])
def test_kimi_502_logs_distinguish_failures_without_secrets(monkeypatch, caplog, failure, expected):
    monkeypatch.setattr(kimi.time, "sleep", lambda _: None)
    def respond(*args, **kwargs):
        if failure == "transport":
            raise httpx.ConnectError("secret-key private-request")
        if failure == "interrupted":
            raise httpx.RemoteProtocolError("secret-key private-request")
        return httpx.Response(503 if failure == "http" else 200,
                              text="secret-key private-request")

    monkeypatch.setattr(kimi.httpx, "request", respond)
    with pytest.raises(HTTPException) as error:
        kimi.request("secret-key", "/chat/completions", {"messages": "private-request"})
    assert error.value.status_code == 502
    assert (error.value.headers or {}).get("X-CoreLab-AI-Transport") == ("interrupted" if failure == "interrupted" else None)
    assert expected in caplog.text
    assert "secret-key" not in caplog.text
    assert "private-request" not in caplog.text


@pytest.mark.parametrize("failure", [httpx.ConnectError, httpx.ConnectTimeout])
def test_connection_establishment_retries_once_within_the_same_request(monkeypatch, failure):
    monkeypatch.setattr(kimi.time, "sleep", lambda _: None)
    calls = []
    def respond(*args, **kwargs):
        calls.append(kwargs["timeout"])
        if len(calls) == 1:
            raise failure("connection did not open")
        return httpx.Response(200, json={"choices": []})
    monkeypatch.setattr(kimi.httpx, "request", respond)
    assert kimi.request("test-key", "/chat/completions", {}, timeout_seconds=120) == {"choices": []}
    assert len(calls) == 2
    assert calls[1].read <= calls[0].read
    calls.clear()
    def broken(*args, **kwargs):
        calls.append(1)
        raise failure("still unavailable")
    monkeypatch.setattr(kimi.httpx, "request", broken)
    with pytest.raises(HTTPException):
        kimi.request("test-key", "/chat/completions", {}, timeout_seconds=120)
    assert len(calls) == 2


@pytest.mark.parametrize("status,kind,headers,retry_count", [
    (429, "engine_overloaded_error", {}, 2),
    (429, "rate_limit_reached_error", {"Retry-After": "2"}, 2),
    (429, "rate_limit_reached_error", {"Retry-After": "60"}, 0),
    (429, "exceeded_current_quota_error", {}, 0),
    (429, "insufficient_balance", {}, 0),
    (429, "unspecified", {}, 0),
    (500, "server_error", {}, 2),
    (503, "server_unavailable", {}, 2),
    (502, "server_error", {}, 0),
    (401, "invalid_authentication_error", {}, 0),
])
def test_kimi_bounded_recovery_classifies_provider_errors(monkeypatch, status, kind, headers, retry_count):
    calls, waits = [], []
    def respond(*args, **kwargs):
        calls.append(kwargs)
        return httpx.Response(status, headers=headers, json={"error": {"type": kind}})
    monkeypatch.setattr(kimi.httpx, "request", respond)
    monkeypatch.setattr(kimi.time, "sleep", waits.append)
    monkeypatch.setattr(kimi.random, "uniform", lambda *_: 0.125)
    with pytest.raises(HTTPException) as caught:
        kimi.request("secret", "/chat/completions", timeout_seconds=120)
    assert len(calls) == retry_count + 1
    assert len(waits) == retry_count
    assert caught.value.headers["X-CoreLab-AI-Retry-Handled"] == "1"
    if retry_count:
        assert waits[0] >= int(headers.get("Retry-After", "1"))
        assert waits[1] > waits[0] or waits == [2.125, 2.125]


def test_kimi_recovery_returns_success_without_repeating_it(monkeypatch):
    responses = iter([httpx.Response(429, json={"error": {"type": "engine_overloaded_error"}}),
                      httpx.Response(200, json={"choices": []})])
    monkeypatch.setattr(kimi.httpx, "request", lambda *a, **k: next(responses))
    monkeypatch.setattr(kimi.time, "sleep", lambda _: None)
    assert kimi.request("secret", "/chat/completions") == {"choices": []}
    with pytest.raises(StopIteration):
        next(responses)


def test_kimi_daily_limit_and_insufficient_time_do_not_retry(monkeypatch):
    monkeypatch.setattr(kimi.time, "sleep", lambda _: pytest.fail("must not wait"))
    monkeypatch.setattr(kimi.httpx, "request", lambda *a, **k: httpx.Response(429, json={
        "error": {"type": "rate_limit_reached_error", "message": "Your account secret reached TPD rate limit"}}))
    with pytest.raises(HTTPException) as caught:
        kimi.request("secret", "/chat/completions")
    assert caught.value.headers["X-CoreLab-Kimi-Limit"] == "TPD"
    monkeypatch.setattr(kimi.httpx, "request", lambda *a, **k: httpx.Response(503))
    with pytest.raises(HTTPException):
        kimi.request("secret", "/chat/completions", timeout_seconds=0.5)


def test_kimi_retry_after_supports_http_dates():
    from datetime import timedelta
    from email.utils import format_datetime
    value = format_datetime(kimi.datetime.now(kimi.timezone.utc) + timedelta(seconds=60), usegmt=True)
    assert 59 <= kimi._retry_after(value) <= 61
    assert kimi._retry_after("not a date") is None
    assert kimi._retry_after("999999") is None


def test_confirmed_rpm_limit_waits_a_minute_instead_of_short_retry_storm(monkeypatch):
    responses = iter([httpx.Response(429, headers={'Retry-After': '1'}, json={
        'error': {'type': 'rate_limit_reached_error', 'message': 'Organization RPM rate limit reached'}}),
        httpx.Response(200, json={'ok': True})])
    waits = []
    monkeypatch.setattr(kimi.httpx, 'request', lambda *a, **k: next(responses))
    monkeypatch.setattr(kimi.time, 'sleep', waits.append)
    monkeypatch.setattr(kimi.random, 'uniform', lambda *_: 0.125)
    assert kimi.request('secret', '/chat/completions', timeout_seconds=180) == {'ok': True}
    assert waits == [60.125]
