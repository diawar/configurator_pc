"""Internal signed checkout ingestion and tenant-scoped manager queue. No AI calls."""
from datetime import datetime, timezone
from decimal import Decimal
from cryptography.fernet import InvalidToken
import hashlib
import hmac
import json
import re
import time
from typing import Literal
from urllib.parse import quote, urlencode, urlsplit, urlunsplit
from uuid import uuid4
from .data_encryption import decrypt, encrypt
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import and_, case, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from .app_brand import APP_NAME
from .config import get_settings
from .calculation_tracking import AUTOMATIC_CALCULATION, BUILD_STATUSES, automatic_status, order_progress, record_calculation
from .customer_wishes import visible_snapshot
from .db import get_db
from .dialogue_views import _authenticated
from .manager_telegram import queue_manager_notices
from .mini_integration import public_url
from .models import BuildOrder, BuildOrderContact, BuildOrderTelegramDelivery, MiniAppIntegration, Organization, AuditLog, User
from .order_telegram import TelegramDeliveryInput, organization_bot, queue_telegram_delivery
from .request_body import read_bounded_body
from .bitrix_orders import COMMENT_CONSENT, enqueue as enqueue_bitrix, export_summary
from .models import BitrixOrderExport

PAYMENTS = ('В рассрочку','Рассрочка Kaspi', 'Удалённая оплата Kaspi', 'Удалённая оплата картой')
ManagerPayment = Literal['В рассрочку','Рассрочка Kaspi','Удалённая оплата Kaspi','Удалённая оплата картой']
CONSENT_VERSION = 'order-contact-v1'
SITE_CONSENT_VERSION = 'order-site-v1'
MANAGER_ORDER = 'quote-v1;' + CONSENT_VERSION
MANAGER_ORDERS = (MANAGER_ORDER, 'quote-v1;' + COMMENT_CONSENT)
WEBSITE_HANDOFF = 'quote-v1;' + SITE_CONSENT_VERSION
OVER_SHOP_PAYMENT = 'Оплата на сайте OVER'
RESUME_TOKEN = r'^[a-f0-9]{32}\.[a-f0-9]{32}$'
OVER_SHOP_CONFIG_URL = r'https://over-shop\.kz/konfigurator/\?b=[a-z_]+-[1-9]\d*(?:\.[a-z_]+-[1-9]\d*)*'
CALCULATION_CONSENT_VERSION = 'calculation-only-v1'
SAVED_CALCULATION = 'quote-v1;' + CALCULATION_CONSENT_VERSION
TRACKING_STATUS = case(
    (BuildOrder.status == 'cancelled', None),
    (BuildOrder.website_order_number.is_not(None), 'website_order_placed'),
    (BuildOrder.consent_version == SAVED_CALCULATION, 'calculation_only'),
    (BuildOrder.consent_version == AUTOMATIC_CALCULATION, automatic_status()),
    (BuildOrder.payment_method == OVER_SHOP_PAYMENT, 'website_handoff'),
    else_=None,
)
TRACKING_VALUES = {'calculation_only', 'website_handoff', 'website_order_placed'} | BUILD_STATUSES
OVER_SHOP_UTM = {
    'utm_source': 'over_miniapp',
    'utm_medium': 'referral',
    'utm_campaign': 'pc_configurator',
}

class OrderContactInput(BaseModel):
    model_config=ConfigDict(extra='forbid')
    name: str | None = Field(default=None,min_length=1,max_length=100)
    contact: str | None = Field(default=None,min_length=5,max_length=120)
    consent: Literal[True] | None = None

    @field_validator('name','contact')
    @classmethod
    def clean(cls,value):
        if value is None: return None
        value=value.strip()
        if not value or any(ord(c)<32 for c in value): raise ValueError('Invalid contact')
        return value

    @field_validator('contact')
    @classmethod
    def contact_format(cls,value):
        if value is None: return None
        phone=re.fullmatch(r'[+\d\s()\-]+',value) and 10<=len(re.sub(r'\D','',value))<=15
        email=re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+',value)
        if not (phone or email): raise ValueError('Телефон или email')
        return value

class ManagerResumeInput(OrderContactInput):
    name: str = Field(min_length=1,max_length=100)
    contact: str = Field(min_length=5,max_length=120)
    consent: Literal[True]
    payment_method: ManagerPayment
    consent_version: Literal[CONSENT_VERSION,COMMENT_CONSENT] = CONSENT_VERSION

