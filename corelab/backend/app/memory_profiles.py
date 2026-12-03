"""Reuse exact-SKU evidence at import and reconcile new SKUs outside import transactions."""
from datetime import datetime, timezone
from functools import lru_cache
from io import BytesIO
import json
import logging
from pathlib import Path
import re
from urllib.parse import urljoin

import httpx
from sqlalchemy import select

from .db import SessionLocal
from .models import Attribute, AuditLog, CatalogSource, Category, Product, ProductAttribute
from .profile_specs import CODES, DOMAINS, SpecHTML, candidates, evidence, official

log = logging.getLogger(__name__)
_cursor = None


@lru_cache(maxsize=1)
def registry():
    path = Path(__file__).with_name('assets') / 'memory-profile-specs.json'
    records = {(r['group'], r['brand'].casefold(), r['article'].casefold()): r
               for r in json.loads(path.read_text(encoding='utf-8'))}
    certs = json.loads(path.with_name('intel-xmp-parts.json').read_text(encoding='utf-8'))
    for profile, table in certs.items():
        for brand, articles in table['parts'].items():
            for article in articles:
                key = ('ram', brand, article.casefold())
                cert = dict(group='ram', brand=brand, article=article, profiles=[profile],
                            url=table['url'], evidence=[f'{brand} {article}, {profile}'])
                if key not in records:
                    records[key] = cert
    return records


def identity(product):
    groups = {c.property_template_code for c in product.categories if c.property_template_code in CODES}
    if len(groups) == 1 and product.manufacturer and product.manufacturer_article:
        return groups.pop(), product.manufacturer.strip().casefold(), product.manufacturer_article.strip().casefold()


def fill(db, product, verified=None):
    key = identity(product)
    if not key:
        return False
    record = verified or registry().get(key)
    if not record or (record['group'], record['brand'].casefold(), record['article'].casefold()) != key:
        return False
    org = product.organization_id
    aid = db.scalar(select(Attribute.id).where(Attribute.organization_id == org, Attribute.code == CODES[key[0]]))
    if aid is None:
        return False
    row = db.scalar(select(ProductAttribute).where(ProductAttribute.product_id == product.id,
                    ProductAttribute.attribute_id == aid).with_for_update())
    if row and (row.value_state == 'not_applicable' or any(v is not None for v in
                (row.value_json, row.value_number, row.value_string, row.value_boolean))):
        return False
    if row is None:
        row = ProductAttribute(organization_id=org, product_id=product.id, attribute_id=aid)
        db.add(row)
    row.value_json = record['profiles']
    row.value_state = 'known'
    row.updated_at = datetime.now(timezone.utc)
    row.source_url = record['url']
    row.source_kind = 'manufacturer_document' if '.pdf' in record['url'].lower() else 'manufacturer_site'
    db.add(AuditLog(organization_id=org, action='properties.memory_profile_verified', object_type='product',
                    object_id=str(product.id), details={'code': CODES[key[0]], **record}))
    db.flush()
    return True


def fetch(client, url, brand):
    for _ in range(4):
        if not official(url, brand):
            return None
        with client.stream('GET', url) as response:
            if response.is_redirect and 'location' in response.headers:
                url = urljoin(url, response.headers['location'])
                continue
            if response.status_code != 200:
                return None
            body = bytearray()
            for chunk in response.iter_bytes(65536):
                if len(body) + len(chunk) > 12_000_000:
                    return None
                body.extend(chunk)
        if body.startswith(b'%PDF'):
            from pypdf import PdfReader
            pages = PdfReader(BytesIO(body)).pages
            # Model identification and published technical specifications precede setup instructions.
            text = '\n'.join(page.extract_text() or '' for page in pages[:16])
            return url, text.strip()[:240], text, 'pdf'
        parser = SpecHTML()
        parser.feed(body.decode('utf-8', errors='replace'))
        return url, ' | '.join(parser.headings), '\n'.join(parser.parts), 'html'
    return None


def lookup(client, group, brand, article, sources):
    urls = dict.fromkeys([*candidates(brand, article), *sources])
    for url in urls:
        if not official(url, brand) or re.search(r'\.(?:jpe?g|png|webp|zip)(?:[?#]|$)', url, re.I):
            continue
        try:
            doc = fetch(client, url, brand)
            value = evidence(group, brand, article, *doc) if doc else None
            if value:
                return dict(group=group, brand=brand, article=article, **value)
        except Exception:
            log.debug('Could not read manufacturer specification %s', url, exc_info=True)
    return None


def sync_missing(limit=12):
    """Cycle fairly through missing models; prioritize new imports each cycle."""
    global _cursor
    from sqlalchemy import func
    from .validity import lock_validation, revalidate_product

    with SessionLocal() as db:
        known = (select(ProductAttribute.id).join(Attribute).where(ProductAttribute.product_id == Product.id,
                 Attribute.code.in_(list(CODES.values())), ProductAttribute.value_state.in_(['known', 'not_applicable'])))
        query = (select(Product).join(CatalogSource).where(CatalogSource.code == 'corelab',
                 Product.categories.any(Category.property_template_code.in_(list(CODES))),
                 func.lower(Product.manufacturer).in_(list(DOMAINS)), Product.manufacturer_article.is_not(None),
                 ~known.exists()).order_by(Product.id.desc()))
        if _cursor is not None:
            query = query.where(Product.id < _cursor)
        products = list(db.scalars(query.limit(limit)))
        batch = []
        for p in products:
            key = identity(p)
            if key:
                urls = list(db.scalars(select(ProductAttribute.source_url).where(
                    ProductAttribute.product_id == p.id, ProductAttribute.source_url.is_not(None)).distinct()))
                batch.append((p.id, p.organization_id, key, p.manufacturer_article.strip(), urls))
        _cursor = products[-1].id if len(products) == limit else None
    with httpx.Client(timeout=5, follow_redirects=False) as client:
        for pid, org, key, article, urls in batch:
            verified = registry().get(key) or lookup(client, *key[:2], article, urls)
            if verified:
                with SessionLocal() as db:
                    db.info['organization_id'] = org
                    lock_validation(db)
                    p = db.get(Product, pid)
                    if p and identity(p) == key and fill(db, p, verified):
                        revalidate_product(db, p)
                        db.commit()
