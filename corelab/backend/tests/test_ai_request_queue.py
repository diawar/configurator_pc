import asyncio
import threading
import json
import time
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import sessionmaker

from app import ai_request_queue as queue, ai_usage_limits as usage, db as database
from app.models import AIRequestLease, AIRequestQueue, AIUsageBudget, Organization
from test_catalog_views import catalog_client
from test_unified_ai import _auth


@pytest.fixture
def queued(catalog_client, monkeypatch):
    _, db = catalog_client
    monkeypatch.setattr(database, 'SessionLocal', sessionmaker(bind=db.get_bind()))
    monkeypatch.setattr(queue, 'get_settings', lambda: SimpleNamespace(ai_queue_wait_seconds=2, ai_queue_max_pending=3))
    monkeypatch.setattr(queue, 'POLL_SECONDS', 0.01)
    return db


def count(db, model):
    return db.scalar(select(func.count()).select_from(model))


def test_fifo_admission_shared_across_connections_and_tenants(queued):
    db = queued
    db.add(Organization(id=2, name='Second queue')); db.commit()
    first = queue.enqueue(1, 10, 3)
    second = queue.enqueue(1, 10, 3)
    third = queue.enqueue(2, 10, 3)
    assert queue.try_start(1, second, 1) is None  # Cannot overtake even with free capacity.
    lease = queue.try_start(1, first, 1)
    assert lease
    assert queue.try_start(1, second, 1) is None
    other = queue.try_start(2, third, 1)
    assert other  # Organizations do not block each other.
    usage.release(1, lease)
    next_lease = queue.try_start(1, second, 1)
    assert next_lease
    usage.release(1, next_lease); usage.release(2, other)
    assert count(db, AIRequestQueue) == count(db, AIRequestLease) == 0
    assert db.get(AIUsageBudget, 1).day_count == 2


def test_full_queue_and_expired_tickets_do_not_charge_provider_budget(queued):
    db = queued
    first = queue.enqueue(1, 10, 1)
    with pytest.raises(HTTPException) as caught:
        queue.enqueue(1, 10, 1)
    assert caught.value.detail['code'] == 'ai_queue_full'
    assert db.get(AIUsageBudget, 1) is None
    row = db.get(AIRequestQueue, first); row.expires_at = 0; db.commit()
    fresh = queue.enqueue(1, 10, 1)
    assert fresh > first
    assert count(db, AIRequestQueue) == 1
    queue.remove(1, fresh)


def test_queue_timeout_cleans_ticket_without_calling_or_charging(queued, monkeypatch):
    db = queued
    lease = usage.acquire(db, 1, max_concurrent=1)
    monkeypatch.setattr(queue, 'get_settings', lambda: SimpleNamespace(ai_queue_wait_seconds=0.03, ai_queue_max_pending=3))
    with pytest.raises(HTTPException) as caught:
        queue.execute(1, lambda: pytest.fail('must not call provider'), max_concurrent=1)
    assert caught.value.detail['code'] == 'ai_queue_timeout'
    assert count(db, AIRequestQueue) == 0
    db.expire_all()
    assert db.get(AIUsageBudget, 1).day_count == 1
    usage.release(1, lease)


def test_async_clients_wait_and_run_once_each_without_blocking_loop(queued):
    db = queued
    entered, release = threading.Event(), threading.Event()
    calls = []
    def first():
        calls.append('first'); entered.set()
        assert release.wait(3)
        return 1
    async def scenario():
        a = asyncio.create_task(queue.execute_async(1, first, max_concurrent=1))
        while not entered.is_set(): await asyncio.sleep(0.005)
        b = asyncio.create_task(queue.execute_async(1, lambda: calls.append('second') or 2, max_concurrent=1))
        await asyncio.sleep(0.05)
        assert calls == ['first']
        release.set()
        assert await asyncio.gather(a, b) == [1, 2]
    asyncio.run(scenario())
    assert calls == ['first', 'second']
    assert count(db, AIRequestQueue) == count(db, AIRequestLease) == 0


def test_disconnected_waiter_is_removed_without_generation(queued):
    db = queued
    async def disconnected(): return True
    with pytest.raises(HTTPException) as caught:
        asyncio.run(queue.execute_async(1, lambda: pytest.fail('must not generate'), is_disconnected=disconnected))
    assert caught.value.status_code == 499
    assert count(db, AIRequestQueue) == 0
    assert db.get(AIUsageBudget, 1) is None


