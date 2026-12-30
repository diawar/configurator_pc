"""Internal Mini App dialogue. Provider credentials never leave CoreLab."""
import hashlib
import hmac
import json
import logging
import re
import time

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from jsonschema import ValidationError, validate
from sqlalchemy.orm import Session
from fastapi.responses import JSONResponse

from .ai_research import check_openai_quota, decrypt_key, openai_request
from .app_brand import APP_NAME
from .config import get_settings
from .db import get_db
from .kimi import active_provider, request as kimi_request
from .models import AuditLog, Organization
from .openrouter import completion_text, request as openrouter_request
from .request_body import read_bounded_body
from . import ai_explanation_jobs as explanation_jobs
from .build_usage import record_call
from . import ai_usage_limits
from . import ai_request_queue
from . import db as database

logger = logging.getLogger(__name__)
MAX_AI_BODY_BYTES = 256_000


def _remove_duplicate_aliases(value, schema):
    """Remove only redundant underscore aliases; never guess conflicting values."""
    if isinstance(value, dict):
        properties = schema.get("properties", {})
        for key in list(value):
            canonical = key.rstrip("_")
            if key not in properties and canonical in properties and canonical in value and value[key] == value[canonical]:
                del value[key]
        for key, child in value.items():
            if key in properties:
                _remove_duplicate_aliases(child, properties[key])
    elif isinstance(value, list):
        for child in value:
            _remove_duplicate_aliases(child, schema.get("items", {}))


def _bound_audit_descriptions(value, schema):
    """Bound diagnostic prose only; never alter findings, severity or evidence."""
    if not isinstance(value, dict) or not isinstance(value.get("findings"), list):
        return
    items = schema.get("properties", {}).get("findings", {}).get("items", {})
    properties = items.get("properties", {})
    if set(properties.get("severity", {}).get("enum", [])) != {"blocking", "limitation"}:
        return
    if not {"detail", "code", "evidence"}.issubset(properties):
        return
    limit = properties["detail"].get("maxLength")
    if type(limit) is not int or limit < 2:
        return
    for finding in value["findings"]:
        if (isinstance(finding, dict) and isinstance(finding.get("detail"), str)
                and len(finding["detail"]) > limit and finding["detail"].strip()):
            logger.info("AI audit diagnostic excerpted: original_chars=%s limit=%s", len(finding["detail"]), limit)
            finding["detail"] = finding["detail"].strip()[:limit - 1].rstrip() + "…"


