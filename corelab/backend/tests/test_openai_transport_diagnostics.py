import httpx
import pytest
from fastapi import HTTPException
from app import ai_research as ai


@pytest.mark.parametrize("kind,phase", [
    (httpx.ConnectTimeout, "connect"), (httpx.ReadTimeout, "read"),
    (httpx.WriteTimeout, "write"), (httpx.PoolTimeout, "pool"),
    (httpx.TimeoutException, "unknown"),
])
def test_timeout_phase_is_safe_and_only_connect_may_retry(monkeypatch, caplog, kind, phase):
    calls = []
    times = iter([10.0, 130.25])
    monkeypatch.setattr(ai, "monotonic", lambda: next(times))
    def request(*args, **kwargs):
        calls.append(kwargs)
        raise kind("private exception including key and payload")
    monkeypatch.setattr(ai.httpx, "request", request)
    with pytest.raises(HTTPException) as error:
        ai.openai_request("private key", {"input": "private prompt"}, url="https://private.invalid/secret")
    assert error.value.status_code == 504
    assert bool((error.value.headers or {}).get("X-CoreLab-AI-Transport")) == (kind is httpx.ConnectTimeout)
    assert f"phase={phase} elapsed_seconds=120.250" in caplog.text
    assert "private" not in caplog.text and "secret" not in caplog.text
    assert len(calls) == (2 if kind is httpx.ConnectTimeout else 1)
    assert calls[0]["timeout"] == httpx.Timeout(120, connect=10)


def test_connect_error_has_only_one_safe_retry_and_does_not_log_exception(monkeypatch, caplog):
    calls = []
    def request(*args, **kwargs):
        calls.append(1)
        raise httpx.ConnectError("private secret")
    monkeypatch.setattr(ai.httpx, "request", request)
    with pytest.raises(HTTPException) as error:
        ai.openai_request("private key")
    assert error.value.status_code == 502
    assert "type=ConnectError" in caplog.text
    assert error.value.headers["X-CoreLab-AI-Transport"] == "interrupted"
    assert "private" not in caplog.text
    assert calls == [1, 1]


@pytest.mark.parametrize("status,body,expected", [
    (401, {"error": "private"}, 422),
    (429, {"error": {"code": "insufficient_quota", "message": "private"}}, 402),
    (429, {"error": {"code": "credit_balance_exhausted"}}, 402),
    (429, {"error": {"code": "project_spend_limit_exceeded"}}, 402),
    (429, {"error": {"code": "organization_spend_limit_exceeded"}}, 402),
    (429, {"error": {"code": "api_key_spend_limit_exceeded"}}, 402),
    (502, {"error": {"type": "insufficient_quota", "message": "private"}}, 402),
    (502, {"error": {"message": "private insufficient_quota"}}, 502),
    (429, {"error": {"code": "slow_down"}}, 429),
    (429, {"error": {"message": "private"}}, 429),
    (504, {"error": "private"}, 502),
])
def test_provider_http_error_is_distinct_from_client_timeout(monkeypatch, caplog, status, body, expected):
    monkeypatch.setattr(ai.httpx, "request", lambda *a, **k: httpx.Response(status, json=body))
    with pytest.raises(HTTPException) as error:
        ai.openai_request("private key")
    assert error.value.status_code == expected
    assert f"OpenAI HTTP error status={status}" in caplog.text
    assert "transport timeout" not in caplog.text
    assert "private" not in caplog.text


def test_success_keeps_response_and_does_not_log_content(monkeypatch, caplog):
    monkeypatch.setattr(ai.httpx, "request", lambda *a, **k: httpx.Response(200, json={"output": "private"}))
    assert ai.openai_request("private key") == {"output": "private"}
    assert "private" not in caplog.text


@pytest.mark.parametrize("kind", [httpx.ConnectError, httpx.ConnectTimeout])
def test_connect_recovery_keeps_same_request_and_does_not_replay_a_sent_request(monkeypatch, kind):
    calls = []
    payload = {"model": "test", "input": "private input"}
    def request(*args, **kwargs):
        calls.append((args, kwargs))
        if len(calls) == 1:
            raise kind("private exception")
        return httpx.Response(200, json={"status": "completed"})
    monkeypatch.setattr(ai.httpx, "request", request)
    assert ai.openai_request("private key", payload) == {"status": "completed"}
    assert len(calls) == 2
    assert calls[0] == calls[1]
    assert calls[0][1]["json"] is payload


@pytest.mark.parametrize("kind", [httpx.ReadError, httpx.WriteError, httpx.RemoteProtocolError])
def test_ambiguous_post_errors_are_never_retried(monkeypatch, kind):
    calls = []
    def request(*args, **kwargs):
        calls.append(1)
        raise kind("private exception")
    monkeypatch.setattr(ai.httpx, "request", request)
    with pytest.raises(HTTPException) as error:
        ai.openai_request("private key", {"input": "private prompt"})
    assert error.value.status_code == 502
    expected = {httpx.ReadError: "ai_response_lost", httpx.WriteError: "ai_send_failed",
                httpx.RemoteProtocolError: "ai_response_interrupted"}
    assert error.value.detail == {"code": expected[kind]}
    assert not error.value.headers
    assert calls == [1]


@pytest.mark.parametrize("status,expected", [(400, "ai_upstream_rejected"), (502, "ai_upstream_unavailable")])
def test_response_provider_failure_is_categorised_without_forwarding_details(monkeypatch, status, expected):
    monkeypatch.setattr(ai.httpx, "request", lambda *a, **kw: httpx.Response(status, json={"error": "private"}))
    with pytest.raises(HTTPException) as error:
        ai.openai_request("private key", {"input": "private"})
    assert error.value.status_code == 502
    assert error.value.detail == {"code": expected}
