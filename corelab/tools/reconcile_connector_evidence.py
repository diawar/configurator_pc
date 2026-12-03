"""Apply this session's reviewed existing-connector corrections; preview by default."""
import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import select

from app.connector_inventory import normalize_connector_inventory
from app.db import SessionLocal
from app.models import Attribute, AuditLog, Product, ProductAttribute
from app.validity import lock_validation, revalidate_product


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    path = Path(__file__).with_name('connector-evidence-2026-11-13.json')
    evidence = json.loads(path.read_text())
    with SessionLocal() as db:
        db.info['organization_id'] = evidence['organization_id']
        lock_validation(db)
        attr = db.scalar(select(Attribute).where(Attribute.organization_id == evidence['organization_id'],
                                                  Attribute.code == evidence['code']))
        assert attr is not None and attr.value_type == 'list'
        changes, touched = [], []
        for item in evidence['products']:
            product = db.scalar(select(Product).where(Product.id == item['id'],
                Product.organization_id == evidence['organization_id']).with_for_update())
            assert product and product.manufacturer_article == item['article'], item['id']
            row = db.scalar(select(ProductAttribute).where(ProductAttribute.product_id == product.id,
                ProductAttribute.attribute_id == attr.id).with_for_update())
            assert row and row.value_state == 'known' and row.value_json, item['id']
            canonical = normalize_connector_inventory(attr.code, item['value'])
            if canonical == row.value_json and row.source_url == item['url']:
                continue
            changes.append({'product_id': product.id, 'article': item['article'],
                'before': {'value': row.value_json, 'source_url': row.source_url,
                           'source_kind': row.source_kind},
                'after': {'value': canonical, 'source_url': item['url']},
                'evidence': item['evidence']})
            if args.apply:
                row.value_json = canonical
                row.source_url = item['url']
                row.source_kind = 'manufacturer_document' if '.pdf' in item['url'] else 'manufacturer_site'
                row.updated_at = datetime.now(timezone.utc)
                touched.append((product, product.validity_check))
        reports = []
        if args.apply and changes:
            db.flush()
            for product, old_validity in touched:
                report = revalidate_product(db, product)
                assert old_validity is not True or report['validity_check'] is True, product.id
                reports.append({'product_id': product.id, **report})
            audit = AuditLog(organization_id=evidence['organization_id'],
                action='properties.connector_evidence_reconciled', object_type='products',
                object_id=','.join(str(p.id) for p, _ in touched),
                details={'evidence_file': path.name, 'api_calls': 0, 'changes': changes})
            db.add(audit); db.flush()
            audit_id = audit.id
            db.commit()
        else:
            audit_id = None
        print(json.dumps({'mode': 'apply' if args.apply else 'preview', 'changes': changes,
                          'audit_id': audit_id, 'validation': reports}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
