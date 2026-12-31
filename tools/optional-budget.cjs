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
// Score progress towards the workload, not the amount of money spent.
// Keep the graphics card and platform intact for CPU / storage upgrades.
function workloadUpgrade(primary,search,above){
  const {request,data,branch}=search;
  const profile=require('./requirement-profile.cjs').resolveRequirements(request);
  const main=profile.workload.tasks.filter(t=>t.priority==='primary');
  const graphics=t=>t.application==='gaming'||t.operation==='gpu_render';
  if(main.length?main.every(graphics):profile.gaming&&!profile.creative)return;
  const rows=data.getBuildCandidates(primary.city,branch.code);
  const index=new Map(rows.map(r=>[r.skuOver,r]));
  const {components}=require('./assembly-balance.cjs');
  const start=components(primary.parts,index);
  const spec=(r,key)=>r?.component?.facts?.[key]?.value;
  const cpu='processorSpecifications',ram='memorySpecifications',ssd='solidStateDriveSpecifications';
  const old=spec(start.cpu,cpu);
  if(!old?.cores)return;
  const targets=profile.resourceTargets;
  const cores=Math.max(targets.cores,profile.cpuHeavy||main.some(t=>t.operation==='cpu_render'||t.complexity==='heavy')?8:0);
  const prefs=request.partPreferences||{};
  const groups=[];
  for(const [key,current,target] of [[cpu,old.cores,cores],[ram,start.ramGB,profile.targetMemoryGB],[ssd,start.ssdGB,profile.targetSsdGB]]){
    if(current>=target)continue;
    const part=primary.parts.find(p=>spec(index.get(p.skuOver),key));
    if(!part||prefs.skus?.[part.category]||key===ram&&prefs.memoryLayout||key===ssd&&prefs.ssdCapacityGB)continue;
    const initial=spec(index.get(part.skuOver),key);
    const options=[];
    for(const row of rows){
      if(row.category!==part.category)continue;
      const s=spec(row,key);
      if(!s)continue;
      let quantity=1;
      if(key===cpu){
        if(s.socket!==old.socket||!(s.cores>old.cores&&s.threads>=old.threads))continue;
      }else{
        if(!(s.capacityGB>0)||initial.memoryType!==s.memoryType)continue;
        if(key===ram)quantity=Math.ceil(target/s.capacityGB);
        if(quantity>2||quantity*s.capacityGB<target)continue;
        if(key===ram&&(s.moduleCount||1)*quantity<Math.min(2,start.modules))continue;
        if(key===ssd&&start.nvmeGB&&!/nvme/i.test(s.interface))continue;
      }
      if(quantity>row.offer.quantity)continue;
      const delta=row.offer.price*quantity-part.price;
      if(primary.total+delta<=request.budget)options.push({skuOver:row.skuOver,quantity,delta});
    }
    if(options.length)groups.push({part,options:options.sort((a,b)=>a.delta-b.delta).slice(0,5)});
  }
  if(!groups.length)return;
  let seeds=[{parts:primary.parts}];
  for(const {part,options} of groups){
    seeds=seeds.flatMap(seed=>[seed,...options.map(({skuOver,quantity})=>({
      parts:seed.parts.map(p=>p===part?{skuOver,quantity}:p)
    }))]);
  }
  const progress=(a,b,goal)=>goal>a?(Math.min(b,goal)-a)/(goal-a):0;
  const rank=option=>{
    const next=components(option.parts,index);
    return 3*progress(start.ramGB,next.ramGB,profile.targetMemoryGB)+
      2*progress(old.cores,spec(next.cpu,cpu).cores,cores)+progress(start.ssdGB,next.ssdGB,profile.targetSsdGB);
  };
  return catalogBuildOptions(primary,{...search,above,seeds:seeds.slice(1),rank})[0];
}
function upgrade(primary,body,context){
  const limit=ceiling(body);
  if(!body.budget||body.proposalParts||body.changeRequest||body.deliveryDeadline||body.manualEdit||!primary||primary.overBudget||primary.total>body.budget||!context.branch)return;
  const budget=Math.min(limit||body.budget,context.request.partPreferences?.maxTotal??Infinity);
  if(budget<=primary.total||!limit&&body.partPreferences?.minimumCost)return;
  const base={...context.request};
  if(!primary.urgent&&!context.request.partPreferences?.localStock)delete base.deliveryPriority;
  const request={...base,budget};
  const search={...context,request,officeCpuAlternatives:true};
  const focused=workloadUpgrade(primary,search,limit?body.budget:primary.total);
  if(focused)return {...focused,...(limit?{optionalBudget:budget}:{}),offerRole:'upgrade'};
  if(!limit)return;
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
