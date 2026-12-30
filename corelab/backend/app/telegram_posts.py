"""Telegram drafts, current catalogue data, and confirmed channel publication."""
from base64 import b64encode
from . import post_reviews, post_art
from collections import Counter, defaultdict
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
import re
import time
import hashlib
import json
from sqlalchemy.exc import IntegrityError

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Response
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from .data_encryption import encrypt
from .db import get_db, SessionLocal
from .mini_views import builder_offers, no_cache
from .p1_prices import p1_city_prices, rounded_installment_price
from .models import ScheduledPost, AuditLog, BuildOrder, Organization, Product, SupplierOffer, TelegramChannelPublication
from .order_views import TRACKING_STATUS, load_admin_order
from .organization_operations import Operations, active_promotion, festive_theme
from .telegram_publishing import (
    CHANNEL, PUBLISHER, TOKEN_PURPOSE, PostInput, TokenInput, can_publish, deliver_post,
    photo_bytes, post_hash, publisher_identity, publishing_token, read_post, receipt_result,
)


READY_TRACKING = ("build_ready", "calculation_only", "website_handoff", "website_order_placed")
PURPOSES = {"Для игр": "gaming", "Для офиса": "office", "Для работы и творчества": "creative"}


def catalogue_price(quantities, offers, operations, city, *, p1, now=None):
    """Require an eligible supply route and enough stock for each SKU."""
    active = {branch.code: branch for branch in operations.branches if branch.active and branch.city}
    destinations = [b.code for b in active.values() if b.kind == "branch" and b.city == city]
    incoming = defaultdict(set)
    for route in operations.routes:
        incoming[route.to_branch].add(route.from_branch)

    promo = active_promotion(operations.promotion, now)
    percent = promo.percent if promo else 0
    totals = {"club_price": [], "loan_price": []}
    available = False
    for destination in destinations:
        codes = incoming[destination] | {destination}
        labels = {active[code].source_label or code for code in codes if code in active}
        prices = {key: defaultdict(list) for key in totals}
        in_stock = set()
        for sku, offer in offers:
            dealers = offer.raw_data.get("dealersData")
            if not isinstance(dealers, list):
                continue
            # Match the same dealer rows and single-source quantities as the builder.
            for dealer in dealers:
                match = re.match(r"^(.*?)\s+\(([0-9]{1,12})\)", dealer) if isinstance(dealer, str) else None
                if match and match[1].strip() in labels and int(match[2]) >= quantities[sku]:
                    break
            else:
                continue
            in_stock.add(sku)
            regional = p1_city_prices(offer.raw_data).get(city, {}) if p1 else {}
            for key, price in (
                ("club_price", regional.get("priceBonus", offer.price_bonus)),
                ("loan_price", regional.get("price", offer.price)),
            ):
                if price is not None and price > 0:
                    unit = Decimal(str(price))
                    if p1 and key == "loan_price":
                        unit = Decimal(rounded_installment_price(price))
                    unit = unit.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                    if key == "club_price" and percent:
                        unit = max(Decimal(1), (unit * (100 - percent) / 100).quantize(Decimal(1), rounding=ROUND_HALF_UP))
                    prices[key][sku].append(unit)

        if in_stock == quantities.keys():
            available = True
            for key, values in prices.items():
                if values.keys() == quantities.keys():
                    totals[key].append(sum(min(values[sku]) * qty for sku, qty in quantities.items()))

    return {"available": available, **{key: str(min(rows)) if rows else None for key, rows in totals.items()}}


def current_calculation(db, org_id, order_id, city):
    row = load_admin_order(db, org_id, order_id)
    tracking = db.scalar(select(TRACKING_STATUS).where(BuildOrder.id == row.id))
    if row.status == "cancelled" or tracking is not None and tracking not in READY_TRACKING:
        raise HTTPException(422, "Выберите готовый расчёт.")
    return price_snapshot(db, org_id, row.id, row.snapshot, city)