def _authenticated(request, organization_id, body):
    stamp = request.headers.get("X-CoreLab-AI-Timestamp", "")
    supplied = request.headers.get("X-CoreLab-AI-Auth", "")
    try:
        if abs(time.time() - int(stamp)) > 60:
            raise ValueError()
    except ValueError:
        raise HTTPException(403, "Forbidden") from None
    digest = hashlib.sha256(body).hexdigest()
    signed = f"{stamp}:{organization_id}:{digest}".encode()
    expected = hmac.new(get_settings().internal_signing_secret.encode(), signed, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(supplied, expected):
        raise HTTPException(403, "Forbidden")


def _provider(db, organization_id):
    organization = db.get(Organization, organization_id)
    if organization is None or not organization.is_active or organization.onboarding_required or not organization.mini_app_enabled:
        raise HTTPException(404, "Organization not found")
    row = active_provider(db, organization_id)
    if row is None:
        raise HTTPException(409, f"API-ключ ИИ не задан в настройках {APP_NAME}")
    return row


def _decode_openai(result):
    if result.get("status") != "completed":
        check_openai_quota(result)
        status = result.get("status")
        status = status if status in ("incomplete", "failed", "cancelled", "queued", "in_progress") else "unknown"
        details = result.get("incomplete_details") or {}
        reason = details.get("reason") if isinstance(details, dict) else None
        reason = reason if reason in ("max_output_tokens", "content_filter") else "unknown"
        usage = result.get("usage") or {}
        output_tokens = usage.get("output_tokens") if isinstance(usage, dict) else None
        if type(output_tokens) is not int or output_tokens < 0:
            output_tokens = None
        logger.warning("OpenAI incomplete response: status=%s reason=%s output_tokens=%s", status, reason, output_tokens)
        # Only a confirmed, finished generation that exhausted its output
        # budget may request a compact audit. Network/unknown failures cannot.
        code = "ai_output_limit" if status == "incomplete" and reason == "max_output_tokens" else "ai_response_incomplete"
        raise HTTPException(502, {"code": code})
    try:
        return "".join(content["text"] for output in result["output"]
                       if output.get("type") == "message" for content in output["content"]
                       if content.get("type") == "output_text")
    except (KeyError, TypeError) as exc:
        raise HTTPException(502, "ИИ вернул некорректный ответ") from exc


def verify_model_response(row):
    """Use the Mini App's inference path without creating a customer session."""
    schema = {"type": "object", "properties": {"reply": {"type": "string"}},
              "required": ["reply"], "additionalProperties": False}
    try:
        data = _dialogue(row, "Return a JSON object with the requested reply.",
                         [{"role": "user", "content": "Set reply to OK."}], schema, mode="connection_test")
    except HTTPException as exc:
        if exc.status_code in (401, 403, 404):
            raise HTTPException(422, "Провайдер отклонил запрос. Проверьте ключ и доступ к выбранной модели.") from exc
        if isinstance(exc.detail, dict):
            raise HTTPException(exc.status_code, "Не получен полный ответ модели. Повторите проверку.") from exc
        raise
    except (AttributeError, KeyError, TypeError):
        raise HTTPException(502, "Не удалось прочитать ответ модели.") from None
    if data["reply"].strip().upper() != "OK":
        raise HTTPException(502, "Модель не вернула ожидаемый тестовый ответ.")


def _dialogue(row, instructions, turns, schema, mode="dialogue", observe=None):
    audit_recovery = mode == "audit_recovery"
    if audit_recovery:
        mode = "planner"
    if mode in ("planner_fast", "audit_fast", "selection_recovery") and row.provider != "openai":
        raise HTTPException(409, "Fast planner mode requires OpenAI")
    key = decrypt_key(row.encrypted_api_key)
    if row.provider == "openai":
        # Leave more of the short interactive budget for the structured reply.
        low_reasoning_modes = ("dialogue", "connection_test", "explanation", "planner_fast", "audit_fast", "selection_recovery")
        result = openai_request(key, {
            "model": row.model_id, "reasoning": {"effort": "low" if mode in low_reasoning_modes else "medium"}, "store": False,
            "instructions": instructions, "input": turns,
            # Responses includes reasoning in this limit. A complete selection
            # and its alternatives need more room than a short chat reply.
            "max_output_tokens": 512 if mode == "connection_test" else 16384 if audit_recovery or mode == "selection_recovery" else 8192 if mode in ("planner", "planner_review", "audit_fast") else 4800 if mode == "explanation" else 4096 if mode == "planner_fast" else 2400,
            "text": {"format": {"type": "json_schema", "name": "corelab_dialogue",
                                "strict": True, "schema": schema}},
        })
        if observe:
            observe(result)
        raw = _decode_openai(result)
    else:
        # K3 receives the schema through its native strict response format.
        # Duplicating it in every system prompt adds tokens without constraints.
        system_text = instructions if row.provider == "kimi" and row.model_id == "kimi-k3" else (
            instructions + " Верни JSON по схеме: " + json.dumps(schema, ensure_ascii=False))
        messages = [{"role": "system", "content": system_text}] + turns
        payload = {"model": row.model_id, "messages": messages,
                   "response_format": {"type": "json_object"}, "max_tokens": 512 if mode == "connection_test" else 3200 if mode == "explanation" else 2400}
        if row.provider == "kimi":
            if row.model_id == "kimi-k3":
                # K3 always reasons. Bound the combined reasoning/final output budget;
                # K2's thinking toggle and max_tokens are not its API contract.
                payload.pop("max_tokens")
                payload["max_completion_tokens"] = 16384 if audit_recovery else 8192 if mode in ("planner", "planner_review", "explanation") else 4096
                payload["reasoning_effort"] = "high" if mode == "planner" else "low"
                payload["response_format"] = {"type": "json_schema", "json_schema": {
                    "name": "corelab_dialogue", "strict": True, "schema": schema}}
                result = kimi_request(key, "/chat/completions", payload,
                                      timeout_seconds=180 if mode == "planner" else 120 if mode == "planner_review" else 90)
            # K2.6 defaults to thinking, sharing the output budget with the JSON reply.
            # Interactive dialogue needs a short complete reply; catalog research is separate.
            elif row.model_id == "kimi-k2.6":
                payload["thinking"] = {"type": "enabled" if mode in ("planner", "planner_review") else "disabled"}
                if mode in ("planner", "planner_review"):
                    payload["max_tokens"] = 16384 if audit_recovery else 8192
                result = kimi_request(key, "/chat/completions", payload, timeout_seconds=180 if mode in ("planner", "planner_review") else 45)
            else:
                result = kimi_request(key, "/chat/completions", payload)
        elif row.provider == "openrouter":
            result = openrouter_request(key, "/chat/completions", payload)
        else:
            raise HTTPException(503, "Провайдер ИИ не поддерживается")
        if observe:
            observe(result)
        raw, _ = completion_text(result)
    try:
        data = json.loads(raw)
        _remove_duplicate_aliases(data, schema)
        _bound_audit_descriptions(data, schema)
        validate(data, schema)
    except (ValueError, ValidationError) as exc:
        logger.warning("AI dialogue invalid structure: path=%s validator=%s value_type=%s",
                       list(getattr(exc, "absolute_path", [])), getattr(exc, "validator", None),
                       type(getattr(exc, "instance", None)).__name__)
        raise HTTPException(502, {"code": "ai_invalid_response"}) from exc
    return data


def internal_dialogue_router():
    router = APIRouter(prefix="/api/v1/internal/ai", include_in_schema=False)

    @router.post("/build-run")
    async def build_run(request: Request, organization_id: int = Query(1, gt=0), db: Session = Depends(get_db)):
        body = await read_bounded_body(request, MAX_AI_BODY_BYTES, "Build event too large")
        _authenticated(request, organization_id, body)
        data = json.loads(body)
        if not re.fullmatch(r"[a-f0-9-]{36}", str(data.get("run_id"))) or data.get("status") not in ("started", "completed", "failed"):
            raise HTTPException(422, "Invalid build event")
        db.add(AuditLog(organization_id=organization_id, action="mini_app.build_run", object_type="build",
                        object_id=data["run_id"], details={"status": data["status"], "budget": data.get("budget")}))
        db.commit()
        return {"ok": True}

    @router.get("/explanations/{request_id}")
    def explanation(request_id: str, request: Request, organization_id: int = Query(1, gt=0), db: Session = Depends(get_db)):
        _authenticated(request, organization_id, ("explanation:" + request_id).encode())
        if not re.fullmatch(r"[a-f0-9]{64}", request_id):
            raise HTTPException(422, "Invalid explanation ID")
        organization = db.get(Organization, organization_id)
        if not organization or not organization.is_active or organization.onboarding_required or not organization.mini_app_enabled:
            raise HTTPException(404, "Organization not found")
        return explanation_jobs.read(db, organization_id, request_id)

    @router.get("/status")
    def status(request: Request, organization_id: int = Query(1, gt=0), db: Session = Depends(get_db)):
        _authenticated(request, organization_id, b"")
        organization = db.get(Organization, organization_id)
        row = active_provider(db, organization_id) if organization else None
        ready = bool(organization and organization.is_active and not organization.onboarding_required and organization.mini_app_enabled and row is not None)
        return {"ready": ready, "provider": row.provider if ready else None}

    @router.post("/dialogue")
    async def dialogue(request: Request, organization_id: int = Query(1, gt=0), db: Session = Depends(get_db)):
        body = await read_bounded_body(request, MAX_AI_BODY_BYTES, "Dialogue too large")
        _authenticated(request, organization_id, body)
        try:
            data = json.loads(body)
            instructions, turns, schema = data["instructions"], data["input"], data["schema"]
            run_id = data.get("build_run_id")
            stage = data.get("build_stage")
            if run_id is not None and (not isinstance(run_id, str) or not re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", run_id) or stage not in ("audit", "audit_retry", "selection")):
                raise ValueError()
            mode = data.get("mode", "dialogue")
            request_id = data.get("request_id")
            if request_id is not None and (mode != "explanation" or not isinstance(request_id, str)
                    or not re.fullmatch(r"[a-f0-9]{64}", request_id)):
                raise ValueError()
            if mode not in ("dialogue", "planner", "planner_review", "planner_fast", "explanation", "audit_recovery", "audit_fast", "selection_recovery"):
                raise ValueError()
            if not isinstance(instructions, str) or len(instructions) > 12000:
                raise ValueError()
            if not isinstance(turns, list) or len(turns) > 61 or any(
                not isinstance(turn, dict) or turn.get("role") not in ("user", "assistant")
                or not isinstance(turn.get("content"), str) or len(turn["content"]) > 10000
                for turn in turns
            ) or not isinstance(schema, dict):
                raise ValueError()
        except (ValueError, KeyError, TypeError):
            raise HTTPException(422, "Invalid dialogue request") from None
        row = _provider(db, organization_id)
        if data.get("expected_provider") is not None and data["expected_provider"] != row.provider:
            raise HTTPException(409, "AI provider changed; restart selection")
        photos = data.get("photos", [])
        if (not isinstance(photos, list) or len(photos) > 4 or any(
                not isinstance(url, str) or len(url) > 500 or ".." in url or
                not re.fullmatch(r"https://over-shop\.kz/upload/[\w./-]+\.(?:jpe?g|webp|png)", url, re.I) for url in photos)):
            raise HTTPException(422, "Invalid product photos")
        if photos and row.provider == "openai" and stage in ("selection", "audit"):
            turns = [*turns, {"role": "user", "content": [
                {"type": "input_image", "image_url": url, "detail": "low"} for url in photos]}]
        provider_data = row.provider, row.model_id, row.encrypted_api_key
        db.rollback()
        from types import SimpleNamespace
        def raw_generate():
            # Waiting can span an admin change. Recheck availability and settings
            # immediately before a paid call rather than using a stale credential.
            with database.SessionLocal() as current_db:
                current = _provider(current_db, organization_id)
                if (current.provider, current.model_id, current.encrypted_api_key) != provider_data:
                    raise HTTPException(409, "AI settings changed while waiting; restart selection")
            config = SimpleNamespace(provider=provider_data[0], model_id=provider_data[1], encrypted_api_key=provider_data[2])
            try:
                if run_id:
                    with record_call(organization_id, run_id, config.provider, config.model_id, stage) as observe:
                        return _dialogue(config, instructions, turns, schema, mode, observe)
                return _dialogue(config, instructions, turns, schema, mode)
            except HTTPException as exc:
                if config.provider == "kimi" and exc.status_code == 422 and \
                        exc.detail == "Kimi отклонил ключ или доступ к сервису":
                    raise HTTPException(403, "Kimi API unavailable") from exc
                raise
        max_concurrent = 1 if provider_data[0] == "kimi" else None
        interactive = mode == "dialogue"
        def generate():
            return ai_usage_limits.execute(organization_id, raw_generate, max_concurrent=max_concurrent, interactive=interactive)
        if mode == "explanation" and request_id is not None:
            fresh = explanation_jobs.reserve(db, organization_id, request_id,
                explanation_jobs.payload_hash(instructions, turns, schema))
            if fresh:
                explanation_jobs.start(organization_id, request_id, generate)
            receipt = explanation_jobs.read(db, organization_id, request_id)
            return JSONResponse(receipt, status_code=202 if receipt["status"] == "running" else 200)
        started = time.monotonic()
        try:
            return await ai_request_queue.execute_async(organization_id, raw_generate,
                max_concurrent=max_concurrent, is_disconnected=request.is_disconnected, interactive=interactive)
        except HTTPException as exc:
            logger.warning("AI dialogue failed: provider=%s status=%s elapsed_seconds=%.1f",
                           provider_data[0], exc.status_code, time.monotonic() - started)
            raise

    return router
