"""Persist the provider's counters before response decoding can fail."""
from contextlib import contextmanager
from decimal import Decimal
from os import environ

from . import db as database
from .models import AuditLog

ACTION = "mini_app.build_ai_call"
# Reporting rate (NBK, 2026-11-18). Snapshot both the tariff and FX per call.
USD_KZT = Decimal(environ.get("BUILD_USAGE_USD_KZT", "443.96"))
if not USD_KZT.is_finite() or USD_KZT <= 0:
    raise ValueError("BUILD_USAGE_USD_KZT must be a positive rate")
STANDARD_RATES = {
    "gpt-6-luna": ("0.10", "0.01", "0.50"),
    "gpt-5.5": ("5", "0.50", "30"),
    "gpt-5.5-2026-04-23": ("5", "0.50", "30"),
}


def usage_details(provider, model, response):
    usage = response.get("usage") or {}
    is_openai = provider == "openai"
    incoming = usage.get("input_tokens" if is_openai else "prompt_tokens")
    outgoing = usage.get("output_tokens" if is_openai else "completion_tokens")
    details = usage.get("input_tokens_details" if is_openai else "prompt_tokens_details") or {}
    cached = details.get("cached_tokens", usage.get("cached_tokens", usage.get("prompt_cache_hit_tokens")))
    counters = [n if type(n) is int and n >= 0 else None for n in (incoming, cached, outgoing)]
    incoming, cached, outgoing = counters
    result = dict(input=incoming, cached=cached, output=outgoing)
    usd = None
    if provider == "openrouter" and isinstance(usage.get("cost"), (float, int)):
        usd = Decimal(str(usage["cost"]))
    if (is_openai and model in STANDARD_RATES and response.get("service_tier") in (None, "default", "standard")
            and None not in counters and cached <= incoming):
        rates = [Decimal(n) for n in STANDARD_RATES[model]]
        if incoming > 272000:
            rates = [rates[0] * 2, rates[1] * 2, rates[2] * Decimal("1.5")]
        result["usd_per_million"] = list(map(str, rates))
        usd = ((incoming - cached) * rates[0] + cached * rates[1] + outgoing * rates[2]) / 1000000
    if usd is not None:
        result.update(usd=str(usd), usd_kzt=str(USD_KZT), kzt=str(usd * USD_KZT))
    return result


@contextmanager
def record_call(org, run_id, provider, model, stage):
    info = dict(provider=provider, model=model, stage=stage, status="pending")
    with database.SessionLocal.begin() as db:
        row = AuditLog(organization_id=org, action=ACTION, object_type="build", object_id=run_id, details=info)
        db.add(row)
        db.flush()
        key = row.id
    try:
        yield lambda response: info.update(usage_details(provider, model, response))
        info["status"] = "ok"
    except Exception as exc:
        error = getattr(exc, "detail", None)
        info.update(status="error", error=error.get("code") if isinstance(error, dict) else getattr(exc, "status_code", None))
        raise
    finally:
        with database.SessionLocal.begin() as db:
            db.get(AuditLog, key).details = dict(info)
