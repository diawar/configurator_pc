"""Attach optional catalogue fields and fill exact manufacturer parts from published evidence."""
import argparse
import json
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path

from sqlalchemy import select

from app.db import SessionLocal
from app.models import AuditLog, CatalogSource, Category, Product, ProductAttribute, PropertyRule
from app.property_engine import RuleDefinition
from app.property_service import attach_rule, defaults
from app.validity import lock_validation


DATA = {
    "ssd": ("Твердотельные диски (SSD)", "storage_tbw", [
        ("Kingston", "manufacturer_document", "https://www.kingston.com/datasheets/SNV3S_en.pdf", {
            "SNV3S/500G": 160, "SNV3S/1000G": 320, "SNV3S/2000G": 640, "SNV3S/4000G": 1280,
            "SNV3SM3/500G": 160, "SNV3SM3/1T0": 320, "SNV3SM3/2T0": 640}),
        ("Kingston", "manufacturer_document", "https://www.kingston.com/datasheets/KC3000_en.pdf", {
            "SKC3000S/512G": 400, "SKC3000S/1024G": 800,
            "SKC3000D/2048G": 1600, "SKC3000D/4096G": 3200}),
        ("Apacer", "manufacturer_document",
         "https://www.apacer.com/upload/media/support/Warranty/TBW/TBW%E8%A1%A8%EF%BC%8D%E8%8B%B1%E6%96%87%28PC%29%EF%BC%8D0804.pdf", {
            "AP256GAS2280P4": 200, "AP512GAS2280P4": 400, "AP1TBAS2280P4": 800,
            "AP256GAS2280P4-1": 200, "AP512GAS2280P4-1": 400, "AP1TBAS2280P4-1": 800,
            "AP1TBAS2280F4-1": 700, "AP2TBAS2280F4-1": 1400, "AP1TBAS2280Q4U-1": 750,
            "AP480GAS340XC-1": 280, "AP240GAS340XC-1": 140,
            "AP1TBAS350XR-1": 600, "AP512GAS350XR-1": 320, "AP256GAS350XR-1": 180}),
        ("Transcend", "manufacturer_site", "https://us.transcend-info.com/product/internal-ssd/mte310s",
         {"TS512GMTE310S": 300, "TS1TMTE310S": 600, "TS2TMTE310S": 1200}),
        # ETD210T is rated at 1 DWPD for five years: 0.480 TB x 365 x 5 = 876 TB.
        ("Transcend", "manufacturer_document",
         "https://cdn.transcend-info.com/products/images/modelpic/1361/Transcend-ETD210T-20250918.pdf",
         {"TS480GETD210T": 876}),
        # Acer's spare-parts partner identifies SC.SSD11.03Y as the 960 GB Samsung PM893.
        # https://www.ipc-computer.de/notebook-ersatzteile/festplatten/hdd-sc.ssd11.03y-103452566
        ("Altos", "manufacturer_document",
         "https://download.semiconductor.samsung.com/resources/data-sheet/Samsung_SSD_PM893_Data_Sheet_Rev1.0.pdf",
         {"SC.SSD11.03Y": 1752}),
        ("Netac", "manufacturer_document", "https://www.netac.com/uploads/20260331/4d2d92ec8f4e5c12f67468787cc4bfc9.pdf",
         {"NT01NV5000N-500-E4X": 320, "NT01NV5000N-1T0-E4X": 640}),
        ("TEAM", "manufacturer_document", "https://images.teamgroupinc.com/products/ssd/m2/mp33-pro/spec-sheet/mp33-pro-en.pdf",
         {"TM8FPD512G0C101": 120, "TM8FPD002T0C101": 480}),
        ("TEAM", "manufacturer_document", "https://file.teamgroupinc.com/support/warranty-policy/ssd-tbw-list.pdf", {
            "T253TZ256G0C101": 80, "T253TZ512G0C101": 120,
            "T253X1480G0C101": 120, "T253X5480G0C101": 120,
            "T253X2128G0C101": 40, "T253X2256G0C101": 80, "T253X2512G0C101": 120,
            "T253X2001T0C101": 200, "T253X2002T0C101": 400,
            "T253X6256G0C101": 80, "T253X6512G0C101": 120, "T253X6001T0C101": 200, "T253X6002T0C101": 400,
            "T253X7512G0C101": 120, "T253X7001T0C101": 200, "T253X7002T0C101": 400, "T253X7004T0C101": 800,
            "TM8PS7256G0C101": 128, "TM8PS7512G0C101": 256, "TM8PS7001T0C101": 512, "TM8PS7002T0C101": 1024,
            "TM8FP6256G0C101": 65, "TM8FP6512G0C101": 120, "TM8FP6001T0C101": 240}),
        ("TEAM", "manufacturer_site", "https://www.teamgroupinc.com/en/product-detail/ssd/T-FORCE/g50/g50-TM8FFE004T0C129/",
         {"TM8FFE512G0C129": 325, "TM8FFE001T0C129": 650}),
        ("TEAM", "manufacturer_site", "https://www.teamgroupinc.com/en/product-detail/ssd/TEAMGROUP/mp44l/mp44l-TM8FPK500G0C101/",
         {"TM8FPK500G0C101": 160}),
        ("TEAM", "manufacturer_site",
         "https://www.teamgroupinc.com/en/product-detail//ssd/m2/mp44q/mp44q-TM8FFD008T0C101/", {
            "TM8FFD001T0C101": 500, "TM8FFD002T0C101": 1000,
            "TM8FFD004T0C101": 2000, "TM8FFD008T0C101": 4000}),
    ]),
    "power_supply": ("Блоки питания", "psu_cybenetics_noise_230v_dba", [
        ("be quiet!", "independent_test", "https://www.cybenetics.com/evaluations/psus/2841/en/",
         {"BP027EU": "10.96"}),
        ("be quiet!", "independent_test", "https://www.cybenetics.com/ISO17025/psus/2679/",
         {"BP007EU": "19.31"}),
    ]),
}


