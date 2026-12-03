"""Complete reviewed internal USB headers on the six boards inspected in the pilot."""
import argparse
import json
from datetime import datetime, timezone
from sqlalchemy import select, func
from app.db import SessionLocal
from app.models import Attribute, AuditLog, Product, ProductAttribute
from app.validity import lock_validation, revalidate_product
from complete_m2_mount_evidence import EVIDENCE
from app.connector_inventory import normalize_connector_inventory

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    with SessionLocal() as db:
        db.info['organization_id'] = 1
        lock_validation(db)
        code = 'motherboard_internal_usb_headers'
        attr = db.scalar(select(Attribute).where(Attribute.organization_id == 1, Attribute.code == code))
        assert attr is not None
        changes = []
        for article, _, url in EVIDENCE:
            product = db.scalar(select(Product).where(Product.organization_id == 1,
                func.lower(Product.manufacturer_article) == article.lower()).with_for_update())
            assert product is not None
            row = db.scalar(select(ProductAttribute).where(ProductAttribute.product_id == product.id,
                ProductAttribute.attribute_id == attr.id).with_for_update())
            assert row and row.value_state == 'known', article
            before = normalize_connector_inventory(code, row.value_json)
            assert all(c['kind'] != 'none' for c in before), article
            expected = {'usb3_19pin': 2 if article == 'B550M PHANTOM GAMING 4' else 1}
            if article.startswith('A620AM'):
                expected['usb_c_type_e'] = 1
            updated = list(before)
            for kind, count in expected.items():
                existing = [c for c in before if c['kind'] == kind]
                if existing:
                    assert sum(c['count'] for c in existing) == count, (article, kind)
                else:
                    updated.append({'kind': kind, 'count': count,
                                    'raw': f'{count} x USB 3.2 Gen1 internal header' if kind == 'usb3_19pin' else '1 x front Type-C USB 3.2 Gen1 header'})
            if updated == before:
                continue
            changes.append({'product_id': product.id, 'article': article, 'before': row.value_json,
                            'before_source': row.source_url, 'after': updated, 'source_url': url})
            if args.apply:
                row.value_json = normalize_connector_inventory(code, updated)
                row.source_url = url
                row.source_kind = 'manufacturer_site'
                row.updated_at = datetime.now(timezone.utc)
                db.flush()
                assert revalidate_product(db, product)['validity_check'] is True, article
        audit_id = None
        if args.apply and changes:
            audit = AuditLog(organization_id=1, action='properties.board_usb_evidence_completed',
                object_type='products', object_id=','.join(str(c['product_id']) for c in changes),
                details={'changes': changes, 'api_calls': 0})
            db.add(audit)
            db.flush()
            audit_id = audit.id
            db.commit()
        print(json.dumps({'mode': 'apply' if args.apply else 'preview', 'changes': changes,
                          'audit_id': audit_id}, ensure_ascii=False, indent=2))

if __name__ == '__main__':
    main()