class OrderInput(OrderContactInput):
    idempotency_key: str = Field(pattern=r'^[a-f0-9]{48,64}$')
    build_consent: Literal[True]
    consent_version: Literal[CONSENT_VERSION,COMMENT_CONSENT,SITE_CONSENT_VERSION,CALCULATION_CONSENT_VERSION]
    payment_method: ManagerPayment | Literal[OVER_SHOP_PAYMENT]
    snapshot: dict
    intent_hash: str = Field(pattern=r'^[a-f0-9]{64}$')
    quote_hash: str | None = Field(default=None, pattern=r'^[a-f0-9]{64}$')
    telegram: TelegramDeliveryInput | None = None

    @field_validator('snapshot')
    @classmethod
    def verified_snapshot(cls,s):
        if len(json.dumps(s))>64000: raise ValueError('Snapshot too large')
        parts=s.get('parts',[])
        def cents(value):
            if type(value) not in (int, float) or not 0 < value <= 10**13:
                raise ValueError('Invalid price')
            amount = Decimal(str(value)) * 100
            if amount != amount.to_integral_value():
                raise ValueError('Invalid price precision')
            return int(amount)
        if not isinstance(parts, list) or not 1 <= len(parts) <= 40:
            raise ValueError('Invalid quote')
        total_cents = cents(s.get('total'))
        if any(not isinstance(p, dict) or type(p.get('quantity')) is not int or not 1 <= p['quantity'] <= 20 for p in parts):
            raise ValueError('Invalid parts')
        if 'urgent' in s and type(s['urgent']) is not bool: raise ValueError('Invalid urgency')
        if 'sameDayAssembly' in s and type(s['sameDayAssembly']) is not bool: raise ValueError('Invalid assembly timing')
        if 'intercityDelivery' in s and type(s['intercityDelivery']) is not bool: raise ValueError('Invalid intercity delivery')
        if 'deliveryCity' in s and (not isinstance(s['deliveryCity'], str) or not s['deliveryCity'].strip() or len(s['deliveryCity']) > 120):
            raise ValueError('Invalid delivery city')
        if 'deliveryTerms' in s and (not isinstance(s['deliveryTerms'], str) or not s['deliveryTerms'].strip() or len(s['deliveryTerms']) > 1200):
            raise ValueError('Invalid delivery terms')
        if 'journey' in s:
            journey = s['journey']
            if not isinstance(journey, dict) or set(journey) - {'startedAt', 'firstOfferMs', 'totalMs'}:
                raise ValueError('Invalid journey')
            if any(type(value) is not int or not 0 <= value <= 2**53 - 1 for value in journey.values()):
                raise ValueError('Invalid journey time')
            if journey.get('firstOfferMs', 0) > journey.get('totalMs', 0):
                raise ValueError('Invalid journey duration')
        if 'memoryTradeoff' in s:
            note = s['memoryTradeoff']
            if not isinstance(note, str) or not note.strip() or len(note) > 500:
                raise ValueError('Invalid memory comparison')
        if sum(cents(p.get('price')) for p in parts)!=total_cents or not s.get('pickupBranch',{}).get('code'): raise ValueError('Invalid confirmed quote')
        return s

class ReceiptInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    idempotency_key: str = Field(pattern=r'^[a-f0-9]{64}$')
    intent_hash: str = Field(pattern=r'^[a-f0-9]{64}$')
    quote_hash: str | None = Field(default=None, pattern=r'^[a-f0-9]{64}$')
    calculation_only: bool = False


class WebsiteOrderInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    quote_ref: str = Field(pattern=r'^[a-f0-9]{32}$')
    order_number: str = Field(pattern=r'^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$')


class StatusInput(BaseModel):
    model_config=ConfigDict(extra='forbid')
    status: Literal['new','in_progress','completed','cancelled']
    cancellation_reason: Literal['Цена или бюджет', 'Нет в наличии', 'Срок или доставка',
                                 'Не удалось связаться', 'Оплата или кредит', 'Дубликат',
                                 'Отказ клиента', 'Прочие причины'] | None = None

def summary(row,user,username=None,tracking_status=None,bitrix=None):
    branch = row.snapshot.get('pickupBranch') or {}
    city = row.snapshot['city']
    tracking = row.snapshot.get('tracking', {})
    if row.snapshot.get('intercityDelivery') is True:
        city = row.snapshot.get('deliveryCity') or 'Другой город'
    return {'id':row.id,'status':row.status,'created_at':row.created_at.isoformat(),'bitrix':export_summary(bitrix),
            'total':row.snapshot['total'],'city':city,'urgent':row.snapshot.get('urgent') is True,
            'pickup_branch':branch.get('name') or branch.get('code'),
            'ready_date':branch.get('readyDate') or row.snapshot.get('readyDate'),
            'payment_method':row.payment_method,'assigned_user_id':row.assigned_user_id,
            'tracking_status':tracking_status,'website_order_number':row.website_order_number,
            'last_step':tracking.get('step'),'last_step_at':tracking.get('updatedAt'),
            'failure_reason':tracking.get('reason') or ('calculation_interrupted' if tracking_status=='build_unfinished' else None),
            'assigned_username':username,'assigned_to_me':row.assigned_user_id==user.id,
            'can_release':row.status=='in_progress' and (row.assigned_user_id==user.id or user.role in ('chief_admin','platform_admin'))}

def can_view_customer(row, user):
    return row.contact_id is not None and row.assigned_user_id == user.id and row.status in ('in_progress', 'completed')


def order_customer(db, row, user):
    if not can_view_customer(row, user):
        return None
    contact = db.scalar(select(BuildOrderContact).where(
        BuildOrderContact.id == row.contact_id,
        BuildOrderContact.organization_id == row.organization_id,
    ))
    if contact is None:
        return None
    if contact.expires_at <= time.time():
        if contact.ciphertext:
            contact.ciphertext = ''
        return None
    if contact.ciphertext:
        return json.loads(decrypt(contact.ciphertext, 'corelab-order-contact-v1'))
    return None


def load_admin_order(db, organization_id, order_id):
    # Serialize disclosure with changes to the assignment or status.
    row = db.scalar(select(BuildOrder).where(
        BuildOrder.id == order_id, BuildOrder.organization_id == organization_id,
    ).with_for_update(read=True))
    if row is None:
        raise HTTPException(404, 'Заявка не найдена')
    return row


