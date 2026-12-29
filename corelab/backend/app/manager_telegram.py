"""Personal Telegram subscriptions for the staff order queue."""
import hashlib
import re
import secrets
import time
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .config import get_settings
from .db import get_db
from .mini_integration import BOT_NAME, integration_metadata, telegram_call
from .models import BuildOrderTelegramDelivery, ManagerTelegramLink, MiniAppIntegration, Organization, User


MANAGER_NOTICE_PREFIX = "mgr:"
CALCULATION_FAILURE_NOTICE = "cf"
LINK_TTL = 10 * 60
SUBSCRIBER_ROLES = ("manager", "chief_admin")


def _available_bot(db, organization_id):
    organization = db.get(Organization, organization_id)
    if not organization or not organization.is_active or not organization.mini_app_enabled:
        return None
    info = integration_metadata(db.get(MiniAppIntegration, organization_id), organization_id)
    username = info["bot_username"] or (info["aliases"][0] if len(info["aliases"]) == 1 else None)
    return username if username and BOT_NAME.fullmatch(username) else None


def _subscriber_query(organization_id):
    return (
        select(ManagerTelegramLink)
        .join(User, User.id == ManagerTelegramLink.user_id)
        .where(User.organization_id == organization_id, User.role.in_(SUBSCRIBER_ROLES), User.is_active)
    )


def _admin_origin(request):
    for candidate in (request.headers.get("origin", ""), get_settings().corelab_admin_origin):
        try:
            parsed = urlsplit(candidate)
        except ValueError:
            continue
        if (len(candidate) <= 300 and not any(c.isspace() for c in candidate)
                and parsed.scheme == "https" and parsed.hostname and parsed.username is None and parsed.password is None
                and parsed.path in ("", "/") and not parsed.query and not parsed.fragment):
            return parsed._replace(path="").geturl()
    return None


def _hash(code):
    return hashlib.sha256(code.encode()).hexdigest()


