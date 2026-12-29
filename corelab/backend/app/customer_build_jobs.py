"""Internal queue for full customer calculations, independent of individual AI calls."""
import hashlib
import json
import secrets
import statistics
import time
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import and_, delete, func, or_, select, text, update
from sqlalchemy.orm import Session

from .config import get_settings
from .calculation_tracking import record_calculation
from .db import get_db
from .dialogue_views import _authenticated
from .models import CustomerBuildJob as Job, Organization
from .request_body import read_bounded_body

router = APIRouter(prefix="/api/v1/internal/builder/jobs", include_in_schema=False)
Token = Annotated[str, Field(pattern=r"^[a-f0-9]{48}$")]
LEASE_SECONDS = 45
WAIT_SECONDS = 45 * 60
RETENTION_SECONDS = 24 * 60 * 60
MAX_JOB_BODY_BYTES = 2_000_000


class JobKey(BaseModel):
    sessionId: Token
    requestId: Token


class VerifiedChat(BaseModel):
    alias: Annotated[str, Field(pattern=r"^[A-Za-z0-9_]{1,32}$")]
    id: Annotated[int, Field(gt=0, le=9007199254740991)]


class Enqueue(JobKey):
    request: dict
    telegram_chat: VerifiedChat | None = None


class Notify(JobKey):
    alias: Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{1,80}$")]
    userId: Annotated[int, Field(gt=0, le=9007199254740991)]


class Lease(BaseModel):
    id: Annotated[int, Field(gt=0)]
    lease: Token


class Progress(Lease):
    phase: Annotated[str, Field(pattern=r"^[a-z_]{1,48}$")] | None = None


class Outcome(Lease):
    status: Annotated[int, Field(ge=200, le=599)]
    payload: dict
    retryAfterMs: Annotated[int, Field(ge=0, le=300000)] = 0
    retryPhase: Literal["provider_wait", "retry_wait"] = "provider_wait"
    elapsedMs: Annotated[int, Field(ge=0, le=3600000)] = 0


def decode(raw, schema):
    try:
        return schema.model_validate_json(raw)
    except ValueError:
        raise HTTPException(422, "Invalid job request") from None


def active_org():
    return and_(Organization.is_active.is_(True), Organization.mini_app_enabled.is_(True),
                Organization.onboarding_required.is_(False))


def job_for(db, org, key, *, lock=False):
    query = select(Job).where(Job.organization_id == org, Job.session_id == key.sessionId,
                              Job.request_id == key.requestId)
    return db.scalar(query.with_for_update() if lock else query)


def expire(db, now):
    expired = {"status": 409, "payload": {"error": "build_queue_expired"}}
    expired_jobs = db.execute(update(Job).where(or_(
        and_(Job.state == "waiting", Job.deadline <= now),
        and_(Job.state == "running", Job.lease_until <= now, Job.deadline <= now),
    )).values(state="done", phase="expired", finished_at=now, lease=None, lease_until=None,
              result=expired).returning(Job.organization_id, Job.request_data))
    for organization_id, request in expired_jobs:
        record_calculation(db, organization_id, json.loads(request['wire']), 'result', output=expired, now=now)
    db.execute(delete(Job).where(Job.finished_at <= now - RETENTION_SECONDS))


def public_view(db, row, now):
    data = {"number": row.request_id[:8].upper(), "state": row.state, "phase": row.phase,
            "notificationEnabled": row.recipient is not None}
    if row.state == "done":
        data["result"] = row.result
        if row.result and row.result.get("status") == 200:
            data["storedRequest"] = row.request_data
    elif row.state == "waiting":
        ahead = db.scalar(select(func.count()).select_from(Job).where(Job.organization_id == row.organization_id,
            Job.id < row.id, Job.state.in_(("waiting", "running")), Job.deadline > now))
        data["position"] = ahead + 1
        samples = list(db.scalars(select(Job.elapsed_ms).where(Job.organization_id == row.organization_id,
            Job.state == "done", Job.elapsed_ms > 0).order_by(Job.finished_at.desc()).limit(20)))
        if len(samples) >= 3:
            seconds = max(0, row.next_attempt - now) + ahead * statistics.median(samples) / 1000
            data["estimateMinutes"] = max(1, round(seconds / 60)) if seconds >= 30 else 0
    return data


