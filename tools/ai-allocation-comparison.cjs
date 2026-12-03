'use strict';
const {resources,gpuMeasurementGain}=require('./ai-joint-investigation.cjs');
const {cpuModel,normalizeModel}=require('./model-identity.cjs');
function optionProfile(parts,cards){
 const map=cards instanceof Map?cards:new Map(cards.map(c=>[c.skuOver,c])),r=resources(parts,map);
 const find=cat=>map.get(parts.find(p=>map.get(p.skuOver)?.category===cat)?.skuOver);
 const board=find('Материнские платы'),cpu=find('Процессоры'),ssd=find('Твердотельные диски (SSD)'),enclosure=find('Корпуса'),psu=find('Блоки питания');
 const cooling=find('Кулеры для процессоров')||find('Системы водяного / жидкостного охлаждения (СЖО)');
 const ram=find('Оперативная память')?.specifications||{};
 const cas=require('./component-budget.cjs').timings(ram).ns?.[0];
 const latency=cas==null?'':` / ${ram.timings} (rated CAS ${Number(cas.toFixed(3))} ns)`;
 const slots=board?.specifications?.memorySlots,used=r.ram.moduleCount;
 const slotProfile=Number.isInteger(slots)&&Number.isInteger(used)?`; RAMslots=${used}/${slots} occupied, ${Math.max(0,slots-used)} free`:'';
 const b=board?.specifications||{},c=cooling?.specifications||{},e=enclosure?.specifications||{},p=psu?.specifications||{};
 const front=Array.isArray(e.frontUsbHeaders)?e.frontUsbHeaders.map(h=>`${h.kind}:${h.ports??'?'}ports`).join(','):'unknown';
 return `CPU=${cpu?.name||'unknown'} (${r.cpu.cores??'?'}c/${r.cpu.threads??'?'}t); GPU=${r.gpu.model||'unknown'} ${r.gpu.memoryGB??'?'}GB; RAM=${r.ram.capacityGB}GB/${r.ram.moduleCount} modules/${r.ram.speedMTs??'?'} MTs${latency}${slotProfile}; SSD=${r.ssd.capacityGB??'?'}GB ${ssd?.specifications?.interface||''}; board=${b.chipset??'?'}/M2:${b.m2Slots??'?'}/WiFi:${b.wifiBuiltIn??'?'}/LAN:${b.lan??'?'}; cooling=${c.type??'?'}/declaredTDP:${c.tdpW??'?'}W${c.loadTest?' / tested ~'+c.loadTest.watts+'W on '+c.loadTest.cpu+' ('+c.loadTest.method+')':''}; caseFans=${e.preinstalledFans??'unknown'}/front:${front}; PSU=${p.ratedPowerW??'?'}W/${p.efficiencyCertification??'?'}`;
}
const auxiliaryFields={
 'Твердотельные диски (SSD)':['tbw'],
 'Материнские платы':['memorySlots','maxMemoryGB','pcieX16','m2Slots','m2Interface','m2Interfaces','sataPorts','lan','wifiBuiltIn','wifi','usb4Ports','internalUsbHeaders','memoryProfiles','coolingHeaders'],
 'Кулеры для процессоров':['type','tdpW','officialCpuSupport','noiseDba','fanConnectors'],
 'Системы водяного / жидкостного охлаждения (СЖО)':['type','radiatorSizeMm','tdpW','officialCpuSupport','noiseDba','fanConnectors','pumpConnectors'],
 'Блоки питания':['ratedPowerW','efficiencyCertification','cybeneticsNoise230VDba','connector16PinCount','connector12V2x6Count','pciE8PinCount','pcieConnectors','cpuConnectors'],
 'Корпуса':['preinstalledFans','frontUsbHeaders','fanMounts','radiatorSupport','maxCpuCoolerHeightMm','maxGpuLengthMm','maxPsuLengthMm','driveBays25','driveBays35','motherboardFormFactors']
};
function allocationGroup(options,selected,cards,{ceiling=Infinity,minimumEstimate=false}={}){
 const map=new Map(cards.map(c=>[c.skuOver,c])),base=resources(selected,map);
 const byCategory=parts=>new Map(parts.map(p=>[map.get(p.skuOver)?.category,map.get(p.skuOver)]));
 const a=byCategory(selected),cpuId=c=>normalizeModel(cpuModel(c?.name||'',''));
 const budgetTarget=Number.isFinite(ceiling)&&!minimumEstimate;
 const meaning=parts=>{
  const b=byCategory(parts),r=resources(parts,map);
  return (budgetTarget&&r.gpu.model!==base.gpu.model)||cpuId(a.get('Процессоры'))!==cpuId(b.get('Процессоры'))||
   JSON.stringify(r.ram)!==JSON.stringify(base.ram)||
   JSON.stringify(a.get('Оперативная память')?.specifications?.timings)!==JSON.stringify(b.get('Оперативная память')?.specifications?.timings)||
   r.ssd.capacityGB!==base.ssd.capacityGB||a.get('Твердотельные диски (SSD)')?.specifications?.interface!==b.get('Твердотельные диски (SSD)')?.specifications?.interface||
   Object.entries(auxiliaryFields).some(([category,fields])=>fields.some(k=>{
    const x=a.get(category)?.specifications?.[k],y=b.get(category)?.specifications?.[k];
    return x!==undefined&&y!==undefined&&JSON.stringify(x)!==JSON.stringify(y);
   }));
 };
 const matches=parts=>{const r=resources(parts,map),b=byCategory(parts);
  const sameGpu=r.gpu.model===base.gpu.model&&r.gpu.memoryGB===base.gpu.memoryGB;
  const strongerGpu=budgetTarget&&r.gpu.memoryGB>=base.gpu.memoryGB&&(gpuMeasurementGain(a.get('Видеокарты'),b.get('Видеокарты'))??0)>0;
  return (sameGpu||strongerGpu)&&meaning(parts);};
 let pool=(options||[]).filter(o=>matches(o.parts));
 if(budgetTarget){
  // Price is only a sampling axis. The AI and independent auditor judge value.
  pool=pool.filter(o=>!['catalogue_joint_research','catalogue_warning_research'].includes(o.source)).filter(o=>{
   const r=resources(o.parts,map);return r.ram.capacityGB>=base.ram.capacityGB&&r.ssd.capacityGB>=base.ssd.capacityGB;
  }).sort((a,b)=>b.total-a.total);
 }
 const changedCategories=parts=>{const b=byCategory(parts);return [...new Set([...a.keys(),...b.keys()])].filter(c=>
  a.get(c)?.skuOver!==b.get(c)?.skuOver||selected.find(p=>map.get(p.skuOver)?.category===c)?.quantity!==parts.find(p=>map.get(p.skuOver)?.category===c)?.quantity);};
 const picked=[],patterns=new Set();
 if(budgetTarget){
  // Deliberately allow a smaller SSD to fund RAM/VRAM and vice versa, including
  // platform changes. These are complete feasible examples, not substitutions.
  const baseValues=[base.ram.capacityGB,base.gpu.memoryGB??0,base.ssd.capacityGB];
  const trades=(options||[]).filter(o=>o.total<=ceiling).map(o=>{const r=resources(o.parts,map);return {o,v:[r.ram.capacityGB,r.gpu.memoryGB??0,r.ssd.capacityGB]};})
   .filter(x=>x.v.every(Number.isFinite)&&x.v.some((v,i)=>v>baseValues[i]));
  const add=rows=>{const o=rows[0]?.o;if(o&&!picked.includes(o))picked.push(o);};
  // Joint memory gain is easily lost by storage-preservation filters. Keep its
  // largest-storage boundary, then cover the other capacity directions.
  add(trades.filter(x=>x.v[0]>baseValues[0]&&x.v[1]>baseValues[1]).sort((x,y)=>y.v[2]-x.v[2]||x.o.total-y.o.total));
  for(const target of [0,1,2]){
   if(picked.some(o=>{const r=resources(o.parts,map);return [r.ram.capacityGB,r.gpu.memoryGB??0,r.ssd.capacityGB][target]>baseValues[target];}))continue;
   const candidates=trades.filter(x=>x.v[target]>baseValues[target]).sort((x,y)=>y.v[target]-x.v[target]||x.o.total-y.o.total);
   add(candidates);if(picked.length===3)break;
  }
 }
 for(const o of pool){
  if(picked.length===3)break;
  const pattern=JSON.stringify(changedCategories(o.parts).sort());
  if(patterns.has(pattern)||picked.includes(o))continue;patterns.add(pattern);picked.push(o);
 }
 for(const o of pool)if(picked.length<3&&!picked.includes(o))picked.push(o);
 const candidates=picked.map(o=>({optionId:o.id,total:o.total,parts:o.parts,profile:o.profile,warnings:o.warnings,
  changedCategories:changedCategories(o.parts)}));
 return candidates.length?{kind:'allocation',category:'Whole build',candidates,...(!budgetTarget?{preserve:{gpu:base.gpu}}:{}),baselineResources:base,
  ...(budgetTarget?{budgetTarget:true,targetBudget:ceiling}:{}),
  scope:'Complete validated alternatives. Budget-target rows cover joint RAM/VRAM gains and RAM/VRAM/SSD capacity directions, allowing storage/memory/GPU/CPU/platform concessions. Capacity boundaries and price sample examples, never rank quality. Assess workload benefit, unknown actual usage and ALL losses; every included alternative needs an independent value judgement.'}:null;
}
function allocationCovered(group,decision,cards){
 if(!group)return true;
 const key=parts=>JSON.stringify(parts.map(p=>[p.skuOver,p.quantity||1]).sort(([a],[b])=>a.localeCompare(b)));
 const represented=new Set([decision.selectedParts,...decision.comparisons.filter(c=>c.validation?.ok).map(c=>c.parts)].map(key));
 return group.candidates.every(c=>represented.has(key(c.parts)));
}

