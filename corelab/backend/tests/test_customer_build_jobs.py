import time

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

from app import customer_build_jobs as jobs
from app.db import Base, get_db
from app.models import BuildOrder, Organization
from test_orders import engine, signed  # existing isolated PostgreSQL fixture


@pytest.fixture
def client(engine):
    Base.metadata.create_all(engine)
    factory = sessionmaker(engine)
    with factory() as db:
        db.add_all(Organization(id=i, name=f"Shop {i}", mini_app_enabled=True) for i in (1, 2))
        db.commit()

    def database():
        with factory() as db:
            yield db

    app = FastAPI()
    app.include_router(jobs.router)
    app.dependency_overrides[get_db] = database
    yield TestClient(app)
    Base.metadata.drop_all(engine)


def call(client, action, payload=None, org=1):
    return client.post(f"/api/v1/internal/builder/jobs/{action}?organization_id={org}", **signed(payload or {}, org))


def request(a, b, budget=500000):
    key = {"sessionId": a * 48, "requestId": b * 48}
    return key, {**key, "request": {**key, "buildEngine": "ai", "budget": budget}}


def test_burst_fifty_distinct_sessions_then_replay(client, engine):
    from concurrent.futures import ThreadPoolExecutor
    from collections import Counter
    from sqlalchemy import func
    def enqueue(i):
        key = {'sessionId': f'{i:048x}', 'requestId': f'{i+100:048x}'}
        body = {**key, 'request': {**key, 'calculationAttempt': 1, 'calculationId': f'{i+200:048x}',
                                    'city': 'Павлодар', 'budget': 500000, 'buildEngine':'ai'}}
        return call(client, 'enqueue', body).status_code
    start = time.perf_counter()
    with ThreadPoolExecutor(max_workers=50) as pool:
        codes = Counter(pool.map(enqueue, range(1, 51)))
    print('Burst admission, seconds:', round(time.perf_counter() - start, 2), codes)
    assert codes == {200:50}
    assert enqueue(51) == 429
    assert enqueue(1) == 200
    with sessionmaker(engine)() as db:
        assert db.scalar(select(func.count()).select_from(BuildOrder)) == 50


def test_idempotent_intake_and_owner_scoped_status(client):
    key, first = request("a", "b")
    response = call(client, "enqueue", first)
    assert response.status_code == 200, response.text
    assert response.json() == {"number": "BBBBBBBB", "state": "waiting", "phase": "queued",
                               "position": 1, "notificationEnabled": False}
    assert call(client, "enqueue", first).json() == response.json()
    assert call(client, "enqueue", request("a", "b", budget=600000)[1]).status_code == 409
    assert call(client, "enqueue", request("a", "c")[1]).status_code == 409
    assert call(client, "enqueue", request("c", "d")[1]).json()["position"] == 2
    assert call(client, "status", key, org=2).status_code == 404
    assert call(client, "status", request("d", "b")[0]).status_code == 404


def test_offline_customer_gets_one_automatic_result_after_worker_finishes(client, engine):
    _, first = request("a", "b")
    first["request"].update(calculationId="e"*48, calculationAttempt=1, city="Алматы")
    assert call(client, "enqueue", first).status_code == 200
    job = call(client, "claim").json()["job"]
    lease = {"id": job["id"], "lease": job["lease"]}
    output = {"status": 200, "payload": {"build": {"total": 84000,
              "parts": [{"skuOver": "123", "name": "CPU", "quantity": 1, "price": 84000}]}}}
    assert call(client, "finish", {**lease, **output}).status_code == 200
    with sessionmaker(engine)() as db:
        row = db.scalars(select(BuildOrder)).one()
        assert row.status == "build_ready"
        assert row.snapshot["total"] == 84000
        assert row.snapshot["tracking"]["step"] == "ready"


def test_recover_expired_worker_lease_and_retry_with_same_id(client, monkeypatch):
    stamp = int(time.time())
    monkeypatch.setattr(jobs.time, "time", lambda: stamp)
    key, first = request("a", "b")
    call(client, "enqueue", first)
    job = call(client, "claim").json()["job"]
    lease = {"id": job["id"], "lease": job["lease"]}
    assert call(client, "status", key).json()["state"] == "running"
    assert call(client, "progress", {**lease, "phase": "verifying"}).status_code == 200
    assert call(client, "status", key).json()["phase"] == "verifying"
    stamp += jobs.LEASE_SECONDS + 1
    resumed = call(client, "claim").json()["job"]
    assert resumed["attempts"] == 2 and resumed["id"] == job["id"] and resumed["lease"] != lease["lease"]
    assert call(client, "finish", {**lease, "status": 200, "payload": {}}).status_code == 409
    new_lease = {**lease, "lease": resumed["lease"]}
    limited = {"status": 429, "payload": {"error": "ai_temporarily_limited"}, "retryAfterMs": 20000}
    assert call(client, "finish", {**new_lease, **limited}).json()["retrying"] is True
    assert call(client, "claim").json()["job"] is None
    assert call(client, "status", key).json()["phase"] == "provider_wait"
    assert call(client, "notify", {**key, "alias": "over", "userId": 123}).json()["subscribed"] is True
    stamp += 20
    final = call(client, "claim").json()["job"]
    assert final["id"] == job["id"] and final["attempts"] == 3
    completed = call(client, "finish", {"id": final["id"], "lease": final["lease"], "status": 200,
                                      "payload": {"build": {"parts": []}}, "elapsedMs": 5000})
    assert completed.json()["recipient"] == {"id": 123, "alias": "over"}
    status = call(client, "status", key).json()
    assert status["result"]["status"] == 200 and status["state"] == "done"
    assert '"budget":500000' in status["storedRequest"]["wire"]
