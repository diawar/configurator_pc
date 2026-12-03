from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

from app import db as database, product_links
from app.models import AuditLog, Organization
from app.product_links import parse_feed, lookup, public_url
from test_catalog_views import catalog_client  # noqa: F401

def test_exact_skus_and_duplicate_guard():
    links = parse_feed(b'<products><product><sku>001</sku><url>https://shop.kz/p/1</url></product></products>')
    assert lookup({'items': links}, '001') == 'https://shop.kz/p/1'
    assert lookup({'items': links}, '1') is None
    with pytest.raises(ValueError):
        parse_feed(b'<products><product><sku>a</sku><url>https://shop.kz/1</url></product><product><sku>a</sku><url>https://shop.kz/2</url></product></products>')

@pytest.mark.parametrize('url', ['javascript:alert(1)', 'https://user:pass@example.com/a', 'http://example.com/a', 'https://example.com:8000/a'])
def test_invalid_links(url):
    with pytest.raises(ValueError): public_url(url)

def test_entities_and_empty_feed_rejected():
    for xml in [b'<!DOCTYPE products><products/>', b'<products/>', b'<other/>']:
        with pytest.raises(ValueError): parse_feed(xml)


def test_hourly_refresh_preserves_last_map_and_waits_after_failed_attempt(catalog_client, monkeypatch):
    _, db = catalog_client
    factory = sessionmaker(bind=db.bind)
    monkeypatch.setattr(database, 'SessionLocal', factory)
    feed = 'https://over-shop.kz/sku.xml'
    old = {'001': 'https://over-shop.kz/old/'}
    new = {'002': 'https://over-shop.kz/new/'}
    old_at = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
    settings = {'url': feed, 'items': old, 'updated_at': old_at}
    db.get(Organization, 1).product_links = settings
    db.add(Organization(id=2, name='Other shop', product_links=settings))
    db.commit()

    attempts = []
    def download(url):
        attempts.append(url)
        if len(attempts) == 1:
            raise ValueError('Invalid XML')
        return new

    monkeypatch.setattr(product_links, 'download_feed', download)
    product_links.refresh_due_product_links()
    product_links.refresh_due_product_links()
    assert attempts == [feed]
    db.expire_all()
    over = db.get(Organization, 1)
    assert over.product_links['items'] == old
    assert over.product_links['updated_at'] == old_at
    over.product_links = {
        **over.product_links,
        'refresh_attempted_at': (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat(),
    }
    db.commit()

    product_links.refresh_due_product_links()
    product_links.refresh_due_product_links()
    assert attempts == [feed, feed]
    db.expire_all()
    assert over.product_links['items'] == new
    assert over.product_links['updated_at'] > old_at
    assert db.get(Organization, 2).product_links == settings
    audit = db.scalar(select(AuditLog).where(AuditLog.action == 'settings.product_links_updated'))
    assert audit.user_id is None and audit.details['automatic'] is True


def test_hourly_refresh_does_not_overwrite_manual_update_in_flight(catalog_client, monkeypatch):
    _, db = catalog_client
    factory = sessionmaker(bind=db.bind)
    monkeypatch.setattr(database, 'SessionLocal', factory)
    feed = 'https://over-shop.kz/sku.xml'
    db.get(Organization, 1).product_links = {'url': feed, 'items': {}}
    db.commit()
    manual = {'url': feed, 'items': {'a': 'https://over-shop.kz/manual/'},
              'updated_at': datetime.now(timezone.utc).isoformat()}

    def download(_url):
        with factory.begin() as admin:
            admin.get(Organization, 1).product_links = manual
        return {'a': 'https://over-shop.kz/automatic/'}

    monkeypatch.setattr(product_links, 'download_feed', download)
    product_links.refresh_due_product_links()
    db.expire_all()
    assert db.get(Organization, 1).product_links == manual
