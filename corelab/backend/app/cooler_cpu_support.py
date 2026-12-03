"""Validated, exact-model manufacturer assessments; never convert NSPR to watts."""
from datetime import date
import math
from urllib.parse import urlsplit

FIELDS = {'cpu', 'cooler', 'manufacturer', 'socket', 'cpuPowerW', 'powerKind',
          'powerSourceUrl', 'performance', 'mounting', 'sourceUrl', 'checkedAt', 'comment'}


def normalize_support(value):
    from .ai_research import _official_for_manufacturer
    if not isinstance(value, list) or not 1 <= len(value) <= 512:
        raise ValueError('Нужен непустой список подтверждений CPU–кулер (до 512)')
    result, seen = [], set()
    for item in value:
        if not isinstance(item, dict) or set(item) - FIELDS or FIELDS - {'comment'} - set(item):
            raise ValueError('Неполная или неизвестная структура подтверждения CPU–кулер')
        row = dict(item)
        for key in FIELDS - {'cpuPowerW', 'comment'}:
            if not isinstance(row[key], str) or not row[key].strip():
                raise ValueError('Пустое поле подтверждения CPU–кулер: ' + key)
            row[key] = row[key].strip()
        power = row['cpuPowerW']
        if isinstance(power, bool) or not isinstance(power, (int, float)) or not math.isfinite(power) or not 0 < power <= 2000:
            raise ValueError('Нужен подтверждённый предел мощности именно CPU')
        if row['powerKind'] not in ('mtp', 'ppt') or row['performance'] not in ('best', 'medium', 'low', 'base_only', 'restricted', 'unsupported', 'unknown') or row['mounting'] not in ('included', 'upgrade_required', 'unsupported'):
            raise ValueError('Неизвестные условия подтверждения CPU–кулер')
        for key in ('sourceUrl', 'powerSourceUrl'):
            u = urlsplit(row[key])
            if u.scheme != 'https' or not u.hostname or u.username or u.password:
                raise ValueError('Источник подтверждения должен быть HTTPS')
        if not _official_for_manufacturer(row['sourceUrl'], row['manufacturer']):
            raise ValueError('Совместимость должна подтверждаться производителем кулера')
        brand = 'Intel' if row['powerKind'] == 'mtp' else 'AMD'
        if not _official_for_manufacturer(row['powerSourceUrl'], brand):
            raise ValueError('MTP/PPT должен иметь официальный источник производителя CPU')
        try:
            checked = date.fromisoformat(row['checkedAt'])
        except ValueError as exc:
            raise ValueError('Некорректная дата подтверждения') from exc
        if not 0 <= (date.today() - checked).days <= 365:
            raise ValueError('Подтверждение просрочено или датировано будущим')
        if not isinstance(row.get('comment', ''), str) or len(row.get('comment', '')) > 2000:
            raise ValueError('Некорректное примечание подтверждения')
        identity = (row['cpu'].casefold(), row['cooler'].casefold())
        if identity in seen:
            raise ValueError('Повторная или противоречивая оценка одной пары CPU–кулер')
        seen.add(identity)
        result.append(row)
    # Incompatible/base-only rows are useful evidence, but cannot replace a
    # missing wattage for catalog admission.
    if not any(r['mounting'] == 'included' and r['performance'] in ('best', 'medium', 'low') for r in result):
        raise ValueError('Нет подтверждённой пары с поддержкой Turbo и штатным креплением')
    return result
