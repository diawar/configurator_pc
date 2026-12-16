"""One record per calculation, grouped by creation date in Kazakhstan."""
from collections import Counter
from datetime import datetime, timedelta, timezone
from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from .db import get_db
from .models import BuildOrder as Order, BitrixOrderExport as Export
from .order_views import TRACKING_STATUS, MANAGER_ORDERS, SAVED_CALCULATION, AUTOMATIC_CALCULATION

KZ = timezone(timedelta(hours=5))


def reason_group(text):
    if not text or not text.strip():
        return "Причина не указана"
    value = text.lower()
    for label, words in (
        ("Цена или бюджет", ("цен", "дорог", "бюджет")),
        ("Нет в наличии", ("налич", "остатк", "нет товар")),
        ("Срок или доставка", ("достав", "срок", "долго")),
        ("Не удалось связаться", ("связ", "дозвон", "не отвеч")),
        ("Оплата или кредит", ("оплат", "кредит", "рассроч")),
        ("Дубликат", ("дубл", "повтор")),
        ("Отказ клиента", ("передум", "отказ клиент", "клиент отказ")),
    ):
        if any(word in value for word in words):
            return label
    return "Прочие причины"


def summarize(rows, city=None):
    cities, stops, reasons, errors = set(), Counter(), Counter(), Counter()
    counts = dict(calculations=0, ready=0, submitted=0, completed=0, paid=0, unknown_payment=0, cancelled=0,
                  saved=0, failed=0, no_fit=0, unfinished=0, pending=0, undecided=0)
    for status, tracking, consent, town, step, failure, reason, paid in rows:
        town = town or "Не указан"
        cities.add(town)
        if city and town != city:
            continue
        counts["calculations"] += 1
        stage = {"build_error":"failed", "build_no_fit":"no_fit",
                 "build_unfinished":"unfinished", "build_running":"pending"}.get(tracking)
        if stage:
            counts[stage] += 1
            if stage == "failed":
                errors[failure or "build_failed"] += 1
            continue
        counts["ready"] += 1
        if status == "cancelled":
            counts["cancelled"] += 1
            reasons[reason_group(reason)] += 1
        if tracking == "website_order_placed" or consent in MANAGER_ORDERS or (
                tracking is None and consent not in (AUTOMATIC_CALCULATION, SAVED_CALCULATION)
                and status in ("new", "in_progress", "completed")):
            counts["submitted"] += 1
            counts["completed"] += int(status == "completed")
            if status != "cancelled":
                counts["paid"] += int(paid == "true")
                counts["unknown_payment"] += int(paid is None)
        elif tracking == "calculation_only":
            counts["saved"] += 1
        elif status != "cancelled":
            counts["undecided"] += 1
            stops["website" if tracking == "website_handoff" else step or "proposal"] += 1
    return dict(counts=counts, cities=sorted(cities), stops=stops, reasons=reasons, errors=errors)


def analytics_router(admin_user):
    router = APIRouter()

    @router.get("/api/v1/admin/sales-analytics")
    def analytics(response: Response, days: int = Query(30, ge=1, le=365),
                  city: str | None = Query(None, max_length=120),
                  user=Depends(admin_user), db: Session = Depends(get_db)):
        response.headers["Cache-Control"] = "no-store"
        today = datetime.now(KZ).replace(hour=0, minute=0, second=0, microsecond=0)
        since = today - timedelta(days=days-1)
        tracking = Order.snapshot["tracking"]
        query = select(Order.status, TRACKING_STATUS, Order.consent_version,
                       Order.snapshot["city"].astext, tracking["step"].astext,
                       tracking["reason"].astext, func.coalesce(Export.remote_status["reasonCanceled"].astext,
                       Order.snapshot["cancellationReason"].astext),
                       Export.remote_status["paid"].astext
                       ).outerjoin(Export, Export.order_id == Order.id).where(
            Order.organization_id == user.organization_id, Order.created_at >= since,
            Order.snapshot["bitrixTestKey"].astext.is_(None),
            Order.created_at < today + timedelta(days=1))
        return summarize(db.execute(query.execution_options(yield_per=500)), city)
    return router
