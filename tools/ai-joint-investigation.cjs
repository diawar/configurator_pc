'use strict';
// Bounded feasibility research, never a quality ranking or a final SKU choice.
const {normalizeModel}=require('./model-identity.cjs');
const {gpuEvidence}=require('./performance-evidence.cjs');
const {gpuPowerFit}=require('./pc-builder.cjs');
// Partial investigation cards may omit power facts. Defer those to exact validation.
const powerCandidate=(gpu,psu)=>!Number.isFinite(gpu.recommendedPsuW)||
  !Number.isFinite(psu.ratedPowerW)||require('./psu-policy.cjs').eligible(gpu,psu);
const {ssdCapacityFloor}=require('./storage-power-quality.cjs');
const category={cpu:'Процессоры',gpu:'Видеокарты',ram:'Оперативная память',ssd:'Твердотельные диски (SSD)'};
function resources(parts,cards){
 const bySku=cards instanceof Map?cards:new Map(cards.map(c=>[c.skuOver,c]));
 const find=cat=>{const p=parts.find(p=>bySku.get(p.skuOver)?.category===cat),c=bySku.get(p?.skuOver);return {s:c?.specifications||{},q:p?.quantity||1};};
 const cpu=find(category.cpu),gpu=find(category.gpu),ram=find(category.ram),ssd=find(category.ssd);
 return {cpu:{cores:cpu.s.cores,threads:cpu.s.threads},gpu:{model:gpu.s.gpu?normalizeModel(gpu.s.gpu):undefined,memoryGB:gpu.s.memoryGB},
  ram:{capacityGB:ram.s.capacityGB*ram.q,moduleCount:ram.s.moduleCount*ram.q,speedMTs:ram.s.speedMTs},ssd:{capacityGB:ssd.s.capacityGB}};
}
function preserves(value,required){
 for(const [kind,fields]of Object.entries(required||{}))for(const [field,expected]of Object.entries(fields)){
  const actual=value[kind]?.[field];if(typeof expected==='string'?actual!==expected:!Number.isFinite(actual)||actual<expected)return false;
 }
 return true;
}
// A measured GPU change is comparable only within the same recorded test.
function gpuMeasurementGain(a,b){
 let x=a?.performance?.gaming,y=b?.performance?.gaming;
 // A Full HD rating can coexist with the WQHD fallback. Use the shared
 // WQHD chart for comparisons when it has a measurement for both cards.
 if(x?.source==='ComputerBase'&&y?.source===x.source&&x.url===y.url&&x.metric!==y.metric&&
    [x.metric,y.metric].every(metric=>/^(?:1080p|1440p) /u.test(metric))){
  x=gpuEvidence(a.specifications,'','1440p');
  y=gpuEvidence(b.specifications,'','1440p');
 }
 if(!x||!y||!['source','url','metric','reviewedAt'].every(k=>x[k]!=null&&x[k]===y[k]))return null;
 return Number.isFinite(x.rankingFps)&&Number.isFinite(y.rankingFps)?y.rankingFps-x.rankingFps:null;
}
function covers(group,parts,cards,validation){
 const value=resources(parts,cards),base=group.baselineResources;
 if(!preserves(value,group.preserve))return false;
 if(group.requiredGpuModels?.length&&!group.requiredGpuModels.includes(value.gpu.model))return false;
 if(group.baselineParts&&group.candidates?.length){
  const map=cards instanceof Map?cards:new Map(cards.map(c=>[c.skuOver,c]));
  const categories=ps=>new Map(ps.map(p=>[map.get(p.skuOver)?.category,{sku:p.skuOver,q:p.quantity||1}]));
  const before=categories(group.baselineParts),after=categories(parts),changed=[...new Set([...before.keys(),...after.keys()])].filter(k=>JSON.stringify(before.get(k))!==JSON.stringify(after.get(k)));
  const fundingChanges=changed.filter(k=>k!==group.category);
  const candidates=group.candidates.filter(c=>!group.minimumResource||c.recordedResources[Object.keys(category).find(k=>category[k]===group.category)]?.[group.resource]>=group.minimumResource);
  const minimum=Math.min(...candidates.map(c=>(c.funding||[]).length));
  const warningImproved=validation&&group.baselineWarnings?.length&&(validation.warnings||[]).every(w=>group.baselineWarnings.includes(w))&&(validation.warnings||[]).length<group.baselineWarnings.length;
  const anchored=candidates.some(c=>{const allowed=new Set((c.funding||[]).map(f=>f.category));return (c.funding||[]).length===minimum&&fundingChanges.every(k=>allowed.has(k));});
  if(!anchored&&fundingChanges.length>=minimum&&!warningImproved)return false;
 }
 if(group.resource==='gpuAlternative'){
  const map=cards instanceof Map?cards:new Map(cards.map(c=>[c.skuOver,c]));
  const old=map.get(group.baselineSku),next=map.get(parts.find(p=>map.get(p.skuOver)?.category===category.gpu)?.skuOver);
  const gain=gpuMeasurementGain(old,next);
  if(group.gamingComparison){
   if(gain!==null)return gain>0&&value.gpu.memoryGB>=base.gpu.memoryGB;
   return value.gpu.memoryGB>base.gpu.memoryGB&&preserves(value,{cpu:Object.fromEntries(Object.entries(base.cpu).filter(([,n])=>Number.isFinite(n)))});
  }
  return value.gpu.memoryGB>base.gpu.memoryGB||value.gpu.memoryGB>=base.gpu.memoryGB&&value.gpu.model!==base.gpu.model&&
    (gain!==null?gain>0:next?.price>old?.price);
 }
 if(group.resource==='computeCapacity')return ['cores','threads'].some(k=>Number.isFinite(value.cpu[k])&&value.cpu[k]>base.cpu[k]);
 const kind=Object.keys(category).find(k=>category[k]===group.category);
 return kind&&Number.isFinite(value[kind]?.[group.resource])&&value[kind][group.resource]>base[kind]?.[group.resource]&&(!group.minimumResource||value[kind][group.resource]>=group.minimumResource);
}
function jointCoverage(research,decision,cards){
 const bySku=new Map(cards.map(c=>[c.skuOver,c]));
 return (research?.groups||[]).filter(g=>g.kind==='joint_resources').map(g=>{
  const comparisons=decision.comparisons.map((c,i)=>({c,i})).filter(({c})=>c.validation?.ok&&covers(g,c.parts,bySku,c.validation)).map(({i})=>i);
  return {category:g.category,resource:g.resource,minimumResource:g.minimumResource,requiredGpuModels:g.requiredGpuModels,preserve:g.preserve,comparedIn:comparisons,
   covered:comparisons.length>0||covers(g,decision.selectedParts,bySku,{warnings:decision.selectedWarnings||[]})};
 });
}
function finiteCoverage(research,decision){
 const key=parts=>JSON.stringify((parts||[]).map(p=>[p.skuOver,p.quantity||1]).sort(([a],[b])=>a.localeCompare(b)));
 const selected=key(decision.selectedParts);
 return (research?.groups||[]).flatMap((g,groupIndex)=>['joint_resources','allocation','single_part','cpu_funding','cooling_case'].includes(g.kind)?g.candidates.map((c,candidateIndex)=>{
  const target=key(c.parts),comparedIn=decision.comparisons.map((v,i)=>v.validation?.ok&&key(v.parts)===target?i:null).filter(i=>i!==null);
  return {groupIndex,candidateIndex,total:c.total,selected:selected===target,comparedIn,covered:selected===target||comparedIn.length>0};
 }):[]);
}
function jointInvestigation(catalog,baseline,{maxChecks=1200,standaloneFits=new Map()}={}){
 const request=catalog.customerRequest(),ceiling=Math.min(request.budget,request.partPreferences?.maxTotal||Infinity),parts=baseline.parts;
 const cache=new Map(),read=sku=>{if(!sku)return undefined;if(!cache.has(sku))cache.set(sku,catalog.details({skus:[sku]}).items[0]);return cache.get(sku);};
 for(const p of parts)read(p.skuOver);
 const original=resources(parts,cache),known=value=>Object.fromEntries(Object.entries(value).filter(([,v])=>typeof v==='string'||Number.isFinite(v)));
 const gpu=known(original.gpu),memory=known(original.ram),groups=[],funders=[];
 let checks=0,truncated=false,limitedGroup=false;const coverage=[];
 const validate=proposal=>{if(checks>=maxChecks){truncated=true;return null;}checks++;return catalog.validate({snapshotId:catalog.snapshotId,parts:proposal});};
 const replace=(base,sku,newSku,q)=>base.map(p=>({skuOver:p.skuOver===sku?newSku:p.skuOver,quantity:p.skuOver===sku?q:p.quantity||1}));
 const fundingSignature=card=>JSON.stringify({specifications:card.specifications,cpuIdentity:card.category===category.cpu?normalizeModel(card.name):undefined});
 // First collect inexpensive concessions (compatibility is checked jointly) across ALL
 // affected categories, including same-chip GPU variants. Sampling is disclosed.
 for(const p of parts){
  const old=read(p.skuOver);if(!old)continue;const unit=p.price/(p.quantity||1),available=[];
  for(let offset=0;;offset+=40){
   const filters=p.category===category.ram?[{field:'memoryType',op:'eq',value:old.specifications.memoryType},
     {field:'capacityGB',op:'gte',value:Math.ceil(original.ram.capacityGB/2)}].filter(f=>f.value!=null&&!(typeof f.value==='number'&&!Number.isFinite(f.value))):[];
   const page=catalog.search({category:p.category,maxPrice:p.category==='Блоки питания'?ceiling:p.category===category.ram?p.price:unit,sort:'price_asc',limit:40,offset,filters});
   for(const item of page.items){
    const card=read(item.skuOver);if(!card?.specifications)continue;
    for(const quantity of p.category===category.ram?[1,2]:[p.quantity||1]){
     if(Number.isInteger(card.stock)&&quantity>card.stock)continue;
     const saving=p.price-item.price*quantity;if(saving<=0&&p.category!=='Блоки питания')continue;
     const proposal=replace(parts,p.skuOver,item.skuOver,quantity);
     const cached=standaloneFits.get(JSON.stringify([p.skuOver,item.skuOver,quantity]));
     const standaloneCompatible=cached??Boolean(validate(proposal)?.ok);
     available.push({category:p.category,baselineSku:p.skuOver,skuOver:item.skuOver,quantity,saving,
       name:card.name,standaloneCompatible,recordedResources:resources(proposal,cache),signature:fundingSignature(card)+':'+quantity});
    }
   }
   if(page.nextOffset==null||truncated)break;
  }
  const signatures=new Set(),chosen=[];
  for(const compatible of [true,false]){let count=0;
   for(const row of available)if(row.standaloneCompatible===compatible&&!signatures.has(row.signature)){
    signatures.add(row.signature);chosen.push(row);if(++count===4)break;
   }
  }
  const equal=available.find(row=>old.category===category.gpu?preserves(row.recordedResources,{gpu:known(original.gpu)}):row.signature===fundingSignature(old)+':'+(p.quantity||1));
  if(equal&&!chosen.includes(equal))chosen.push(equal);
  if(p.category===category.ssd){
   // Cheapest-only funding hides moderate storage concessions. Sample both
   // price endpoints of recorded capacity/interface bands; the AI still judges
   // workload value. No capacity floor or component quality rank is imposed.
   const bands=new Map();
   for(const row of available){
    const s=read(row.skuOver)?.specifications||{};
    if(!Number.isFinite(s.capacityGB))continue;
    const key=JSON.stringify([s.capacityGB,s.interface,row.standaloneCompatible]);
    if(!bands.has(key))bands.set(key,[]);bands.get(key).push(row);
   }
   const ordered=[...bands.values()].sort((a,b)=>b[0].recordedResources.ssd.capacityGB-a[0].recordedResources.ssd.capacityGB);
   let added=0;
   for(const rows of ordered)for(const row of [rows.at(-1),rows[0]])if(!chosen.includes(row)&&added<8){chosen.push(row);added++;}
  }
  if(['Блоки питания',category.ram].includes(p.category)){
   const capabilities=new Set();
   for(const row of available){
    const s=read(row.skuOver)?.specifications||{};
    const signature=JSON.stringify(p.category===category.ram?{memoryType:s.memoryType,capacityGB:s.capacityGB*row.quantity,moduleCount:s.moduleCount*row.quantity,speedMTs:s.speedMTs,formFactor:s.formFactor}:
      {watts:s.ratedPowerW,connectors:s.pcieConnectors,pciE16PinCount:s.pciE16PinCount});
    if(!capabilities.has(signature)){capabilities.add(signature);if(!chosen.includes(row))chosen.push(row);}
   }
  }
  funders.push(...chosen.map(({signature,...f})=>f));
 }
 const fundingSets=(excluded,preserve)=>{
  // Each funding set changes distinct categories; a failure in a preserved
  // resource cannot be repaired by another member of the same set.
  const available=funders.filter(f=>{
   if(f.category===excluded)return false;
   const kind=Object.keys(category).find(k=>category[k]===f.category);
   return !preserve[kind]||preserves(f.recordedResources,{[kind]:preserve[kind]});
  }),sets=[];
  function add(index,chosen,saving){
   if(chosen.length)sets.push({funding:chosen,saving,dependentCount:chosen.filter(f=>!f.standaloneCompatible).length});if(chosen.length===3)return;
   for(let i=index;i<available.length;i++)if(!chosen.some(f=>f.category===available[i].category))add(i+1,[...chosen,available[i]],saving+available[i].saving);
  }
  add(0,[],0);sets.sort((a,b)=>a.dependentCount-b.dependentCount||a.funding.length-b.funding.length||a.saving-b.saving);return sets;
 };
 const targets=[['gpu','gpuAlternative'],['ssd','capacityGB'],['ram','capacityGB'],['ram','speedMTs'],['cpu','computeCapacity']];
 for(const [kind,resource]of targets){
  const part=parts.find(p=>p.category===category[kind]);if(!part||truncated)continue;
  const preserve={};
  if(kind!=='cpu'&&!(kind==='gpu'&&request.purpose==='Для игр')&&Object.keys(known(original.cpu)).length)preserve.cpu=known(original.cpu);
  if(kind!=='gpu'&&gpu.model)preserve.gpu=gpu;
  if(kind!=='ram')preserve.ram={...Object.fromEntries(Object.entries(memory).filter(([k])=>k!=='moduleCount'&&(!['gpu','ssd'].includes(kind)||k!=='speedMTs'))),...(Number.isFinite(memory.moduleCount)?{moduleCount:Math.min(2,memory.moduleCount)}:{})};
  else if(resource==='speedMTs'){
   preserve.ram={capacityGB:memory.capacityGB};
   const capacityGB=ssdCapacityFloor(original.ssd.capacityGB);
   if(capacityGB!==null)preserve.ssd={capacityGB};
  }
  const prototype={kind:'joint_resources',category:category[kind],resource,...(kind==='gpu'&&request.purpose==='Для игр'?{gamingComparison:true}:{}),baselineSku:part.skuOver,baselineParts:parts.map(({skuOver,quantity})=>({skuOver,quantity})),baselineWarnings:baseline.warnings||[],baselineResources:original,preserve};
  const candidates=[],signatures=new Set(),fundedTasks=[];let scanned=0,matching=0,groupTruncated=false;const groupStart=checks;
  const exhausted=()=>{if(checks-groupStart>=180)groupTruncated=true;return truncated||groupTruncated;};
  const evaluate=(proposal,card,q,old,set)=>{
   let combination=proposal;for(const f of set.funding)combination=replace(combination,f.baselineSku,f.skuOver,f.quantity);
   if(!covers(prototype,combination,cache))return false;
   const spec=cat=>read(combination.find(p=>read(p.skuOver)?.category===cat)?.skuOver)?.specifications||{};
   const cpu=spec(category.cpu),board=spec('Материнские платы'),ram=spec(category.ram);
   if(cpu.socket&&board.socket&&normalizeModel(cpu.socket)!==normalizeModel(board.socket))return false;
   if(ram.memoryType&&board.memoryType&&ram.memoryType!==board.memoryType)return false;
   if(Number.isInteger(ram.moduleCount)&&Number.isInteger(board.memorySlots)&&ram.moduleCount*(combination.find(p=>read(p.skuOver)?.category===category.ram)?.quantity||1)>board.memorySlots)return false;
   const graphics=spec(category.gpu),power=spec('Блоки питания');
   if(graphics.powerConnectors&&Object.keys(power).length&&gpuPowerFit(graphics.powerConnectors,power)!=='yes')return false;
   if(Number.isFinite(graphics.recommendedPsuW)&&Number.isFinite(power.ratedPowerW)&&!powerCandidate(graphics,power))return false;
   if(exhausted())return false;
   const checked=validate(combination);
   if(!checked?.ok||checked.total>ceiling)return false;
   candidates.push({skuOver:card.skuOver,name:card.name,quantity:q,price:card.price,total:checked.total,
    parts:combination,funding:set.funding,...(kind==='gpu'?{measuredGpuGain:gpuMeasurementGain(old,card)}:{}),gpuEvidenceAvailable:kind==='gpu'&&Boolean(request.purpose==='Для игр'?card.performance?.gaming:card.performance?.workload?.status==='measured'),recordedResources:resources(combination,cache),
    warnings:checked.warnings||[],resourceChanges:[{field:resource,before:original[kind],after:resources(combination,cache)[kind]}]});
   return true;
  };
  for(let offset=0;;offset+=40){
   const old=read(part.skuOver),filters=[];
   if(kind==='ram'&&old.specifications.memoryType)filters.push({field:'memoryType',op:'eq',value:old.specifications.memoryType});
   if(kind==='ssd'&&Number.isFinite(original.ssd.capacityGB))filters.push({field:'capacityGB',op:'gte',value:Math.max(original.ssd.capacityGB+1,Math.ceil(original.ssd.capacityGB*1.25))});
   if(kind==='ram'&&resource==='capacityGB'&&Number.isFinite(original.ram.capacityGB))filters.push({field:'capacityGB',op:'gte',value:Math.floor(original.ram.capacityGB/2)+1});
   if(kind==='ram'&&resource==='speedMTs'&&Number.isFinite(original.ram.speedMTs))filters.push({field:'speedMTs',op:'gte',value:original.ram.speedMTs+1});
   if(kind==='gpu'&&Number.isFinite(original.gpu.memoryGB))filters.push({field:'memoryGB',op:'gte',value:original.gpu.memoryGB});
   const page=catalog.search({category:part.category,maxPrice:ceiling,sort:'price_asc',limit:40,offset,filters});matching=page.total;
   for(const item of page.items){
    scanned++;const card=read(item.skuOver);if(!card?.specifications)continue;
    for(const q of kind==='ram'?[1,2]:[part.quantity||1]){
     const proposal=replace(parts,part.skuOver,item.skuOver,q);
     if(!covers(prototype,proposal,cache))continue;
     const s=card.specifications,signature=JSON.stringify({resources:resources(proposal,cache)[kind],timings:s.timings,profiles:s.profiles,interface:s.interface,formFactor:s.formFactor,socket:s.socket,dimensions:s.dimensions,lengthMm:s.lengthMm,powerConnectors:s.powerConnectors,recommendedPsuW:s.recommendedPsuW,boardPowerW:s.boardPowerW,efficiencyCertification:s.efficiencyCertification});
     if(signatures.has(signature))continue;signatures.add(signature);
     const total=baseline.total-part.price+card.price*q,needed=total-ceiling;
     const direct=needed<=0&&evaluate(proposal,card,q,old,{funding:[],saving:0});
     if(!direct)fundedTasks.push({proposal,card,q,old,needed});
     if(exhausted())break;
    }
    if(exhausted())break;
   }
   if(page.nextOffset==null||exhausted())break;
  }
  // Exhaust direct affordable substitutions before spending the repair budget
  // on multi-part funding for an early expensive or incompatible candidate.
  // Explore measurable gaming upgrades before unmeasured price-only leads.
  // Choose funding paths by physical fit and price, then validate the entire PC.
  const gamingGpu=kind==='gpu'&&request.purpose==='Для игр';
  if(gamingGpu)fundedTasks.sort((a,b)=>(gpuMeasurementGain(b.old,b.card)??-Infinity)-(gpuMeasurementGain(a.old,a.card)??-Infinity)||a.needed-b.needed);
  if(gamingGpu&&fundedTasks.length){
   // Case and PSU can BOTH cost more than the original ones. A list of
   // cheaper concessions alone cannot represent this upgrade.
   const supportParts=parts.filter(p=>['Блоки питания','Корпуса'].includes(p.category));
   const supports=supportParts.map(p=>{
    const options=[];
    for(let offset=0;;offset+=40){
     const page=catalog.search({category:p.category,maxPrice:ceiling,sort:'price_asc',limit:40,offset});
     for(const item of page.items){const card=read(item.skuOver);if(card?.specifications)options.push(card);}
     if(page.nextOffset==null)break;
    }
    return {p,options};
   });
   const simpleFunding=[[],...funders.filter(f=>f.saving>0&&f.standaloneCompatible&&
    ![category.gpu,'Блоки питания','Корпуса'].includes(f.category)).map(f=>[f])];
   for(const task of fundedTasks){
    if(exhausted()||supportParts.length!==2)break;
    if(!(gpuMeasurementGain(task.old,task.card)>0))continue;
    const graphics=task.card.specifications;
    const lists=supports.map(({p,options})=>options.filter(c=>{
     const spec=c.specifications;
     return p.category==='Корпуса'?!(graphics.lengthMm>spec.maxGpuLengthMm):
      powerCandidate(graphics,spec)&&(!graphics.powerConnectors||gpuPowerFit(graphics.powerConnectors,spec)==='yes');
    }).slice(0,16).map(c=>c.skuOver===p.skuOver?null:{category:p.category,baselineSku:p.skuOver,skuOver:c.skuOver,quantity:1,saving:p.price-c.price}));
    const paths=[];
    for(const a of lists[0])for(const b of lists[1])for(const extra of simpleFunding){
     const funding=[a,b,...extra].filter(Boolean),saving=funding.reduce((v,f)=>v+f.saving,0);
     if(saving>=task.needed)paths.push({funding,saving});
    }
    paths.sort((a,b)=>a.funding.length-b.funding.length||a.saving-b.saving);
    const start=checks;
    for(const set of paths){
     if(exhausted()||checks-start>=24)break;
     if(evaluate(task.proposal,task.card,task.q,task.old,set))break;
    }
   }
  }
  const eligibleSets=fundedTasks.length&&!exhausted()?fundingSets(part.category,preserve):[];
  for(const task of fundedTasks){
   if(exhausted())break;
   let sets=eligibleSets;
   if(gamingGpu){
    const powerPart=parts.find(p=>p.category==='Блоки питания'),casePart=parts.find(p=>p.category==='Корпуса');
    const fits=(set,part)=>read(set.funding.find(f=>f.category===part?.category)?.skuOver||part?.skuOver)?.specifications||{};
    sets=sets.filter(set=>{
     if(set.saving<task.needed)return false;
     const power=fits(set,powerPart),enclosure=fits(set,casePart),graphics=task.card.specifications;
     return powerCandidate(graphics,power)&&!(graphics.lengthMm>enclosure.maxGpuLengthMm)
       &&(!graphics.powerConnectors||!Object.keys(power).length||gpuPowerFit(graphics.powerConnectors,power)==='yes');
    }).sort((a,b)=>a.funding.length-b.funding.length||a.saving-b.saving);
   }
   for(const set of sets){
    if(set.saving<task.needed)continue;
    if(evaluate(task.proposal,task.card,task.q,task.old,set))break;
    if(exhausted())break;
   }
  }
  limitedGroup||=groupTruncated;coverage.push({category:category[kind],resource,checks:checks-groupStart,truncated:groupTruncated,feasible:candidates.length});
  if(candidates.length){
   const sorted=candidates.sort((a,b)=>(kind==='ssd'?(a.funding.length-b.funding.length):0)||(resource==='gpuAlternative'?
    ((b.measuredGpuGain??0)-(a.measuredGpuGain??0)||b.recordedResources.gpu.memoryGB-a.recordedResources.gpu.memoryGB||a.total-b.total):resource==='computeCapacity'?
    (b.recordedResources.cpu.cores-a.recordedResources.cpu.cores||b.recordedResources.cpu.threads-a.recordedResources.cpu.threads||a.total-b.total):
    b.recordedResources[kind][resource]-a.recordedResources[kind][resource]||a.total-b.total));
   // Keep the strongest target boundary AND a composition retaining the most
   // storage. Otherwise a finite board can show only maximal CPU/core changes
   // funded by tiny SSDs while hiding a moderate CPU+1TB combination.
   const storageBoundary=kind==='cpu'?[...sorted].sort((a,b)=>
    b.recordedResources.ssd.capacityGB-a.recordedResources.ssd.capacityGB||a.funding.length-b.funding.length||a.total-b.total)[0]:null;
   const retained=storageBoundary?[storageBoundary,...sorted.filter(c=>c!==storageBoundary).slice(0,3)]:sorted.slice(0,4);
   const measured=sorted.find(c=>c.gpuEvidenceAvailable&&(kind!=='gpu'||c.recordedResources.gpu.memoryGB===sorted[0].recordedResources.gpu.memoryGB));if(measured&&!retained.includes(measured))retained.push(measured);
   groups.push({...prototype,candidates:retained,...(kind==='gpu'&&resource!=='gpuAlternative'&&measured?{requiredGpuModels:[...new Set(retained.filter(c=>c.gpuEvidenceAvailable&&c.recordedResources.gpu.memoryGB===retained[0].recordedResources.gpu.memoryGB).map(c=>c.recordedResources.gpu.model))]}:{}),...(!['computeCapacity','gpuAlternative'].includes(resource)?{minimumResource:retained[0].recordedResources[kind][resource]}:{}),scope:{scanned,matching,truncated:groupTruncated||scanned<matching,observedFeasible:candidates.length}});
  }
 }
 return {groups,checks,truncated:truncated||limitedGroup,coverage,scope:'Bounded catalogue research with up to THREE distinct funding categories; every offered whole composition validated. Preserved GPU means recorded chip identity and VRAM, not guaranteed identical performance/noise across brands. Complete alternatives are research leads, never automatic choices. AI must explicitly choose the complete resulting option or compare it; research never changes the final selection automatically. Not exhaustive.'};
}
module.exports={jointInvestigation,jointCoverage,finiteCoverage,resources,preserves,gpuMeasurementGain};