def price_snapshot(db, org_id, order_id, snapshot, city):
    parts = []
    quantities = Counter()
    for part in snapshot.get("parts") or []:
        if not isinstance(part, dict):
            raise HTTPException(422, "Состав расчёта не удалось сверить.")
        name, sku, qty = part.get("name"), str(part.get("skuOver") or ""), part.get("quantity")
        if not isinstance(name, str) or not sku or type(qty) is not int or qty < 1:
            raise HTTPException(422, "Состав расчёта не удалось сверить.")
        parts.append({"name": name, "quantity": qty, "sku": sku, "category": part.get("category")})
        quantities[sku] += qty
    if not parts:
        raise HTTPException(422, "В расчёте пока нет готовой сборки.")

    org = db.get(Organization, org_id)
    operations = Operations.model_validate(org.operations or {})
    cities = sorted({b.city for b in operations.branches if b.active and b.kind == "branch" and b.city})
    destination = next((b.city for b in operations.branches if b.code == operations.intercity_branch_code), None)
    saved_city = snapshot.get("city")
    if city is not None and city not in cities:
        raise HTTPException(422, "Выберите город из списка действующих филиалов.")
    if city is None:
        city = next((name for name in (post_reviews.DEFAULT_POST_CITY, saved_city, destination)
                     if name in cities), next(iter(cities), ""))
    p1 = org_id == 1
    keys = {f"p1:{sku}" if p1 else sku: sku for sku in quantities}
    query = builder_offers(select(Product.sku, SupplierOffer), org_id).where(Product.sku.in_(keys))
    offers = [(keys[sku], offer) for sku, offer in db.execute(query)]
    checked_at = datetime.now(timezone.utc)
    return {
        "id": order_id, "city": city, "cities": cities, "parts": parts,
        "purpose": PURPOSES.get(str(snapshot.get("purpose"))),
        "checked_at": checked_at,
        "new_year": festive_theme(operations.promotion, checked_at),
        **catalogue_price(quantities, offers, operations, city, p1=p1, now=checked_at),
    }

