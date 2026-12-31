"""Automatic calculation records in the existing manager queue."""
import hashlib
import hmac
import json
import math
import re
import time

from sqlalchemy import BigInteger, case, cast, func, select
from sqlalchemy.dialects.postgresql import insert

from .customer_wishes import dialogue_record
from .config import get_settings
from .models import BuildOrder
from .data_encryption import encrypt
from .selection_history import remember

AUTOMATIC_CALCULATION = 'quote-v1;automatic-calculation'
BUILD_STATUSES = {'build_running', 'build_ready', 'build_unfinished', 'build_no_fit', 'build_error'}
NO_FIT = {'budget_too_low', 'no_verified_build', 'catalog_fallback_no_build', 'delivery_deadline_no_build', 'requirements_unmet'}
UNFINISHED = {'build_queue_expired', 'build_request_interrupted', 'build_receipt_not_found', 'session_expired'}
CLIENT_STEPS = {'proposal', 'editing', 'pickup', 'payment', 'review', 'contact'}
ALLOWED_BUILD = ('city', 'purpose', 'budget', 'total', 'readyDate', 'expiresAt', 'intercityDelivery',
                 'deliveryCity', 'urgent', 'arrivalDate', 'assemblyBusinessDays', 'maxTransferBusinessDays')


def calculation_key(organization_id, calculation_id):
    if not isinstance(calculation_id, str) or not re.fullmatch(r'[a-f0-9]{48}', calculation_id):
        return None
    key = json.dumps(['calculation', organization_id, calculation_id], separators=(',', ':')).encode()
    return hmac.new(get_settings().session_secret.encode(), key, hashlib.sha256).hexdigest()


def automatic_status():
    expires = cast(BuildOrder.snapshot['tracking']['activeUntil'].astext, BigInteger)
    return case(
        ((BuildOrder.status == 'build_running') & (expires <= func.extract('epoch', func.now())),
         'build_unfinished'),
        else_=BuildOrder.status,
    )


def clean_snapshot(request, build):
    request = request or {}
    city = request.get('city')
    purpose = request.get('purpose')
    budget = request.get('budget')
    snapshot = {
        'city': city[:120] if isinstance(city, str) else 'Не указан',
        'purpose': purpose[:120] if isinstance(purpose, str) else '',
        'budget': budget if type(budget) in (int, float) and 0 < budget < 10**13 else None,
        'total': None, 'parts': [], 'pickupBranch': {},
    }
    if not build:
        return snapshot
    snapshot.update({key: build[key] for key in ALLOWED_BUILD if key in build})
    snapshot['parts'] = [{key: part[key] for key in ('skuOver', 'name', 'quantity', 'price')
                          if key in part} for part in build['parts'][:40] if isinstance(part, dict)]
    if isinstance(build.get('pickupBranch'), dict):
        snapshot['pickupBranch'] = {key: build['pickupBranch'][key]
                                    for key in ('code', 'name', 'address', 'readyDate')
                                    if key in build['pickupBranch']}
    return snapshot


def verified_result(output):
    payload = (output or {}).get('payload') or {}
    build = payload.get('build') if (output or {}).get('status') == 200 else None
    if (isinstance(build, dict) and isinstance(build.get('parts'), list) and build['parts']
        and type(build.get('total')) in (int, float) and math.isfinite(build['total']) and build['total'] > 0):
        return build
    return None


def calculation_issue(payload, now):
    issue = payload.get('calculationIssue')
    if not isinstance(issue, dict):
        return None
    reason, phase = issue.get('reason'), issue.get('phase')
    if isinstance(reason, str) and re.fullmatch(r'[a-z_]{1,64}', reason) and phase in (
        'selection', 'audit', 'wish_audit', 'retry', 'catalog', 'accounting', 'finalization', 'resource_review', 'recovery'
    ):
        return {'reason': reason, 'phase': phase, 'at': now}
    return None


