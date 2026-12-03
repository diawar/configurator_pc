"""Free manufacturer matching after property imports and during reconciliation.

No AI clients, search APIs, cookies or credentials. CPU-centric Noctua tables
contain every cooler: importing a new cooler never needs a model whitelist.
"""
from datetime import date, datetime, timezone
from html.parser import HTMLParser
import re
import logging
import threading
import time
from urllib.parse import urlsplit
import httpx
from sqlalchemy import select

_guard = threading.Lock()
_cache = {}
_cursors = {}
_backoff_until = 0.0
logger = logging.getLogger(__name__)


def identity(value):
    value = re.sub(r'^(?:Intel|AMD|Noctua)\s+', '', value or '', flags=re.I)
    return re.sub('[^a-z0-9]', '', re.sub(r'\s+(?:OEM|BOX|TRAY)\s*$', '', value, flags=re.I).lower())


class CompatibilityTable(HTMLParser):
    def __init__(self):
        super().__init__(); self.rows = []; self.headings = []; self._heading = None; self._row = None; self._cell = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'h1': self._heading = []
        if tag == 'tr': self._row = []
        if tag in ('td', 'th') and self._row is not None: self._cell = []
        if tag == 'img' and self._cell is not None:
            self._cell.extend([attrs.get('alt', ''), attrs.get('title', '')])

    def handle_data(self, data):
        if self._heading is not None: self._heading.append(data)
        if self._cell is not None: self._cell.append(data)

    def handle_endtag(self, tag):
        if tag == 'h1' and self._heading is not None:
            self.headings.append(' '.join(self._heading)); self._heading = None
        if tag in ('td', 'th') and self._cell is not None:
            self._row.append(' '.join(' '.join(self._cell).split())); self._cell = None
        if tag == 'tr' and self._row is not None:
            self.rows.append(self._row); self._row = None


def parse_table(html, cpu_model):
    parser = CompatibilityTable(); parser.feed(html)
    if sum(identity(h) == identity(cpu_model) for h in parser.headings) != 1:
        raise ValueError('Manufacturer CPU identity not confirmed')
    result = {}
    for cells in parser.rows:
        if len(cells) < 4 or not cells[0] or cells[0].lower() == 'model': continue
        mounting, performance = cells[2].lower(), cells[3].lower()
        mount = 'included' if re.fullmatch(r'(?:compatible\s*)+', mounting) else 'unsupported' if re.fullmatch(r'(?:incompatible\s*)+', mounting) else 'upgrade_required'
        grades = {'oc3': 'best', 'oc2': 'medium', 'oc1': 'low', 'oc0': 'base_only',
                  'best turbo/overclocking headroom': 'best', 'medium turbo/overclocking headroom': 'medium',
                  'low turbo/overclocking headroom': 'low', 'compatible without turbo/overclocking headroom': 'base_only'}
        found = {v for k, v in grades.items() if re.search(r'(?<!\w)' + re.escape(k) + r'(?!\w)', performance)}
        grade = next(iter(found)) if len(found) == 1 else 'unknown'
        comment = ' '.join(cells[4:]).strip()
        if comment: grade = 'restricted'
        key = identity(cells[0])
        if key in result: raise ValueError('Duplicate cooler identity in manufacturer table')
        result[key] = dict(cooler=cells[0], mounting=mount, performance=grade, comment=comment)
    if not result: raise ValueError('Manufacturer compatibility table is empty or changed')
    return result


def fetch_table(cpu_model, manufacturer, get=None):
    global _backoff_until
    # Fixed HTTPS manufacturer host. Names are encoded into a local slug, never
    # accepted as arbitrary URLs. No redirects to third-party hosts are followed.
    name = re.sub(r'\s+(?:OEM|BOX|TRAY)\s*$', '', cpu_model, flags=re.I)
    name = re.sub(r'^(?:Intel|AMD)\s+', '', name, flags=re.I)
    slug = re.sub('[^a-z0-9]+', '-', (manufacturer + '-' + name).lower()).strip('-')
    url = 'https://www.noctua.at/en/compatibility/by-components/cpus/' + slug
    now = time.monotonic()
    if _backoff_until > now: raise RuntimeError('manufacturer_retry_later')
    cached = _cache.get(url)
    if cached and now - cached[0] < 86400: return url, cached[1]
    response = (get or httpx.get)(url, timeout=8, follow_redirects=False, headers={'User-Agent': 'CoreLab manufacturer compatibility lookup'})
    if response.status_code == 429:
        delay = response.headers.get('Retry-After', '3600')
        _backoff_until = now + max(3600, min(86400, int(delay) if delay.isdigit() else 3600))
        raise RuntimeError('manufacturer_http_429')
    response.raise_for_status()
    if response.is_redirect or urlsplit(str(response.url)).hostname != 'www.noctua.at' or len(response.content) > 4_000_000:
        raise ValueError('Untrusted or oversized manufacturer response')
    table = parse_table(response.text, cpu_model)
    _cache[url] = (now, table)
    return url, table


def enqueue_sync(background_tasks, db, organization_id=None):
    from sqlalchemy.orm import sessionmaker
    organization_id = organization_id if organization_id is not None else db.info['organization_id']
    background_tasks.add_task(sync_manufacturer_coolers, organization_id,
                              session_factory=sessionmaker(bind=db.get_bind(), autoflush=False))