def telegram_posts_router(admin_user, verify_csrf):
    router = APIRouter(prefix="/api/v1/admin/telegram-posts")

    post_reviews.routes(router, admin_user, verify_csrf)

    def publisher_org(db, user):
        if user.organization_id != 1:
            raise HTTPException(404, "Канал публикаций не настроен.")
        return db.get(Organization, user.organization_id)

    def integration_state(token, check):
        state = "not_configured"
        if token and not check:
            state = "configured"
        if token and check:
            try:
                state = "ready" if can_publish(token, publisher_identity(token)) else "missing_rights"
            except HTTPException as error:
                state = "invalid_token" if error.status_code == 422 else "unavailable"
        return {"status": state, "channel": CHANNEL, "bot": f"@{PUBLISHER}"}

    @router.get("/integration")
    def integration(response: Response, check: bool = False,
                    user=Depends(admin_user), db: Session = Depends(get_db)):
        no_cache(response)
        org = publisher_org(db, user)
        return integration_state(publishing_token(org), check)

    @router.put("/integration", dependencies=[Depends(verify_csrf)])
    def save_integration(body: TokenInput, response: Response, user=Depends(admin_user), db: Session = Depends(get_db)):
        no_cache(response)
        org = publisher_org(db, user)
        token = body.token.get_secret_value().strip()
        bot_id = publisher_identity(token)
        ready = can_publish(token, bot_id)
        org.telegram_posts_token = encrypt(token.encode(), TOKEN_PURPOSE)
        db.add(AuditLog(organization_id=org.id, user_id=user.id, action="telegram_posts.integration_saved",
                        object_type="organization", object_id=str(org.id), details={"bot": PUBLISHER, "channel": CHANNEL}))
        db.commit()
        return {"status": "ready" if ready else "missing_rights", "channel": CHANNEL, "bot": f"@{PUBLISHER}"}

    @router.get("/calculations")
    def recent(response: Response, user=Depends(admin_user), db: Session = Depends(get_db)):
        no_cache(response)
        query = select(BuildOrder.id, BuildOrder.snapshot["city"].astext, BuildOrder.created_at).where(
            BuildOrder.organization_id == user.organization_id,
            BuildOrder.status != "cancelled",
            or_(TRACKING_STATUS.in_(READY_TRACKING), TRACKING_STATUS.is_(None)),
            BuildOrder.snapshot["parts"][0].is_not(None),
        ).order_by(BuildOrder.id.desc()).limit(30)
        return {"items": [{"id": id_, "city": city, "created_at": created} for id_, city, created in db.execute(query)]}

    @router.get("/calculations/{order_id}")
    def calculation(response: Response, order_id: int = Path(ge=1, le=2147483647),
                    city: str | None = Query(None, max_length=120),
                    user=Depends(admin_user), db: Session = Depends(get_db)):
        no_cache(response)
        calc = current_calculation(db, user.organization_id, order_id, city)
        slide = post_art.advantages(calc) if user.organization_id == 1 else None
        if slide:
            calc.update(slide=b64encode(slide).decode(), slide_hash=hashlib.sha256(slide).hexdigest())
        return calc

    @router.post("/test", dependencies=[Depends(verify_csrf)])
    def personal_test(user=Depends(admin_user), body: PostInput = Depends(read_post), db: Session = Depends(get_db)):
        from .manager_telegram import _available_bot, _subscriber_query, ManagerTelegramLink
        from .order_telegram import organization_bot
        from .telegram_publishing import send_photo

        org = publisher_org(db, user)
        alias = _available_bot(db, org.id)
        link = db.scalar(_subscriber_query(org.id).where(
            ManagerTelegramLink.user_id == user.id, ManagerTelegramLink.bot_username == alias))
        if not alias or not link or not link.chat_id or link.chat_id <= 0:
            raise HTTPException(409, "Подключите Telegram в заявках под этой учётной записью.")
        bot = organization_bot(db, alias, org.id)
        if not bot:
            raise HTTPException(409, "Бот уведомлений недоступен.")
        caption = "Тест · только для вас\n\n" + body.caption
        if len(caption.encode("utf-16-le")) > 2048:
            raise HTTPException(422, "Сократите подпись для тестовой отправки.")
        latest = current_calculation(db, org.id, body.order_id, body.city)
        check_theme(body.winter_until, latest)
        slide = checked_slide(body, latest)
        photo, chat = photo_bytes(body), link.chat_id
        db.commit()
        message_id = send_photo(bot["token"], caption, photo, chat=chat, slide=slide, personal_test=True)
        return {"message_id": message_id}

    @router.post("/publish", dependencies=[Depends(verify_csrf)])
    def publish(response: Response, user=Depends(admin_user), body: PostInput = Depends(read_post),
                db: Session = Depends(get_db)):
        no_cache(response)
        org = publisher_org(db, user)
        if len(body.caption.encode("utf-16-le")) // 2 > 1024:
            raise HTTPException(422, "Подпись к фото должна быть не длиннее 1024 знаков.")
        photo = photo_bytes(body)
        content_hash = post_hash(body, photo)
        receipt = db.get(TelegramChannelPublication, (org.id, content_hash))
        if receipt:
            return receipt_result(receipt)
        token = publishing_token(org)
        if not token:
            raise HTTPException(409, "Подключите бота для публикаций.")
        latest = current_calculation(db, org.id, body.order_id, body.city)
        if not latest["available"] or latest["loan_price"] is None:
            raise HTTPException(409, "Цена или наличие изменились. Проверьте расчёт перед публикацией.")
        if Decimal(body.loan_price) != Decimal(latest["loan_price"]):
            raise HTTPException(409, "Цена в рассрочку изменилась. Обновите расчёт и подтвердите новую сумму.")
        check_theme(body.winter_until, latest)
        slide = checked_slide(body, latest)
        return deliver_post(db, org.id, content_hash, token, body.caption, photo, slide)

    @router.get("/schedule")
    def scheduled(response: Response, user=Depends(admin_user), db: Session = Depends(get_db)):
        no_cache(response)
        publisher_org(db, user)
        rows = db.execute(select(ScheduledPost.id, ScheduledPost.order_id, ScheduledPost.state,
                                 ScheduledPost.due_at, ScheduledPost.result).where(
            ScheduledPost.organization_id == user.organization_id
        ).order_by((ScheduledPost.state == "pending").desc(), ScheduledPost.due_at.desc()).limit(50))
        return {"items": [dict(r._mapping) for r in rows]}

    @router.delete("/schedule/{post_id}", dependencies=[Depends(verify_csrf)])
    def cancel(post_id: int, user=Depends(admin_user), db: Session = Depends(get_db)):
        publisher_org(db, user)
        row = db.scalar(select(ScheduledPost).where(ScheduledPost.id == post_id,
                        ScheduledPost.organization_id == user.organization_id).with_for_update())
        if not row or row.state != "pending":
            raise HTTPException(409, "Публикация уже обрабатывается или снята.")
        db.delete(row)
        db.commit()
        return {"ok": True}

    @router.post("/schedule", dependencies=[Depends(verify_csrf)])
    def schedule(due_at: int, user=Depends(admin_user), body: PostInput = Depends(read_post),
                 db: Session = Depends(get_db)):
        org = publisher_org(db, user)
        if not time.time() < due_at <= time.time()+31*86400:
            raise HTTPException(422, "Выберите время в пределах ближайших 31 дня.")
        if len(body.caption.encode("utf-16-le")) > 2048:
            raise HTTPException(422, "Сократите подпись до 1024 знаков.")
        if not publishing_token(org):
            raise HTTPException(409, "Подключите бота для публикаций.")
        photo = photo_bytes(body)
        digest = post_hash(body, photo)
        if db.get(TelegramChannelPublication, (org.id, digest)):
            raise HTTPException(409, "Пост уже отправлялся. Проверьте канал.")
        data = body.model_dump(exclude={"photo"})
        latest = current_calculation(db, org.id, body.order_id, body.city)
        check_theme(body.winter_until, latest, due_at)
        data["composition"] = verify_draft(db, org.id, data, latest)
        slide = checked_slide(body, latest)
        row = db.scalar(select(ScheduledPost).where(ScheduledPost.content_hash == digest,
                        ScheduledPost.organization_id == org.id).with_for_update())
        if row and row.state != "blocked":
            raise HTTPException(409, "Такая публикация уже запланирована или отправлена.")
        if not row:
            row = ScheduledPost(organization_id=org.id, order_id=body.order_id, content_hash=digest)
            db.add(row)
        row.slide = slide
        row.due_at, row.photo, row.draft, row.state, row.result = due_at, photo, data, "pending", None
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, "Публикация уже запланирована.") from None
        return {"id": row.id, "due_at": due_at}

    return router