def resume_signature(organization_id, quote_ref):
    return hmac.new(get_settings().session_secret.encode(),
                    f'pc-configurator-quote:{organization_id}:{quote_ref}'.encode(), hashlib.sha256).hexdigest()[:32]


def resume_token(row):
    legacy_manager = row.consent_version in MANAGER_ORDERS and row.snapshot.get('previousWebsiteHandoff') is True
    if row.quote_ref and row.organization_id == 1 and (row.consent_version in (SAVED_CALCULATION, WEBSITE_HANDOFF) or legacy_manager):
        return f'{row.quote_ref}.{resume_signature(row.organization_id, row.quote_ref)}'
    return None


def resume_url(row, configured_url=None):
    if getattr(row, 'consent_version', None) != SAVED_CALCULATION:
        return None
    token = resume_token(row)
    if not token:
        return None
    settings = get_settings()
    base = configured_url or settings.mini_app_public_url or ('http://localhost:5173/mini-app/' if settings.app_env == 'local' else '')
    try:
        url = urlsplit(base)
    except ValueError:
        return None
    if (url.scheme != 'https' and not (settings.app_env == 'local' and url.scheme == 'http'
                                     and url.hostname in ('localhost', '127.0.0.1')) or
            not url.hostname or url.username or url.password or url.query or url.fragment or url.path != '/mini-app/'):
        return None
    return urlunsplit(url._replace(fragment='resume=' + token))


def resumable_order(db, organization_id, token, *, lock=False):
    if organization_id != 1 or not isinstance(token, str) or not re.fullmatch(RESUME_TOKEN, token):
        return None
    quote_ref, signature = token.split('.')
    if not hmac.compare_digest(signature, resume_signature(organization_id, quote_ref)):
        return None
    query = select(BuildOrder).join(Organization, Organization.id == BuildOrder.organization_id).where(
        BuildOrder.organization_id == organization_id, BuildOrder.quote_ref == quote_ref,
        BuildOrder.consent_version.in_((SAVED_CALCULATION, *MANAGER_ORDERS, WEBSITE_HANDOFF)),
        Organization.is_active, Organization.mini_app_enabled, Organization.onboarding_required.is_(False),
    )
    return db.scalar(query.with_for_update(of=BuildOrder) if lock else query)


def order_receipt(row):
    receipt = {'id': row.id, 'status': row.status}
    if row.consent_version == SAVED_CALCULATION:
        token = resume_token(row)
        if token:
            receipt['resume_token'] = token
    if row.consent_version != SAVED_CALCULATION and row.payment_method == OVER_SHOP_PAYMENT:
        tracking = {**OVER_SHOP_UTM, 'quote_ref': row.quote_ref}
        receipt['checkout_url'] = row.snapshot['checkoutUrl'] + '&' + urlencode(tracking)
    return receipt

def stored_order_contact(organization_id, details):
    ciphertext = encrypt(json.dumps({'name':details.name,'contact':details.contact},
                                    ensure_ascii=False).encode(), 'corelab-order-contact-v1')
    return BuildOrderContact(organization_id=organization_id, ciphertext=ciphertext,
                             expires_at=int(time.time())+90*86400)


def existing_order(db, organization_id, key, *, lock=False):
    query = select(BuildOrder).where(BuildOrder.organization_id == organization_id, BuildOrder.idempotency_key == key)
    return db.scalar(query.with_for_update() if lock else query)


def previous_receipt(row, body, calculation_only):
    if row is None or row.consent_version == AUTOMATIC_CALCULATION:
        return None
    same_quote = row.quote_hash is not None and body.quote_hash is not None and hmac.compare_digest(row.quote_hash, body.quote_hash)
    if row.consent_version == SAVED_CALCULATION and not calculation_only:
        if same_quote:
            return None  # Checkout must still revalidate the offer before promoting it.
        raise HTTPException(409, 'Request conflict')
    if (calculation_only and same_quote) or hmac.compare_digest(row.payload_hash, body.intent_hash):
        return order_receipt(row)
    raise HTTPException(409, 'Request conflict')


class StaffTelegramInput(BaseModel):
    calculation_id: int | None = Field(default=None, gt=0)
    retry_attempt: int | None = Field(default=None, ge=0, strict=True)


