"""Private report, scoped to one organization and calculation creation dates."""
from collections import Counter
from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from .db import get_db
from .models import BuildOrder as Order
from .order_views import MANAGER_ORDERS, TRACKING_STATUS
from .sales_analytics import KZ


def report(rows, city="", purpose="", minimum=0, maximum=None, page=1):
    cities, purposes = set(), set()
    counts = dict(ready=0, opened=0, changed=0, cases=0, confirmed=0, submitted=0, saved=0, cancelled=0)
    categories, pairs = Counter(), Counter()
    entries = []
    for order_id, status, tracking, consent, town, goal, budget, history in rows:
        town, goal = town or "Не указан", goal or "Не указано"
        cities.add(town)
        purposes.add(goal)
        if (city and city != town) or (purpose and purpose != goal):
            continue
        amount = budget if type(budget) in (float, int) else 0
        if amount < minimum or maximum is not None and amount > maximum:
            continue
        counts["ready"] += 1
        events = history["events"]
        counts["opened"] += int(bool(history.get("opened") or any(e["stage"] != "case" for e in events)))
        if not events:
            continue
        counts["changed"] += 1
        counts["cases"] += int(any(e["stage"] == "case" for e in events))
        approved = [e for e in events if e["stage"] == "revise"]
        counts["confirmed"] += int(bool(approved))
        if status == "cancelled":
            outcome = "Отменён"
            counts["cancelled"] += 1
        elif consent in MANAGER_ORDERS or tracking == "website_order_placed":
            outcome = "Заказ оформлен"
            counts["submitted"] += 1
        elif tracking == "calculation_only":
            outcome = "Только расчёт"
            counts["saved"] += 1
        else:
            outcome = {"website_handoff": "Переход на сайт", "build_error": "Ошибка",
                       "build_running": "Расчёт", "build_no_fit": "Нет варианта",
                       "build_unfinished": "Не завершён"}.get(tracking, "Предложение")
        # Count each distinct category and transition only once per calculation.
        seen, swaps = set(), set()
        for e in approved:
            for change in e["changes"]:
                old, new = change["before"], change["after"]
                cat = (new or old)["category"]
                seen.add(cat)
                if change["kind"] == "replace":
                    swaps.add((cat, old["name"], new["name"], old["sku"], new["sku"]))
        categories.update(seen)
        pairs.update(swaps)
        if (page-1)*20 <= counts["changed"]-1 < page*20:
            entries.append(dict(id=order_id, city=town, purpose=goal, budget=amount, outcome=outcome,
                                confirmed=bool(approved), original=history["original"],
                                events=events, truncated=history.get("truncated", False)))
    return dict(counts=counts, cities=sorted(cities), purposes=sorted(purposes), entries=entries,
                categories=categories.most_common(), pairs=[dict(category=k[0], before=k[1], after=k[2],
                    fromSku=k[3], toSku=k[4], count=n) for k,n in pairs.most_common(20)])


def selection_router(admin_user):
    router = APIRouter()

    @router.get("/api/v1/admin/selection-analytics")
    def analytics(response: Response, days: int = Query(30, ge=1, le=365),
                  city: str = Query("", max_length=120), purpose: str = Query("", max_length=120),
                  minimum: int = Query(0, ge=0, le=10**13), maximum: int | None = Query(None, ge=0, le=10**13),
                  page: int = Query(1, ge=1), user=Depends(admin_user), db: Session = Depends(get_db)):
        response.headers["Cache-Control"] = "no-store"
        today = datetime.now(KZ).replace(hour=0, minute=0, second=0, microsecond=0)
        query = select(Order.id, Order.status, TRACKING_STATUS, Order.consent_version,
                       Order.snapshot["city"].astext, Order.snapshot["purpose"].astext,
                       Order.snapshot["budget"], Order.selection_history).where(
            Order.organization_id == user.organization_id, Order.created_at >= today-timedelta(days=days-1),
            Order.created_at < today+timedelta(days=1), Order.snapshot["bitrixTestKey"].astext.is_(None),
            Order.selection_history["original"].is_not(None)).order_by(Order.created_at.desc(), Order.id.desc())
        return report(db.execute(query.execution_options(yield_per=100)), city, purpose, minimum, maximum, page)
    return router