def checked_slide(body, latest):
    if not body.slide_hash:
        return None
    slide = post_art.advantages(latest)
    if not slide or hashlib.sha256(slide).hexdigest() != body.slide_hash:
        raise HTTPException(409, "Преимущества изменились. Обновите предпросмотр.")
    return slide


def check_theme(until, latest, due_at=None):
    if until and (until != (latest.get("new_year") or {}).get("until") or (due_at or time.time()) >= until):
        raise HTTPException(409, "Новогодняя тема не действует на дату публикации. Обновите обложку или измените дату.")


def verify_draft(db, org_id, draft, latest=None):
    if draft.get("review") and draft.get("order_id") is None:
        latest = price_snapshot(db, org_id, None, draft["generated"], draft["city"])
    latest = latest or current_calculation(db, org_id, draft["order_id"], draft["city"])
    check_theme(draft.get("winter_until"), latest)
    # Older drafts may contain just one payment option.
    price_fields = [key for key in ("loan_price", "club_price") if key in draft]
    if (not latest["available"] or not price_fields or any(
            latest.get(key) is None or Decimal(latest[key]) != Decimal(draft[key]) for key in price_fields)
            or ("new_year" in draft and latest.get("new_year") != draft["new_year"])):
        raise HTTPException(409, "Изменились цена или наличие. Проверьте расчёт.")
    digest = hashlib.sha256(json.dumps(latest["parts"], sort_keys=True).encode()).hexdigest()
    if draft.get("composition", digest) != digest:
        raise HTTPException(409, "Изменился состав сборки. Подготовьте пост заново.")
    if draft.get("review"):
        from .post_reviews import power_checked
        if not power_checked(db, [latest]):
            raise HTTPException(409, "Не подтверждены требования к блоку питания. Подготовьте пост заново.")
    return digest


def send_scheduled(session_factory=SessionLocal):
    with session_factory() as db:
        db.info["organization_id"] = 1
        now = int(time.time())
        row = db.scalar(select(ScheduledPost).where(ScheduledPost.organization_id == 1,
            ScheduledPost.state == "pending", ScheduledPost.due_at <= now
        ).order_by(ScheduledPost.due_at).with_for_update(skip_locked=True).limit(1))
        if not row:
            return
        try:
            if now - row.due_at > 900:
                raise HTTPException(409, "Время публикации пропущено. Запланируйте заново.")
            if row.draft.get("review"):
                cfg = db.get(post_reviews.Settings, 1)
                if (not cfg or not cfg.chat_id or not cfg.config.get("plan", {}).get("enabled")
                        or cfg.owner_id != row.draft["owner"] or not post_reviews.owner_valid(db, cfg)
                        or not row.draft.get("approved") or row.draft["approved"] >= row.due_at):
                    raise HTTPException(409, "Нет действующего согласования.")
            verify_draft(db, 1, row.draft)
            token = publishing_token(db.get(Organization, 1))
            if not token:
                raise HTTPException(409, "Подключите бота для публикаций.")
            # deliver_post commits the claim before sending. Never repeat an ambiguous send.
            row.state = "sending"
            receipt = deliver_post(db, 1, row.content_hash, token, row.draft["caption"], row.photo, row.slide)
            row.state, row.result = "published", receipt["url"]
        except HTTPException as exc:
            row.state, row.result = "blocked", str(exc.detail)[:500]
        row.photo = row.slide = None
        db.commit()
