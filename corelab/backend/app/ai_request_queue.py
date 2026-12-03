"""Bounded PostgreSQL FIFO admission; no prompts, keys or paid jobs persisted."""
import asyncio
import math
import time

from fastapi import HTTPException
from sqlalchemy import case, delete, func, select, text
from starlette.concurrency import run_in_threadpool

from . import ai_usage_limits as usage, db as database
from .config import get_settings
from .models import AIRequestQueue

_running = set()
POLL_SECONDS = 0.25


def _finished(task):
    _running.discard(task)
    if not task.cancelled():
        task.exception()  # Also consume failures when the HTTP waiter disconnected.


def _lock(db, organization_id):
    db.execute(text('SELECT pg_advisory_xact_lock(19360, :organization_id)'), {'organization_id': organization_id})
    db.execute(delete(AIRequestQueue).where(AIRequestQueue.organization_id == organization_id,
                                           AIRequestQueue.expires_at <= int(time.time())))


def enqueue(organization_id, wait_seconds, max_pending, interactive=None):
    with database.SessionLocal() as db:
        _lock(db, organization_id)
        count = db.scalar(select(func.count()).select_from(AIRequestQueue).where(
            AIRequestQueue.organization_id == organization_id))
        capacity = max_pending - 1 if interactive is False and max_pending > 1 else max_pending
        if count >= capacity:
            raise HTTPException(429, {'code': 'ai_queue_full'}, headers={'Retry-After': '5'})
        ticket = AIRequestQueue(organization_id=organization_id,
                                expires_at=math.ceil(time.time() + wait_seconds + 1), interactive=bool(interactive))
        db.add(ticket)
        db.flush()
        ticket_id = ticket.id
        db.commit()
        return ticket_id


def remove(organization_id, ticket_id):
    with database.SessionLocal() as db:
        db.execute(delete(AIRequestQueue).where(AIRequestQueue.organization_id == organization_id,
                                               AIRequestQueue.id == ticket_id))
        db.commit()


def try_start(organization_id, ticket_id, max_concurrent=None, interactive=None):
    with database.SessionLocal() as db:
        _lock(db, organization_id)
        ticket = db.get(AIRequestQueue, ticket_id)
        if ticket is None or ticket.organization_id != organization_id:
            raise HTTPException(504, {'code': 'ai_queue_timeout'})
        priority = AIRequestQueue.expires_at - case((AIRequestQueue.interactive.is_(True), 15), else_=0)
        first = db.scalar(select(AIRequestQueue.id).where(
            AIRequestQueue.organization_id == organization_id).order_by(priority, AIRequestQueue.id).limit(1))
        if first != ticket_id:
            db.commit()
            return None
        # Admission and removing the head are one transaction under the quota lock.
        db.delete(ticket)
        try:
            return usage.acquire(db, organization_id, max_concurrent=max_concurrent, interactive=interactive)
        except HTTPException as exc:
            # acquire rolls back, restoring the waiting ticket without charging it.
            if exc.status_code == 429 and isinstance(exc.detail, dict) and exc.detail.get('code') in (
                    'ai_concurrency_limit', 'ai_rate_limit'):
                return None
            raise


def execute(organization_id, generate, *, max_concurrent=None, interactive=None):
    settings = get_settings()
    wait = getattr(settings, 'ai_queue_wait_seconds', 120)
    ticket = enqueue(organization_id, wait, getattr(settings, 'ai_queue_max_pending', 32), interactive)
    deadline = time.monotonic() + wait
    try:
        while time.monotonic() < deadline:
            lease = try_start(organization_id, ticket, max_concurrent, interactive)
            if lease is not None:
                try:
                    return generate()
                finally:
                    usage.release(organization_id, lease)
            time.sleep(POLL_SECONDS)
        raise HTTPException(504, {'code': 'ai_queue_timeout'})
    finally:
        remove(organization_id, ticket)


async def execute_async(organization_id, generate, *, max_concurrent=None, is_disconnected=None, interactive=None):
    settings = get_settings()
    wait = getattr(settings, 'ai_queue_wait_seconds', 120)
    ticket = await run_in_threadpool(enqueue, organization_id, wait, getattr(settings, 'ai_queue_max_pending', 32), interactive)
    deadline = time.monotonic() + wait
    try:
        while time.monotonic() < deadline:
            if is_disconnected is not None and await is_disconnected():
                raise HTTPException(499, {'code': 'ai_queue_cancelled'})
            lease = await run_in_threadpool(try_start, organization_id, ticket, max_concurrent, interactive)
            if lease is not None:
                async def generate_and_release():
                    try:
                        return await run_in_threadpool(generate)
                    finally:
                        await run_in_threadpool(usage.release, organization_id, lease)
                # Client cancellation must not free a still-running paid request's slot.
                task = asyncio.create_task(generate_and_release())
                _running.add(task)
                task.add_done_callback(_finished)
                return await asyncio.shield(task)
            await asyncio.sleep(POLL_SECONDS)
        raise HTTPException(504, {'code': 'ai_queue_timeout'})
    finally:
        await asyncio.shield(run_in_threadpool(remove, organization_id, ticket))
