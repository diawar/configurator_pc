"""Fill reviewed CPU memory ceilings locally; preview rolls back all writes."""
import argparse
import json
from datetime import datetime, timezone
from pathlib import Path
from sqlalchemy import select
from app.db import SessionLocal
from app.models import Attribute, AuditLog, CatalogSource, Product, ProductAttribute, PropertyRule, Category
from app.property_engine import RuleDefinition, normalize
from app.validity import lock_validation, revalidate_product

parser = argparse.ArgumentParser()
parser.add_argument('--evidence', required=True)
parser.add_argument('--apply', action='store_true')
args = parser.parse_args()
plan = json.loads(Path(args.evidence).read_text(encoding='utf-8'))
assert plan['organization_id'] == 1 and plan['api_calls'] == 0
columns = ('value_string', 'value_number', 'value_boolean', 'value_json')

def snapshot(row):
    if row is None:
        return None
    return {**{c: str(getattr(row, c)) if c == 'value_number' and getattr(row,c) is not None
               else getattr(row,c) for c in columns}, 'value_state': row.value_state,
            'source_url': row.source_url, 'source_kind': row.source_kind,
            'updated_at': row.updated_at.isoformat()}

def admitted(db):
    return set(db.scalars(select(Product.id).join(CatalogSource).where(Product.organization_id == 1, CatalogSource.code == 'corelab', Product.status == 'active', Product.is_archived.is_not(True), Product.selection_enabled.is_(True), Product.validity_check.is_(True), Product.categories.any(Category.selection_category.is_(True)))))

with SessionLocal() as db:
    db.info['organization_id'] = 1
    lock_validation(db)
    before_ids = admitted(db)
    changes, touched = [], {}
    for item in plan['products']:
        p = db.scalar(select(Product).join(CatalogSource).where(Product.id == item['product_id'],
            Product.organization_id == 1, CatalogSource.code == 'corelab').with_for_update(of=Product))
        assert p and (p.sku, p.name, p.manufacturer_article) == (
            item['expected_sku'], item['expected_name'], item['expected_article'])
        assert set(item['properties']) == {'max_memory_gb'}
        for code, entry in item['properties'].items():
            assert entry['source_kind'] in ('manual', 'manufacturer_site')
            assert entry['evidence'] and entry['source_url'].startswith('https://')
            attr = db.scalar(select(Attribute).where(Attribute.organization_id == 1, Attribute.code == code))
            assert attr
            rules = list(db.scalars(select(PropertyRule).where(PropertyRule.organization_id == 1,
                PropertyRule.active.is_(True), PropertyRule.source == 'internal',
                PropertyRule.category_id.in_([c.id for c in p.categories]), PropertyRule.attribute_id == attr.id)))
            assert rules, (p.id, code, 'no active category rule')
            value = entry['value']
            for r in rules:
                rule = RuleDefinition.model_validate(r.definition)
                # Conditional values require a dedicated reviewed import, not this scalar helper.
                assert rule.applies_when is None and rule.condition is None
                assert normalize(value, rule) == value
                assert attr.value_type == rule.value_type
            assert attr.value_type in ('string', 'enum', 'integer', 'number', 'boolean') or (
                attr.value_type == 'list' and code == 'cpu_cooler_sockets'
                and isinstance(value, list) and value
                and all(isinstance(socket, str) and socket.strip() for socket in value)
                and len(value) == len(set(value)))
            row = db.scalar(select(ProductAttribute).where(ProductAttribute.organization_id == 1,
                ProductAttribute.product_id == p.id, ProductAttribute.attribute_id == attr.id).with_for_update())
            actual = next((getattr(row,c) for c in columns if row is not None and getattr(row,c) is not None), None)
            if row and row.value_state == 'known' and actual is not None and normalize(actual, rule) == value:
                continue
            before = snapshot(row)
            assert before == entry['expected_before'], (p.id, code, 'stale evidence')
            assert row is None or (row.value_state == 'unknown' and actual in (None, '', [])), (p.id, code, 'not missing')
            changes.append(dict(product_id=p.id, attribute_id=attr.id, code=code, before=before,
                after=value, source_url=entry['source_url'], source_kind=entry['source_kind'], evidence=entry['evidence'], conflict=entry.get('conflict')))
            touched[p.id] = (p, p.validity_check)
            if True:  # Preview writes are rolled back after validation.
                if row is None:
                    row = ProductAttribute(organization_id=1, product_id=p.id, attribute_id=attr.id)
                    db.add(row)
                for c in columns:
                    setattr(row,c,None)
                column = 'value_json' if attr.value_type == 'list' else 'value_number' if attr.value_type in ('number','integer') else 'value_boolean' if attr.value_type == 'boolean' else 'value_string'
                setattr(row,column,value)
                row.value_state, row.source_url = 'known', entry['source_url']
                row.source_kind = entry['source_kind']
                row.updated_at = datetime.now(timezone.utc)
    if changes:
        db.flush()
        for p, old_validity in touched.values():
            result = revalidate_product(db,p)
            assert result['validity_check'] is True, (p.id,result)
        db.flush()
        after_ids = admitted(db)
        assert not before_ids - after_ids
        audit = AuditLog(organization_id=1,action='properties.cpu_memory_offline_filled',object_type='products',
            object_id=','.join(map(str,touched)),details=dict(evidence_file=args.evidence,api_calls=0,changes=changes))
        db.add(audit)
        db.flush()
        audit_id = audit.id
        if args.apply: db.commit()
        else: db.rollback()
    else:
        audit_id = None
    if not changes:
        after_ids = admitted(db)
    print(json.dumps(dict(mode='apply' if args.apply else 'preview',properties=len(changes),
        products=len(touched),audit_id=audit_id if args.apply else None,before_admitted=len(before_ids),after_admitted=len(after_ids),newly_admitted_ids=sorted(after_ids-before_ids),removed_ids=sorted(before_ids-after_ids),api_calls=0,changes=changes),ensure_ascii=False,default=str))