def sync_manufacturer_coolers(organization_id=None, *, fetch=fetch_table, session_factory=None):
    from .db import SessionLocal
    from .models import Attribute, AuditLog, Product, ProductAttribute
    from .cooler_cpu_support import normalize_support
    from .validity import lock_validation, revalidate_product
    from .ai_research import _official_for_manufacturer
    Session = session_factory or SessionLocal
    if not _guard.acquire(blocking=False): return {'status': 'already_running', 'api_calls': 0}
    try:
        with Session() as db:
            if organization_id is not None: db.info['organization_id'] = organization_id
            query = select(Product).where(Product.status == 'active', Product.is_archived.is_not(True), Product.manufacturer.ilike('Noctua'), Product.categories.any(selection_category=True))
            if organization_id is not None: query = query.where(Product.organization_id == organization_id)
            products = list(db.scalars(query))
            scopes = [(p.organization_id, p.id, p.manufacturer_article or '') for p in products]
        changed = []; errors = []; requests = 0
        for org, pid, cooler_model in scopes:
            with Session() as db:
                db.info['organization_id'] = org
                product = db.get(Product, pid)
                attrs = {a.code: r for r, a in db.execute(select(ProductAttribute, Attribute).join(Attribute).where(ProductAttribute.product_id == pid))}
                support_attr = db.scalar(select(Attribute).where(Attribute.organization_id == org, Attribute.code == 'cpu_cooler_official_cpu_support'))
                sockets = (attrs.get('cpu_cooler_sockets').value_json if attrs.get('cpu_cooler_sockets') else None) or []
                if not sockets or support_attr is None: continue
                cpus = list(db.scalars(select(Product).where(Product.organization_id == org, Product.status == 'active', Product.is_archived.is_not(True), Product.categories.any(name='Процессоры'))))
                candidates = []
                for cpu in cpus:
                    values = {a.code: r for r, a in db.execute(select(ProductAttribute, Attribute).join(Attribute).where(ProductAttribute.product_id == cpu.id, ProductAttribute.value_state == 'known'))}
                    socket = values.get('socket'); kind = 'ppt' if (cpu.manufacturer or '').casefold() == 'amd' else 'mtp'
                    power = values.get('cpu_ppt_w' if kind == 'ppt' else 'cpu_max_turbo_power_w')
                    if socket and socket.value_string in sockets and power and power.value_number and power.source_url and _official_for_manufacturer(power.source_url, 'AMD' if kind == 'ppt' else 'Intel'):
                        candidates.append((cpu.manufacturer_article or '', cpu.manufacturer, socket.value_string, kind, float(power.value_number), power.source_url))
            rows = []; examined = set()
            start = _cursors.get((org,pid), 0) % max(1,len(candidates))
            ordered = candidates[start:] + candidates[:start]
            processed = 0
            for cpu_model, brand, socket, kind, power, power_source in ordered:
                if processed >= 6: break
                try:
                    requests += 1; url, table = fetch(cpu_model, brand); processed += 1
                    examined.add(identity(cpu_model))
                    row = table.get(identity(cooler_model))
                    if not row or row['mounting'] != 'included' or row['performance'] not in ('best', 'medium', 'low'): continue
                    rows.append(dict(row, cpu=cpu_model, cooler=cooler_model, manufacturer='Noctua', socket=socket,
                        cpuPowerW=power, powerKind=kind, powerSourceUrl=power_source, sourceUrl=url, checkedAt=date.today().isoformat()))
                except Exception as exc:
                    errors.append(str(exc)[:200]); break
            _cursors[(org,pid)] = start + processed
            if not examined: continue
            with Session() as db:
                db.info['organization_id'] = org; lock_validation(db)
                product = db.scalar(select(Product).where(Product.id == pid, Product.organization_id == org).with_for_update())
                if not product or product.manufacturer_article != cooler_model: continue
                value = db.scalar(select(ProductAttribute).where(ProductAttribute.product_id == pid, ProductAttribute.attribute_id == support_attr.id).with_for_update())
                # Merge by exact CPU identity. No previously recorded row is lost
                # when the bounded batch or upstream returns a partial table.
                previous = value.value_json if value and value.value_state == 'known' else []
                merged = {identity(r['cpu']): r for r in previous or [] if identity(r['cpu']) not in examined and 0 <= (date.today()-date.fromisoformat(r['checkedAt'])).days <= 365}
                merged.update({identity(r['cpu']): r for r in rows}); result = normalize_support(list(merged.values())) if merged else []
                if previous == result: continue
                if value is None:
                    value = ProductAttribute(organization_id=org, product_id=pid, attribute_id=support_attr.id); db.add(value)
                value.value_json=result; value.value_string=value.value_number=value.value_boolean=None
                value.value_state='known' if result else 'unknown'; value.source_url=url; value.source_kind='manufacturer_site'; value.updated_at=datetime.now(timezone.utc)
                revalidate_product(db, product)
                db.add(AuditLog(organization_id=org, action='properties.manufacturer_cpu_support_synced', object_type='product', object_id=str(pid), details={'before':previous,'after':result,'api_calls':0,'paid_api_calls':0}))
                db.commit(); changed.append(pid)
        if errors:
            logger.warning('Free Noctua matching deferred: %s', '; '.join(sorted(set(errors))))
        return {'status':'source_unavailable' if errors else 'complete','changed_product_ids':changed,'errors':errors,'public_page_checks':requests,'api_calls':0}
    finally:
        _guard.release()
