"""Append reviewed SSD mounting sizes to existing slot descriptions; no API calls."""
import argparse
import json
from datetime import datetime, timezone
from sqlalchemy import select, func
from app.db import SessionLocal
from app.models import Attribute, AuditLog, Product, ProductAttribute
from app.validity import lock_validation, revalidate_product

# Slot order and lengths checked in each manufacturer's Storage section.
# Key-E Wi-Fi slots are deliberately excluded.
EVIDENCE = [
    ('B550M-HDV', ['2242/2260/2280'], 'https://www.asrock.com/MB/AMD/B550M-HDV/index.asp'),
    ('B550M PHANTOM GAMING 4', ['2280', '2280'], 'https://pg.asrock.com/MB/AMD/B550M%20Phantom%20Gaming%204/index.us.asp'),
    ('B450 PRO4 R2.0', ['2242/2260/2280', '2230/2242/2260/2280/22110'], 'https://www.asrock.com/mb/AMD/B450%20Pro4%20R2.0/index.asp'),
    ('A520M-HVS', ['2242/2260/2280'], 'https://www.asrock.com/mb/AMD/A520M-HVS/index.asp'),
    ('A620AM-HVS', ['2280', '2260/2280'], 'https://www.asrock.com/mb/AMD/A620AM-HVS/'),
    ('A620AM PRO-A WIFI', ['2260/2280', '2260/2280', '2260/2280'], 'https://asrock.com/MB/AMD/A620AM%20Pro-A%20WiFi/index.us.asp'),
]

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    with SessionLocal() as db:
        db.info['organization_id'] = 1
        lock_validation(db)
        attr = db.scalar(select(Attribute).where(Attribute.organization_id == 1, Attribute.code == 'motherboard_m2_interfaces'))
        assert attr is not None and attr.value_type == 'list'
        changes = []
        for article, sizes, url in EVIDENCE:
            products = list(db.scalars(select(Product).where(Product.organization_id == 1,
                func.lower(Product.manufacturer_article) == article.lower())).all())
            assert len(products) == 1, (article, len(products))
            product = products[0]
            row = db.scalar(select(ProductAttribute).where(ProductAttribute.product_id == product.id,
                ProductAttribute.attribute_id == attr.id).with_for_update())
            assert row and row.value_state == 'known' and isinstance(row.value_json, list), article
            assert len(row.value_json) == len(sizes), (article, row.value_json)
            updated = [value if f'SSD sizes {size}' in value else f'{value}; SSD sizes {size}'
                       for value, size in zip(row.value_json, sizes)]
            if updated == row.value_json:
                continue
            change = {'product_id': product.id, 'article': product.manufacturer_article,
                      'before': row.value_json, 'before_source': row.source_url,
                      'after': updated, 'source_url': url}
            changes.append(change)
            if args.apply:
                row.value_json = updated
                row.source_url = url
                row.source_kind = 'manufacturer_site'
                row.updated_at = datetime.now(timezone.utc)
                db.flush()
                report = revalidate_product(db, product)
                assert report['validity_check'] is True, article
        audit_id = None
        if args.apply and changes:
            audit = AuditLog(organization_id=1, action='properties.m2_mount_evidence_completed',
                object_type='products', object_id=','.join(str(c['product_id']) for c in changes),
                details={'changes': changes, 'api_calls': 0, 'script': __file__.split('/')[-1]})
            db.add(audit)
            db.flush()
            audit_id = audit.id
            db.commit()
        print(json.dumps({'mode': 'apply' if args.apply else 'preview', 'changes': changes,
                          'audit_id': audit_id}, ensure_ascii=False, indent=2))

if __name__ == '__main__':
    main()
