"""Add exact manufacturer CPU-pair alternative; preview by rollback, no network."""
import argparse,json
from datetime import datetime,timezone
from sqlalchemy import select
from app.db import SessionLocal
from app.models import AuditLog, CategoryStructureCheck, PropertyRule
from app.property_engine import RuleDefinition
from app.property_service import defaults, attach_rule, structure_report
from app.validity import lock_validation, revalidate_category
from apply_air_cooler_evidence import admitted

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--apply',action='store_true');args=parser.parse_args()
    code='cpu_cooler_official_cpu_support'
    definition=next(d for t in defaults()['templates'] for d in t['attributes'] if d['code']==code)
    with SessionLocal() as db:
        db.info['organization_id']=1;lock_validation(db);before=admitted(db);changes=[];categories=set()
        rules=list(db.scalars(select(PropertyRule).where(PropertyRule.organization_id==1,PropertyRule.code=='cpu_cooler_tdp_w',PropertyRule.source=='internal',PropertyRule.active.is_(True),PropertyRule.category_id.is_not(None))))
        assert rules
        for rule in rules:
            categories.add(rule.category_id)
            alternatives=list(rule.definition.get('required_alternatives') or [])
            if [code] not in alternatives:alternatives.append([code])
            for data in [dict(rule.definition,required_alternatives=alternatives),definition]:
                old=db.scalar(select(PropertyRule).where(PropertyRule.organization_id==1,PropertyRule.category_id==rule.category_id,PropertyRule.source=='internal',PropertyRule.code==data['code']))
                new=RuleDefinition.model_validate(data)
                if old and old.definition==new.model_dump(mode='json'):continue
                changes.append(dict(category_id=rule.category_id,code=data['code'],before=old.definition if old else None,after=new.model_dump(mode='json')))
                attach_rule(db,rule.category_id,new,old)
        db.flush()
        for category in categories:
            revalidate_category(db,category)
            report=structure_report(db,category);check=db.get(CategoryStructureCheck,category)
            if check:
                research=(check.report or {}).get('research')
                check.fingerprint=report['fingerprint'];check.report={**report,**({'research':research} if research else {})};check.checked_at=datetime.now(timezone.utc)
        db.flush();after=admitted(db)
        assert not before-after,'Unexpected admission regression'
        result=dict(mode='apply' if args.apply else 'preview',updated_rules=len(changes),categories=sorted(categories),before_admitted=len(before),after_admitted=len(after),newly_admitted_ids=sorted(after-before),removed_ids=sorted(before-after),paid_api_calls=0)
        if args.apply and changes:
            audit=AuditLog(organization_id=1,action='properties.cooler_official_pair_rules',object_type='category',object_id=','.join(map(str,sorted(categories))),details=dict(result=result,changes=changes));db.add(audit);db.flush();result['audit_id']=audit.id;db.commit()
        else:db.rollback()
        print(json.dumps(result,ensure_ascii=False))
if __name__=='__main__':main()
