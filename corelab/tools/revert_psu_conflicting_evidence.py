"""Revert only this pass's five source-inconsistent PCIe writes, guarded by exact after-state."""
import json
from pathlib import Path
from datetime import datetime
from sqlalchemy import select
from app.db import SessionLocal
from app.models import AuditLog,Product,ProductAttribute,Attribute
from app.validity import lock_validation,revalidate_product
from apply_psu_offline_evidence import admitted,snapshot

def main():
 conflicts=json.loads(Path('/tmp/psu-cable-length-conflicts.json').read_text());assert len(conflicts)==5
 with SessionLocal() as db:
  db.info['organization_id']=1;lock_validation(db);before_ids=admitted(db);changes=[]
  for item in conflicts:
   c=item['change'];assert c['code']=='psu_pcie_connectors'
   p=db.get(Product,c['product_id']);assert p and p.organization_id==1 and [cat.id for cat in p.categories]==[146]
   a=db.scalar(select(Attribute).where(Attribute.organization_id==1,Attribute.code==c['code']))
   r=db.scalar(select(ProductAttribute).where(ProductAttribute.product_id==p.id,ProductAttribute.attribute_id==a.id).with_for_update())
   assert r and r.value_json==c['value'] and r.source_url==c['source_url'] and r.value_state=='known','State changed since import; manual review needed'
   recorded=snapshot(r);old=c['before']
   if old is None:db.delete(r)
   else:
    for key in ['value_string','value_number','value_boolean','value_json','value_state','source_url','source_kind']:setattr(r,key,old[key])
    r.updated_at=datetime.fromisoformat(old['updated_at'])
   db.flush();revalidate_product(db,p);changes.append(dict(product_id=p.id,code=c['code'],before=recorded,restored=old,reason=item['line'],published_plugs=item['published_plugs'],length_scheme_minimum_plugs=item['length_scheme_minimum_plugs']))
  db.flush();after_ids=admitted(db);assert not before_ids-after_ids,'Baseline eligibility unexpectedly lost'
  result=dict(reverted_properties=len(changes),before_admitted=len(before_ids),after_admitted=len(after_ids),removed_ids=sorted(before_ids-after_ids),api_calls=0,changes=changes)
  audit=AuditLog(organization_id=1,action='properties.psu_source_conflict_reverted',object_type='products',object_id='psu_offline_2026_11_17',details=result);db.add(audit);db.flush();result['audit_id']=audit.id;db.commit()
  Path('/tmp/psu-conflict-revert-result.json').write_text(json.dumps(result,ensure_ascii=False,default=str));print(json.dumps({k:v for k,v in result.items() if k!='changes'},ensure_ascii=False))
if __name__=='__main__':main()