def sync(db, organization_id):
    db.info["organization_id"] = organization_id
    lock_validation(db)
    templates = {t["code"]: t for t in defaults()["templates"]}
    result = {"rules_added": 0, "values_added": {}, "conflicts": []}
    for template, (category_name, code, documents) in DATA.items():
        if code == "storage_tbw":
            extra = Path(__file__).with_name("verified-ssd-endurance.json")
            documents = [*documents, *json.loads(extra.read_text(encoding="utf-8"))]
        result["values_added"][code] = 0
        rule = RuleDefinition.model_validate(next(entry for entry in templates[template]["attributes"]
                                                  if entry["code"] == code))
        categories = db.scalars(select(Category).join(CatalogSource).where(
            Category.organization_id == organization_id, CatalogSource.code == "corelab",
            (Category.property_template_code == template) | (Category.name == category_name)))
        for category in categories:
            existing = db.scalar(select(PropertyRule).where(PropertyRule.organization_id == organization_id,
                PropertyRule.category_id == category.id, PropertyRule.code == code, PropertyRule.source == "internal"))
            if existing and not existing.active:
                continue
            if not existing:
                existing = attach_rule(db, category.id, rule)
                result["rules_added"] += 1
                db.flush()
            for brand, kind, url, articles in documents:
                products = db.scalars(select(Product).join(CatalogSource).where(
                    Product.organization_id == organization_id, CatalogSource.code == "corelab",
                    Product.categories.any(id=category.id), Product.manufacturer == brand,
                    Product.manufacturer_article.in_(articles)))
                for product in products:
                    value = Decimal(str(articles[product.manufacturer_article]))
                    row = db.scalar(select(ProductAttribute).where(ProductAttribute.product_id == product.id,
                        ProductAttribute.attribute_id == existing.attribute_id).with_for_update())
                    if row and row.value_state != "unknown":
                        if row.value_state == "known" and row.value_number != value:
                            result["conflicts"].append([product.id, code])
                        continue
                    if row is None:
                        row = ProductAttribute(organization_id=organization_id, product_id=product.id,
                                               attribute_id=existing.attribute_id)
                        db.add(row)
                    row.value_number, row.value_state = value, "known"
                    row.value_string = row.value_json = row.value_boolean = None
                    row.source_url, row.source_kind = url, kind
                    row.updated_at = datetime.now(timezone.utc)
                    result["values_added"][code] += 1
            db.flush()
    if result["rules_added"] or any(result["values_added"].values()):
        db.add(AuditLog(organization_id=organization_id, action="properties.storage_power_facts",
                        object_type="organization", object_id=str(organization_id), details=result))
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--organization-id", type=int, required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    with SessionLocal() as db:
        result = sync(db, args.organization_id)
        if args.apply:
            db.commit()
        print(result)