@router.post("/{action}")
async def customer_jobs(action: Literal["enqueue", "status", "claim", "progress", "finish", "notify"],
                        request: Request, organization_id: int = Query(1, gt=0), db: Session = Depends(get_db)):
    raw = await read_bounded_body(request, MAX_JOB_BODY_BYTES, "Job payload too large")
    _authenticated(request, organization_id, raw)
    now = int(time.time())
    if action == "claim":
        if organization_id != 1:
            raise HTTPException(403, "Forbidden")
        expire(db, now)
        row = db.scalar(select(Job).join(Organization, Organization.id == Job.organization_id).where(
            active_org(), Job.deadline > now, or_(
                and_(Job.state == "waiting", Job.next_attempt <= now),
                and_(Job.state == "running", Job.lease_until <= now),
            )).order_by(Job.id).limit(1).with_for_update(of=Job, skip_locked=True))
        if row is None:
            db.commit()
            return {"job": None}
        row.state, row.phase = "running", "planning"
        row.lease, row.lease_until = secrets.token_hex(24), now + LEASE_SECONDS
        row.attempts += 1
        result = {"id": row.id, "organizationId": row.organization_id, "request": row.request_data,
                  "attempts": row.attempts, "lease": row.lease}
        db.commit()
        return {"job": result}

    if action in ("progress", "finish"):
        change = decode(raw, Progress if action == "progress" else Outcome)
        row = db.scalar(select(Job).where(Job.id == change.id, Job.organization_id == organization_id,
            Job.state == "running", Job.lease == change.lease, Job.lease_until > now).with_for_update())
        if row is None:
            raise HTTPException(409, "Job lease expired")
        if action == "progress":
            row.lease_until = now + LEASE_SECONDS
            if change.phase:
                row.phase = change.phase
            db.commit()
            return {"ok": True}
        row.lease = row.lease_until = None
        calculation_request = json.loads(row.request_data['wire'])
        if change.retryAfterMs and now + change.retryAfterMs / 1000 < row.deadline:
            record_calculation(db, organization_id, calculation_request, 'retry',
                               output={'status': change.status, 'payload': change.payload}, now=now)
            row.state, row.phase = "waiting", change.retryPhase
            row.next_attempt = now + max(1, (change.retryAfterMs + 999) // 1000)
            db.commit()
            return {"retrying": True}
        status, payload = change.status, change.payload
        issue = payload.pop('calculationIssue', None)
        if change.retryAfterMs:
            status, payload = 409, {"error": "build_queue_expired"}
        row.state, row.phase, row.finished_at = "done", "done", now
        audit = payload.pop('wishAudit', None)
        row.result = {"status": status, "payload": payload}
        row.elapsed_ms = change.elapsedMs if status == 200 else None
        recipient = row.recipient
        record_calculation(db, organization_id, calculation_request, 'result',
                           output={'status': status, 'payload': {**payload, 'wishAudit': audit,
                                                                 'calculationIssue': issue}}, now=now)
        db.commit()
        return {"recipient": recipient, "result": row.result}

    key = decode(raw, Enqueue if action == "enqueue" else Notify if action == "notify" else JobKey)
    if action == "enqueue":
        db.execute(text("SELECT pg_advisory_xact_lock(19361, :org)"), {"org": organization_id})
        org = db.scalar(select(Organization.id).where(Organization.id == organization_id, active_org()))
        if org is None:
            raise HTTPException(404, "Organization not available")
        if key.request.get("sessionId") != key.sessionId or key.request.get("requestId") != key.requestId:
            raise HTTPException(422, "Invalid calculation identity")
        # Preserve JSON key order for existing restartable AI checkpoints.
        request_text = json.dumps(key.request, ensure_ascii=False, separators=(",", ":"))
        fingerprint = hashlib.sha256(request_text.encode()).hexdigest()
        row = job_for(db, organization_id, key)
        if row is not None:
            if row.fingerprint != fingerprint:
                raise HTTPException(409, "request_conflict")
            return public_view(db, row, now)
        expire(db, now)
        active = (Job.organization_id == organization_id, Job.state.in_(("waiting", "running")))
        if db.scalar(select(Job.id).where(*active, Job.session_id == key.sessionId).limit(1)) is not None:
            raise HTTPException(409, "calculation_in_progress")
        if db.scalar(select(func.count()).select_from(Job).where(*active)) >= get_settings().customer_build_queue_limit:
            raise HTTPException(429, "build_queue_full", headers={"Retry-After": "15"})
        row = Job(organization_id=organization_id, session_id=key.sessionId, request_id=key.requestId,
            fingerprint=fingerprint, state="waiting", phase="queued", request_data={"wire": request_text},
            attempts=0, created_at=now, next_attempt=now, deadline=now + WAIT_SECONDS)
        db.add(row)
        db.flush()
        record_calculation(db, organization_id, key.request, 'start', active_until=row.deadline + LEASE_SECONDS,
                           now=now, telegram_chat=key.telegram_chat.model_dump() if key.telegram_chat else None)
        result = public_view(db, row, now)
        db.commit()
        return result

    row = job_for(db, organization_id, key, lock=action == "notify")
    if row is None:
        raise HTTPException(404, "build_receipt_not_found")
    if action == "notify":
        recipient = {"alias": key.alias, "id": key.userId}
        if row.recipient and row.recipient != recipient:
            raise HTTPException(403, "Notification already linked")
        send_now = row.recipient is None and row.state == "done"
        row.recipient = recipient
        result = row.result if send_now else None
        db.commit()
        return {"subscribed": True, "result": result}
    return public_view(db, row, now)