def test_cancelled_active_waiter_keeps_lease_until_provider_finishes(queued):
    db = queued
    entered, release = threading.Event(), threading.Event()
    def provider():
        entered.set()
        assert release.wait(3)
        return 'done'
    async def scenario():
        task = asyncio.create_task(queue.execute_async(1, provider, max_concurrent=1))
        while not entered.is_set(): await asyncio.sleep(0.005)
        task.cancel()
        with pytest.raises(asyncio.CancelledError): await task
        assert count(db, AIRequestLease) == 1
        release.set()
        while queue._running: await asyncio.sleep(0.005)
    asyncio.run(scenario())
    assert count(db, AIRequestLease) == 0


def test_provider_error_releases_capacity_for_next_ticket(queued):
    db = queued
    def fail(): raise HTTPException(502, 'failure')
    with pytest.raises(HTTPException):
        queue.execute(1, fail, max_concurrent=1)
    assert queue.execute(1, lambda: 'next', max_concurrent=1) == 'next'
    assert count(db, AIRequestQueue) == count(db, AIRequestLease) == 0


def test_cancelled_queued_task_never_calls_provider(queued):
    db = queued
    lease = usage.acquire(db, 1, max_concurrent=1)
    async def scenario():
        task = asyncio.create_task(queue.execute_async(1, lambda: pytest.fail('must not generate'), max_concurrent=1))
        await asyncio.sleep(0.05)
        assert count(db, AIRequestQueue) == 1
        task.cancel()
        with pytest.raises(asyncio.CancelledError): await task
    asyncio.run(scenario())
    assert count(db, AIRequestQueue) == 0
    usage.release(1, lease)


def test_two_http_clients_queue_for_kimi_and_both_receive_results(queued, catalog_client, monkeypatch):
    from app import dialogue_views, main
    from app.db import get_db
    client, db = catalog_client
    def sessions():
        with database.SessionLocal() as session: yield session
    main.app.dependency_overrides[get_db] = sessions
    monkeypatch.setattr(dialogue_views, '_provider', lambda *_: SimpleNamespace(
        provider='kimi', model_id='test', encrypted_api_key='not-used'))
    entered, release = threading.Event(), threading.Event()
    calls = []
    def generate(row, instructions, *args):
        calls.append(instructions)
        if instructions == 'first':
            entered.set()
            assert release.wait(3)
        return {'answer': instructions}
    monkeypatch.setattr(dialogue_views, '_dialogue', generate)
    def post(name):
        body = json.dumps({'instructions': name, 'input': [], 'schema': {}}).encode()
        return client.post('/api/v1/internal/ai/dialogue', content=body,
                           headers={**_auth(body), 'Content-Type': 'application/json'})
    with ThreadPoolExecutor(max_workers=2) as workers:
        first = workers.submit(post, 'first')
        try:
            assert entered.wait(2)
            second = workers.submit(post, 'second')
            deadline = time.monotonic() + 1
            while count(db, AIRequestQueue) == 0 and time.monotonic() < deadline:
                time.sleep(0.01)
            assert count(db, AIRequestQueue) == 1
            assert calls == ['first']
            assert not second.done()
        finally:
            release.set()
        assert first.result(timeout=3).json() == {'answer': 'first'}
        response = second.result(timeout=3)
        assert response.status_code == 200
        assert response.json() == {'answer': 'second'}
    assert calls == ['first', 'second']
    assert count(db, AIRequestQueue) == count(db, AIRequestLease) == 0


def test_provider_change_before_admission_does_not_call_stale_configuration(queued, catalog_client, monkeypatch):
    from app import dialogue_views
    client, db = catalog_client
    rows = iter([SimpleNamespace(provider='kimi', model_id=model, encrypted_api_key='unused')
                 for model in ('old', 'new')])
    monkeypatch.setattr(dialogue_views, '_provider', lambda *_: next(rows))
    monkeypatch.setattr(dialogue_views, '_dialogue', lambda *_: pytest.fail('must not call stale provider'))
    body = json.dumps({'instructions': 'test', 'input': [], 'schema': {}}).encode()
    response = client.post('/api/v1/internal/ai/dialogue', content=body,
                           headers={**_auth(body), 'Content-Type': 'application/json'})
    assert response.status_code == 409
    assert count(db, AIRequestQueue) == count(db, AIRequestLease) == 0