def order_router(admin_user,verify_csrf):
    router=APIRouter()

    @router.post('/api/v1/internal/orders/calculation')
    async def calculation(request:Request,organization_id:int=Query(1,gt=0),db:Session=Depends(get_db)):
        raw = await read_bounded_body(request, 100_000)
        _authenticated(request,organization_id,raw)
        try:
            data=json.loads(raw)
            event=data['event']
            profile=data['request']
            output=data.get('output')
            if (event not in ('start','heartbeat','result','step','revise','draft','case') or not isinstance(profile,dict)
                or event in ('result','revise','draft','case') and (not isinstance(output,dict) or not isinstance(output.get('payload'),dict))):
                raise ValueError()
        except (ValueError,TypeError,KeyError,AttributeError):
            raise HTTPException(422,'Invalid calculation event') from None
        org=db.get(Organization,organization_id)
        if not org or not org.is_active or not org.mini_app_enabled or org.onboarding_required:
            raise HTTPException(404,'Organization not found')
        record_calculation(db,organization_id,profile,event,output=output,active_until=int(time.time())+120)
        db.commit()
        return {'ok':True}

    @router.post('/api/v1/internal/orders')
    async def create(request:Request,organization_id:int=Query(1,gt=0),db:Session=Depends(get_db)):
        raw = await read_bounded_body(request, 80_000)
        _authenticated(request,organization_id,raw)
        org=db.get(Organization,organization_id)
        if not org or not org.is_active or not org.mini_app_enabled or org.onboarding_required: raise HTTPException(404,'Organization not found')
        try: body=OrderInput.model_validate_json(raw)
        except ValueError: raise HTTPException(422,'Проверьте контакт и подтверждённое предложение') from None
        calculation_only = body.consent_version == CALCULATION_CONSENT_VERSION
        site_checkout = not calculation_only and body.payment_method == OVER_SHOP_PAYMENT
        if calculation_only:
            if not body.quote_hash or body.snapshot.get('checkoutUrl') or any(value is not None for value in (body.name, body.contact, body.consent)):
                raise HTTPException(422, 'Расчёт сохраняется без контактов и ссылки оформления')
            if body.payment_method == OVER_SHOP_PAYMENT and organization_id != 1:
                raise HTTPException(422, 'Некорректный способ оплаты')
        elif site_checkout:
            if body.consent_version == SITE_CONSENT_VERSION and any(value is not None for value in (body.name,body.contact,body.consent)):
                raise HTTPException(422, 'Для заявки OVER контакты не требуются')
            checkout_url = body.snapshot.get('checkoutUrl')
            if organization_id != 1 or not isinstance(checkout_url, str) or not re.fullmatch(OVER_SHOP_CONFIG_URL, checkout_url):
                raise HTTPException(422, 'Некорректная ссылка на сборку OVER')
        elif body.consent_version not in (CONSENT_VERSION, COMMENT_CONSENT) or body.consent is not True or body.name is None or body.contact is None:
            raise HTTPException(422, 'Проверьте контакт и подтверждённое предложение')
        elif body.snapshot.get('intercityDelivery') and not body.snapshot.get('deliveryCity'):
            raise HTTPException(422, 'Укажите город доставки')
        for attempt in range(2):
            row = existing_order(db, organization_id, body.idempotency_key, lock=True)
            previous = previous_receipt(row, body, calculation_only)
            if previous is not None:
                return previous
            if row is not None and row.consent_version != AUTOMATIC_CALCULATION and (
                row.snapshot['pickupBranch']['code'] != body.snapshot['pickupBranch']['code']
                or row.snapshot.get('intercityDelivery') != body.snapshot.get('intercityDelivery')
            ):
                raise HTTPException(409, 'Request conflict')
            contact = stored_order_contact(organization_id, body) if not site_checkout and not calculation_only else None
            event = 'order.calculation_saved' if calculation_only else 'order.website_handoff' if site_checkout else 'order.created'
            if row is None:
                row = BuildOrder(organization_id=organization_id, idempotency_key=body.idempotency_key)
            elif row.consent_version == AUTOMATIC_CALCULATION:
                row.status = 'new'
            row.payload_hash = body.intent_hash
            row.quote_hash = body.quote_hash
            if (calculation_only or site_checkout) and row.quote_ref is None:
                row.quote_ref = uuid4().hex
            prior_journey = (row.snapshot or {}).get('journey', {})
            journey = body.snapshot.get('journey', {})
            if prior_journey:
                journey = {**journey, **prior_journey, 'totalMs': max(
                    prior_journey.get('totalMs', 0), journey.get('totalMs', 0)
                )}
            tracking = order_progress((row.snapshot or {}).get('tracking'), calculation_only=calculation_only)
            row.snapshot = {**body.snapshot, **({'journey': journey} if journey else {}), **tracking,
                            **{k: row.snapshot[k] for k in ('_telegram_chat',) if k in (row.snapshot or {})}}
            row.payment_method = body.payment_method
            row.consent_version = 'quote-v1;' + (SITE_CONSENT_VERSION if site_checkout else body.consent_version)
            try:
                if contact is not None:
                    db.add(contact)
                    db.flush()
                    row.contact_id = contact.id
                db.add(row)
                db.flush()
                db.add(AuditLog(organization_id=organization_id,action=event,object_type='build_order',object_id=str(row.id),details={}))
                if body.telegram:
                    link = resume_url(row, public_url(db.get(MiniAppIntegration, organization_id))) if calculation_only else None
                    queue_telegram_delivery(db, row, body.telegram, calculation_only=calculation_only, resume_link=link)
                if not calculation_only:
                    enqueue_bitrix(db, row)
                    queue_manager_notices(db, row)
                db.commit()
                return order_receipt(row)
            except IntegrityError:
                db.rollback()
                if attempt:
                    raise HTTPException(409, 'Request conflict') from None

    @router.post('/api/v1/internal/orders/receipt')
    async def receipt(request:Request,organization_id:int=Query(1,gt=0),db:Session=Depends(get_db)):
        raw = await read_bounded_body(request, 1_000)
        _authenticated(request, organization_id, raw)
        try:
            body = ReceiptInput.model_validate_json(raw)
        except ValueError:
            raise HTTPException(422, 'Invalid receipt') from None
        row = existing_order(db, organization_id, body.idempotency_key)
        result = previous_receipt(row, body, body.calculation_only)
        if result is None:
            raise HTTPException(404, 'Receipt not found')
        return result

    @router.post('/api/v1/internal/orders/resume')
    async def resume(request: Request, organization_id: int = Query(1, gt=0), db: Session = Depends(get_db)):
        raw = await read_bounded_body(request, 80_000)
        _authenticated(request, organization_id, raw)
        try:
            body = json.loads(raw)
            if (not isinstance(body, dict) or 'token' not in body
                or set(body) - {'token', 'handoff', 'manager', 'telegram'}
                or 'handoff' not in body and set(body) != {'token'}):
                raise ValueError()
            telegram = TelegramDeliveryInput.model_validate(body['telegram']) if 'telegram' in body else None
            manager = ManagerResumeInput.model_validate(body['manager']) if 'manager' in body else None
            handoff = body.get('handoff')
            if 'handoff' in body:
                handoff = OrderInput.verified_snapshot(handoff)
                if manager:
                    if 'checkoutUrl' in handoff or handoff.get('intercityDelivery') and not handoff.get('deliveryCity'):
                        raise ValueError()
                elif not re.fullmatch(OVER_SHOP_CONFIG_URL, handoff.get('checkoutUrl', '')):
                    raise ValueError()
        except (ValueError, AttributeError, TypeError):
            raise HTTPException(422, 'Invalid saved calculation request') from None
        row = resumable_order(db, organization_id, body['token'], lock=handoff is not None)
        if row is None or row.status == 'cancelled':
            raise HTTPException(404, 'Saved calculation not found')
        if row.website_order_number:
            return {'completed': True, 'id': row.id}
        if row.consent_version in MANAGER_ORDERS:
            return {**order_receipt(row), 'manager_submitted': True, 'payment_method': row.payment_method}
        legacy = row.consent_version == WEBSITE_HANDOFF
        if legacy and handoff is not None and manager is None:
            return order_receipt(row)
        if handoff is None:
            return {'id': row.id, 'snapshot': visible_snapshot(row.snapshot), 'payment_method': row.payment_method}
        saved = row.snapshot
        parts = lambda quote: sorted((str(part['skuOver']), part['quantity']) for part in quote['parts'])
        if (parts(saved) != parts(handoff) or saved['pickupBranch']['code'] != handoff['pickupBranch']['code']
                or bool(saved.get('intercityDelivery')) != bool(handoff.get('intercityDelivery'))):
            raise HTTPException(409, 'Saved calculation changed')
        journey = dict(saved.get('journey', {}))
        if journey.get('startedAt'):
            journey['totalMs'] = max(journey.get('totalMs', 0), int(time.time() * 1000) - journey['startedAt'])
        tracking = order_progress(saved.get('tracking'), calculation_only=False)
        row.snapshot = {**handoff, **({'journey': journey} if journey else {}), **tracking,
                        **({'previousWebsiteHandoff': True} if legacy else {})}
        if manager:
            contact = stored_order_contact(organization_id, manager)
            db.add(contact)
            db.flush()
            row.contact_id = contact.id
            row.payment_method = manager.payment_method
            row.consent_version = 'quote-v1;' + manager.consent_version
        else:
            row.payment_method = OVER_SHOP_PAYMENT
            row.consent_version = 'quote-v1;' + SITE_CONSENT_VERSION
        event = 'order.created' if manager else 'order.website_handoff'
        db.add(AuditLog(organization_id=organization_id, action=event,
                        object_type='build_order', object_id=str(row.id), details={'resumed': True}))
        previous_pdf = legacy and db.scalar(select(BuildOrderTelegramDelivery.id).where(
            BuildOrderTelegramDelivery.order_id == row.id, BuildOrderTelegramDelivery.kind == 'order'))
        if not previous_pdf:
            queue_telegram_delivery(db, row, telegram)
        enqueue_bitrix(db, row)
        queue_manager_notices(db, row)
        db.commit()
        return order_receipt(row)

    @router.post('/api/v1/internal/orders/legacy-resume')
    async def legacy_resume(request: Request, organization_id: int = Query(1, gt=0), db: Session = Depends(get_db)):
        raw = await read_bounded_body(request, 500)
        _authenticated(request,organization_id,raw)
        try:
            value=json.loads(raw)
            key=value['idempotency_key']
            if not isinstance(key,str) or not re.fullmatch(r'[a-f0-9]{64}',key):
                raise ValueError()
        except (ValueError,TypeError,KeyError):
            raise HTTPException(422,'Invalid receipt') from None
        row=existing_order(db,organization_id,key)
        legacy = row and (row.consent_version == WEBSITE_HANDOFF or row.snapshot.get('previousWebsiteHandoff') is True)
        if not legacy or row.status=='cancelled' or not (token := resume_token(row)):
            raise HTTPException(404,'Saved calculation not found')
        return {'resume_token':token}

    @router.post('/api/v1/internal/orders/over-shop-confirmation')
    async def website_order(request: Request, db: Session = Depends(get_db)):
        secret = get_settings().over_shop_webhook_secret.get_secret_value()
        if len(secret) < 32:
            raise HTTPException(503, 'OVER integration unavailable')
        stamp = request.headers.get('X-Over-Shop-Timestamp', '')
        signature = request.headers.get('X-Over-Shop-Signature', '')
        if not re.fullmatch(r'[0-9]{10}', stamp) or not re.fullmatch(r'[a-f0-9]{64}', signature) or abs(time.time() - int(stamp)) > 300:
            raise HTTPException(403, 'Forbidden')
        raw = bytearray()
        async for chunk in request.stream():
            raw.extend(chunk)
            if len(raw) > 1024:
                raise HTTPException(413, 'Request too large')
        expected = hmac.new(secret.encode(), stamp.encode() + b'.' + raw, hashlib.sha256).hexdigest()
        if not hmac.compare_digest(signature, expected):
            raise HTTPException(403, 'Forbidden')
        try:
            body = WebsiteOrderInput.model_validate_json(raw)
        except ValueError:
            raise HTTPException(422, 'Invalid website order') from None
        row = db.scalar(select(BuildOrder).where(
            BuildOrder.organization_id == 1, BuildOrder.quote_ref == body.quote_ref,
            or_(BuildOrder.consent_version == WEBSITE_HANDOFF,
                and_(BuildOrder.consent_version.in_(MANAGER_ORDERS), BuildOrder.snapshot['previousWebsiteHandoff'].as_boolean().is_(True))),
        ).with_for_update())
        if row is None:
            raise HTTPException(404, 'Quote handoff not found')
        if row.website_order_number is not None:
            if row.website_order_number != body.order_number:
                raise HTTPException(409, 'Quote already linked to another order')
            return {'status': 'website_order_placed'}
        row.website_order_number = body.order_number
        db.add(AuditLog(organization_id=row.organization_id, action='order.website_order_placed',
                        object_type='build_order', object_id=str(row.id), details={'order_number': body.order_number}))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, 'Order already linked to another quote') from None
        return {'status': 'website_order_placed'}

    def pdf_response(row,org,*,customer=None,configured_url=None):
        from .order_pdf import render_order_pdf
        filename = quote(f'{APP_NAME} - {row.id}.pdf')
        return Response(render_order_pdf(row,org,customer=customer,resume_link=resume_url(row,configured_url),
                                         calculation_only=getattr(row, 'consent_version', None) == SAVED_CALCULATION),
                        media_type='application/pdf',headers={
            'Content-Disposition': f"""attachment; filename="configuration-{row.id}.pdf"; filename*=UTF-8''{filename}""",
            'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})

    @router.post('/api/v1/internal/orders/preview-pdf')
    async def preview_pdf(request:Request,organization_id:int=Query(1,gt=0),db:Session=Depends(get_db)):
        raw = await read_bounded_body(request, 210_000)
        _authenticated(request, organization_id, raw)
        org=db.get(Organization,organization_id)
        if org is None or not org.is_active or not org.mini_app_enabled:raise HTTPException(404,'Organization not found')
        try:
            data=json.loads(raw)
            if set(data) not in ({'snapshots','payment_method'},{'snapshot','payment_method'}) or data['payment_method'] not in (*PAYMENTS,None):raise ValueError()
            offers=data.get('snapshots',[data.get('snapshot')])
            if not isinstance(offers,list) or not 1<=len(offers)<=3:raise ValueError()
            snapshots=[OrderInput.verified_snapshot(s) for s in offers]
        except (ValueError,TypeError,AttributeError):raise HTTPException(422,'Invalid quote') from None
        from types import SimpleNamespace
        row=SimpleNamespace(id=0,snapshot=snapshots[0],offers=snapshots,payment_method=data['payment_method'],status='proposal')
        return pdf_response(row,org)

    @router.post('/api/v1/internal/orders/pdf')
    async def client_pdf(request:Request,organization_id:int=Query(1,gt=0),db:Session=Depends(get_db)):
        raw = await read_bounded_body(request, 500)
        _authenticated(request, organization_id, raw)
        try:
            data=json.loads(raw)
            if not isinstance(data, dict) or set(data) not in ({'idempotency_key'}, {'resume_token'}):
                raise ValueError()
            token = data.get('resume_token')
            if ('resume_token' in data and (not isinstance(token, str) or not re.fullmatch(RESUME_TOKEN, token))
                    or 'idempotency_key' in data and not re.fullmatch(r'[a-f0-9]{64}',data['idempotency_key'])):
                raise ValueError()
        except (ValueError,TypeError):raise HTTPException(422,'Invalid receipt') from None
        row = resumable_order(db, organization_id, token) if token else existing_order(db, organization_id, data['idempotency_key'])
        if row is None or row.consent_version == AUTOMATIC_CALCULATION or token and row.status == 'cancelled':
            raise HTTPException(404,'Заявка не найдена')
        return pdf_response(row,db.get(Organization,organization_id),
                            configured_url=public_url(db.get(MiniAppIntegration,organization_id)))

    @router.get('/api/v1/admin/orders/{order_id}/pdf')
    def manager_pdf(order_id:int,user=Depends(admin_user),db:Session=Depends(get_db)):
        row=load_admin_order(db,user.organization_id,order_id)
        if row.consent_version == AUTOMATIC_CALCULATION:
            raise HTTPException(404,'PDF доступен после сохранения расчёта')
        from .mini_integration import public_url
        from .models import MiniAppIntegration
        document=pdf_response(row,db.get(Organization,user.organization_id),customer=order_customer(db,row,user),
                              configured_url=public_url(db.get(MiniAppIntegration,user.organization_id)))
        db.add(AuditLog(organization_id=user.organization_id,user_id=user.id,action='order.pdf_downloaded',object_type='build_order',object_id=str(row.id),details={}))
        db.commit()
        return document

    def owner_name(db,row):
        if row.assigned_user_id is None:return None
        return db.scalar(select(User.username).where(User.id==row.assigned_user_id,User.organization_id==row.organization_id))

    @router.get('/api/v1/admin/orders')
    def listing(user=Depends(admin_user),db:Session=Depends(get_db),status:str|None=None,assignment:Literal['all','mine','free']='all',page:int=Query(1,ge=1)):
        query=select(BuildOrder,User.username,TRACKING_STATUS).outerjoin(User,(User.id==BuildOrder.assigned_user_id)&(User.organization_id==BuildOrder.organization_id)).where(BuildOrder.organization_id==user.organization_id)
        if assignment=='mine':query=query.where(BuildOrder.assigned_user_id==user.id)
        if assignment=='free':query=query.where(BuildOrder.assigned_user_id.is_(None),BuildOrder.status=='new',TRACKING_STATUS.is_(None))
        if status in TRACKING_VALUES:
            query = query.where(TRACKING_STATUS == status)
        elif status:
            query = query.where(TRACKING_STATUS.is_(None), BuildOrder.status == status)
        rows=list(db.execute(query.order_by(BuildOrder.id.desc()).offset((page-1)*30).limit(31)))
        exports={job.order_id:job for job in db.scalars(select(BitrixOrderExport).where(
            BitrixOrderExport.order_id.in_([row.id for row,_,_ in rows])))} if rows else {}
        return {'items':[summary(row,user,name,tracking,exports.get(row.id)) for row,name,tracking in rows]}

    @router.get('/api/v1/admin/orders/{order_id}')
    def detail(order_id:int,response:Response,user=Depends(admin_user),db:Session=Depends(get_db)):
        row=load_admin_order(db,user.organization_id,order_id)
        tracking = db.scalar(select(TRACKING_STATUS).where(
            BuildOrder.id == row.id, BuildOrder.organization_id == row.organization_id,
        ))
        delivery = manual_delivery(db, row.id)
        state = manual_delivery_state(delivery)
        payload={**summary(row,user,owner_name(db,row),tracking),'snapshot':visible_snapshot(row.snapshot,
                 allow_dialogue=user.role in ('chief_admin','platform_admin') or can_view_customer(row,user)),'quote_ref':row.quote_ref,
                 'bitrix':export_summary(db.get(BitrixOrderExport, row.id), detail=True),
                 'customer':order_customer(db,row,user),'can_view_customer':can_view_customer(row,user),
                 'consent_version':row.consent_version,
                 'telegram_connected':bool(row.snapshot.get('_telegram_chat')),
                 'telegram_delivery':state}
        if state == 'error':
            payload['telegram_retry_attempt'] = delivery.attempts
            source_id = delivery.payload.get('source_id')
            if not source_id:
                # Earlier workers retained only the delivery state after an error.
                audit = db.scalar(select(AuditLog.details).where(
                    AuditLog.organization_id == user.organization_id, AuditLog.action == 'order.telegram_queued',
                    AuditLog.object_type == 'build_order', AuditLog.object_id == str(row.id),
                ).order_by(AuditLog.id.desc()).limit(1))
                source_id = (audit or {}).get('calculation_id')
            payload['telegram_calculation_id'] = source_id
        db.add(AuditLog(organization_id=user.organization_id,user_id=user.id,action='order.viewed',object_type='build_order',object_id=str(row.id),details={}))
        db.commit()
        response.headers['Cache-Control']='no-store'
        return payload

    def manual_delivery(db, order_id):
        return db.scalar(select(BuildOrderTelegramDelivery).where(
            BuildOrderTelegramDelivery.order_id == order_id, BuildOrderTelegramDelivery.kind == 'staff_pdf'))

    def manual_delivery_state(delivery):
        return (delivery.payload or {}).get('state', 'queued') if delivery else None

    @router.post('/api/v1/admin/orders/{order_id}/telegram', dependencies=[Depends(verify_csrf)])
    def send_calculation(order_id: int, body: StaffTelegramInput,
                         user=Depends(admin_user), db: Session=Depends(get_db)):
        row = db.scalar(select(BuildOrder).where(BuildOrder.id == order_id,
                        BuildOrder.organization_id == user.organization_id).with_for_update())
        if not row:
            raise HTTPException(404, 'Заявка не найдена')
        if row.status == 'cancelled' or not row.snapshot.get('_telegram_chat'):
            raise HTTPException(409, 'У заявки нет доступного чата Telegram')
        delivery = manual_delivery(db, row.id)
        state = manual_delivery_state(delivery)
        # The locked order serializes submissions. A stale confirmation cannot
        # restart a newer attempt, even if that attempt also failed.
        if state and (state != 'error' or body.retry_attempt is None):
            return {'state': state}
        if body.retry_attempt is not None and (not delivery or delivery.attempts != body.retry_attempt):
            raise HTTPException(409, 'Обновите статус отправки перед повтором')
        source = load_admin_order(db, user.organization_id, body.calculation_id or row.id)
        snapshot = visible_snapshot(source.snapshot)
        try:
            expires = datetime.fromisoformat(snapshot.get('expiresAt', '').replace('Z', '+00:00'))
            fresh = expires.tzinfo is not None and expires > datetime.now(timezone.utc)
        except (AttributeError, ValueError):
            fresh = False
        if ((source.status != 'build_ready' and source.consent_version != SAVED_CALCULATION or source.status == 'cancelled') or not snapshot.get('parts')
            or not fresh or snapshot.get('city') != row.snapshot.get('city')):
            raise HTTPException(409, 'Укажите свежий готовый расчёт для того же города')
        try:
            chat = json.loads(decrypt(row.snapshot['_telegram_chat'], f'quote-chat:{row.organization_id}:{row.id}'))
        except (InvalidToken, ValueError, TypeError):
            raise HTTPException(409, 'Привязка Telegram недоступна') from None
        if not organization_bot(db, chat['alias'], row.organization_id):
            raise HTTPException(409, 'Бот Telegram недоступен')
        caption = (f'Здравствуйте! Ваш расчёт №{source.id} готов. PDF с составом и стоимостью во вложении.'
                   if source.id == row.id else
                   f'Здравствуйте! Извините, что расчёт не был готов сразу. Мы повторили подбор. Расчёт №{source.id} во вложении.')
        if delivery is None:
            delivery = BuildOrderTelegramDelivery(order_id=row.id, kind='staff_pdf', attempts=0)
            db.add(delivery)
        delivery.due_at = int(time.time())
        delivery.payload = {'alias':chat['alias'], 'chat_id':chat['id'], 'snapshot':snapshot,
                            'payment_method':source.payment_method, 'source_id':source.id, 'caption':caption,
                            'initial_attempts':delivery.attempts}
        db.add(AuditLog(organization_id=user.organization_id,user_id=user.id,action='order.telegram_queued',
                        object_type='build_order',object_id=str(row.id),details={'calculation_id':source.id}))
        db.commit()
        return {'state':'queued'}

    @router.post('/api/v1/admin/orders/{order_id}/bitrix-test', dependencies=[Depends(verify_csrf)])
    async def bitrix_test(order_id:int,request:Request,user=Depends(admin_user),db:Session=Depends(get_db)):
        if user.role not in ('chief_admin','platform_admin') or user.organization_id != 1:
            raise HTTPException(403, 'Только администратор организации OVER')
        source=load_admin_order(db,user.organization_id,order_id)
        data=await request.json()
        if not isinstance(data,dict):
            raise HTTPException(422,'Некорректный запрос')
        key=data.get('existing_test_key')
        if not isinstance(key,str) or not re.fullmatch(r'over-ai-test-[0-9]{8}-[1-9][0-9]*',key):
            raise HTTPException(422,'Укажите ключ ранее созданного пробного заказа')
        receipt_key=hashlib.sha256(key.encode()).hexdigest()
        row=existing_order(db,user.organization_id,receipt_key,lock=True)
        if row is None:
            row=BuildOrder(organization_id=user.organization_id,idempotency_key=receipt_key,
                payload_hash=receipt_key,quote_ref=uuid4().hex,snapshot={**{k:v for k,v in source.snapshot.items() if k != '_telegram_chat'},'bitrixTestKey':key},
                payment_method=source.payment_method,consent_version=MANAGER_ORDER,status='new')
            db.add(row);db.flush()
            job=enqueue_bitrix(db,row)
            if job is None:
                raise HTTPException(409,'Сначала настройте вебхук Битрикс')
            job.payload={**job.payload,'bitrixTestKey':key}
            db.add(AuditLog(organization_id=user.organization_id,user_id=user.id,action='order.bitrix_test',
                object_type='build_order',object_id=str(row.id),details={'source_order_id':source.id}))
        else:
            # Recheck a previous test against the live basket after a release or 1C exchange.
            # Keep its remote identity and write intent, so this never creates a duplicate.
            job = db.get(BitrixOrderExport, row.id)
            if job is not None and job.state in ('sent', 'error'):
                job.state = 'queued'
                job.error = None
                job.attempts = 0
                job.due_at = int(time.time())
        db.commit()
        return {'id':row.id,'bitrix':export_summary(db.get(BitrixOrderExport,row.id))}

    @router.patch('/api/v1/admin/orders/{order_id}')
    def update(order_id:int,body:StatusInput,request:Request,user=Depends(admin_user),db:Session=Depends(get_db)):
        verify_csrf(request)
        row=db.scalar(select(BuildOrder).where(BuildOrder.id==order_id,BuildOrder.organization_id==user.organization_id).with_for_update())
        if row is None: raise HTTPException(404,'Заявка не найдена')
        if row.consent_version in (SAVED_CALCULATION,AUTOMATIC_CALCULATION) or row.payment_method == OVER_SHOP_PAYMENT or row.website_order_number:
            raise HTTPException(409, 'Статус обновляется автоматически')
        if row.status=='in_progress' and row.assigned_user_id not in (None,user.id):
            if not (body.status=='new' and user.role in ('chief_admin','platform_admin')):
                raise HTTPException(409,'Заявка уже в работе у другого сотрудника')
        if body.status==row.status and not (row.status=='in_progress' and row.assigned_user_id is None):
            return summary(row,user,owner_name(db,row))
        allowed={'new':{'in_progress','cancelled'},'in_progress':{'in_progress','new','completed','cancelled'}}
        if body.status not in allowed.get(row.status,set()):raise HTTPException(409,'Статус заявки уже изменился')
        if body.status == 'cancelled' and body.cancellation_reason:
            row.snapshot = {**row.snapshot, 'cancellationReason': body.cancellation_reason}
        previous_owner=row.assigned_user_id
        row.status=body.status
        if body.status=='new':row.assigned_user_id=None
        elif body.status=='in_progress' and row.assigned_user_id is None:row.assigned_user_id=user.id
        db.add(AuditLog(organization_id=user.organization_id,user_id=user.id,action='order.status_changed',object_type='build_order',object_id=str(row.id),details={'status':body.status,'previous_owner':previous_owner,'assigned_user_id':row.assigned_user_id}))
        db.commit();return summary(row,user,owner_name(db,row))
    return router
