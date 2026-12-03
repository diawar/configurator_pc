"""Apply scalar-or-P/E clock requirements and sourced values without provider calls."""
import argparse,json
from pathlib import Path
from datetime import datetime,timezone
from decimal import Decimal
from sqlalchemy import select
from app.db import SessionLocal
from app.models import Attribute,AuditLog,CatalogSource,Category,CategoryStructureCheck,Product,ProductAttribute,PropertyRule
from app.property_engine import RuleDefinition,normalize
from app.property_service import attach_rule,defaults,structure_report
from app.validity import lock_validation,revalidate_category

def admitted(db,org):
 return set(db.scalars(select(Product.id).join(CatalogSource).where(Product.organization_id==org,CatalogSource.code=='corelab',Product.status=='active',Product.is_archived.is_not(True),Product.selection_enabled.is_(True),Product.validity_check.is_(True),Product.categories.any(Category.selection_category.is_(True)))))

def main():
 parser=argparse.ArgumentParser();parser.add_argument('--evidence',required=True);parser.add_argument('--apply',action='store_true');args=parser.parse_args()
 evidence=json.loads(Path(args.evidence).read_text());org=evidence['organization_id'];assert org==1
 seed=next(t for t in defaults()['templates'] if t['code']=='cpu');codes=['cpu_p_core_base_clock_ghz','cpu_e_core_base_clock_ghz'];templates={d['code']:d for d in seed['attributes'] if d['code'] in codes}
 with SessionLocal() as db:
  db.info['organization_id']=org;lock_validation(db);before_ids=admitted(db,org)
  rules=list(db.scalars(select(PropertyRule).where(PropertyRule.organization_id==org,PropertyRule.code=='base_clock_ghz',PropertyRule.source=='internal',PropertyRule.active.is_(True),PropertyRule.category_id.is_not(None))));assert rules
  previous_rules=[];categories=set();changes=[]
  for base in rules:
   category=base.category_id;categories.add(category)
   for data in [dict(base.definition,required_alternatives=[codes],note=next(x['note'] for x in seed['attributes'] if x['code']=='base_clock_ghz')),*(templates[c] for c in codes)]:
    existing=db.scalar(select(PropertyRule).where(PropertyRule.organization_id==org,PropertyRule.category_id==category,PropertyRule.source=='internal',PropertyRule.code==data['code']))
    definition=RuleDefinition.model_validate(data)
    if existing and existing.definition==definition.model_dump(mode='json'):continue
    previous_rules.append({'id':existing.id if existing else None,'category_id':category,'code':data['code'],'definition':existing.definition if existing else None})
    attach_rule(db,category,definition,existing)
  db.flush()
  for item in evidence['products']:
   product=db.get(Product,item['product_id']);assert product and product.organization_id==org and product.manufacturer_article==item['expected_article'];assert any(c.id in categories for c in product.categories)
   for code,entry in item['properties'].items():
    assert code in codes and entry['source_url'].startswith('https://www.intel.com/') and entry['evidence']
    attr=db.scalar(select(Attribute).where(Attribute.organization_id==org,Attribute.code==code));value=Decimal(str(normalize(entry['value'],RuleDefinition.model_validate(templates[code]))))
    row=db.scalar(select(ProductAttribute).where(ProductAttribute.organization_id==org,ProductAttribute.product_id==product.id,ProductAttribute.attribute_id==attr.id).with_for_update())
    if row and row.value_state=='known':
     assert row.value_number==value,(product.id,code,'conflict');continue
    before={k:getattr(row,k) for k in ['value_string','value_number','value_boolean','value_json','value_state','source_url','source_kind']} if row else None
    assert row is None or row.value_state=='unknown',(product.id,code,'not missing')
    if row is None:row=ProductAttribute(product_id=product.id,attribute_id=attr.id);db.add(row)
    row.value_string=row.value_boolean=row.value_json=None;row.value_number=value;row.value_state='known';row.source_kind='manufacturer_site';row.source_url=entry['source_url'];row.updated_at=datetime.now(timezone.utc)
    changes.append({'product_id':product.id,'code':code,'before':before,'value':str(value),'source_url':entry['source_url'],'evidence':entry['evidence']})
  db.flush()
  for category in categories:
   revalidate_category(db,category);report=structure_report(db,category);check=db.get(CategoryStructureCheck,category)
   if check:
    research=(check.report or {}).get('research');check.fingerprint=report['fingerprint'];check.report={**report,**({'research':research} if research else {})};check.checked_at=datetime.now(timezone.utc)
  db.flush();after_ids=admitted(db,org)

  result={'mode':'apply' if args.apply else 'preview','new_values':len(changes),'updated_rules':len(previous_rules),'before_admitted':len(before_ids),'after_admitted':len(after_ids),'newly_admitted_ids':sorted(after_ids-before_ids),'removed_ids':sorted(before_ids-after_ids),'api_calls':0}
  assert not result['removed_ids'],'Unrelated eligibility regression'
  if args.apply and (changes or previous_rules):
   db.add(AuditLog(action='properties.cpu_split_base_clocks',object_type='category',object_id=','.join(map(str,sorted(categories))),details=json.loads(json.dumps({'previous_rules':previous_rules,'changes':changes,'result':result},default=str))));db.commit()
  else:db.rollback()
  print(json.dumps(result,ensure_ascii=False))
if __name__=='__main__':main()
