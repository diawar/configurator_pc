"""Apply reviewed exact-model air-cooler evidence, preview by rollback, no network/AI."""
import argparse,json
from datetime import datetime,timezone
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlparse
from sqlalchemy import select
from app.db import SessionLocal
from app.models import Attribute,AuditLog,CatalogSource,Category,Product,ProductAttribute,PropertyRule
from app.property_engine import RuleDefinition,normalize
from app.connector_inventory import normalize_connector_inventory
from app.validity import lock_validation,revalidate_product
CODES={'cpu_cooler_type','cpu_cooler_height_mm','cpu_cooler_sockets','cpu_cooler_tdp_w','component_color','cooler_fan_connectors','cooling_lighting_connectors'}
COLS=('value_string','value_number','value_boolean','value_json')
def admitted(db):
 return set(db.scalars(select(Product.id).join(CatalogSource).where(Product.organization_id==1,CatalogSource.code=='corelab',Product.status=='active',Product.is_archived.is_not(True),Product.selection_enabled.is_(True),Product.validity_check.is_(True),Product.categories.any(Category.selection_category.is_(True)))))
def snapshot(row):
 if row is None:return None
 return {**{c:str(getattr(row,c)) if c=='value_number' and getattr(row,c) is not None else getattr(row,c) for c in COLS},'value_state':row.value_state,'source_url':row.source_url,'source_kind':row.source_kind,'updated_at':row.updated_at.isoformat()}
def main():
 parser=argparse.ArgumentParser();parser.add_argument('--evidence',required=True);parser.add_argument('--apply',action='store_true');args=parser.parse_args()
 plan=json.loads(Path(args.evidence).read_text());assert plan['organization_id']==1 and plan['api_calls']==0
 with SessionLocal() as db:
  db.info['organization_id']=1;lock_validation(db);before_ids=admitted(db);changes=[];products={}
  for item in plan['products']:
   p=db.scalar(select(Product).join(CatalogSource).where(Product.id==item['product_id'],Product.organization_id==1,CatalogSource.code=='corelab').with_for_update(of=Product))
   assert p and (p.sku,p.name,p.manufacturer_article)==(item['expected_sku'],item['expected_name'],item['expected_article'])
   assert [c.id for c in p.categories]==[437] and p.status=='active' and not p.is_archived
   for code,entry in item['properties'].items():
    assert code in CODES and entry['evidence']
    host=urlparse(entry['source_url']).hostname
    assert entry['source_url'].startswith('https://')
    assert (entry['source_kind']=='manual' and host=='dns-shop.ge') or (entry['source_kind']=='retailer_site' and host=='shop.kz') or (entry['source_kind'] in ('manufacturer_site','manufacturer_document') and host in ('www.deepcool.com','global.deepcool.com','deepcool.com','www.idcooling.com','idcooling.com','www.cpspccooler.com','www.pccooler.cn','www.ocypus.com','ocypus.com','www.jonsbo.com','www.samagears.com','www.fsplifestyle.com','en.huntkey.com','www.noctua.at','noctua.at','cdn.noctua.at','www.arctic.de','storage-asset.msi.com','pl-store.msi.com','store.supermicro.com','pulser.kz','www.zalman.com','1stplayer.com','www.1stplayer.com'))
    attr=db.scalar(select(Attribute).where(Attribute.organization_id==1,Attribute.code==code));assert attr
    rules=list(db.scalars(select(PropertyRule).where(PropertyRule.organization_id==1,PropertyRule.source=='internal',PropertyRule.active.is_(True),PropertyRule.category_id==437,PropertyRule.attribute_id==attr.id)));assert rules
    value=normalize_connector_inventory(code,entry['value'])
    for r in rules:
     rule=RuleDefinition.model_validate(r.definition)
     assert rule.applies_when is None and rule.condition is None
     value=normalize(value,rule)
    assert value is not None
    row=db.scalar(select(ProductAttribute).where(ProductAttribute.organization_id==1,ProductAttribute.product_id==p.id,ProductAttribute.attribute_id==attr.id).with_for_update())
    actual=None if row is None else next((getattr(row,c) for c in COLS if getattr(row,c) is not None),None)
    equal=(actual is not None and Decimal(str(actual))==Decimal(str(value))) if attr.value_type in ('integer','number') else actual==value
    if row and row.value_state=='known' and equal:continue
    before=snapshot(row);assert before==entry['expected_before'],(p.id,code,'stale evidence')
    unresolved=isinstance(actual,list) and actual and all(isinstance(v,dict) and v.get('kind')=='unresolved' for v in actual)
    assert row is None or (row.value_state=='unknown' and actual in (None,'',[])) or unresolved,(p.id,code,'not absent/unknown',before)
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
  result=dict(mode='apply' if args.apply else 'preview',products=len(products),properties=len(changes),before_admitted=len(before_ids),after_admitted=len(after_ids),newly_admitted_ids=sorted(after_ids-before_ids),removed_ids=sorted(before_ids-after_ids),api_calls=0,validations=validations,changes=changes)
  if args.apply and changes:
   audit=AuditLog(organization_id=1,action='properties.air_coolers_offline_filled',object_type='products',object_id='air_coolers_2026_11_17',details=dict(evidence_file=Path(args.evidence).name,**result))
   db.add(audit);db.flush();result['audit_id']=audit.id;db.commit()
  else:db.rollback()
  Path('/tmp/air-cooler-import-result.json').write_text(json.dumps(result,ensure_ascii=False,default=str))
  print(json.dumps({k:v for k,v in result.items() if k not in ('changes','validations')},ensure_ascii=False))
if __name__=='__main__':main()
