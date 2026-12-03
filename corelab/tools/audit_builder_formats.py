"""Read-only audit of stored facts against the builder's actual input formats.

Run inside backend: python /opt/corelab-tools/audit_builder_formats.py
No API providers, catalog writes, or eligibility changes are performed.
"""
import json
import re
from collections import Counter
from decimal import Decimal
from pathlib import Path

from sqlalchemy import select

from app.connector_inventory import CONNECTOR_CODES, normalize_connector_inventory
from app.db import SessionLocal
from app.models import Attribute, Product, ProductAttribute


def main():
    adapter = next(path for path in (
        Path('/performance/corelab-data.cjs'),
        Path(__file__).resolve().parents[2] / 'tools/corelab-data.cjs',
    ) if path.is_file())
    formats = {}
    for kind, code in re.findall(r"\b(n|s|b|list|connectors)\('([^']+)'\)", adapter.read_text()):
        formats.setdefault(code, set()).add(kind)
    summary, changes, invalid = Counter(), Counter(), []
    products = set()
    with SessionLocal() as db:
        rows = db.execute(select(Product, Attribute, ProductAttribute).join(
            ProductAttribute, ProductAttribute.product_id == Product.id).join(
            Attribute, Attribute.id == ProductAttribute.attribute_id).where(
            ProductAttribute.value_state == 'known'))
        for product, attr, row in rows:
            summary['known_values'] += 1
            products.add(product.id)
            populated = [v for v in (row.value_string, row.value_number, row.value_boolean,
                                    row.value_json) if v is not None]
            if attr.code not in formats:
                continue
            summary['builder_values'] += 1
            try:
                if len(populated) != 1:
                    raise ValueError('Expected exactly one value storage column')
                value = populated[0]
                if attr.code in CONNECTOR_CODES:
                    canonical = normalize_connector_inventory(attr.code, value)
                    if canonical != value:
                        changes[attr.code] += 1
                    summary['connector_values'] += 1
                else:
                    valid = {
                        'n': isinstance(value, (int, float, Decimal)) and not isinstance(value, bool),
                        's': isinstance(value, str) and bool(value.strip()),
                        'b': isinstance(value, bool),
                        'list': isinstance(value, list) and all(isinstance(v, str) for v in value),
                    }
                    if not any(valid.get(kind, False) for kind in formats[attr.code]):
                        raise ValueError('Stored value does not match builder format: ' +
                                         '/'.join(sorted(formats[attr.code])))
            except ValueError as exc:
                invalid.append({'organization_id': product.organization_id, 'product_id': product.id,
                                'code': attr.code, 'eligible': product.validity_check,
                                'reason': str(exc)})
    summary['products_with_known_values'] = len(products)
    summary['invalid_builder_values'] = len(invalid)
    summary['invalid_eligible_values'] = sum(row['eligible'] is True for row in invalid)
    print(json.dumps({'summary': dict(summary), 'normalized_on_read': dict(sorted(changes.items())),
                      'invalid': invalid}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
