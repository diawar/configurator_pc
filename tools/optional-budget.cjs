'use strict';
const {conditionalCeiling,buildBudgetMentions}=require('../app/build-intake.js');
const {catalogBuildOptions,strongerGamingBuild}=require('./catalog-build-options.cjs');
function ceiling(body){
  if(!body?.budget||body.proposalParts||body.changeRequest||body.deliveryDeadline||body.manualEdit)return;
  if(Number.isSafeInteger(body.optionalBudget)&&body.optionalBudget>body.budget)return body.optionalBudget;
  const turns=(body.conversation||[]).filter(t=>t.role==='user').map(t=>t.text);
  for(const text of (turns.length?turns:[body.tasks]).reverse()){
    if(!text)continue;
    const limit=conditionalCeiling(text,body.budget);
    if(limit)return limit;
    if(buildBudgetMentions(text).length||/без доплат|не доплач|не готов.*доплат/iu.test(text))break;
  }
}
function upgrade(primary,body,context){
  const limit=ceiling(body);
  if(!limit||!primary||primary.overBudget||primary.total>body.budget||!context.branch)return;
  const budget=Math.min(limit,context.request.partPreferences?.maxTotal??Infinity);
  if(budget<=body.budget)return;
  const base={...context.request};
  if(!primary.urgent&&!context.request.partPreferences?.localStock)delete base.deliveryPriority;
  const request={...base,budget};
  const search={...context,request,officeCpuAlternatives:true};
  const eligible=o=>o&&o.total>body.budget&&o.total<=budget&&!o.overBudget;
  const better=strongerGamingBuild(primary,search);
  const baseline=better&&better.total<=body.budget&&better.total>=primary.total?better:primary;
  const rows=context.data.getBuildCandidates(primary.city,context.branch.code);
  const index=new Map(rows.map(r=>[r.skuOver,r]));
  const more=base=>{
    // Seed next capacity steps even when top-N contains only expensive kits.
    const seeds=[];
    for(const [field,target] of [['memorySpecifications',32],['solidStateDriveSpecifications',2000]]){
      const spec=r=>r?.component?.facts?.[field]?.value;
      const part=base.parts.find(p=>spec(index.get(p.skuOver)));
      if(!part||request.partPreferences?.skus?.[part.category])continue;
      const old=spec(index.get(part.skuOver));
      if(old.capacityGB*part.quantity>=target)continue;
      const choices=[];
      for(const row of rows){
        if(row.category!==part.category)continue;
        const s=spec(row);
        if(!s?.capacityGB||old.memoryType!==s.memoryType)continue;
        const quantity=old.memoryType?Math.ceil(target/s.capacityGB):1;
        if(quantity>row.offer.quantity||quantity*s.capacityGB<target||quantity>2)continue;
        if(old.memoryType&&(s.moduleCount||1)*quantity<Math.min(2,(old.moduleCount||1)*part.quantity))continue;
        choices.push({skuOver:row.skuOver,quantity,cost:row.offer.price*quantity});
      }
      for(const {skuOver,quantity} of choices.sort((a,b)=>a.cost-b.cost).slice(0,12))
        seeds.push({parts:base.parts.map(p=>p===part?{skuOver,quantity}:p)});
    }
    return catalogBuildOptions(base,{...search,above:body.budget,seeds}).find(eligible);
  };
  const option=eligible(better)?better:more(baseline)||(baseline!==primary&&more(primary));
  if(option)return {...option,optionalBudget:budget,offerRole:'upgrade'};
}
module.exports={ceiling,upgrade};
