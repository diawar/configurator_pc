"""Opt in only on a disposable PostgreSQL instance migrated to head."""
import os
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import Response
from sqlalchemy import select
from app.db import SessionLocal
from app.calculation_tracking import record_calculation
from app.models import Organization, BuildOrder
from app.order_views import MANAGER_ORDER
from app.selection_analytics import selection_router


@pytest.mark.skipif(os.getenv("TEST_SELECTION_DB") != "1", reason="requires isolated postgres")
def test_saved_history_scoped_to_org():
    with SessionLocal() as db:
        orgs = [Organization(name=str(uuid4())) for _ in range(2)]
        db.add_all(orgs)
        db.flush()
        base = dict(parts=[dict(skuOver="A", name="A", category="CPU", quantity=1, price=100)], total=100)
        edited = dict(parts=[dict(skuOver="B", name="B", category="CPU", quantity=1, price=110)], total=110)
        for org in orgs:
            data = dict(calculationId=uuid4().hex+"a"*16, calculationAttempt=1, city="Павлодар",
                        purpose="Игры", budget=200000, source=base, variant=0)
            for event, build in [("result",base),("draft",edited),("revise",edited)]:
                record_calculation(db, org.id, data, event, output=dict(status=200,payload=dict(build=build)))
                db.flush()
                db.expire_all()
            order = db.scalar(select(BuildOrder).where(BuildOrder.organization_id == org.id))
            assert order.snapshot["total"] == 110
            order.snapshot = {**order.snapshot, "contact": "PRIVATE"}
            order.status = "new"
            order.consent_version = MANAGER_ORDER
            db.flush()
        endpoint = selection_router(lambda: None).routes[0].endpoint
        report = endpoint(Response(), 30, "", "", 0, None, 1, SimpleNamespace(organization_id=orgs[0].id), db)
        assert report["counts"]["ready"] == report["counts"]["submitted"] == 1
        assert report["entries"][0]["original"]["total"] == 100
        assert len(report["entries"][0]["events"]) == 2
        assert "PRIVATE" not in str(report)
        db.rollback()
