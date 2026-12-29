'use strict';
const {resolveRequirements}=require('../requirement-profile.cjs');
const officeReq=q=>resolveRequirements(q).useOfficePool;
function search({tool,v,db,request,organizationId},target,{maxPrice=Infinity,integratedOnly=false}={}){
 const policy=resolveRequirements(request),office=policy.useOfficePool;
 const mem=Math.max(target.mem||0,policy.minMemoryGB,request.requirements?.minMemoryGB||0);
 const ssd=Math.max(target.ssd||request.requirements?.minSsdGB||(office?120:1000),request.requirements?.minSsdGB||0,policy.minSsdGB);
 const withinBudget=Number.isFinite(maxPrice);
 const req={...request,requirements:{...request.requirements,minMemoryGB:Math.max(mem,request.partPreferences?.minMemoryGB||0),minSsdGB:ssd},partPreferences:{...request.partPreferences,skus:request.partPreferences?.skus||{},minMemoryGB:Math.max(mem,request.partPreferences?.minMemoryGB||0)}};
 const pc=tool('pc-builder'),facts=r=>r.component?.facts?.[pc.CATEGORY_FACT[r.category]]?.value||{};
 const resolution=req.partPreferences?.gamingResolution;
 const floor=policy.gaming&&!policy.integrated&&pc.resolutionRequirements(resolution);
 const {cpuEvidence,cpuUtilityFromEvidence,gpuEvidence,gpuRankingValue,gpuResolutionReferenceFps}=tool('performance-evidence');
 const data=v.rows.filter(r=>{const s=facts(r);if(office&&target.family&&r.category==='Процессоры'&&(/Athlon/i.test(r.product.name)!==(target.family==='early')))return false;if(target.family==='early'&&r.category==='Материнские платы'&&/A520|B550/i.test(s.chipset))return false;switch(r.category){
 case 'Материнские платы':return !!pc.chipsetSocket(s.chipset);
 case 'Процессоры':
   if(integratedOnly&&s.integratedGraphics!==true)return false;
   if(floor?.cpuScore){
    const score=cpuUtilityFromEvidence(cpuEvidence(r.product,s,r.component.officialModel));
    if(!Number.isFinite(score)||score<floor.cpuScore)return false;
   }
   return (!['AMD','Intel'].includes(req.cpu)||r.product.manufacturer===req.cpu)&&(office?(!target.cores||s.cores>=target.cores):s.cores>=6);
 case 'Твердотельные диски (SSD)':return s.capacityGB>=ssd&&(office||/nvme/i.test(s.interface));
 case 'Видеокарты':{
  if(office)return !integratedOnly;
  const evidence=gpuEvidence(s,req.tasks,resolution);
  return s.memoryGB>=Math.max(8,floor?.memoryGB||0)&&gpuRankingValue(evidence)>0&&
    (!floor||(gpuResolutionReferenceFps(evidence,resolution)??0)>=floor.referenceFps);
 }
 default:return true;}});
 const by=new Map(data.map(r=>[r.skuOver,r]));
 const cat=tool('ai-catalog-session').createAiCatalogSession({organizationId,city:req.city,pickupBranch:v.branches[0].code,request:req,minimumEstimate:!withinBudget,localData:{getBuildCandidates:()=>data,getBranches:()=>v.branches,getRules:()=>db.rules,getRulesVersion:()=>db.rulesVersion,getOperations:()=>db.operations}});
 // The matrix has no SKU-level proof for early Athlon APUs on A520/B550.
 const unconfirmedEarlyPlatform=(cpu,board)=>/Athlon/i.test(cpu.product.name)&&/A520|B550/i.test(facts(board).chipset);
 const validate=p=>{
  const items=p.parts.map(x=>by.get(x.skuOver));
  if(office){
   const cpu=items.find(r=>r.category==='Процессоры'),board=items.find(r=>r.category==='Материнские платы');
   if(unconfirmedEarlyPlatform(cpu,board))return {ok:false,unknowns:[{code:'early_apu_support_unconfirmed'}]};
  }else{
   const gpu=items.find(r=>r.category==='Видеокарты'),psu=items.find(r=>r.category==='Блоки питания');
   if(gpu&&psu&&!require('../psu-policy.cjs').eligible(facts(gpu),facts(psu)))
    return {ok:false,violations:[{code:'psu_insufficient'}]};
  }
  return (withinBudget&&cat.rejectCandidate(p))||cat.validate(p);
 };
 const {allowedCpuChipsets}=tool('cpu-chipset-policy');
 const allowPlatform=withinBudget?(cpu,board)=>{
   const cpuRow=by.get(cpu.skuOver),boardRow=by.get(board.skuOver);
   return !unconfirmedEarlyPlatform(cpuRow,boardRow)&&allowedCpuChipsets(cpuRow,board.specifications.chipset);
 }:undefined;
 const search=tool('ai-minimum-investigation').minimumInvestigation({...cat,validate},{limit:1,maxChecks:180000,maxNodes:200000,maxPrice,allowPlatform}),r=search.candidates[0];
 if(withinBudget)return r&&cat.validate({snapshotId:cat.snapshotId,parts:r.parts}).ok?r:null;
 if(!r&&target.family)return {bound:search.scope.cheapestUnvisitedLowerBound};
 if(!r||!validate({snapshotId:cat.snapshotId,parts:r.parts}).ok||search.scope.cheapestUnvisitedLowerBound!=null&&search.scope.cheapestUnvisitedLowerBound<r.total)throw Error('minimum not verified');
 return {...r,searchScope:{checks:search.scope.checks,cheapestUnvisitedLowerBound:search.scope.cheapestUnvisitedLowerBound,note:search.scope.note,assumedFloor:{mem,ssd,office}},shortfall:Math.max(0,r.total-Math.min(req.budget,req.partPreferences?.maxTotal||Infinity)),checks:search.scope.checks,items:r.parts.map(p=>{let c=by.get(p.skuOver);return {...p,name:c.product.name,category:c.category,price:c.offer.price,spec:facts(c)};})};
}
function minimum(ctx,target={}){
 if(!officeReq(ctx.request)||target.family)return search(ctx,target);
 const results=['early','other'].map(family=>search(ctx,{...target,family}));
 const found=results.filter(x=>x.total).sort((a,b)=>a.total-b.total)[0];
 if(!found||results.some(x=>Number.isFinite(x.bound)&&x.bound<found.total))
   throw Error('unproven office minimum '+JSON.stringify(results.map(x=>[x.bound,x.total])));
 return found;
}
function officeWithinBudget(ctx,target={}){
 const {tool,request}=ctx,prefs=request.partPreferences||{};
 const maxPrice=Math.min(request.budget,prefs.maxTotal??Infinity);
 const tryIntegrated=!resolveRequirements(request).requiresGpu;
 const integrated=tryIntegrated?search(ctx,target,{maxPrice,integratedOnly:true}):null;
 return integrated||search(ctx,target,{maxPrice});
}
module.exports={minimum,officeWithinBudget};
