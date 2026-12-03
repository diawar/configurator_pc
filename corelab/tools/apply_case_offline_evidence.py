"""Apply reviewed exact-model case evidence, preview by rollback, no network/AI."""
import argparse,json,hashlib
from datetime import datetime,timezone
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlparse
from sqlalchemy import select
from app.db import SessionLocal
from app.models import Attribute,AuditLog,CatalogSource,Category,Product,ProductAttribute,PropertyRule
from app.property_engine import RuleDefinition,normalize
from app.property_service import attach_rule, defaults
from app.connector_inventory import normalize_connector_inventory
from app.validity import lock_validation,revalidate_product
APPEARANCE_CODES = {'case_front_panel', 'case_side_panel', 'case_width_mm', 'case_height_mm', 'case_depth_mm'}
CODES={'case_cpu_cooler_max_height_mm','case_gpu_max_length_mm','case_motherboard_form_factors','case_psu_form_factor','case_psu_max_length_mm','case_radiator_support','case_drive_bays_35','case_preinstalled_fans','case_fan_mounts','case_drive_bays_25','case_drive_bays_shared_25_35','case_front_usb_headers','component_color'} | APPEARANCE_CODES
# Exact public manufacturer domains reviewed for this offline batch.
REVIEWED_OFFICIAL_DOMAINS={'OCPC': {'www.ocpcgaming.com','ocpcgaming.com'},'XFX': {'www.xfxforce.com','xfxforce.com'},
                          'PCCOOLER': {'www.cpspccooler.com'}, 'AeroCool': {'www.apnx.com'}, 'ADATA': {'www.xpg.com'}}
COLS=('value_string','value_number','value_boolean','value_json')
def admitted(db):
 return set(db.scalars(select(Product.id).join(CatalogSource).where(Product.organization_id==1,CatalogSource.code=='corelab',Product.status=='active',Product.is_archived.is_not(True),Product.selection_enabled.is_(True),Product.validity_check.is_(True),Product.categories.any(Category.selection_category.is_(True)))))
def snapshot(row):
 if row is None:return None
 return {**{c:str(getattr(row,c)) if c=='value_number' and getattr(row,c) is not None else getattr(row,c) for c in COLS},'value_state':row.value_state,'source_url':row.source_url,'source_kind':row.source_kind,'updated_at':row.updated_at.isoformat()}

def install_appearance_rules(db):
 category = db.get(Category, 432)
 assert category and category.organization_id == 1 and category.name == 'Корпуса'
 template = next(t for t in defaults()['templates'] if t['code'] == 'pc_case')
 installed = []
 for entry in template['attributes']:
  if entry['code'] not in APPEARANCE_CODES:
   continue
  rule = db.scalar(select(PropertyRule).where(PropertyRule.category_id == category.id,
      PropertyRule.code == entry['code'], PropertyRule.source == 'internal'))
  if rule and rule.active:
   assert not rule.definition['required_for_selection']
   continue
  attach_rule(db, category.id, RuleDefinition.model_validate(entry), existing=rule)
  installed.append(entry['code'])
 db.flush()
 return installed

