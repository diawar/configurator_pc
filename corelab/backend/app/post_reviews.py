"""Single-owner Telegram approval for daily OVER posts. No client messages or contacts."""
import hashlib
import json
import logging
import subprocess
import secrets
import time
from pathlib import Path
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Literal

from fastapi import Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import select, or_

from .db import get_db, SessionLocal
from .models import BuildOrder, Organization, PostReviewSettings as Settings, ScheduledPost, User
from .mini_integration import telegram_call
from .mini_views import no_cache
from .order_views import TRACKING_STATUS
from .post_case import case_url, first_photo
from .post_art import advantages, specs, money, TITLES
from .post_cover import render_cover
from .telegram_publishing import publishing_token, send_photo, APP_BUTTON, PUBLISHER

log = logging.getLogger(__name__)

KZ = timezone(timedelta(hours=5))
DAY = 86400
DEFAULTS = [450000, 200000, 650000, 850000, 1000000, 2000000, 0]
TYPES = ["gaming", "office", "gaming", "creative", "gaming", "gaming", "any"]


DEFAULT_POST_CITY = "Алматы"


class Plan(BaseModel):
    enabled: bool = False
    layout: Literal["auto", "studio", "arena", "specs"] = "auto"
    city: str = Field(default=DEFAULT_POST_CITY, pattern="^(Астана|Алматы|Павлодар)$")
    at: str = Field(default="19:00", pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    budgets: list[int] = Field(default_factory=lambda: DEFAULTS.copy(), min_length=7, max_length=7)
    types: list[str] = Field(default_factory=lambda: TYPES.copy(), min_length=7, max_length=7)


class PreparePost(BaseModel):
    order_id: int | None = Field(default=None, ge=1)


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def locked(db):
    return db.scalar(select(Settings).where(Settings.organization_id == 1).with_for_update())


def owner_valid(db, cfg):
    user = db.get(User, cfg.owner_id)
    return bool(user and user.is_active and user.role in ("chief_admin", "platform_admin")
                and (user.organization_id == 1 or user.role == "platform_admin"))


def invalidate(db):
    for row in db.scalars(select(ScheduledPost).where(
            ScheduledPost.organization_id == 1, ScheduledPost.state.in_(["review", "pending"]),
            ScheduledPost.draft["review"].astext.is_not(None)).with_for_update()):
        row.state, row.result = "blocked", "Настройки согласования изменились."
        row.photo = row.slide = None


def routes(router, admin, csrf):
    def check(user):
        if user.organization_id != 1:
            raise HTTPException(404)

    @router.get("/automation")
    def status(response: Response, user=Depends(admin), db=Depends(get_db)):
        check(user)
        no_cache(response)
        cfg = db.get(Settings, 1)
        mine = not cfg or cfg.owner_id == user.id
        data = cfg.config if cfg else {}
        return {"mine": mine, "linked": bool(cfg and cfg.chat_id and mine),
                "plan": data.get("plan", Plan().model_dump()), "notice": data.get("notice", "")}

    @router.post("/automation/link", dependencies=[Depends(csrf)])
    def link(response: Response, user=Depends(admin), db=Depends(get_db)):
        check(user)
        no_cache(response)
        if not publishing_token(db.get(Organization, 1)):
            raise HTTPException(409, "Сначала подключите бота публикаций.")
        cfg = locked(db)
        now = int(time.time())
        if cfg and (cfg.chat_id or (cfg.owner_id != user.id and cfg.config.get("expires", 0) > now)):
            raise HTTPException(409, "Согласование уже закреплено за администратором.")
        if not cfg:
            cfg = Settings(organization_id=1, owner_id=user.id)
            db.add(cfg)
        code = secrets.token_urlsafe(24)
        cfg.owner_id = user.id
        cfg.config = {"code": digest(code), "expires": now + 600}
        db.commit()
        return {"url": f"https://t.me/{PUBLISHER}?start={code}"}

    @router.put("/automation", dependencies=[Depends(csrf)])
    def save(body: Plan, user=Depends(admin), db=Depends(get_db)):
        check(user)
        cfg = locked(db)
        if not cfg or cfg.owner_id != user.id or not cfg.chat_id:
            raise HTTPException(403, "Привяжите свой Telegram.")
        if any(v not in (*TITLES, "any", "off") for v in body.types) or any(
                not 0 <= v <= 100_000_000 for v in body.budgets):
            raise HTTPException(422, "Проверьте дни и бюджеты.")
        plan = body.model_dump()
        if cfg.config.get("plan") != plan:
            invalidate(db)
            cfg.config = {**cfg.config, "plan": plan, "preparing": None, "busy_until": 0, "notice": "Настройки сохранены.", "request": False}
        db.commit()
        return {"ok": True}

    @router.delete("/automation", dependencies=[Depends(csrf)])
    def unlink(user=Depends(admin), db=Depends(get_db)):
        check(user)
        cfg = locked(db)
        if not cfg or cfg.owner_id != user.id:
            raise HTTPException(403)
        invalidate(db)
        db.delete(cfg)
        db.commit()
        return {"ok": True}

    @router.post("/automation/prepare", dependencies=[Depends(csrf)])
    def prepare(body: PreparePost | None = None, user=Depends(admin), db=Depends(get_db)):
        check(user)
        cfg = locked(db)
        if not cfg or cfg.owner_id != user.id or not cfg.chat_id or not cfg.config.get("plan", {}).get("enabled"):
            raise HTTPException(409, "Сначала включите расписание.")
        cfg.config = {**cfg.config, "request": True, "requested_order_id": body.order_id if body is not None else None,
                      "notice": "Проверяем ближайший пост."}
        db.commit()
        return {"ok": True}


def slot(plan, now):
    current = datetime.fromtimestamp(now, KZ)
    hour, minute = map(int, plan.at.split(":"))
    target = current.replace(hour=hour, minute=minute, second=0, microsecond=0)
    for i in range(8):
        day = target + timedelta(days=i)
        if day.timestamp() > now and plan.types[day.weekday()] != "off":
            return int(day.timestamp()), day.weekday()
    return None


def signature(calc):
    data = specs(calc)
    identity = [data["cpu"], data["gpu"]] if data["cpu"] or data["gpu"] else sorted(p["sku"] for p in calc["parts"])
    return digest(json.dumps(identity, sort_keys=True))



def slot_posts(db, due, *, lock=False):
    query = select(ScheduledPost).where(
        ScheduledPost.organization_id == 1, ScheduledPost.due_at == due,
        ScheduledPost.state.in_(["pending", "review", "published", "sending"]),
    )
    return db.scalars(query.with_for_update() if lock else query).all()


def replacing(post, order_id, owner_id):
    return (order_id is not None and post.order_id == order_id
            and post.state in ("pending", "review") and bool(post.draft.get("review"))
            and post.draft.get("owner") == owner_id)


def recent_rigs(db, now):
    rows = db.execute(select(ScheduledPost.state, ScheduledPost.draft).where(
        ScheduledPost.organization_id == 1, ScheduledPost.due_at >= now - 14 * DAY,
        ScheduledPost.state.in_(["pending", "published", "review", "sending", "rejected"])))
    return {draft.get("composition") if state == "rejected" else draft.get("rig")
            for state, draft in rows}


def repeated(calc, used):
    return signature(calc) in used or digest(json.dumps(calc["parts"], sort_keys=True)) in used


def build_script():
    script = Path("/performance/post-build.cjs")
    if not script.exists() and len(Path(__file__).resolve().parents) > 3:
        script = Path(__file__).resolve().parents[3] / "tools/post-build.cjs"
    return str(script)


def power_checked(db, options):
    from .mini_views import builder_product_feed
    if not options:
        return []
    skus = {str(p["sku"]) for calc in options for p in calc["parts"]}
    try:
        feed = builder_product_feed(db, 1, db.get(Organization, 1), skus)
        request = {"feed": feed, "checkParts": [calc["parts"] for calc in options]}
        run = subprocess.run(["node", "--max-old-space-size=512", build_script()],
                             input=json.dumps(request, ensure_ascii=False).encode(),
                             capture_output=True, timeout=12, check=True)
        approved = json.loads(run.stdout)
        if isinstance(approved, list) and len(approved) == len(options):
            return [calc for calc, ok in zip(options, approved) if ok is True]
    except (ValueError, OSError, subprocess.SubprocessError, HTTPException):
        return []
    return []


def choose(db, plan, weekday, now, links, order_id=None):
    from .telegram_posts import current_calculation, READY_TRACKING
    used = recent_rigs(db, now)
    purpose, budget = plan.types[weekday], plan.budgets[weekday]
    query = select(BuildOrder.id).where(
        BuildOrder.organization_id == 1, BuildOrder.status != "cancelled",
        or_(TRACKING_STATUS.in_(READY_TRACKING), TRACKING_STATUS.is_(None)),
        BuildOrder.snapshot["parts"][0].is_not(None))
    if order_id is not None:
        query = query.where(BuildOrder.id == order_id)
    if purpose != "any":
        from .telegram_posts import PURPOSES
        query = query.where(BuildOrder.snapshot["purpose"].astext.in_([k for k,v in PURPOSES.items() if v == purpose]))
    options = []
    for oid in db.scalars(query.order_by(BuildOrder.id.desc()).limit(40)):
        try:
            calc = current_calculation(db, 1, oid, plan.city)
        except HTTPException as exc:
            if exc.status_code in (404, 422):
                continue
            raise
        if not calc["available"] or not calc["loan_price"] or (order_id is None and repeated(calc, used)):
            continue
        data = specs(calc)
        if not data["cpu"] or (calc["purpose"] == "gaming" and not data["gpu"]):
            continue
        amount = Decimal(calc["loan_price"])
        if amount > 0 and (not budget or amount <= budget) and case_url(calc, links):
            options.append(calc)
        if len(options) >= 8:
            break
    return sorted(power_checked(db, options), key=lambda c: Decimal(c["loan_price"]), reverse=bool(budget))


def generate_post(db, plan, weekday, links):
    from .mini_views import builder_product_feed
    from .telegram_posts import PURPOSES, price_snapshot
    budget, kind = plan.budgets[weekday], plan.types[weekday]
    used = recent_rigs(db, time.time())
    feed = builder_product_feed(db, 1, db.get(Organization, 1), None)
    db.commit()  # Release the connection during selection and photo retrieval.
    feed["items"] = [item for item in feed["items"] if item["category"] != "Корпуса"
                     or case_url({"parts": [{"sku": item["skuOver"], "name": item["name"],
                                            "category": item["category"]}]}, links)]
    script = build_script()
    deadline = time.monotonic() + 80
    reason = "Не удалось подобрать совместимую сборку из доступных товаров."
    for purpose, key in PURPOSES.items():
        if kind not in (key, "any"):
            continue
        for _ in range(3):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return None, None, reason
            payload = {"feed": feed, "city": plan.city, "budget": budget, "purpose": purpose}
            result = subprocess.run(["node", "--max-old-space-size=512", str(script)],
                                    input=json.dumps(payload, ensure_ascii=False).encode(),
                                    capture_output=True, timeout=remaining, check=True)
            snapshot = json.loads(result.stdout)
            if not snapshot.get("parts"):
                if snapshot.get("code") == "over_budget":
                    reason = f"Подобранная сборка превышает бюджет {budget:,} ₸.".replace(",", " ")
                break
            calc = price_snapshot(db, 1, None, snapshot, plan.city)
            db.commit()
            if not calc["available"] or not calc["loan_price"] or not calc["club_price"]:
                return None, None, "Не удалось подтвердить наличие и обе цены новой сборки."
            if budget and Decimal(calc["loan_price"]) > budget:
                reason = "После проверки цен сборка превышает бюджет."
                break
            data = specs(calc)
            if not data["cpu"] or (key == "gaming" and not data["gpu"]):
                break
            if repeated(calc, used):
                reason = "Такая связка уже предлагалась за последние 14 дней."
                exclude = "Видеокарты" if data["gpu"] else "Процессоры"
            else:
                found, image = first_photo([calc], links)
                if found:
                    calc["generated"] = snapshot
                    return calc, image, ""
                reason = "Для новой сборки не удалось загрузить фото корпуса."
                exclude = "Корпуса"
            blocked = {part["sku"] for part in calc["parts"] if part["category"] == exclude}
            feed["items"] = [item for item in feed["items"] if item["skuOver"] not in blocked]
    return None, None, reason


def create_review(db, cfg, calc, due, image, layout="auto"):
    winter_until = (calc.get("new_year") or {}).get("until", 0)
    festive = due < winter_until
    # The quoted club price includes today's promotion. Do not advertise it for
    # a publication slot after the promotion has expired.
    club_price = calc.get("club_price") if not winter_until or festive else None
    artwork = {**calc, "club_price": club_price}
    photo = render_cover(artwork, image, layout=layout, festive=festive)
    slide = advantages(calc)
    title = TITLES.get(calc["purpose"], "Готовый ПК")
    description = "\n".join("• " + p["name"] + (f' × {p["quantity"]}' if p["quantity"] > 1 else "")
                            for p in calc["parts"])
    suffix = f'\n\nЦена в рассрочку · {calc["city"]} — {money(calc["loan_price"])}'
    if club_price is not None:
        suffix += f'\nКлубная цена при полной оплате — {money(club_price)}'
        if festive:
            promo = calc["new_year"]
            suffix += f' (новогодняя скидка −{promo["percent"]}% уже включена)'
    caption = title + "\n\n" + description + suffix
    if len(caption.encode("utf-16-le")) > 2048:
        data = specs(calc)
        caption = title + "\n\n" + " · ".join(filter(None, [data["cpu"], data["gpu"]]))[:300] + suffix
    review = secrets.token_hex(12)
    draft = {"review": review, "owner": cfg.owner_id, "rig": signature(calc), "order_id": calc["id"],
             "city": calc["city"], "layout": layout, "caption": caption, "loan_price": calc["loan_price"],
             "composition": digest(json.dumps(calc["parts"], sort_keys=True))}
    if club_price is not None:
        draft["club_price"] = club_price
    if calc.get("generated"):
        draft["generated"] = calc["generated"]
    if festive:
        draft["new_year"] = calc["new_year"]
        draft["winter_until"] = winter_until
    row = ScheduledPost(organization_id=1, order_id=calc["id"], content_hash=hashlib.sha256(
        review.encode() + caption.encode() + photo + (slide or b"")).hexdigest(), due_at=due, state="review",
        draft=draft, photo=photo, slide=slide)
    db.add(row)
    return row


def private_sender(message):
    chat = message.get("chat", {})
    uid = message.get("from", {}).get("id")
    return uid if chat.get("type") == "private" and type(uid) is int and uid > 0 and chat.get("id") == uid else None


def decision(db, cfg, query, now):
    from .telegram_posts import verify_draft
    msg = query.get("message", {})
    if not cfg.chat_id or cfg.chat_id != private_sender({**msg, "from": query.get("from", {})}):
        return "Нет доступа."
    action, _, code = query.get("data", "").partition(":")
    if action not in ("yes", "no") or len(code) != 24:
        return "Недействительная кнопка."
    row = db.scalar(select(ScheduledPost).where(
        ScheduledPost.organization_id == 1, ScheduledPost.draft["review"].astext == code,
        ScheduledPost.state == "review").with_for_update())
    if (not row or row.draft["owner"] != cfg.owner_id or not cfg.config.get("plan", {}).get("enabled")
            or not msg.get("message_id") or row.draft.get("message") != msg["message_id"]):
        return "Запрос закрыт."
    if action == "no":
        row.state, result = "rejected", "Отклонено. В канал не отправлено."
    elif now >= row.due_at:
        row.state, result = "expired", "Время согласования истекло."
    else:
        try:
            verify_draft(db, 1, row.draft)
            row.state = "pending"
            row.draft = {**row.draft, "approved": now}
            result = "Одобрено на " + datetime.fromtimestamp(row.due_at, KZ).strftime("%d.%m в %H:%M") + " по Астане."
        except HTTPException:
            row.state, result = "blocked", "Сборка изменилась или недоступна. Подготовьте новую."
    if row.state != "pending":
        row.photo = row.slide = None
    row.result = result
    cfg.config = {**cfg.config, "notice": result}
    return result


def review_tick(session_factory=SessionLocal):
    with session_factory() as db:
        db.info["organization_id"] = 1
        cfg = db.scalar(select(Settings).where(Settings.organization_id == 1).with_for_update(skip_locked=True))
        now = int(time.time())
        if not cfg or not owner_valid(db, cfg):
            return
        if not cfg.chat_id and cfg.config.get("expires", 0) <= now:
            return
        org = db.get(Organization, 1)
        token = publishing_token(org)
        if not org.is_active or not token:
            return
        updates = telegram_call(token, "getUpdates", {"timeout": 0, "limit": 20,
            "allowed_updates": ["message", "callback_query"], "offset": cfg.config.get("offset", 0)})
        for update in updates:
            cfg.config = {**cfg.config, "offset": update["update_id"] + 1}
            message = update.get("message", {})
            sender = private_sender(message)
            command, _, code = message.get("text", "").partition(" ")
            if (not cfg.chat_id and sender and command == "/start" and cfg.config.get("expires", 0) > now
                    and secrets.compare_digest(digest(code), cfg.config.get("code", ""))):
                cfg.chat_id = sender
                cfg.config = {"offset": cfg.config["offset"], "notice": "Telegram подключён."}
                db.commit()
                telegram_call(token, "sendMessage", {"chat_id": sender, "text": "Telegram подключён. Включите расписание в админке OVER."})
                return
            query = update.get("callback_query")
            if query:
                result = decision(db, cfg, query, now)
                db.commit()
                telegram_call(token, "answerCallbackQuery", {"callback_query_id": query["id"], "text": result, "show_alert": True})
                if result not in ("Нет доступа.", "Запрос закрыт.", "Недействительная кнопка."):
                    telegram_call(token, "editMessageText", {"chat_id": cfg.chat_id,
                        "message_id": query["message"]["message_id"], "text": result})
                return
        plan = Plan.model_validate(cfg.config.get("plan", {}))
        if not cfg.chat_id or not plan.enabled:
            db.commit()
            return
        expired = db.scalar(select(ScheduledPost).where(ScheduledPost.organization_id == 1,
            ScheduledPost.state == "review", ScheduledPost.due_at <= now).with_for_update(skip_locked=True))
        if expired:
            expired.state, expired.result = "expired", "Нет подтверждения к назначенному времени."
            expired.slide = expired.photo = None
            cfg.config = {**cfg.config, "notice": expired.result}
        target = slot(plan, now)
        requested = cfg.config.get("request")
        order_id = cfg.config.get("requested_order_id") if requested else None
        if not target:
            if requested:
                cfg.config = {**cfg.config, "request": False, "notice": "Выберите хотя бы один день."}
            db.commit()
            return
        if not requested and target[0] - now > 7200:
            db.commit()
            return
        due, weekday = target
        if not requested and cfg.config.get("last") == due:
            db.commit()
            return
        if any(not replacing(post, order_id, cfg.owner_id) for post in slot_posts(db, due)):
            cfg.config = {**cfg.config, "request": False, "last": due, "notice": "На это время уже есть пост."}
            db.commit()
            return
        chat = cfg.chat_id
        if cfg.config.get("busy_until", 0) > now:
            db.commit()
            return
        links = org.product_links
        options = choose(db, plan, weekday, now, links, order_id)
        nonce = secrets.token_hex(12)
        cfg.config = {**cfg.config, "busy_until": now + 240, "preparing": nonce,
                      "notice": "Подбираем фото корпуса."}
        db.commit()
        calc, image = first_photo(options, links)
        notice = "Нет подходящей сборки в наличии с доступным фото корпуса. Пост не создан."
        if not calc and order_id is None:
            cfg = locked(db)
            if not cfg or cfg.config.get("preparing") != nonce:
                return
            cfg.config = {**cfg.config, "notice": "Подбираем новую сборку для публикации."}
            db.commit()
            try:
                calc, image, notice = generate_post(db, plan, weekday, links)
            except subprocess.CalledProcessError as exc:
                log.error("Editorial builder exited %s: %s", exc.returncode, exc.stderr[-1200:])
                notice = "Не удалось запустить подбор комплектующих. Пост не создан."
            except subprocess.TimeoutExpired:
                notice = "Превышено время подбора комплектующих. Пост не создан."
            except (OSError, ValueError, subprocess.SubprocessError, HTTPException):
                db.rollback()
                log.exception("Could not generate an editorial build")
                notice = "Ошибка при подборе новой сборки. Пост не создан."
        db.expire_all()
        cfg = locked(db)
        if not cfg or cfg.config.get("preparing") != nonce or cfg.chat_id != chat or not owner_valid(db, cfg):
            return
        cfg.config = {**cfg.config, "busy_until": 0, "preparing": None}
        existing = slot_posts(db, due, lock=True)
        if due <= time.time() or any(not replacing(post, order_id, cfg.owner_id) for post in existing):
            cfg.config = {**cfg.config, "request": False, "notice": "Время публикации уже недоступно."}
            db.commit()
            return
        if not calc:
            cfg.config = {**cfg.config, "request": False, "notice": notice, "last": due}
            db.commit()
            telegram_call(token, "sendMessage", {"chat_id": chat, "text": notice})
            return
        try:
            row = create_review(db, cfg, calc, due, image, plan.layout)
        except (OSError, ValueError, subprocess.SubprocessError):
            log.exception("Could not render scheduled Telegram cover for calculation %s", calc["id"])
            cfg.config = {**cfg.config, "request": False, "last": due, "notice": "Не удалось подготовить обложку."}
            db.commit()
            return
        for previous in existing:
            previous.state, previous.result = "blocked", "Отправлена новая версия на согласование."
            previous.photo = previous.slide = None
        cfg.config = {**cfg.config, "request": False, "last": due, "notice": "Отправка на согласование."}
        db.flush()
        row_id, code = row.id, row.draft["review"]
        caption, photo, slide = row.draft["caption"], row.photo, row.slide
        db.commit()
        try:
            send_photo(token, caption, photo, chat=chat, slide=slide)
            date = datetime.fromtimestamp(due, KZ).strftime("%d.%m в %H:%M")
            reply = telegram_call(token, "sendMessage", {"chat_id": chat,
                "text": f"Опубликовать в @over_shop_kz {date} по Астане? Без подтверждения пост не выйдет.",
                "reply_markup": {"inline_keyboard": [[APP_BUTTON], [{"text": "Одобрить", "callback_data": "yes:" + code},
                    {"text": "Отклонить", "callback_data": "no:" + code}]]}})
            message_id = reply["message_id"]
        except HTTPException:
            message_id = None
        db.expire_all()
        cfg = locked(db)
        row = db.get(ScheduledPost, row_id, with_for_update=True)
        if cfg and row and row.state == "review":
            if message_id:
                row.draft = {**row.draft, "message": message_id}
                notice = "Ждём решения в Telegram."
            else:
                notice = "Не удалось отправить предпросмотр. Подготовьте пост повторно."
                row.state, row.result = "blocked", notice
                row.slide = row.photo = None
            cfg.config = {**cfg.config, "notice": notice}
            db.commit()
