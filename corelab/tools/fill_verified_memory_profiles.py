"""Apply bundled official evidence to an organization's canonical products, offline."""
import argparse
from collections import Counter
import json
from sqlalchemy import select

from app.db import SessionLocal
from app.memory_profiles import fill, identity
from app.models import CatalogSource, Category, Product
from app.profile_specs import CODES
from app.validity import lock_validation, revalidate_product


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--organization', type=int, required=True)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    changed = Counter()
    with SessionLocal() as db:
        db.info['organization_id'] = args.organization
        lock_validation(db)
        products = db.scalars(select(Product).join(CatalogSource).where(
            Product.organization_id == args.organization, CatalogSource.code == 'corelab',
            Product.categories.any(Category.property_template_code.in_(list(CODES)))).order_by(Product.id))
        for product in products:
            if fill(db, product):
                changed[identity(product)[0]] += 1
                if args.apply:
                    revalidate_product(db, product)
        if args.apply:
            db.commit()
    print(json.dumps({'applied' if args.apply else 'preview': changed}))


if __name__ == '__main__':
    main()
