"""Organization-scoped scheduling for complete, atomic P1 catalogue imports."""

import asyncio
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import hashlib
import json
import logging
import re

import httpx
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .ai_research import decrypt_key
from .catalog_import import OVER_ORGANIZATION_NAME, SOURCE_CODE, SOURCE_ENDPOINT, import_snapshot
from .db import SessionLocal, engine
from .models import CatalogSource, Organization, P1SyncSetting
from .p1_refresh import P1RefreshError, fetch_snapshot

logger = logging.getLogger(__name__)
LOCK_NAMESPACE = 0x50315359


def utcnow():
    return datetime.now(timezone.utc)


def over_organization_id(db: Session):
    return db.scalar(select(Organization.id).where(
        Organization.name == OVER_ORGANIZATION_NAME, Organization.is_active.is_(True)
    ))


@contextmanager
def refresh_lock(organization_id: int):
    with engine.connect() as connection:
        acquired = connection.scalar(select(func.pg_try_advisory_lock(LOCK_NAMESPACE, organization_id)))
        try:
            connection.commit()
            yield acquired
        finally:
            if acquired:
                try:
                    connection.execute(select(func.pg_advisory_unlock(LOCK_NAMESPACE, organization_id)))
                    connection.commit()
                except Exception:
                    connection.invalidate()
                    raise


def download_snapshot(token: str):
    with httpx.Client(timeout=httpx.Timeout(25, connect=10), follow_redirects=False) as client:
        return fetch_snapshot(client, token)


def install_snapshot(db: Session, organization_id: int, snapshot):
    db.info["organization_id"] = organization_id
    payload = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    return import_snapshot(db, snapshot, hashlib.sha256(payload).hexdigest(), api_refresh=True)


def active_source_exists(db, organization_id):
    return db.scalar(select(CatalogSource.id).where(
        CatalogSource.organization_id == organization_id, CatalogSource.code == SOURCE_CODE,
        CatalogSource.endpoint == SOURCE_ENDPOINT, CatalogSource.is_active.is_(True)
    )) is not None


def should_run(row, now):
    return row is not None and (
        row.requested_at is not None or row.status == "running" or
        (row.enabled and row.next_run_at is not None and row.next_run_at <= now)
    )


def finish_failed(organization_id, detail):
    with SessionLocal.begin() as db:
        row = db.get(P1SyncSetting, organization_id, with_for_update=True)
        if row:
            row.status = "failed"
            row.last_finished_at = utcnow()
            row.last_error = detail
            move_overdue_run(row)


def move_overdue_run(row):
    if row.enabled and row.next_run_at and row.next_run_at <= row.last_finished_at:
        row.next_run_at = row.last_finished_at + timedelta(minutes=row.interval_minutes)


def run_due_refresh():
    with SessionLocal() as db:
        organization_id = over_organization_id(db)
        if organization_id is None or not should_run(db.get(P1SyncSetting, organization_id), utcnow()):
            return
        if not active_source_exists(db, organization_id):
            return
    with refresh_lock(organization_id) as acquired:
        if not acquired:
            return
        with SessionLocal.begin() as db:
            if over_organization_id(db) != organization_id or not active_source_exists(db, organization_id):
                return
            row = db.get(P1SyncSetting, organization_id, with_for_update=True)
            now = utcnow()
            if not should_run(row, now):
                return
            if row.status == "running" and not row.enabled and row.requested_at is None:
                row.status = "failed"
                row.last_finished_at = now
                row.last_error = "Обновление прервалось. Последний сохранённый снимок доступен."
                return
            encrypted_token = row.encrypted_token
            row.requested_at = None
            row.last_started_at = now
            row.status = "running"
            row.last_error = None
            row.next_run_at = now + timedelta(minutes=row.interval_minutes) if row.enabled else None

        if not encrypted_token:
            finish_failed(organization_id, "На сервере не настроен ключ P1.")
            return
        try:
            snapshot = download_snapshot(decrypt_key(encrypted_token))
            with SessionLocal.begin() as db:
                result = install_snapshot(db, organization_id, snapshot)
                row = db.get(P1SyncSetting, organization_id, with_for_update=True)
                row.status = "completed"
                row.last_finished_at = utcnow()
                move_overdue_run(row)
        except P1RefreshError as error:
            status = re.fullmatch(r"P1 rejected the catalogue request: HTTP (\d{3})", str(error))
            detail = f"P1 отклонил запрос (HTTP {status[1]})." if status else "P1 не вернул полный каталог."
            finish_failed(organization_id, detail + " Последний сохранённый снимок доступен.")
        except Exception as error:
            logger.warning("P1 catalogue refresh failed (%s)", type(error).__name__)
            finish_failed(organization_id, "Не удалось применить обновление P1. Последний сохранённый снимок доступен.")
        else:
            logger.info("P1 catalogue refreshed: organization=%s offers=%s snapshot=%s",
                        organization_id, result["products"], result["downloaded_at"])


async def run_p1_worker(stop: asyncio.Event):
    while not stop.is_set():
        try:
            await asyncio.to_thread(run_due_refresh)
        except Exception as error:
            logger.warning("P1 schedule check failed (%s)", type(error).__name__)
        try:
            await asyncio.wait_for(stop.wait(), timeout=5)
        except TimeoutError:
            pass
