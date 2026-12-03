"""Bounded public XML feed retrieval and exact SKU lookup. No product creation."""
import asyncio
from datetime import datetime, timedelta, timezone
import http.client
import ipaddress
import logging
import socket
import ssl
from urllib.parse import urlsplit
from xml.etree import ElementTree as ET

from sqlalchemy import select

MAX_BYTES = 20 * 1024 * 1024
REFRESH_INTERVAL = timedelta(hours=1)
logger = logging.getLogger(__name__)

def public_url(value):
    value = value.strip()
    parsed = urlsplit(value)
    if (parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password
            or parsed.fragment or parsed.port not in (None, 443)
            or any(c.isspace() for c in value)):
        raise ValueError('Укажите публичный HTTPS-адрес без пароля и нестандартного порта')
    return value

def parse_feed(content):
    if len(content) > MAX_BYTES or b'<!DOCTYPE' in content.upper() or b'<!ENTITY' in content.upper():
        raise ValueError('Недопустимый XML или размер файла больше 20 МБ')
    try:
        root = ET.fromstring(content)
    except ET.ParseError as exc:
        raise ValueError('Не удалось прочитать XML') from exc
    if root.tag != 'products':
        raise ValueError('Ожидается XML products / product / sku, url')
    links = {}
    for row in root.findall('product'):
        sku = (row.findtext('sku') or '').strip()
        url = public_url(row.findtext('url') or '')
        if not sku or len(sku) > 200 or len(url) > 2000:
            raise ValueError('В XML есть пустой или слишком длинный SKU/URL')
        if sku in links and links[sku] != url:
            raise ValueError(f'Для SKU {sku} указаны разные ссылки')
        links[sku] = url
        if len(links) > 100000:
            raise ValueError('В файле больше 100 000 товаров')
    if not links:
        raise ValueError('В XML нет ссылок на товары')
    return links

def download_feed(url):
    parsed = urlsplit(public_url(url))
    addresses = socket.getaddrinfo(parsed.hostname, 443, type=socket.SOCK_STREAM)
    if not addresses or any(not ipaddress.ip_address(a[4][0]).is_global for a in addresses):
        raise ValueError('Адрес должен вести на публичный сайт')
    # Pin the checked address; TLS still verifies the original hostname.
    connection = http.client.HTTPSConnection(parsed.hostname, timeout=20)
    raw = socket.create_connection((addresses[0][4][0], 443), timeout=20)
    try:
        connection.sock = ssl.create_default_context().wrap_socket(raw, server_hostname=parsed.hostname)
        connection.request('GET', parsed.path + ('?' + parsed.query if parsed.query else '') or '/',
                           headers={'Accept': 'application/xml', 'User-Agent': 'CoreLab SKU links'})
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError(f'Сайт вернул HTTP {response.status}. Укажите конечный адрес XML')
        return parse_feed(response.read(MAX_BYTES + 1))
    finally:
        connection.close()
        raw.close()

def lookup(settings, sku):
    return (settings or {}).get('items', {}).get(str(sku))


def refresh_due_product_links():
    """Refresh the configured OVER feed without blocking catalog or quote reads."""
    from .catalog_import import OVER_ORGANIZATION_NAME
    from .db import SessionLocal
    from .models import AuditLog, Organization

    now = datetime.now(timezone.utc)
    attempted_at = now.isoformat()
    settings_column = Organization.product_links
    with SessionLocal.begin() as db:
        row = db.execute(select(
            Organization.id,
            settings_column['url'].as_string(),
            settings_column['updated_at'].as_string(),
            settings_column['refresh_attempted_at'].as_string(),
        ).where(Organization.name == OVER_ORGANIZATION_NAME, Organization.is_active.is_(True))
            .with_for_update()).one_or_none()
        if row is None or not row[1]:
            return
        organization_id, url, updated_at, last_attempt = row
        # Both timestamps are written with the same UTC ISO format.
        latest = max(filter(None, (updated_at, last_attempt)), default=None)
        if latest and now < datetime.fromisoformat(latest) + REFRESH_INTERVAL:
            return
        organization = db.get(Organization, organization_id)
        organization.product_links = {**organization.product_links, 'refresh_attempted_at': attempted_at}

    try:
        items = download_feed(url)
    except (ValueError, OSError, http.client.HTTPException) as error:
        logger.warning("OVER product links refresh failed (%s); retaining the last map", type(error).__name__)
        return

    with SessionLocal.begin() as db:
        organization = db.get(Organization, organization_id, with_for_update=True)
        if not organization or not organization.is_active or organization.name != OVER_ORGANIZATION_NAME:
            return
        current = organization.product_links or {}
        if current.get('url') != url or current.get('refresh_attempted_at') != attempted_at:
            return
        organization.product_links = {
            **current, 'items': items, 'updated_at': datetime.now(timezone.utc).isoformat(),
        }
        db.add(AuditLog(organization_id=organization_id, action='settings.product_links_updated',
                        object_type='organization', object_id=str(organization_id),
                        details={'url': url, 'count': len(items), 'automatic': True}))
    logger.info("OVER product links refreshed: %s links", len(items))


async def run_product_links_worker(stop: asyncio.Event):
    while not stop.is_set():
        try:
            await asyncio.to_thread(refresh_due_product_links)
        except Exception:
            logger.exception("OVER product links schedule check failed")
        try:
            await asyncio.wait_for(stop.wait(), timeout=30)
        except TimeoutError:
            pass
