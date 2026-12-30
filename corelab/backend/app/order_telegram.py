"""Telegram delivery of the saved PDF, independent of checkout latency."""
import json
import logging
import time
from datetime import datetime, timezone
from types import SimpleNamespace

from .customer_wishes import visible_snapshot
from cryptography.fernet import InvalidToken
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from .db import SessionLocal
from .manager_telegram import (
    CALCULATION_FAILURE_NOTICE, MANAGER_NOTICE_PREFIX, send_calculation_failure_notice, send_manager_notice,
)
from .mini_auth import validate_init_data
from .mini_integration import bot_entry, integration_metadata, telegram_order_document
from .models import BuildOrder, BuildOrderTelegramDelivery, MiniAppIntegration, Organization
from .order_pdf import render_order_pdf

logger = logging.getLogger(__name__)
RETRY_DELAYS = (15, 60, 300)


class TelegramDeliveryInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    init_data: str = Field(min_length=1, max_length=8192)
    alias: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_]{1,32}$")


def organization_bot(db, alias, organization_id):
    try:
        bot = bot_entry(db, alias)
    except (InvalidToken, ValueError):
        logger.warning("Telegram credentials unavailable for organization %s", organization_id)
        return None
    return bot if bot and bot.get("organization_id") in (None, organization_id) else None


def queue_telegram_delivery(db, order, delivery, *, calculation_only=False, resume_link=None):
    if delivery is None:
        return
    organization_id = order.organization_id
    metadata = integration_metadata(db.get(MiniAppIntegration, organization_id), organization_id)
    aliases = metadata["aliases"]
    alias = delivery.alias or metadata["bot_username"] or (aliases[0] if len(aliases) == 1 else None)
    if alias not in aliases:
        return
    bot = organization_bot(db, alias, organization_id)
    if not bot:
        return
    try:
        data = validate_init_data(delivery.init_data, bot["token"], max_age=3600)
    except HTTPException:
        return
    db.add(BuildOrderTelegramDelivery(
        order_id=order.id, kind="calculation" if calculation_only else "order", due_at=int(time.time()),
        payload={"alias": alias, "chat_id": json.loads(data["user"])["id"], "snapshot": visible_snapshot(order.snapshot),
                 "payment_method": order.payment_method, "resume_link": resume_link},
    ))


def deliver_pending_order(session_factory=SessionLocal, *, now=time.time):
    with session_factory() as db:
        delivery = db.scalar(select(BuildOrderTelegramDelivery)
                             .where(BuildOrderTelegramDelivery.due_at <= int(now()))
                             .order_by(BuildOrderTelegramDelivery.due_at, BuildOrderTelegramDelivery.id)
                             .with_for_update(skip_locked=True).limit(1))
        if delivery is None:
            return
        order = db.get(BuildOrder, delivery.order_id)
        org = db.get(Organization, order.organization_id)
        payload = delivery.payload
        bot = organization_bot(db, payload["alias"], order.organization_id)
        manual = delivery.kind == "staff_pdf"
        sent = False
        delivery.attempts += 1
        if org and org.is_active and order.status != "cancelled" and bot:
            try:
                if manual:
                    expires = datetime.fromisoformat(payload["snapshot"]["expiresAt"].replace("Z", "+00:00"))
                    if expires <= datetime.fromtimestamp(now(), timezone.utc):
                        raise HTTPException(409, "Quote expired")
                    saved = SimpleNamespace(id=payload["source_id"], snapshot=payload["snapshot"],
                                            payment_method=payload["payment_method"])
                    pdf = render_order_pdf(saved, org, calculation_only=True)
                    telegram_order_document(bot["token"], payload["chat_id"], saved.id, payload["caption"], pdf)
                    sent = True
                elif delivery.kind.startswith(CALCULATION_FAILURE_NOTICE + ":"):
                    send_calculation_failure_notice(db, order, payload, bot["token"])
                elif delivery.kind.startswith(MANAGER_NOTICE_PREFIX):
                    send_manager_notice(db, order, payload, bot["token"])
                else:
                    calculation_only = delivery.kind == "calculation"
                    saved = SimpleNamespace(id=order.id, snapshot=payload["snapshot"], payment_method=payload["payment_method"])
                    pdf = render_order_pdf(saved, org, calculation_only=calculation_only, resume_link=payload["resume_link"])
                    caption = f"Расчёт №{order.id} сохранён." if calculation_only else f"Заявка №{order.id} сохранена."
                    club = saved.snapshot.get("clubPricing") or {}
                    promo = club.get("promotion")
                    if promo:
                        from .order_pdf import money
                        from .organization_operations import promotion_deadline_text
                        badge = "🎄 " if promo.get("theme") == "new_year" else ""
                        caption += (f'\n{badge}{promo["name"]} · −{promo["percent"]}% от клубной цены до {promotion_deadline_text(promo)}.'
                                    f'\nПри полной оплате со скидкой — {money(club["total"])}.')
                    telegram_order_document(bot["token"], payload["chat_id"], order.id, caption, pdf)
            except HTTPException as error:
                attempt = delivery.attempts - payload.get("initial_attempts", 0)
                if (error.status_code == 429 or not manual and error.status_code >= 500) and attempt <= len(RETRY_DELAYS):
                    delivery.due_at = int(now()) + RETRY_DELAYS[attempt - 1]
                    db.commit()
                    return
                logger.warning("Telegram delivery failed for order %s (HTTP %s)", order.id, error.status_code)
            except Exception as error:
                logger.warning("Telegram delivery failed for order %s (%s)", order.id, type(error).__name__)
        delivery.payload = {"state": "sent" if sent else "error", "source_id": payload["source_id"]} if manual else None
        delivery.due_at = None
        db.commit()