def main():
 parser=argparse.ArgumentParser();parser.add_argument('--evidence',required=True);parser.add_argument('--apply',action='store_true')
 parser.add_argument('--install-appearance',action='store_true')
 args=parser.parse_args()
 plan=json.loads(Path(args.evidence).read_text());assert plan['organization_id']==1 and plan['api_calls']==0
 with SessionLocal() as db:
  db.info['organization_id']=1;lock_validation(db);before_ids=admitted(db);changes=[];products={};skipped=[]
  added_rules=install_appearance_rules(db) if args.install_appearance else []
  for item in plan['products']:
   p=db.scalar(select(Product).join(CatalogSource).where(Product.id==item['product_id'],Product.organization_id==1,CatalogSource.code=='corelab').with_for_update(of=Product))
   assert p and (p.sku,p.name,p.manufacturer_article)==(item['expected_sku'],item['expected_name'],item['expected_article'])
   assert [c.id for c in p.categories]==[432] and p.status=='active' and not p.is_archived
   for code,entry in item['properties'].items():
    assert code in CODES and entry['evidence']
    host=urlparse(entry['source_url']).hostname
    assert entry['source_url'].startswith('https://')
    from app.ai_research import _official_for_manufacturer
    assert (entry['source_kind']=='manual' and host=='dns-shop.ge') or (entry['source_kind']=='retailer_site' and host=='shop.kz') or (entry['source_kind'] in ('manufacturer_site','manufacturer_document') and (_official_for_manufacturer(entry['source_url'],p.manufacturer) or host in REVIEWED_OFFICIAL_DOMAINS.get(p.manufacturer,set())))
    attr=db.scalar(select(Attribute).where(Attribute.organization_id==1,Attribute.code==code));assert attr
    rules=list(db.scalars(select(PropertyRule).where(PropertyRule.organization_id==1,PropertyRule.source=='internal',PropertyRule.active.is_(True),PropertyRule.category_id==432,PropertyRule.attribute_id==attr.id)));assert rules
    try:value=normalize_connector_inventory(code,entry['value'])
    except (ValueError,TypeError) as exc:
     skipped.append(dict(product_id=p.id,code=code,reason='ambiguous_source_not_applied',detail=str(exc)));continue
    for r in rules:
     rule=RuleDefinition.model_validate(r.definition)
     assert rule.applies_when is None and rule.condition is None
     value=normalize(value,rule)
    assert value is not None
    row=db.scalar(select(ProductAttribute).where(ProductAttribute.organization_id==1,ProductAttribute.product_id==p.id,ProductAttribute.attribute_id==attr.id).with_for_update())
    actual=None if row is None else next((getattr(row,c) for c in COLS if getattr(row,c) is not None),None)
    equal=(actual is not None and Decimal(str(actual))==Decimal(str(value))) if attr.value_type in ('integer','number') else actual==value
    # A signed export can also contain pre-existing values without provenance.
    # Confirm matching values by attaching the source; never overwrite a known
    # contradictory value or an independently known cable count.
    def signature(v):
     return sorted((e.get('kind'),e.get('count'),e.get('cables')) for e in v) if isinstance(v,list) and all(isinstance(e,dict) for e in v) else None
    semantically_equal=equal or (code.endswith('_connectors') and signature(actual) is not None and signature(actual)==signature(value))
    cable_enrichment=False
    old_unknown=isinstance(actual,list) and actual and all(isinstance(e,dict) and e.get('kind')=='unresolved' for e in actual)
    if row and row.value_state=='known' and row.source_url and not cable_enrichment and not old_unknown:
     skipped.append(dict(product_id=p.id,code=code,reason='already_sourced' if semantically_equal else 'known_value_conflict'));continue
    before=snapshot(row);assert before==entry['expected_before'],(p.id,code,'stale evidence')
    unresolved=isinstance(actual,list) and actual and all(isinstance(v,dict) and v.get('kind')=='unresolved' for v in actual)
    source_only=bool(row and row.value_state=='known' and semantically_equal and not row.source_url)
    if not (row is None or (row.value_state=='unknown' and actual in (None,'',[])) or unresolved or source_only or cable_enrichment):
     skipped.append(dict(product_id=p.id,code=code,reason='known_value_conflict'));continue
    if isinstance(value,list) and any(isinstance(v,dict) and v.get('kind')=='unresolved' for v in value):
     skipped.append(dict(product_id=p.id,code=code,reason='unrecognized_connector_not_applied'));continue
    if source_only:value=actual
    if row is None:row=ProductAttribute(organization_id=1,product_id=p.id,attribute_id=attr.id);db.add(row)
    for c in COLS:setattr(row,c,None)
    column='value_json' if attr.value_type=='list' else 'value_number' if attr.value_type in ('integer','number') else 'value_boolean' if attr.value_type=='boolean' else 'value_string'
    setattr(row,column,Decimal(str(value)) if column=='value_number' else value)
    row.value_state='known';row.source_url=entry['source_url'];row.source_kind=entry['source_kind'];row.updated_at=datetime.now(timezone.utc)
    changes.append(dict(product_id=p.id,code=code,before=before,value=value,source_url=entry['source_url'],source_kind=entry['source_kind'],evidence=entry['evidence']))
    products[p.id]=(p,p.validity_check)
  db.flush();validations={}
  for pid,(p,old) in products.items():
   result=revalidate_product(db,p);validations[str(pid)]=result
   assert old is not True or result['validity_check'] is True,(pid,result)
  db.flush();after_ids=admitted(db)
  assert not before_ids-after_ids,'Eligibility regression'
  result=dict(mode='apply' if args.apply else 'preview',products=len(products),properties=len(changes),before_admitted=len(before_ids),after_admitted=len(after_ids),newly_admitted_ids=sorted(after_ids-before_ids),removed_ids=sorted(before_ids-after_ids),api_calls=0,validations=validations,changes=changes,skipped=skipped)
  if args.install_appearance:
   assert before_ids == after_ids
   result['added_rules']=added_rules
  if args.apply and (changes or added_rules):
   audit=AuditLog(organization_id=1,action='properties.case_offline_filled',object_type='products',object_id='case_appearance' if args.install_appearance else 'case_2026_11_18',details=dict(evidence_file=Path(args.evidence).name,evidence_sha256=hashlib.sha256(Path(args.evidence).read_bytes()).hexdigest(),**result))
   db.add(audit);db.flush();result['audit_id']=audit.id;db.commit()
  else:db.rollback()
  Path('/tmp/case-import-result.json').write_text(json.dumps(result,ensure_ascii=False,default=str))
  print(json.dumps({k:v for k,v in result.items() if k not in ('changes','validations','skipped')},ensure_ascii=False))
if __name__=='__main__':main()
