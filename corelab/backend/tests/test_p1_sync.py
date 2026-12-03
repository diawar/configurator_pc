from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import sessionmaker

from app import p1_sync
from app.catalog_import import SOURCE_CODE, SOURCE_ENDPOINT
from app.models import CatalogSource, ImportLog, Organization, P1SyncSetting
from app.p1_refresh import P1RefreshError
from test_catalog_views import catalog_client  # noqa: F401


def test_p1_controls_are_csrf_protected_and_scoped(catalog_client):
    client, db = catalog_client
    db.add(Organization(id=2, name="Other organization"))
    db.flush()
    source = CatalogSource(organization_id=1, code=SOURCE_CODE, name="P1", endpoint=SOURCE_ENDPOINT, is_active=True)
    other = CatalogSource(organization_id=2, code=SOURCE_CODE, name="Other P1", endpoint=SOURCE_ENDPOINT, is_active=True)
    db.add_all([source, other, P1SyncSetting(organization_id=1, encrypted_token="encrypted-test-token")])
    db.commit()
    endpoint = f"/api/v1/admin/sources/{source.id}/refresh"
    other_endpoint = f"/api/v1/admin/sources/{other.id}/refresh"
    db.info["organization_id"] = 1
    schedule = {"enabled": True, "interval_minutes": 30}
    assert client.get(other_endpoint).status_code == 404
    assert client.put(endpoint, json=schedule).status_code == 403
    client.cookies.set("corelab_csrf", "p1-schedule-test")
    headers = {"X-CSRF-Token": "p1-schedule-test"}
    result = client.put(endpoint, json=schedule, headers=headers)
    assert result.status_code == 200
    assert result.json()["enabled"] and result.json()["next_run_at"]
    assert "token" not in result.text
    assert client.put(endpoint, json={"enabled": True, "interval_minutes": 0}, headers=headers).status_code == 422
    assert client.post(endpoint, headers=headers).status_code == 202
    assert client.post(endpoint, headers=headers).status_code == 409
    assert client.get(endpoint).json()["status"] == "queued"
    db.info["organization_id"] = 2
    assert client.get(endpoint).status_code == 404
    assert client.get(other_endpoint).status_code == 404


def test_due_refresh_uses_single_database_lock_and_preserves_snapshot_on_failure(catalog_client, monkeypatch):
    _, db = catalog_client
    now = p1_sync.utcnow()
    source = CatalogSource(organization_id=1, code=SOURCE_CODE, name="P1", endpoint=SOURCE_ENDPOINT, is_active=True)
    db.add(source)
    db.flush()
    db.add(ImportLog(organization_id=1, source_id=source.id, status="completed", records_expected=4,
                     records_imported=4, source_downloaded_at=now, snapshot_sha256="a"*64))
    db.add(P1SyncSetting(organization_id=1, enabled=True, encrypted_token="encrypted-test-token",
                         interval_minutes=30, next_run_at=now-timedelta(seconds=1)))
    db.commit()

    factory = sessionmaker(bind=db.bind, autoflush=False)
    monkeypatch.setattr(p1_sync, "SessionLocal", factory)
    monkeypatch.setattr(p1_sync, "engine", db.bind)
    monkeypatch.setattr(p1_sync, "decrypt_key", lambda _: "test-token")
    downloads = []

    def unavailable(token):
        downloads.append(token)
        with factory() as check:
            assert check.get(P1SyncSetting, 1).status == "running"
        raise P1RefreshError("P1 rejected the catalogue request: HTTP 503")

    monkeypatch.setattr(p1_sync, "download_snapshot", unavailable)
    with p1_sync.refresh_lock(1) as acquired:
        assert acquired
        p1_sync.run_due_refresh()
    assert not downloads
    p1_sync.run_due_refresh()
    assert downloads == ["test-token"]
    db.expire_all()
    row = db.get(P1SyncSetting, 1)
    assert row.status == "failed" and "HTTP 503" in row.last_error
    assert row.next_run_at > now
    assert db.scalar(select(func.count()).select_from(ImportLog).where(ImportLog.status == "completed")) == 1