def claim_manager_link(db, organization_id, alias, data):
    code, chat_id = data.get("code"), data.get("chat_id")
    if (not isinstance(code, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{32}", code)
            or type(chat_id) is not int or not 0 < chat_id < 2**52):
        return {"status": "expired"}
    link = db.scalar(_subscriber_query(organization_id).where(
        ManagerTelegramLink.code_hash == _hash(code),
        ManagerTelegramLink.bot_username == alias,
        ManagerTelegramLink.expires_at > int(time.time()),
    ).with_for_update(of=ManagerTelegramLink))
    if link is None or link.chat_id not in (None, chat_id):
        return {"status": "expired"}
    link.chat_id = chat_id
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        return {"status": "occupied"}
    return {"status": "linked"}


def manager_telegram_router(staff_dependency, verify_csrf):
    router = APIRouter(prefix="/api/v1/admin/manager-telegram")

    def subscriber(user=Depends(staff_dependency)):
        if user.role not in SUBSCRIBER_ROLES:
            raise HTTPException(403, "Привязка доступна менеджерам и администраторам компании")
        return user

    @router.get("")
    def status(response: Response, db: Session = Depends(get_db), user=Depends(subscriber)):
        response.headers["Cache-Control"] = "no-store"
        bot = _available_bot(db, user.organization_id)
        link = db.get(ManagerTelegramLink, user.id)
        return {"available": bool(bot), "linked": bool(link and link.chat_id and link.bot_username == bot)}

    @router.post("", dependencies=[Depends(verify_csrf)])
    def start(request: Request, response: Response, db: Session = Depends(get_db), user=Depends(subscriber)):
        bot = _available_bot(db, user.organization_id)
        if not bot:
            raise HTTPException(409, "Для организации нужно подключить бота Telegram")
        db.execute(select(User.id).where(User.id == user.id).with_for_update())
        link = db.get(ManagerTelegramLink, user.id)
        if link and link.chat_id and link.bot_username == bot:
            raise HTTPException(409, "Telegram уже подключён")
        code = secrets.token_urlsafe(24)
        expires_at = int(time.time()) + LINK_TTL
        if link is None:
            link = ManagerTelegramLink(user_id=user.id)
            db.add(link)
        link.bot_username = bot
        link.chat_id = None
        link.code_hash = _hash(code)
        link.expires_at = expires_at
        link.admin_origin = _admin_origin(request)
        db.commit()
        response.headers["Cache-Control"] = "no-store"
        return {"url": f"https://t.me/{bot}?start=manager_{code}", "expires_at": expires_at}

    @router.delete("", dependencies=[Depends(verify_csrf)])
    def disconnect(db: Session = Depends(get_db), user=Depends(subscriber)):
        db.execute(select(User.id).where(User.id == user.id).with_for_update())
        db.execute(delete(ManagerTelegramLink).where(ManagerTelegramLink.user_id == user.id))
        db.commit()
        return {"linked": False}

    return router


def queue_manager_notices(db, order):
    if order.status != "new" or order.assigned_user_id is not None:
        return
    bot = _available_bot(db, order.organization_id)
    if not bot:
        return
    links = db.scalars(_subscriber_query(order.organization_id).where(
        ManagerTelegramLink.chat_id.is_not(None), ManagerTelegramLink.bot_username == bot,
    ))
    due = int(time.time())
    for link in links:
        db.add(BuildOrderTelegramDelivery(
            order_id=order.id, kind=f"{MANAGER_NOTICE_PREFIX}{link.user_id}", due_at=due,
            payload={"user_id": link.user_id, "chat_id": link.chat_id, "alias": bot},
        ))


def send_manager_notice(db, order, payload, token):
    if order.status != "new" or order.assigned_user_id is not None or order.website_order_number:
        return
    link = db.scalar(_subscriber_query(order.organization_id).where(
        ManagerTelegramLink.user_id == payload["user_id"],
        ManagerTelegramLink.chat_id == payload["chat_id"],
        ManagerTelegramLink.bot_username == payload["alias"],
    ))
    if link is None:
        return
    snapshot = order.snapshot
    city = snapshot.get("city")
    total = f'{snapshot["total"]:,.2f}'.removesuffix(".00").replace(",", " ").replace(".", ",")
    text = [f"Новая заявка №{order.id}"]
    if city:
        text.append(f"Город сборки — {city}")
    if snapshot.get("intercityDelivery"):
        text.append("Доставка в другой город")
    text.append(f"Сумма — {total} ₸")
    request = {"chat_id": link.chat_id, "text": "\n".join(text)}
    if link.admin_origin:
        request["reply_markup"] = {"inline_keyboard": [[{
            "text": "Открыть заявку", "url": f"{link.admin_origin}/admin/orders?order={order.id}",
        }]]}
    telegram_call(token, "sendMessage", request)


def _failure_subscriber(db, organization_id, alias):
    return db.scalar(_subscriber_query(organization_id).where(
        User.username == "over_admin", ManagerTelegramLink.bot_username == alias,
        ManagerTelegramLink.chat_id > 0,
    ))


def queue_calculation_failure_notice(db, order, attempt, reason, now):
    if order.organization_id != 1:
        return
    alias = _available_bot(db, order.organization_id)
    link = _failure_subscriber(db, order.organization_id, alias) if alias else None
    if link is None:
        return
    kind = f"{CALCULATION_FAILURE_NOTICE}:{attempt}"
    # The calculation row is already locked by the caller.
    existing = db.scalar(select(BuildOrderTelegramDelivery.id).where(
        BuildOrderTelegramDelivery.order_id == order.id, BuildOrderTelegramDelivery.kind == kind,
    ))
    if existing is None:
        db.add(BuildOrderTelegramDelivery(order_id=order.id, kind=kind, due_at=now,
            payload={"alias": alias, "chat_id": link.chat_id, "user_id": link.user_id,
                     "city": order.snapshot.get("city"), "reason": reason}))


def send_calculation_failure_notice(db, order, payload, token):
    link = _failure_subscriber(db, order.organization_id, payload["alias"])
    if link is None or link.user_id != payload["user_id"] or link.chat_id != payload["chat_id"]:
        return
    from .calculation_tracking import NO_FIT, UNFINISHED
    reason = payload["reason"]
    ready_estimate = reason == "budget_too_low" and order.snapshot.get("tracking", {}).get("step") == "ready"
    status = ("Минимальная сборка рассчитана" if ready_estimate else "Не удалось подобрать" if reason in NO_FIT else
              "Расчёт не завершён" if reason in UNFINISHED else "Ошибка расчёта")
    text = [f"{status} · №{order.id}"]
    if payload.get("city"):
        text.append(f"Город — {payload['city']}")
    reason_label = {"budget_too_low": "Сборка дороже бюджета",
                    "requirements_unmet": "Не удалось подтвердить обязательные условия"}.get(reason, reason)
    text.append(f"Причина — {reason_label}")
    request = {"chat_id": link.chat_id, "text": "\n".join(text)}
    if link.admin_origin:
        request["reply_markup"] = {"inline_keyboard": [[{
            "text": "Открыть заявку", "url": f"{link.admin_origin}/admin/orders?order_id={order.id}",
        }]]}
    telegram_call(token, "sendMessage", request)
