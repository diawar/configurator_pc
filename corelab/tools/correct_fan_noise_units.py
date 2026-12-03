"""Preserve two published Arctic Sone values under the correct unit. Preview default."""
import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import select

from app.db import SessionLocal
from app.models import Attribute, AuditLog, Product, ProductAttribute, PropertyRule
from app.property_engine import RuleDefinition
from app.property_service import attach_rule
from app.validity import lock_validation, revalidate_product


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    evidence = json.loads(Path(__file__).with_name('connector-evidence-2026-11-13.json').read_text())
    targets = [p for p in evidence['products'] if p['id'] in (18174, 18109)]
    definition = RuleDefinition(code='case_fan_noise_sone', label='Уровень шума (Sone)',
        value_type='number', unit='Sone', minimum=0, level='optional',
        note='Паспортная громкость в Sone. Не сравнивать численно с dB(A).')
    with SessionLocal() as db:
        db.info['organization_id'] = 1
        lock_validation(db)
        dba = db.scalar(select(Attribute).where(Attribute.organization_id == 1,
                                               Attribute.code == 'case_fan_noise_dba'))
        sone = db.scalar(select(Attribute).where(Attribute.organization_id == 1,
                                                Attribute.code == definition.code))
        changes = []
        for item in targets:
            product = db.scalar(select(Product).where(Product.id == item['id'],
                Product.organization_id == 1).with_for_update())
            assert product and product.manufacturer_article == item['article']
            old = db.scalar(select(ProductAttribute).where(ProductAttribute.product_id == product.id,
                ProductAttribute.attribute_id == dba.id).with_for_update())
            if old.value_state == 'unknown' and sone:
                saved = db.scalar(select(ProductAttribute).where(ProductAttribute.product_id == product.id,
                    ProductAttribute.attribute_id == sone.id))
                if saved and saved.value_state == 'known' and float(saved.value_number) == 0.3:
                    continue
            assert old.value_state == 'known' and float(old.value_number) == 0.3
            changes.append({'product_id': product.id, 'before': {'code': dba.code,
                'value': str(old.value_number), 'unit': dba.unit, 'source_url': old.source_url},
                'after': {'code': definition.code, 'value': 0.3, 'unit': 'Sone',
                          'source_url': item['url'], 'dba_state': 'unknown'}})
            if args.apply:
                for category in product.categories:
                    if not category.selection_category:
                        continue
                    rule = db.scalar(select(PropertyRule).where(PropertyRule.category_id == category.id,
                        PropertyRule.code == definition.code, PropertyRule.source == 'internal'))
                    if rule is None:
                        attach_rule(db, category.id, definition)
                db.flush()
                sone = db.scalar(select(Attribute).where(Attribute.organization_id == 1,
                                                        Attribute.code == definition.code))
                assert sone
                old.value_number = None
                old.value_state = 'unknown'
                old.updated_at = datetime.now(timezone.utc)
                db.add(ProductAttribute(organization_id=1, product_id=product.id, attribute_id=sone.id,
                    value_number=0.3, value_state='known', source_url=item['url'],
                    source_kind='manufacturer_document' if '.pdf' in item['url'] else 'manufacturer_site'))
                previous = product.validity_check
                report = revalidate_product(db, product)
                assert previous is not True or report['validity_check'] is True
        if args.apply and changes:
            db.add(AuditLog(organization_id=1, action='properties.noise_units_corrected',
                object_type='products', object_id=','.join(str(p['product_id']) for p in changes),
                details={'changes': changes, 'api_calls': 0, 'conversion_performed': False}))
            db.commit()
        print(json.dumps({'mode': 'apply' if args.apply else 'preview', 'changes': changes},
                         ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