// Arithmetic screen over already validated complete options. It does not infer
// performance, exclude choices or choose parts. Include resource and price
// boundaries so a cheaper 64GB alternative is visible before the first audit.
function priceResourceComparisons(options,cards,{selectedParts=null,ceiling=Infinity,budgetTarget=true}={}){
 const map=new Map(cards.map(c=>[c.skuOver,c]));
 const categoryParts=parts=>new Map(parts.map(p=>[map.get(p.skuOver)?.category,p]));
 const rows=(options||[]).filter(o=>Number.isFinite(o.total)&&Array.isArray(o.parts)&&o.parts.every(p=>map.has(p.skuOver))).map(o=>({o,r:resources(o.parts,map),p:categoryParts(o.parts)}));
 const sameGpu=(a,b)=>{
  const x=a.p.get('Видеокарты'),y=b.p.get('Видеокарты');
  if(!x||!y)return !x&&!y&&a.p.get('Процессоры')?.skuOver===b.p.get('Процессоры')?.skuOver;
  return x.skuOver===y.skuOver||Boolean(a.r.gpu.model&&a.r.gpu.model===b.r.gpu.model&&
   Number.isFinite(a.r.gpu.memoryGB)&&Number.isFinite(b.r.gpu.memoryGB)&&b.r.gpu.memoryGB>=a.r.gpu.memoryGB);
 };
 const preserved=(a,b)=>a.o.id!==b.o.id&&sameGpu(a,b)&&
  Number.isFinite(a.r.ram.capacityGB)&&Number.isFinite(b.r.ram.capacityGB)&&b.r.ram.capacityGB>=a.r.ram.capacityGB&&
  Number.isFinite(a.r.ssd.capacityGB)&&Number.isFinite(b.r.ssd.capacityGB)&&b.r.ssd.capacityGB>=a.r.ssd.capacityGB;
 const comparable=(a,b)=>preserved(a,b)&&a.p.get('Процессоры')?.skuOver&&a.p.get('Процессоры').skuOver===b.p.get('Процессоры')?.skuOver;
 const cpuGain=(a,b)=>preserved(a,b)&&['cores','threads'].every(k=>Number.isFinite(a.r.cpu[k])&&Number.isFinite(b.r.cpu[k])&&b.r.cpu[k]>=a.r.cpu[k])&&
  ['cores','threads'].some(k=>b.r.cpu[k]>a.r.cpu[k]);
 const key=parts=>JSON.stringify(parts.map(p=>[p.skuOver,p.quantity||1]).sort(([a],[b])=>a.localeCompare(b)));
 const subject=selectedParts?key(selectedParts):null,output=[];
 for(const a of rows.filter(r=>!subject||key(r.o.parts)===subject)){
  const candidates=rows.filter(b=>comparable(a,b)&&b.o.total<a.o.total);
  const price=[...candidates].sort((a,b)=>a.o.total-b.o.total)[0];
  const capacity=[...candidates].sort((a,b)=>b.r.ram.capacityGB-a.r.ram.capacityGB||b.r.ssd.capacityGB-a.r.ssd.capacityGB||a.o.total-b.o.total)[0];
  const upgrade=budgetTarget&&rows.filter(b=>comparable(a,b)&&b.o.total>a.o.total&&b.o.total<=ceiling&&
   (b.r.ram.capacityGB>a.r.ram.capacityGB||b.r.ssd.capacityGB>a.r.ssd.capacityGB||b.r.gpu.memoryGB>a.r.gpu.memoryGB)).sort((a,b)=>b.o.total-a.o.total)[0];
  const cpuUpgrade=budgetTarget&&rows.filter(b=>cpuGain(a,b)&&b.o.total>a.o.total&&b.o.total<=ceiling).sort((a,b)=>b.o.total-a.o.total)[0];
  for(const b of new Set([price,capacity,upgrade,cpuUpgrade].filter(Boolean))){
   const changed=[...new Set([...a.p.keys(),...b.p.keys()])].filter(cat=>
    a.p.get(cat)?.skuOver!==b.p.get(cat)?.skuOver||(a.p.get(cat)?.quantity||1)!==(b.p.get(cat)?.quantity||1));
   output.push([a.o.id,b.o.id,Math.max(0,a.o.total-b.o.total),a.r.ram.capacityGB,b.r.ram.capacityGB,a.r.ssd.capacityGB,b.r.ssd.capacityGB,
    a.r.ram.moduleCount??null,b.r.ram.moduleCount??null,changed,Math.max(0,b.o.total-a.o.total),b.o.total<a.o.total?'cheaper_preserving_capacities':cpuGain(a,b)?'cpu_resources_within_budget':'capacity_gain_within_budget',
    a.r.gpu.memoryGB??null,b.r.gpu.memoryGB??null,a.p.get('Процессоры')?.skuOver,b.p.get('Процессоры')?.skuOver,
    a.r.cpu.cores??null,b.r.cpu.cores??null,a.r.cpu.threads??null,b.r.cpu.threads??null]);
  }
 }
 return {columns:['optionId','alternativeId','savingKzt','ramGB','alternativeRamGB','ssdGB','alternativeSsdGB','ramModules','alternativeRamModules','changedCategories','extraCostKzt','relation','gpuVramGB','alternativeGpuVramGB','cpuSku','alternativeCpuSku','cpuCores','alternativeCpuCores','cpuThreads','alternativeCpuThreads'],rows:output,
  basis:subject?'current_final_choice':'all_options_before_first_choice',
  scope:'Validated whole builds preserving GPU SKU or recorded chip and VRAM/RAM/SSD capacities. Cheaper and capacity rows retain exact CPU. A separate affordable CPU-resource row increases recorded cores/threads without reducing either; requires a discrete GPU to avoid claiming unchanged integrated graphics. Up to two cheaper boundaries, one capacity gain and one CPU-resource change per subject. Counts are investigation leads, NOT performance rankings. After selection, only current-choice rows. Assess all changed parts, timings/profiles, interfaces and warnings. No automatic choice or performance claim.'};
}

module.exports={optionProfile,allocationGroup,allocationCovered,priceResourceComparisons};