def record_calculation(db, org, request, event, *, output=None, active_until=None, now=None, telegram_chat=None):
    attempt = request.get('calculationAttempt')
    key = calculation_key(org, request.get('calculationId'))
    if key is None or type(attempt) != int or not 1 <= attempt <= 1000000:
        return
    now = int(time.time()) if now is None else now
    query = select(BuildOrder).where(BuildOrder.organization_id == org,
                                    BuildOrder.idempotency_key == key).with_for_update()
    # PostgreSQL allocates a sequence value even for INSERT ... ON CONFLICT
    # DO NOTHING. Reuse the locked record on results, retries and replays.
    row = db.scalar(query)
    if row is None and event in ('start', 'result'):
        db.execute(insert(BuildOrder).values(organization_id=org, idempotency_key=key, payload_hash=key,
                   consent_version=AUTOMATIC_CALCULATION, status='build_running', payment_method='Не выбран',
                   snapshot={}).on_conflict_do_nothing(index_elements=['organization_id', 'idempotency_key']))
        row = db.scalar(query)
    if row is None or row.consent_version != AUTOMATIC_CALCULATION:
        return
    old = row.snapshot.get('tracking', {})
    chat = {key: row.snapshot[key] for key in ('_telegram_chat',) if key in row.snapshot}
    previous = old.get('attempt', 0)
    if attempt < previous:
        return
    if event in ('revise', 'draft', 'case'):
        build = verified_result(output)
        if attempt == previous and row.status == 'build_ready' and build:
            remember(row, attempt, event, build, request, now)
            if event == 'revise':
                row.snapshot = {**clean_snapshot(row.snapshot, build), **chat, 'tracking': old}
        return
    if event in ('heartbeat', 'step'):
        if attempt != previous:
            return
        if event == 'heartbeat':
            if row.status == 'build_running':
                row.snapshot = {**row.snapshot, 'tracking': {**old, 'activeUntil': active_until}}
            return
        step, sequence = request.get('step'), request.get('stepVersion')
        if (row.status == 'build_ready' and isinstance(step, str) and step in CLIENT_STEPS
            and type(sequence) == int and old.get('stepVersion', 0) < sequence <= 2**53-1):
            if step == 'editing' and getattr(row, 'selection_history', None):
                row.selection_history = {**row.selection_history, 'opened': True}
            row.snapshot = {**row.snapshot, 'tracking': {**old, 'step': step, 'stepVersion': sequence, 'updatedAt': now}}
        return

    payload = (output or {}).get('payload') or {}
    issue = calculation_issue(payload, now)
    if event == 'retry':
        if attempt == previous and row.status == 'build_running':
            reason = payload.get('error')
            if issue is None and isinstance(reason, str) and re.fullmatch(r'[a-z_]{1,64}', reason):
                issue = {'reason': reason, 'phase': 'retry', 'at': now}
            if issue:
                row.snapshot = {**row.snapshot, 'tracking': {**old, 'lastFailure': issue}}
        return

    last_failure = issue or old.get('lastFailure')
    tracking = {'attempt': attempt, 'updatedAt': now, **dialogue_record(request, output)}
    if last_failure:
        tracking['lastFailure'] = last_failure
    if event == 'start':
        if attempt == previous:
            return
        row.status = 'build_running'
        tracking.update(step='calculating', activeUntil=active_until)
        if telegram_chat and not chat:
            chat['_telegram_chat'] = encrypt(json.dumps(telegram_chat).encode(), f'quote-chat:{org}:{row.id}')
        row.snapshot = {**clean_snapshot(request, None), **chat, 'tracking': tracking}
        return
    if attempt == previous and row.status != 'build_running':
        return
    build = verified_result(output)
    if build:
        if build.get('minimumEstimate') is True:
            row.status = 'build_no_fit'
            tracking.update(step='ready', reason='budget_too_low')
            tracking.setdefault('lastFailure', {'reason': 'budget_too_low', 'at': now})
        else:
            row.status = 'build_ready'
            tracking['step'] = 'ready'
            remember(row, attempt, event, build, request, now)
    else:
        error = payload.get('error')
        reason = error if isinstance(error, str) and re.fullmatch(r'[a-z_]{1,64}', error) else 'build_failed'
        row.status = 'build_no_fit' if reason in NO_FIT else 'build_unfinished' if reason in UNFINISHED else 'build_error'
        tracking.update(step='calculating', reason=reason, lastFailure=issue or {'reason': reason, 'at': now})
    row.snapshot = {**clean_snapshot(request, build), **chat, 'tracking': tracking}
    if row.status in {'build_error', 'build_no_fit', 'build_unfinished'}:
        from .manager_telegram import queue_calculation_failure_notice
        queue_calculation_failure_notice(db, row, attempt, tracking['reason'], now)


def order_progress(previous, *, calculation_only):
    if not previous:
        return {}
    tracking = {**previous, 'step': 'saved' if calculation_only else 'submitted', 'updatedAt': int(time.time())}
    tracking.pop('reason', None)
    tracking.pop('activeUntil', None)
    return {'tracking': tracking}
