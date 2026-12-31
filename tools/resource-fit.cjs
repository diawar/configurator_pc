'use strict';
const {resourceGaps}=require('./requirement-profile.cjs');
const {satisfies}=require('./customer-constraints.cjs');
const {desiredGpu,hasBrand}=require('./assembly-balance.cjs');
const {gpuEvidence,gpuRankingValue,cpuEvidence,cpuUpgradeEvidence}=require('./performance-evidence.cjs');
const {cpuModel}=require('./model-identity.cjs');
const fields={
  memoryGB:['memorySpecifications','capacityGB'],
  ssdGB:['solidStateDriveSpecifications','capacityGB'],
  cores:['processorSpecifications','cores'],
  vramGB:['graphicsCardSpecifications','memoryGB']
};

// Work on one checked platform at a time. The model never supplies a SKU,
// price or availability. Re-quote the whole PC for every accepted change.
async function fitResources(base,{rows,targets,request,quote,signal}){
  if(base.overBudget||base.minimumEstimate)return base;
  const index=new Map(rows.map(row=>[row.skuOver,row]));
  const prefs=request.partPreferences||{};
  const ceiling=Math.min(request.budget??Infinity,prefs.maxTotal||Infinity);
  const brand=desiredGpu(request);
  // An automatically computed earliest slot is not a customer deadline.
  const strict=base.urgent||base.urgency||request.deliveryDeadline||
    require('./urgent-build.cjs').prioritizesLocalStock(request,prefs)||
    /сегодня|завтра|не позднее|не (?:хочу|могу|готов) ждать|до \d{1,2}[./]\d{1,2}/iu.test(request.tasks||'');
  let current=base;
  for(const key of resourceGaps(base,index,targets)){
    const [field,metric]=fields[key];
    const spec=row=>row?.component?.facts?.[field]?.value;
    const part=current.parts.find(p=>spec(index.get(p.skuOver)));
    if(!part||prefs.skus?.[part.category]||key==='ssdGB'&&prefs.ssdCapacityGB)continue;
    const old=spec(index.get(part.skuOver));
    const score=value=>gpuRankingValue(gpuEvidence(value,request.tasks,prefs.gamingResolution));
    const cpu=row=>({model:cpuModel(row.component.officialModel,row.product.manufacturer),
      gaming:cpuEvidence(row.product,spec(row),row.component.officialModel)});
    const candidates=[];
    for(const row of rows){
      const value=spec(row);
      if(!value||row.category!==part.category||!value[metric])continue;
      if(key==='ssdGB'&&/nvme/i.test(old.interface)&&!/nvme/i.test(value.interface))continue;
      if(key==='cores'&&(value.threads<old.threads||value.socket!==old.socket))continue;
      if(key==='cores'&&cpuUpgradeEvidence(cpu(row),cpu(index.get(part.skuOver)),{gaming:request.purpose==='Для игр'}))continue;
      if(key==='vramGB'&&((brand&&!hasBrand({parts:[row]},index,brand))||
         (score(old)>0&&!(score(value)>=score(old)))))continue;
      const quantity=key==='memoryGB'?Math.ceil(targets[key]/value[metric]):part.quantity;
      if(value[metric]*quantity<targets[key]||quantity>row.offer.quantity||
         !(row.offer.price>0))continue;
      candidates.push({skuOver:row.skuOver,quantity,cost:quantity*row.offer.price,days:row.offer.days||0});
    }
    candidates.sort((a,b)=>base.deliveryPriority&&a.days-b.days||a.cost-b.cost||a.days-b.days);
    for(const {skuOver,quantity} of candidates.slice(0,16)){
      signal?.throwIfAborted();
      const parts=current.parts.map(p=>p===part?{skuOver,quantity}:{skuOver:p.skuOver,quantity:p.quantity});
      if(!satisfies({parts},index,request.constraints||[]))continue;
      const next=await quote(parts);
      if(!next||next.overBudget||next.total>ceiling||next.warnings.some(w=>!base.warnings.includes(w))||
         strict&&next.readyDate>base.readyDate||
         resourceGaps(next,index,targets).includes(key))continue;
      current={...next,buildEngine:base.buildEngine,offerRole:base.offerRole,deliveryPriority:base.deliveryPriority?
        {...base.deliveryPriority,readyBy:next.readyDate}:undefined};
      break;
    }
  }
  return current;
}
module.exports={fitResources};
