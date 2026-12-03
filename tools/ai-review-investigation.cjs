'use strict';
// Bounded observations, never a component ranking or automatic replacement.
// Make affordable resource changes and removable warnings visible before review.
const resourceFields={
 'Процессоры':['cores','threads','totalCacheMB','maxBoostGHz'],
 'Видеокарты':['memoryGB'],
 'Оперативная память':['capacityGB','speedMTs'],
 'Твердотельные диски (SSD)':['capacityGB','sequentialReadMBs','sequentialWriteMBs']
};
const {ramCategory,ratedComparison,compareTimings,sameCapacityQuantity,betterRatedMemory}=require('./ram-timing-options.cjs');
const {isCooler}=require('./cooler-load-evidence.cjs');
const quality=require('./storage-power-quality.cjs');
function reviewInvestigation(catalog,baseline,{joint=false}={}){
 const request=catalog.customerRequest(),ceiling=Math.min(request.budget,request.partPreferences?.maxTotal||Infinity);
 const categories=new Set((catalog.summary().categories||[]).map(c=>c.category));
 const groups=[],warnings=baseline.warnings||[];
 const parts=baseline.parts||[];
 const funding=[],direct=[],categoryChecks=[],cpuLeads=[];
 const standaloneFits=new Map(),unfundedRepairs=[],powerChoices=new Map();
 const auxiliaryCategories=new Set(['Материнские платы','Блоки питания','Кулеры для процессоров','Системы водяного / жидкостного охлаждения (СЖО)','Корпуса']);
 const gaming=joint&&request.purpose==='Для игр';
 const {cpuModel}=require('./model-identity.cjs');
 const {gpuMeasurementGain}=require('./ai-joint-investigation.cjs');
 const auxiliaryFields={
  'Материнские платы':['m2Slots','memorySlots','maxMemoryGB','sataPorts'],
  'Блоки питания':[],
  'Корпуса':['preinstalledFans','maxGpuLengthMm','driveBays25','driveBays35'],
  'Жесткие диски 3.5" (для ПК)':['capacityGB'],
  'Кулеры для процессоров':['tdpW'], 'Системы водяного / жидкостного охлаждения (СЖО)':['tdpW'],
  'Охлаждение для корпусов ПК':['airflowCFM']
 };
 for(const part of parts){
  if(!categories.has(part.category)||!Number.isFinite(part.price))continue;
  const page=catalog.search({category:part.category,maxPrice:part.price/(part.quantity||1),sort:'price_asc',limit:4});
  for(const candidate of page.items){
   const saving=part.price-candidate.price*(part.quantity||1);
   if(saving>0)funding.push({category:part.category,baselineSku:part.skuOver,skuOver:candidate.skuOver,name:candidate.name,saving});
  }
 }
 funding.sort((a,b)=>a.saving-b.saving); // Smallest price concession first, never a quality rank.
 for(const part of parts){
  const check={category:part.category,selectedSku:part.skuOver,scanned:0,matching:0,compatible:0,status:'unavailable'};
  if(joint)categoryChecks.push(check);
  if(!categories.has(part.category)||!joint&&!resourceFields[part.category]&&!warnings.length)continue;
  const original=catalog.details({skus:[part.skuOver]}).items[0];
  if(!original?.specifications)continue;
  const availableSaving=(resourceFields[part.category]||warnings.length)?Math.max(0,...funding.filter(f=>f.category!==part.category).map(f=>f.saving)):0;
  const ram=part.category===ramCategory,selectedQuantity=part.quantity||1;
  const maxCost=ceiling-baseline.total+part.price+availableSaving;
  const maxPrice=ram?maxCost:maxCost/selectedQuantity;
  if(!(maxPrice>0))continue;
  const filters=[];
  if(part.category==='Оперативная память'&&original.specifications.memoryType)
   filters.push({field:'memoryType',op:'eq',value:original.specifications.memoryType});
  const ssd=part.category==='Твердотельные диски (SSD)';
  const originalSpec=original.specifications;
  const bus=spec=>/nvme/i.test(spec.interface)?'NVMe':/sata/i.test(spec.interface)?'SATA':null;
  // Apply the capacity floor before pagination so small inexpensive drives cannot hide peers.
  const storageFloor=joint&&ssd?quality.ssdCapacityFloor(originalSpec.capacityGB):null;
  if(storageFloor!==null)filters.push({field:'capacityGB',op:'gte',value:storageFloor});
  const resources=[],repairs=[];let scanned=0,total=0;
  const fullCategory=joint&&['Процессоры','Видеокарты','Блоки питания'].includes(part.category);
  const isCpu=gaming&&part.category==='Процессоры';
  const baseModel=isCpu&&cpuModel(original.name);
  const requestedModel=isCpu&&cpuModel((request.tasks||'').split('CPU для сравнения: ').at(-1));
  check.overPrice=0;
  for(let offset=0;;){
   const page=catalog.search({category:part.category,...(!fullCategory?{maxPrice}:{}),sort:'price_asc',limit:40,offset,filters});
   total=page.total;
   for(const candidate of page.items){
    scanned++;if(candidate.skuOver===part.skuOver)continue;
    if(candidate.price>maxPrice){check.overPrice++;continue;}
    const card=catalog.details({skus:[candidate.skuOver]}).items[0];
    if(!card?.specifications||card.detailsUnavailable)continue;
    const equalCapacity=ram?sameCapacityQuantity(originalSpec,selectedQuantity,card.specifications):null;
    const quantities=equalCapacity&&equalCapacity!==selectedQuantity?[equalCapacity,selectedQuantity]:[selectedQuantity];
    let compatible=false;
    for(const quantity of quantities){
     if(card.price*quantity>maxCost||quantity>(card.stock??Infinity))continue;
     const beforeGB=originalSpec.capacityGB*selectedQuantity,afterGB=card.specifications.capacityGB*quantity;
     const retainsRam=!ram||(Number.isFinite(beforeGB)&&Number.isFinite(afterGB)&&afterGB>=beforeGB);
     const ramCapacityTradeoff=ram&&afterGB>0&&afterGB<beforeGB?{beforeGB,afterGB}:null;
     const beforeField=field=>ram&&field==='capacityGB'?beforeGB:originalSpec[field];
     const afterField=field=>ram&&field==='capacityGB'?afterGB:card.specifications[field];
     const fields=(resourceFields[part.category]||(joint?auxiliaryFields[part.category]:null)||[]).filter(field=>
      Number.isFinite(beforeField(field))&&Number.isFinite(afterField(field))&&
      afterField(field)>beforeField(field)&&
      !(ram&&field==='speedMTs'&&!retainsRam)&&
      !(ssd&&field==='capacityGB'&&card.specifications[field]<=originalSpec.capacityGB*1.024));
     if(joint&&Number.isFinite(card.specifications.noiseDba)&&Number.isFinite(original.specifications.noiseDba)&&card.specifications.noiseDba<original.specifications.noiseDba)fields.push('noiseDba');
     const qualityChanges=quality.qualityFields(part.category,originalSpec,card.specifications,request);
     fields.push(...qualityChanges);
     const requestedPeer=Boolean(requestedModel&&requestedModel!==baseModel&&cpuModel(card.name)===requestedModel);
     const cpuPeer=Boolean(baseModel&&cpuModel(card.name)&&cpuModel(card.name)!==baseModel&&
       card.specifications.socket===originalSpec.socket&&card.specifications.cores>=originalSpec.cores&&
       card.specifications.threads>=originalSpec.threads);
     const cpuComparison=isCpu?require('./performance-evidence.cjs').cpuUpgradeEvidence(
       {model:baseModel,gaming:original.performance?.gaming},
       {model:cpuModel(card.name),gaming:card.performance?.gaming},{gaming:true}):null;
     const cpuGain=Boolean(cpuComparison);
     const gpuGain=gaming&&part.category==='Видеокарты'?gpuMeasurementGain(original,card):null;
     const proposal=parts.map(p=>p.skuOver===part.skuOver?{skuOver:candidate.skuOver,quantity}:{skuOver:p.skuOver,quantity:p.quantity||1});
     let checked=catalog.validate({snapshotId:catalog.snapshotId,parts:proposal}),fundedBy=null,checkedParts=proposal;
     if(joint)standaloneFits.set(JSON.stringify([part.skuOver,candidate.skuOver,quantity]),checked.ok);
     if(cpuPeer&&!checked.ok&&baseline.total-part.price+card.price>ceiling)
      cpuLeads.push({card,proposal,base:part,nominalTotal:baseline.total-part.price+card.price,cpuGain});
     const budgetOnlyRepair=warnings.length&&checked.violations?.length===1&&checked.violations[0].code==='budget_exceeded'&&
      !checked.unknowns?.length&&checked.warnings?.every(w=>warnings.includes(w))&&warnings.some(w=>!checked.warnings.includes(w));
     if(joint&&budgetOnlyRepair)unfundedRepairs.push({part,card,proposal,total:checked.total,removed:warnings.filter(w=>!checked.warnings.includes(w))});
     if(!checked.ok&&fields.length)for(const funder of funding){
      if(funder.category===part.category||Number.isFinite(checked.total)&&checked.total-funder.saving>ceiling)continue;
      const paired=proposal.map(p=>({...p,skuOver:p.skuOver===funder.baselineSku?funder.skuOver:p.skuOver}));
      const validation=catalog.validate({snapshotId:catalog.snapshotId,parts:paired});
      if(validation.ok){checked=validation;fundedBy=funder;checkedParts=paired;break;}
     }
     if(!checked.ok||checked.total>ceiling)continue;
     const removed=warnings.filter(w=>!(checked.warnings||[]).includes(w));
     const noNewWarnings=(checked.warnings||[]).every(w=>warnings.includes(w));
     const row={skuOver:card.skuOver,name:card.name,price:card.price,total:checked.total,...(ram?{quantity}:{}),
      priceDifference:checked.total-baseline.total,
      ...(ramCapacityTradeoff?{ramCapacityTradeoff}:{}),
      recordedResources:Object.fromEntries(['cores','threads','memoryGB','capacityGB','moduleCount','speedMTs','timings','profiles','tbw'].filter(k=>card.specifications[k]!==undefined).map(k=>[k,card.specifications[k]])),
      resourceChanges:fields.map(field=>({field:'specifications.'+field,before:beforeField(field),after:afterField(field)})),
      removedWarnings:removed,warnings:checked.warnings||[],...(fundedBy?{fundedBy,parts:checkedParts}: {})};
     if(joint&&!fundedBy&&noNewWarnings){
      const before=ssd&&bus(originalSpec),after=ssd&&bus(card.specifications);
      const comparableSize=card.specifications.capacityGB<=Math.max(originalSpec.capacityGB,originalSpec.capacityGB*1.024);
      const interfaceChange=before&&after&&before!==after&&comparableSize;
      if(!compatible){check.compatible++;compatible=true;}
      const documentedEndurance=ssd&&quality.frequentWrites(request)&&!(originalSpec.tbw>0)&&
        card.specifications.tbw>0&&card.specifications.capacityGB>=originalSpec.capacityGB&&before===after;
      const timingChange=ram&&retainsRam&&ratedComparison(originalSpec,card.specifications,selectedQuantity,quantity);
      const timingGain=timingChange&&compareTimings(card.specifications,originalSpec)<0;
      const memorySaving=timingGain&&row.priceDifference<0&&betterRatedMemory(originalSpec,card.specifications);
      if(timingGain||requestedPeer||cpuPeer||cpuGain||gpuGain>0||interfaceChange||fields.length||removed.length||row.priceDifference<0||documentedEndurance||part.category===quality.psuCategory){
       const peer={...row,...(timingChange?{ratedRamTimings:timingChange,timingGain,memorySaving}:{}),qualityChanges,documentedEndurance,preserveGpu:gaming&&part.category==='Видеокарты'&&card.specifications.gpu===originalSpec.gpu&&card.specifications.memoryGB>=originalSpec.memoryGB,requestedPeer,cpuPeer,cpuGain:Boolean(cpuGain),gpuGain,category:part.category,baselineSku:part.skuOver,
        parts:checkedParts,interfaceChange:interfaceChange?{before,after}:null,
        ...(cpuComparison?{cpuComparison}:{}),preservesCapacity:ssd&&card.specifications.capacityGB>=originalSpec.capacityGB};
       direct.push(peer);
       if(part.category===quality.psuCategory){
         if(!powerChoices.has(part.skuOver))powerChoices.set(part.skuOver,[{total:baseline.total,spec:originalSpec}]);
         powerChoices.get(part.skuOver).push({total:row.total,spec:card.specifications,peer});
       }
      }
     }
     if(fields.length)resources.push(row);
     if(removed.length&&noNewWarnings&&(!joint||!fundedBy))repairs.push({...row,parts:checkedParts});
    }
   }
   if(!Number.isSafeInteger(page.nextOffset)||page.nextOffset<=offset)break;
   offset=page.nextOffset;
  }
  Object.assign(check,{scanned,matching:total,truncated:scanned<total,status:'no_useful_change_in_sample'});
  for(const [kind,rows] of [['resources',resources],['warnings',repairs]])if(rows.length){
   // Keep distinct resource values / removed warnings visible, rather than
   // filling the sample with differently branded identical components.
   if(kind==='warnings')rows.sort((a,b)=>Number(Boolean(a.fundedBy))-Number(Boolean(b.fundedBy))||a.total-b.total);
   const signatures=new Set(),candidates=[];
   for(const row of rows){const card=catalog.details({skus:[row.skuOver]}).items[0];
    const signature=JSON.stringify(kind==='resources'?{changes:row.resourceChanges,
     moduleCount:card.specifications.moduleCount,timings:card.specifications.timings,profiles:card.specifications.profiles}:row.removedWarnings);
    if(signatures.has(signature))continue;signatures.add(signature);candidates.push(row);if(candidates.length===6)break;}
   groups.push({kind,category:part.category,baselineSku:part.skuOver,candidates,
    scope:{scanned,matching:total,truncated:scanned<total}});
  }
 }
 // Pair a small repair over budget with a validated accessory saving before considering a platform change.
 const savings=direct.filter(r=>r.priceDifference<0&&auxiliaryCategories.has(r.category)).sort((a,b)=>b.priceDifference-a.priceDifference);
 unfundedRepairs.sort((a,b)=>a.total-b.total);
 for(const {part,card,proposal,total,removed} of unfundedRepairs){
  if(groups.some(g=>g.kind==='warnings'&&g.category===part.category&&g.candidates.some(c=>removed.every(w=>c.removedWarnings.includes(w)))))continue;
  for(const saving of savings){
   if(saving.category===part.category||total+saving.priceDifference>ceiling)continue;
   const paired=proposal.map(p=>p.skuOver===saving.baselineSku?{...p,skuOver:saving.skuOver}:p);
   const check=catalog.validate({snapshotId:catalog.snapshotId,parts:paired});
   if(!check.ok||check.warnings.some(w=>!warnings.includes(w))||removed.some(w=>check.warnings.includes(w)))continue;
   groups.push({kind:'warnings',category:part.category,baselineSku:part.skuOver,candidates:[{skuOver:card.skuOver,name:card.name,
    parts:paired,total:check.total,priceDifference:check.total-baseline.total,removedWarnings:removed,warnings:check.warnings,
    fundedBy:{skuOver:saving.skuOver,category:saving.category}}],scope:'Validated repair with one accessory change to stay within budget. Compare both changes.'});
   break;
  }
 }
 const combined=joint?require('./ai-joint-investigation.cjs').jointInvestigation(catalog,baseline,{standaloneFits}):null;
 if(combined){
  // One representative of each resource dimension, then additional distinct
  // tradeoffs, with three slots reserved for AI-pool allocation comparisons.
  const retained=new Set(combined.groups.flatMap(g=>g.candidates.slice(0,1)));
  for(const g of combined.groups)for(const c of g.candidates)if(retained.size<(direct.length?4:5))retained.add(c);
  combined.groups=combined.groups.map(g=>({...g,candidates:g.candidates.filter(c=>retained.has(c)),finiteBoard:true})).filter(g=>g.candidates.length);
 }

 const ordered=direct.sort((a,b)=>Number(b.requestedPeer)-Number(a.requestedPeer)||Number(b.cpuGain)-Number(a.cpuGain)||Number(b.cpuPeer)-Number(a.cpuPeer)||Math.max(0,b.gpuGain||0)-Math.max(0,a.gpuGain||0)||Number(b.preserveGpu)-Number(a.preserveGpu)||Number(Boolean(b.interfaceChange))-Number(Boolean(a.interfaceChange))||
  (a.interfaceChange&&b.interfaceChange?Number(b.preservesCapacity)-Number(a.preservesCapacity):0)||b.removedWarnings.length-a.removedWarnings.length||Number(Boolean(b.resourceChanges.length))-Number(Boolean(a.resourceChanges.length))||a.total-b.total);
 const single=[],lowerCostChoices=[];
 for(const check of categoryChecks){
  const peers=ordered.filter(row=>row.baselineSku===check.selectedSku);
  const cheaper=peers.filter(r=>r.priceDifference<0).sort((a,b)=>a.total-b.total)[0];
  const qualityPeer=peers.filter(r=>r.qualityChanges?.length||r.documentedEndurance).sort((a,b)=>a.total-b.total)[0];
  let preferred=peers[0],other=qualityPeer;
  const comparesCoolingSeparately=request.coolingReserve&&isCooler(check.category);
  if(comparesCoolingSeparately){
    preferred=peers.find(row=>row.removedWarnings.length);
    other=null;
  }
  if(check.category===ramCategory){
    // A cheaper kit with less total RAM remains a cost comparison only.
    preferred=peers.filter(r=>r.memorySaving).sort((a,b)=>a.total-b.total)[0]||peers.find(r=>!r.ramCapacityTradeoff);
    const improved=peers.filter(r=>r.timingGain&&r!==preferred);
    // Preserve a CAS improvement even if a cheaper offer changes secondary timings only.
    const shorterCas=r=>r.ratedRamTimings.alternativeNs[0]<r.ratedRamTimings.selectedNs[0];
    other=improved.sort((a,b)=>Number(shorterCas(b))-Number(shorterCas(a))||
      a.total-b.total||compareTimings(a.recordedResources,b.recordedResources))[0]||other;
    // A lower-priced, slower kit is also a real tradeoff when the selected kit is faster.
    if(!other)other=peers.filter(r=>r.ratedRamTimings&&r.priceDifference<0).sort((a,b)=>a.total-b.total)[0];
  }
  if(check.category===quality.psuCategory){
    const ranked=(powerChoices.get(check.selectedSku)||[]).sort((a,b)=>a.total-b.total);
    const cheapest=ranked[0];
    // Compare the first evidenced upgrade against the cheapest valid unit even
    // when the selected unit is a third, more expensive model.
    const upgrade=ranked.find(x=>quality.qualityFields(check.category,cheapest.spec,x.spec,request).length);
    other=upgrade?.peer;
    // Include a validated Bronze preference even when the current rating is missing.
    const current=ranked.find(x=>!x.peer);
    const bronze=current&&quality.powerSupplyEfficiencyScore(current.spec)===0
      ?ranked.find(x=>x.peer&&quality.powerSupplyEfficiencyScore(x.spec)===1)?.peer:null;
    preferred=peers.find(r=>r.removedWarnings.length)||bronze||other||cheaper||qualityPeer;
    if(bronze&&preferred!==bronze)other=bronze;
  }
  if(cheaper&&cheaper!==preferred&&cheaper!==other&&!comparesCoolingSeparately)lowerCostChoices.push(cheaper);
  if(!preferred)continue;
  Object.assign(check,{status:'comparison_required',alternativeSku:preferred.skuOver,total:preferred.total});
  single.push({kind:'single_part',finiteBoard:true,category:preferred.category,baselineSku:preferred.baselineSku,
  candidates:[...new Set([preferred,...(other?[other]:[])])],scope:'One affordable validated one-part change versus the current selection. Compare its actual interface, resources, cost and workload value.'});
 }
 // One validated CPU allocation preserving the GPU, RAM and SSD, when
 // savings on one auxiliary part enable a CPU outside the direct-swap ceiling.
 let fundedCpu=null;
 for(const lead of cpuLeads.sort((a,b)=>Number(Boolean(b.cpuGain))-Number(Boolean(a.cpuGain))||a.nominalTotal-b.nominalTotal)){
  for(const saving of savings){
   if(lead.nominalTotal+saving.priceDifference>ceiling)continue;
   const proposal=lead.proposal.map(p=>p.skuOver===saving.baselineSku?{...p,skuOver:saving.skuOver}:p);
   const v=catalog.validate({snapshotId:catalog.snapshotId,parts:proposal});
   if(!v.ok||v.total>ceiling||v.warnings?.some(w=>!warnings.includes(w)))continue;
   fundedCpu={kind:'cpu_funding',finiteBoard:true,category:lead.base.category,baselineSku:lead.base.skuOver,
    candidates:[{skuOver:lead.card.skuOver,name:lead.card.name,parts:proposal,total:v.total,warnings:v.warnings,fundedBy:{skuOver:saving.skuOver,category:saving.category}}],
    scope:'CPU peer preserving GPU, RAM and SSD through one auxiliary change. Compare actual CPU evidence and funding; model number alone does not measure gaming speed.'};
   break;
  }
  if(fundedCpu)break;
 }
 const reference=gaming&&request.tasks?.includes('CPU для сравнения: ')&&cpuModel(request.tasks.split('CPU для сравнения: ').at(-1));
 if(reference&&!direct.some(r=>r.requestedPeer)&&!parts.some(p=>p.category==='Процессоры'&&cpuModel(p.name)===reference)){
  const witness=require('./ai-platform-alternative.cjs').requestedCpuAlternative(catalog,baseline,reference);
  if(witness)single.push({kind:'cpu_funding',finiteBoard:true,category:'Процессоры',candidates:[witness],scope:'Customer-requested CPU comparison with necessary platform changes; the AI chooses.'});
 }
 return {ceiling,baselineTotal:baseline.total,remainingBudget:ceiling-baseline.total,...(joint?{categoryChecks,lowerCostChoices}:{}),groups:[...groups.filter(g=>!combined||g.kind==='warnings'),...single,...(joint?require('./cooling-case-options.cjs').coolingCaseOptions(catalog,baseline,ceiling):[]),...(fundedCpu?[fundedCpu]:[]),...(combined?.groups||[])],...(combined?{jointSearch:{checks:combined.checks,truncated:combined.truncated,targets:combined.coverage,scope:combined.scope}}:{}),
  scope:combined?'Per-category compatible single-part comparisons and joint allocations on the current composition. categoryChecks discloses search coverage, including categories without a useful observed change. Every displayed board row must be compared or selected. Catalogue scan and constraint budgets are bounded; no exhaustive optimality claim.':'All price-eligible resource candidates per selected category, funded when needed by one of up to four observed cheaper offers per other category. Every reported complete build is validated. Funding uses the smallest observed sufficient price concession, not a quality rank; tradeoffs and warnings still require inspection and audit. Not exhaustive. Resource increases are investigation leads, not proof of faster applications. Inspect candidate and fundedBy SKUs before using their complete parts in review.'};
}
function checkReviewInvestigation(research,decision,cards=[]){
 const compositions=[decision.selectedParts,...decision.comparisons.map(c=>c.parts)];
 const evidence=decision.comparisons.flatMap(c=>c.evidence);
 const bySku=new Map(cards.map(c=>[c.skuOver,c]));
 const joint=require('./ai-joint-investigation.cjs').jointCoverage(research,decision,cards);
 const pending=research.groups.filter(group=>{
  if(group.kind==='allocation')return !require('./ai-allocation-comparison.cjs').allocationCovered(group,decision,cards);
  if(group.finiteBoard)return require('./ai-joint-investigation.cjs').finiteCoverage({groups:[group]},decision).some(c=>!c.covered);
  if(group.kind==='joint_resources')return !joint.find(c=>c.category===group.category&&c.resource===group.resource)?.covered;
  if(group.kind==='warnings'&&group.candidates.some(c=>c.removedWarnings.every(w=>!decision.selectedWarnings.includes(w))))return false;
  if(group.kind==='resources'&&group.candidates.some(c=>bySku.has(c.skuOver)&&(!c.fundedBy||bySku.has(c.fundedBy.skuOver))))return false;
  // Leads are examples, never a SKU allowlist. Independently found combined
  // allocations can investigate the same resource / eliminate the same warning.
  if(group.kind==='resources'&&evidence.some(e=>{
   const a=bySku.get(e.selectedSku),b=bySku.get(e.alternativeSku),original=bySku.get(group.baselineSku);
   const field=e.field?.split('.');
   return a?.category===group.category&&b?.category===group.category&&field?.length===2&&field[0]==='specifications'&&
    (resourceFields[group.category]||[]).includes(field[1])&&Number.isFinite(original?.specifications?.[field[1]])&&
    Math.max(a.specifications?.[field[1]]||0,b.specifications?.[field[1]]||0)>original.specifications[field[1]];
  }))return false;
  if(group.kind==='warnings'&&decision.comparisons.some(c=>c.validation?.ok&&
   group.candidates.some(candidate=>candidate.removedWarnings.every(w=>!(c.validation.warnings||[]).includes(w)))&&
   c.evidence.some(e=>e.field==='validation.warnings')))return false;
  return !group.candidates.some(c=>compositions.some(parts=>parts.some(p=>p.skuOver===c.skuOver))&&
   evidence.some(e=>[e.selectedSku,e.alternativeSku].includes(c.skuOver)));
 });
 return {ok:!pending.length,pending,jointCoverage:joint,hint:'Investigate these affordable full-build alternatives before finishing. Inspect relevant candidate SKUs in one details call and compare recorded resource changes or validation.warnings. You may keep the baseline with a workload-based tradeoff, but a cosmetic comparison or missing FPS alone does not justify ignoring resource opportunities. Resolve avoidable warnings or compare the warning-free alternative and justify a concrete competing benefit. These are leads, not mandatory replacements; combined/platform alternatives are allowed.'};
}
module.exports={reviewInvestigation,checkReviewInvestigation};
