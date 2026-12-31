'use strict';

const {transferPriority}=require('./organization-logistics.cjs');
const {CATEGORY_FACT,buildPc}=require('./pc-builder.cjs');
const {createExactBuildValidator}=require('./exact-build-validator.cjs');
const {buildAdvantages}=require('./build-advantages.cjs');
const {buildGameBenchmark,cpuEvidence,cpuUpgradeEvidence,cpuUtilityFromEvidence,gpuEvidence,gpuRankingValue}=require('./performance-evidence.cjs');
const {analyzeGames}=require('./game-context.cjs');
const {timings}=require('./component-budget.cjs');
const {offerForQuantity,urgencyDetails}=require('./urgent-build.cjs');
const {caseAppearance}=require('./case-quote-options.cjs');
const {cpuModel,normalizeModel}=require('./model-identity.cjs');
const {ssdCapacityFloor}=require('./storage-power-quality.cjs');

const cpu='Процессоры',gpu='Видеокарты',ram='Оперативная память',ssd='Твердотельные диски (SSD)';
const coreCategories=[cpu,gpu,ram,ssd];
const chassis=new Set(['Корпуса','Охлаждение для корпусов ПК']);
const spec=row=>row?.component?.facts?.[CATEGORY_FACT[row.category]]?.value||{};
const composition=parts=>JSON.stringify(parts.map(({skuOver,quantity})=>[skuOver,quantity]).sort());
const number=n=>n.toLocaleString('ru-RU');
const storage=n=>n%1000===0?`${number(n/1000)} ТБ`:`${number(n)} ГБ`;

function partDescription(category,parts,index){
  const count=field=>parts.reduce((sum,p)=>sum+(field(spec(index.get(p.skuOver)))||0)*p.quantity,0);
  const totalRam=category===ram?count(s=>s.capacityGB):0;
  const totalSsd=category===ssd?count(s=>ssdCapacityFloor(s.capacityGB)):0;
  if(category===ram&&totalRam){
    const {memoryType,speedMTs}=spec(index.get(parts[0].skuOver));
    const publicLabel=[memoryType,speedMTs&&`${number(speedMTs)} МТ/с`].filter(Boolean).join(' ');
    return {capacity:totalRam,label:[`${number(totalRam)} ГБ`,publicLabel].filter(Boolean).join(' '),publicLabel};
  }
  if(category===ssd&&totalSsd){
    const interfaces=[...new Set(parts.map(p=>spec(index.get(p.skuOver)).interface||'').map(value=>
      /nvme|pci.?e/i.test(value)?'NVMe':/sata/i.test(value)?'SATA':''))].sort().filter(Boolean);
    const publicLabel=[interfaces.join(' + '),parts.reduce((sum,p)=>sum+p.quantity,0)>1?'на двух SSD':''].filter(Boolean).join(' ');
    return {capacity:totalSsd,label:[storage(totalSsd),publicLabel].filter(Boolean).join(' '),publicLabel};
  }
  if(category===gpu&&parts.length){
    const {gpu:model,memoryGB}=spec(index.get(parts[0].skuOver));
    const publicLabel=model||parts[0].name;
    return {capacity:memoryGB,label:publicLabel+(memoryGB?` · ${number(memoryGB)} ГБ`:''),publicLabel};
  }
  const label=parts.map(p=>p.name+(p.quantity>1?` × ${p.quantity}`:'')).join(', ')||'нет';
  if(category===cpu&&parts.length){
    const row=index.get(parts[0].skuOver);
    const model=cpuModel(row?.component?.officialModel||label,row?.product?.manufacturer)||label;
    return {label:model,key:normalizeModel(model)};
  }
  return {label};
}

function describe(parts,index){
  const byCategory=new Map();
  for(const part of parts){
    if(chassis.has(part.category))continue;
    const group=byCategory.get(part.category)||[];
    group.push(part);
    byCategory.set(part.category,group);
  }
  return new Map([...byCategory].map(([category,group])=>[category,partDescription(category,group,index)]));
}

const labels={[cpu]:'Процессор',[gpu]:'Видеокарта',[ram]:'ОЗУ',[ssd]:'SSD','Материнские платы':'Материнская плата',
  'Блоки питания':'Блок питания','Кулеры для процессоров':'Кулер процессора',
  'Системы водяного / жидкостного охлаждения (СЖО)':'Жидкостное охлаждение','Жесткие диски 3.5" (для ПК)':'Жёсткий диск'};

function compare(base,main,option,index){
  const next=describe(option.parts,index);
  const uniqueCategories=new Set([...coreCategories,...base.keys(),...next.keys()]);
  const changes=[];
  for(const category of uniqueCategories){
    const a=base.get(category)||{label:'нет'},b=next.get(category)||{label:'нет'};
    if((a.key||a.label)===(b.key||b.label))continue;
    changes.push({category,a,b,core:coreCategories.includes(category)});
  }
  if(!changes.length)return null;
  const core=changes.filter(change=>change.core);
  const saving=main.total-option.total;
  if(!core.length&&saving<=0)return null;
  const gain=core.find(({a,b})=>Number.isFinite(a.capacity)&&b.capacity>a.capacity);
  const fewerResources=core.some(({a,b})=>Number.isFinite(b.capacity)&&b.capacity<a.capacity);
  if(saving<=0&&!gain&&fewerResources&&core.every(({category})=>category===ram||category===ssd))return null;
  const focus=gain?.category||(saving>0?'price':core[0].category);
  const priority=gain?0:saving>0?1:2;
  const disclosed=core.length?core:changes.slice(0,3);
  const tradeoff=disclosed.flatMap(({category,a,b})=>{
    const before=a.publicLabel??a.label,after=b.publicLabel??b.label;
    return before&&after&&before!==after?[`${labels[category]||category} — ${after} вместо ${before}.`]:[];
  }).join(' ');
  const signature=JSON.stringify(core.map(({category,b})=>[category,b.key||b.label]));
  return {option,focus,priority,saving,tradeoff,processorChanged:core.some(change=>change.category===cpu),signature:core.length?signature:composition(option.parts.filter(p=>!chassis.has(p.category)))};
}

function benchmarkDifference(base,other,component){
  if(!base?.url||base.url!==other?.url||base.metric!==other.metric||
    !(base.referenceFps>0)||!(other.referenceFps>0))return null;
  const percent=Math.round(100*(other.referenceFps/base.referenceFps-1));
  if(!percent)return null;
  const format=value=>value.toLocaleString('ru-RU',{maximumFractionDigits:1});
  const resolution=/^(720p|1080p|1440p|4K)\b/u.exec(base.metric)?.[0];
  return `В тестах ${base.source}${resolution?' ('+resolution+')':''} результат ${component} — ${format(other.referenceFps)} FPS против ${format(base.referenceFps)} FPS у основной сборки.`;
}
function changedRows(main,parts,index,category){
  const before=main.parts.find(part=>part.category===category);
  const after=parts.find(part=>part.category===category);
  return before?.skuOver!==after?.skuOver?[index.get(before?.skuOver),index.get(after?.skuOver)]:[];
}

function verifiedGamingDetails(main,parts,index,request){
  if(!require('./requirement-profile.cjs').resolveRequirements(request).gaming)return [];
  const [previousCpu,nextCpu]=changedRows(main,parts,index,cpu).map(row=>cpuEvidence(row?.product,spec(row),row?.component?.officialModel));
  const [previousGpu,nextGpu]=changedRows(main,parts,index,gpu).map(row=>gpuEvidence(spec(row),request.tasks,request.partPreferences?.gamingResolution));
  return [benchmarkDifference(previousCpu,nextCpu,'процессора'),benchmarkDifference(previousGpu,nextGpu,'видеокарты')].filter(Boolean);
}

function verifiedOptionDetails(main,parts,index,request){
  const [previousMemory,nextMemory]=changedRows(main,parts,index,ram).map(row=>timings(spec(row)).ns?.[0]);
  const details=[];
  if(previousMemory&&nextMemory&&Math.round(previousMemory*100)!==Math.round(nextMemory*100)){
    const format=ns=>ns.toLocaleString('ru-RU',{maximumFractionDigits:2});
    details.push(`Расчётная задержка CAS у этого варианта — ${format(nextMemory)} нс против ${format(previousMemory)} нс у основной сборки.`);
  }
  return [...details,...verifiedGamingDetails(main,parts,index,request)];
}

function* singlePartOptions(main,rows,index,budget){
  for(const category of coreCategories){
    const current=main.parts.filter(p=>p.category===category);
    if(current.length!==1)continue;
    const [part]=current;
    const fixed=main.parts.filter(p=>p!==part);
    const cap=budget-main.total+part.price;
    const previous=spec(index.get(part.skuOver));
    const pool=rows.filter(row=>row.category===category&&row.offer.price<=cap&&row.offer.quantity>0&&
      (category!==cpu||spec(row).socket===previous.socket)&&
      (category!==ram||spec(row).memoryType===previous.memoryType));
    // Include both inexpensive and quickly available stock in the bounded scan.
    const byPrice=pool.slice().sort((a,b)=>a.offer.price-b.offer.price);
    const byDate=pool.slice().sort((a,b)=>a.offer.days-b.offer.days||a.offer.price-b.offer.price);
    const byCapacity=pool.slice().sort((a,b)=>(spec(b).capacityGB||spec(b).memoryGB||0)-(spec(a).capacityGB||spec(a).memoryGB||0)||a.offer.price-b.offer.price);
    for(const row of new Set([...byPrice.slice(0,12),...byDate.slice(0,8),...byCapacity.slice(0,8)])){
      for(const quantity of category===ram||category===ssd?[1,2]:[1]){
        if(quantity>row.offer.quantity||quantity*row.offer.price>cap)continue;
        yield [...fixed,{skuOver:row.skuOver,quantity}];
      }
    }
  }
}

function* officeProcessorOptions(main,rows,index,budget,request,localData,branch,signal){
  const original=index.get(main.parts.find(part=>part.category===cpu)?.skuOver);
  if(!original||request.partPreferences?.skus?.[cpu])return;
  const model=row=>normalizeModel(cpuModel(row.component?.officialModel||row.product.name,row.product.manufacturer)||
    row.component?.officialModel||row.product.name);
  const visited=new Set([model(original)]);
  const candidates=rows.filter(row=>row.category===cpu&&row.offer.price<budget&&
    (request.cpu==='На усмотрение специалиста'||row.product.manufacturer===request.cpu)&&
    (spec(original).integratedGraphics!==true||spec(row).integratedGraphics===true))
    .sort((a,b)=>Math.abs(a.offer.price-original.offer.price)-Math.abs(b.offer.price-original.offer.price)||
      a.offer.days-b.offer.days);
  for(const row of candidates){
    signal?.throwIfAborted();
    const name=model(row);
    if(visited.has(name))continue;
    visited.add(name);
    const result=buildPc({...request,budget,localData,pickupBranch:branch.code,minimizeOfficeCaseCost:true,
      partPreferences:{...request.partPreferences,skus:{...request.partPreferences?.skus,[cpu]:row.skuOver}}});
    if(result.ok&&!result.build.overBudget)yield result.build.parts;
    if(visited.size>=5)break;
  }
}

const psu='Блоки питания';
const {minimumGpuGain,components,keepsResources,desiredGpu,gpuBrand,balance,usefulAlternative}=require('./assembly-balance.cjs');

// Revalidate a whole platform, including the offer for the actual quantity.
function gamingMemory(option,{rows,index,request,budget,verify,signal},target=0){
  const prefs=request.partPreferences;
  if(prefs?.memoryLayout||prefs?.skus?.[ram]||prefs?.minimumCost)return option;
  const part=option.parts.find(p=>p.category===ram);
  if(!part)return option;
  const old=spec(index.get(part.skuOver));
  const size=old.capacityGB*part.quantity,modules=old.moduleCount*part.quantity;
  const speed=old.memoryType==='DDR4'?3200:old.memoryType==='DDR5'?5200:0;
  if(!speed||!size||!modules||size>=target&&modules>=2&&old.speedMTs>=speed)return option;
  const choices=[];
  for(const row of rows){
    if(row.category!==ram)continue;
    const s=spec(row);
    if(s.memoryType!==old.memoryType||s.speedMTs==null||s.speedMTs<(old.speedMTs||0))continue;
    for(const quantity of [1,2]){
      const count=s.moduleCount*quantity,capacity=s.capacityGB*quantity;
      if(capacity<Math.max(size,target)||capacity>Math.max(size,32)||count>2||count<Math.min(2,modules))continue;
      if(row.skuOver===part.skuOver&&quantity===part.quantity||count===modules&&capacity===size&&s.speedMTs<speed)continue;
      if(count===1&&(capacity!==size||s.speedMTs<speed))continue;
      const offer=offerForQuantity(row,quantity);
      if(!offer||offer.price*quantity+option.total-part.price>budget)continue;
      choices.push({skuOver:row.skuOver,quantity,count,price:offer.price*quantity,rated:Math.min(speed,s.speedMTs)});
    }
  }
  choices.sort((a,b)=>b.count-a.count||b.rated-a.rated||a.price-b.price);
  for(const {skuOver,quantity} of choices){
    signal?.throwIfAborted();
    const check=verify(option.parts.map(p=>p===part?{skuOver,quantity}:{skuOver:p.skuOver,quantity:p.quantity}));
    if(check.ok&&check.total<=budget&&check.schedule.readyDate<=option.schedule.readyDate&&
       check.warnings.every(w=>option.warnings.includes(w)))return check;
  }
  return option;
}

// Compare complete systems within the same delivery tier, not loose parts.
function gamingShortlist(options,{rows,request,budget,verify,signal,includeChoices=false}){
  const index=new Map(rows.map(row=>[row.skuOver,row]));
  const seen=new Set(),ranked=[];
  for(const raw of options){
    const option=gamingMemory(raw,{rows,index,request,budget,verify,signal});
    const part=category=>option.parts.find(p=>p.category===category);
    const info=category=>spec(index.get(part(category)?.skuOver));
    const card=info(gpu),memory=info(ram),processor=info(cpu);
    const modules=memory.moduleCount*part(ram)?.quantity,capacity=memory.capacityGB*part(ram)?.quantity;
    const key=JSON.stringify([part(cpu)?.skuOver,card.gpu||part(gpu)?.skuOver,card.memoryGB,capacity,modules,memory.speedMTs,
      option.parts.filter(p=>p.category===ssd).map(p=>[p.skuOver,p.quantity])]);
    if(seen.has(key))continue;
    seen.add(key);
    const rating=gpuRankingValue(gpuEvidence(card,request.tasks,request.partPreferences?.gamingResolution));
    const proc=index.get(part(cpu)?.skuOver);
    const disk=option.parts.filter(p=>p.category===ssd).reduce((n,p)=>n+(spec(index.get(p.skuOver)).capacityGB||0)*p.quantity,0);
    ranked.push({option,capacity,paired:modules>=2,rating,cores:processor.cores,card,proc,disk});
  }
  // A verified preview with a faster GPU can still have the cheapest paired
  // memory for that platform. Keep RAM, stock and date in the comparison.
  // Memory normalization can turn different candidates into the same CPU,
  // graphics and memory configuration. Price extra storage as an upgrade.
  const diskTarget=require('./requirement-profile.cjs').resolveRequirements(request).targetSsdGB;
  const flexible=require('./urgent-build.cjs').canWaitForFit(request);
  const {desiredGpu,gpuBrand}=require('./assembly-balance.cjs'),brand=desiredGpu(request);
  ranked.sort((a,b)=>(flexible?0:a.option.schedule.readyDate.localeCompare(b.option.schedule.readyDate))||
    (brand?Number(gpuBrand(b.card.gpu)===brand)-Number(gpuBrand(a.card.gpu)===brand):0)||
    Number(b.cores>=6)-Number(a.cores>=6)||Number(b.paired)-Number(a.paired)||
    (a.rating&&b.rating?b.rating-a.rating:0)||
    (a.proc===b.proc&&a.capacity===b.capacity&&a.card.gpu===b.card.gpu&&a.disk>=diskTarget&&b.disk>=diskTarget&&
      a.disk!==b.disk?a.option.total-b.option.total:0));
  if(!ranked.length)return [];
  const [base,...others]=ranked;
  if(!(request.variantCount>1))return [base.option];
  // Keep other viable allocations available to the model, without reintroducing
  // slow single-module configurations or a later primary through a seed.
  const pool=(...lead)=>{
    if(!includeChoices)return lead;
    const keys=new Set(lead.map(o=>composition(o.parts)));
    for(const o of ranked){
      if(lead.length>=5)break;
      if(!flexible&&o.option.schedule.readyDate>base.option.schedule.readyDate||
         base.cores>=6&&o.cores<6||!preservesGamingMemory(base.option,o.option,index))continue;
      if(o.rating&&base.rating&&o.rating<base.rating&&o.option.total>=base.option.total)continue;
      const signature=composition(o.option.parts);
      if(!keys.has(signature)){keys.add(signature);lead.push(o.option);}
    }
    return lead;
  };
  // If the strongest seed is already at the top of its platform, retain
  // a better-value same-day quote alongside it. Vary only the CPU, using
  // the same benchmarks and upgrade threshold as the performance offer.
  const prefs=request.partPreferences;
  if(base.proc&&base.cores>=6&&!prefs?.skus?.[cpu]&&!prefs?.minimumCost){
    const evidence=r=>cpuEvidence(r.product,spec(r),r.component?.officialModel);
    const measured=evidence(base.proc);
    const canImprove=measured&&rows.some(row=>row.category===cpu&&spec(row).socket===spec(base.proc).socket&&
      row.offer.price-base.proc.offer.price+base.option.total<=budget&&
      cpuUpgradeEvidence({gaming:measured},{gaming:evidence(row)},{gaming:true})?.gain>=0.15);
    const alternatives=measured&&!canImprove?rows.filter(row=>row.category===cpu&&row.offer.price<base.proc.offer.price&&
      row.offer.quantity>0&&spec(row).socket===spec(base.proc).socket&&spec(row).cores===base.cores&&
      spec(row).threads===spec(base.proc).threads&&row.product.manufacturer===base.proc.product.manufacturer)
      .map(row=>({row,gain:cpuUpgradeEvidence({gaming:evidence(row)},{gaming:measured},{gaming:true})?.gain}))
      .filter(c=>c.gain>=0.15&&c.gain<=0.25).sort((a,b)=>a.gain-b.gain||a.row.offer.price-b.row.offer.price):[];
    for(const {row} of alternatives.slice(0,3)){
      signal?.throwIfAborted();
      const lower=verify(base.option.parts.map(p=>({skuOver:p.category===cpu?row.skuOver:p.skuOver,quantity:p.quantity})));
      if(lower.ok&&lower.total<base.option.total&&lower.schedule.readyDate<=base.option.schedule.readyDate&&
         !lower.warnings.length)return pool(lower,base.option);
    }
  }
  const compatible=others.filter(o=>preservesGamingMemory(base.option,o.option,index)&&
    (o.card.memoryGB||0)>=(base.card.memoryGB||0)&&o.cores>=base.cores&&
    (o.rating&&base.rating?o.rating>=base.rating:o.card.gpu===base.card.gpu));
  const extra=compatible.find(o=>o.capacity>base.capacity||o.card.memoryGB>base.card.memoryGB);
  if(extra)return pool(base.option,extra.option);
  if(base.capacity>=16&&base.capacity<32){
    const more=gamingMemory(base.option,{rows,index,request,budget,verify,signal},32);
    if(more!==base.option)return pool(base.option,more);
  }
  return pool(base.option);
}

// Keep the rest of the validated offer intact. Rank by comparable measurements,
// including relative charts which have no absolute reference FPS.
function balancedProcessor(primary,donor,{data,branch,organizationId,request,signal}){
  if(!branch||request.partPreferences?.skus?.[cpu]||primary.overBudget)return null;
  const rows=data.getBuildCandidates(primary.city,branch.code);
  const index=new Map(rows.map(row=>[row.skuOver,row]));
  const part=donor.parts.find(p=>p.category===cpu),original=index.get(part?.skuOver);
  if(!original)return null;
  const base=spec(original),gaming=require('./requirement-profile.cjs').resolveRequirements(request).gaming;
  const evidence=r=>({model:r.component?.officialModel||r.product.name,
    gaming:cpuEvidence(r.product,spec(r),r.component?.officialModel)});
  const before=evidence(original),budget=Math.min(request.budget,request.partPreferences?.maxTotal??Infinity);
  const choices=rows.filter(r=>r.category===cpu&&r.offer.quantity>0&&r.skuOver!==part.skuOver&&
    spec(r).socket===base.socket&&spec(r).cores>=base.cores&&spec(r).threads>=base.threads&&
    donor.total-part.price+r.offer.price<=budget&&
    (!['AMD','Intel'].includes(request.cpu)||r.product.manufacturer===request.cpu))
    .map(row=>({row,gain:cpuUpgradeEvidence(before,evidence(row),{gaming})?.gain}))
    .filter(o=>o.gain>=0.15)
    .sort((a,b)=>b.gain-a.gain||a.row.offer.price-b.row.offer.price||a.row.offer.days-b.row.offer.days);
  const verify=buildVerifier({organizationId,city:primary.city,request,localData:data});
  for(const {row} of choices){
    signal?.throwIfAborted();
    const option=verify(branch.code,donor.parts.map(p=>({skuOver:p.category===cpu?row.skuOver:p.skuOver,quantity:p.quantity})));
    if(!option.ok||option.total>budget||option.total<=primary.total||option.schedule.readyDate>donor.readyDate||
       !option.warnings.every(w=>(donor.warnings||[]).includes(w)))continue;
    const swap=[cpu,gpu].flatMap(category=>{
      const old=primary.parts.find(p=>p.category===category),next=option.parts.find(p=>p.category===category);
      return old&&next&&old.skuOver!==next.skuOver?[next.name+' вместо '+old.name+'.']:[];
    });
    return {...catalogOffer(primary,{data,branch,request,option,rows,index,verify,budget,tradeoff:swap.join(' ')}),offerRole:'performance'};
  }
  return null;
}

function strongerGamingBuild(primary,context){
  // No customer ceiling: keep the minimum first, offer only a nearby step up.
  if(context.request.partPreferences?.minimumCost){
    const budget=Math.min(context.request.budget,Math.floor(primary.total*1.30));
    const request={...context.request,budget};
    const scoped={...context,request};
    const graphics=strongerGraphicsBuild(primary,scoped);
    const upgrade=balancedProcessor(primary,graphics||primary,scoped)||graphics;
    if(!upgrade||upgrade.total<=primary.total||upgrade.total>budget)return null;
    return {...upgrade,budget:upgrade.total,effectiveBudget:upgrade.total};
  }
  const graphics=strongerGraphicsBuild(primary,context);
  const cs2=analyzeGames(context.request.tasks).singleTitle==='Counter-Strike 2';
  return strongerProcessorBuild(primary,graphics,context,cs2)||graphics;
}

function preservesGamingMemory(primary,option,index){
  const memory=build=>{
    const p=build.parts.find(part=>part.category===ram);
    const s=spec(index.get(p?.skuOver));
    return {modules:s.moduleCount*p?.quantity,size:s.capacityGB*p?.quantity,speed:s.speedMTs||0,type:s.memoryType};
  };
  const a=memory(primary),b=memory(option);
  return b.size>=a.size&&b.modules>=Math.min(a.modules,2)&&(a.type!==b.type||b.speed>=a.speed);
}

function strongerProcessorBuild(primary,graphics,{data,branch,organizationId,request,signal,seedProbe},cs2){
  const pinned=request.partPreferences?.skus;
  if(!branch||!require('./requirement-profile.cjs').resolveRequirements(request).gaming||primary.overBudget||pinned?.[cpu])return null;
  const budget=Math.min(request.budget,request.partPreferences?.maxTotal??Infinity);
  const rows=data.getBuildCandidates(primary.city,branch.code);
  const index=new Map(rows.map(row=>[row.skuOver,row]));
  const original=index.get(primary.parts.find(part=>part.category===cpu)?.skuOver);
  const originalGpu=primary.parts.find(part=>part.category===gpu);
  if(!original||!originalGpu)return null;
  const base=spec(original);
  const evidence=row=>cpuEvidence(row.product,spec(row),row.component?.officialModel);
  const baseline=evidence(original);
  const candidates=rows.filter(row=>row.category===cpu&&row.skuOver!==original.skuOver&&row.offer.quantity>0&&
      row.offer.price+originalGpu.price<budget&&
      (!['AMD','Intel'].includes(request.cpu)||row.product.manufacturer===request.cpu))
    .flatMap(row=>{
      const next=spec(row), measured=evidence(row);
      if(!measured||next.cores<base.cores||next.threads<base.threads)return [];
      const upgrade=cpuUpgradeEvidence({gaming:baseline},{gaming:measured},{gaming:true});
      // X3D is a hardware criterion for a CS2 candidate when the CPUs have no
      // comparable test. It does not establish an FPS gain across test systems.
      const comparable=baseline?.url===measured.url&&baseline?.metric===measured.metric&&
        baseline.referenceFps>0&&measured.referenceFps>0;
      const cacheUpgrade=!comparable&&/X3D$/i.test(measured.model)&&!/X3D$/i.test(baseline?.model||original.product.name)&&
        (next.totalCacheMB>base.totalCacheMB||next.socket==='AM5'&&base.socket==='AM4');
      if(!(upgrade?.gain>=0.15)&&!cacheUpgrade)return [];
      return [{row,measured}];
    })
    .sort((a,b)=>(cpuUtilityFromEvidence(b.measured)??0)-(cpuUtilityFromEvidence(a.measured)??0)||
      a.row.offer.days-b.row.offer.days||a.row.offer.price-b.row.offer.price);
  const {deliveryPriority,...unrestricted}=request;
  const verify=buildVerifier({organizationId,city:primary.city,request:unrestricted,localData:data});
  const baseParts=describe(primary.parts,index);
  const minimumSsdGB=baseParts.get(ssd)?.capacity||0;
  const preferences={...unrestricted.partPreferences,
    minMemoryGB:Math.max(unrestricted.partPreferences?.minMemoryGB||0,baseParts.get(ram)?.capacity||0)};
  if(minimumSsdGB&&!preferences.ssdCapacityGB&&primary.parts.filter(part=>part.category===ssd).length===1)
    preferences.ssdCapacityGB=minimumSsdGB;
  const fasterGpu=index.get(graphics?.parts.find(part=>part.category===gpu)?.skuOver);
  const fastSpec=spec(fasterGpu);
  const budgetGpu=fasterGpu&&!pinned?.[gpu]?rows.filter(row=>row.category===gpu&&row.offer.quantity>0&&
    normalizeModel(spec(row).gpu)===normalizeModel(fastSpec.gpu)&&spec(row).memoryGB===fastSpec.memoryGB)
    .sort((a,b)=>a.offer.price-b.offer.price||a.offer.days-b.offer.days)[0]:null;
  const gpuChoices=[...new Set([budgetGpu?.skuOver,fasterGpu?.skuOver,
    ...(!fasterGpu||cs2?[originalGpu.skuOver]:[])].filter(Boolean))];
  const uniqueModels=new Set();
  const fasterModels=candidates.filter(({measured})=>{
    if(uniqueModels.has(measured.model))return false;
    uniqueModels.add(measured.model);
    return true;
  });
  const affordable=fasterModels.slice().sort((a,b)=>a.row.offer.price-b.row.offer.price||a.row.offer.days-b.row.offer.days);
  // Probe strong CPUs and a more affordable measured upgrade before giving up
  // on the CPU once the graphics card is fixed.
  const fastest=fasterModels.slice(0,2), leastExpensive=affordable.slice(0,2);
  const shortlist=[...new Set(cs2?[...fastest,...leastExpensive]:[...leastExpensive,...fastest])];
  for(const {row} of shortlist){
    for(const gpuSku of gpuChoices){
      signal?.throwIfAborted();
      if(row.offer.price+index.get(gpuSku).offer.price>=budget)continue;
      // Try the validated platform first. A least-cost rebuild can otherwise
      // drop a matched pair of modules or replace the customer's enclosure.
      const donor=graphics&&gpuSku===fasterGpu?.skuOver?graphics:primary;
      const valid=o=>o.ok&&o.total<=budget&&o.warnings.every(w=>(primary.warnings||[]).includes(w));
      let option=verify(branch.code,donor.parts.map(p=>({quantity:p.quantity,
        skuOver:p.category===cpu?row.skuOver:p.category===gpu?gpuSku:p.skuOver})));
      if(!valid(option)){
        if(seedProbe?.expired())continue;
        const result=buildPc({...unrestricted,city:primary.city,budget,localData:data,pickupBranch:branch.code,signal,seedProbe,
          partPreferences:{...preferences,minimumCost:true,skus:{...pinned,[cpu]:row.skuOver,[gpu]:gpuSku}}});
        if(!result.ok||result.build.overBudget)continue;
        option=verify(branch.code,result.build.parts);
        if(!valid(option))continue;
      }
      option=gamingMemory(option,{rows,index,request,budget,verify:parts=>verify(branch.code,parts),signal});
      if(!preservesGamingMemory(primary,option,index))continue;
      const next=describe(option.parts,index);
      if((next.get(ssd)?.capacity||0)<minimumSsdGB)continue;
      const cpuText=(cs2?'Для CS2 сравнили платформы: ':'Процессор — ')+next.get(cpu).label+' вместо '+baseParts.get(cpu).label+'.';
      const gpuText=gpuSku===originalGpu.skuOver?'Видеокарта осталась прежней.':
        'Видеокарта — '+next.get(gpu).publicLabel+' вместо '+baseParts.get(gpu).publicLabel+'.';
      const tradeoff=[cpuText,gpuText,cs2?'FPS этой конфигурации в CS2 не измерялся.':'FPS этой конфигурации в выбранных играх не измерялся.'].join(' ');
      return {...catalogOffer({...primary,deliveryPriority:undefined},{data,branch,request:unrestricted,
        option,rows,index,verify,budget,tradeoff}),offerRole:'performance'};
    }
  }
  return null;
}

function strongerGraphicsBuild(primary,{data,branch,organizationId,request,signal,seedProbe,candidates=[]}){
  const profile=require('./requirement-profile.cjs').resolveRequirements(request);
  if(!branch||!profile.gaming||primary.overBudget||request.partPreferences?.skus?.[gpu])return null;
  const budget=Math.min(request.budget,request.partPreferences?.maxTotal??Infinity);
  const currentGpu=primary.parts.find(part=>part.category===gpu);
  const currentPsu=primary.parts.find(part=>part.category===psu);
  if(!currentGpu||!currentPsu)return null;
  const {deliveryPriority,...unrestricted}=request;
  const rows=data.getBuildCandidates(primary.city,branch.code);
  const index=new Map(rows.map(row=>[row.skuOver,row]));
  const evidence=row=>gpuEvidence(spec(row),request.tasks,request.partPreferences?.gamingResolution);
  const baseline=evidence(index.get(currentGpu.skuOver));
  const score=gpuRankingValue(baseline);
  if(!(score>0))return null;
  const resolution=baseline.metric.split(' ')[0];
  const fixed=primary.parts.filter(part=>part!==currentGpu&&part!==currentPsu);
  const remaining=budget-primary.total+currentGpu.price+currentPsu.price;
  const baseDays=Math.max(0,...fixed.map(part=>part.transferBusinessDays));
  const supplies=rows.filter(row=>row.category===psu&&row.offer.quantity>0&&row.offer.price<remaining);
  const brand=desiredGpu(request);
  const graphics=rows.filter(row=>row.category===gpu&&row.offer.quantity>0&&row.offer.price<budget)
    .filter(row=>!brand||gpuBrand(spec(row).gpu)===brand)
    .map(row=>({row,measurement:evidence(row)}))
    .filter(({row,measurement})=>measurement?.metric.startsWith(resolution+' ')&&
      spec(row).memoryGB>=profile.resourceTargets.vramGB&&
      require('./graphics-workload.cjs').evidence(row,request)?.adequate!==false&&
      gpuRankingValue(measurement)>=score*(1+minimumGpuGain))
    .sort((a,b)=>gpuRankingValue(b.measurement)-gpuRankingValue(a.measurement)||
      a.row.offer.days-b.row.offer.days||a.row.offer.price-b.row.offer.price);
  if(!graphics.length)return null;

  const verify=buildVerifier({organizationId,city:primary.city,request:unrestricted,localData:data});
  const originalParts=fixed.map(({skuOver,quantity})=>({skuOver,quantity}));
  let best=null;
  for(const {row,measurement} of graphics){
    signal?.throwIfAborted();
    const rating=gpuRankingValue(measurement);
    if(best&&!best.late&&rating<best.rating)break;
    const readyFloor=Math.max(baseDays,row.offer.days);
    const choices=supplies.filter(power=>power.offer.price+row.offer.price<=remaining&&
      require('./psu-policy.cjs').eligible(spec(row),spec(power)))
      .sort((a,b)=>Math.max(readyFloor,a.offer.days)-Math.max(readyFloor,b.offer.days)||
        Number(b.skuOver===currentPsu.skuOver)-Number(a.skuOver===currentPsu.skuOver)||a.offer.price-b.offer.price);
    for(const power of choices){
      signal?.throwIfAborted();
      const parts=[...originalParts,{skuOver:row.skuOver,quantity:1},{skuOver:power.skuOver,quantity:1}];
      const option=verify(branch.code,parts);
      if(!option.ok||option.total>budget||!option.warnings.every(w=>(primary.warnings||[]).includes(w)))continue;
      const late=transferPriority(primary.city,Math.max(...option.parts.map(p=>p.transferBusinessDays)));
      const earlier=best&&(option.schedule.readyDate<best.option.schedule.readyDate||
        option.schedule.readyDate===best.option.schedule.readyDate&&option.total<best.option.total);
      if(!best||late<best.late||late===best.late&&rating===best.rating&&earlier){
        best={option,rating,measurement,late};
      }
      break;
    }
  }
  // A different board, CPU or power supply can unlock a faster card.
  // Reuse complete candidates, but never their previous prices or dates.
  const base=components(primary.parts,index);
  const style=require('./case-preferences.cjs'),goals=style.preferences(request);
  const cards=new Map(graphics.map(g=>[g.row.skuOver,g.measurement]));
  const consider=parts=>{
    const card=parts.find(p=>index.get(p.skuOver)?.category===gpu);
    const measurement=cards.get(card?.skuOver);
    if(!measurement)return;
    let option=verify(branch.code,parts.map(({skuOver,quantity})=>({skuOver,quantity})));
    if(!option.ok||option.total>budget||!option.warnings.every(w=>(primary.warnings||[]).includes(w)))return;
    option=gamingMemory(option,{rows,index,request,budget,verify:pp=>verify(branch.code,pp),signal});
    if(!preservesGamingMemory(primary,option,index)||!keepsResources(base,components(option.parts,index),profile)||
       !style.matches(style.fromParts(option.parts,index),goals))return;
    const rating=gpuRankingValue(measurement);
    const late=transferPriority(primary.city,Math.max(...option.parts.map(p=>p.transferBusinessDays)));
    if(!best||late<best.late||late===best.late&&(rating>best.rating||rating===best.rating&&
       balance([best.option,option],index,profile,request)[0]===option))best={option,measurement,rating,late};
  };
  for(const candidate of candidates)consider(candidate.parts);
  if(!best){
    // Eliminate impossible price bands before spending the bounded search
    // window on a few distinct GPUs. Only customer pins survive this search.
    const minCost=new Map();
    for(const row of rows){
      if(row.offer.quantity<=0||row.category===gpu)continue;
      const n=row.category===ram?Math.ceil(base.ramGB/(spec(row).capacityGB||Infinity)):1;
      if(row.category===ssd&&spec(row).capacityGB<profile.minSsdGB)continue;
      minCost.set(row.category,Math.min(minCost.get(row.category)??Infinity,n*row.offer.price));
    }
    const floor=[cpu,'Материнские платы',ram,ssd,psu,'Корпуса'].reduce((n,k)=>n+(minCost.get(k)||0),0);
    const models=new Set(),preferences=unrestricted.partPreferences||{};
    for(const {row,measurement} of graphics){
      signal?.throwIfAborted();
      if(models.size>=4||seedProbe?.expired())break;
      if(row.offer.price+floor>budget||models.has(measurement.gpu))continue;
      models.add(measurement.gpu);
      const result=buildPc({...unrestricted,city:primary.city,budget,seedProbe,localData:data,
        pickupBranch:branch.code,signal,partPreferences:{...preferences,
          minMemoryGB:Math.max(preferences.minMemoryGB||0,base.ramGB),
          skus:{...preferences.skus,[gpu]:row.skuOver}}});
      if(result.ok&&!result.build.overBudget)consider(result.build.parts);
      if(best&&!best.late)break;
    }
  }
  if(!best)return null;
  const percent=Math.round(100*(best.rating/score-1));
  const displayResolution=resolution==='1080p'?'Full HD':resolution;
  const before=describe(primary.parts,index),after=describe(best.option.parts,index);
  const cpuChange=before.get(cpu)?.key!==after.get(cpu)?.key?
    ' Процессор — '+after.get(cpu).label+' вместо '+before.get(cpu).label+'.':'';
  const memoryChange=after.get(gpu).capacity<before.get(gpu).capacity?' Видеопамяти меньше.':'';
  const tradeoff=after.get(gpu).publicLabel+' примерно на '+percent+'% выше '+before.get(gpu).publicLabel+
    ' в рейтинге видеокарт для '+displayResolution+'.'+cpuChange+memoryChange+' Фактический FPS зависит от игры и настроек.';
  return {...catalogOffer({...primary,deliveryPriority:undefined},{data,branch,request:unrestricted,
    option:best.option,rows,index,verify,budget,tradeoff}),offerRole:'performance'};
}

function buildVerifier(scope){
  const validators=new Map();
  return (code,parts)=>{
    if(!validators.has(code))validators.set(code,createExactBuildValidator({...scope,pickupBranch:code}));
    const validator=validators.get(code);
    return validator.validate({snapshotId:validator.snapshotId,parts});
  };
}

function catalogBuildOptions(primary,{data,searchData=data,branch,organizationId,request,seeds=[],check,urgencyPlan,signal,
  officeCpuAlternatives=false,above=0,rank}){
  const budget=Math.min(request.budget,request.partPreferences?.maxTotal??Infinity);
  if(!branch||primary.overBudget||primary.total>budget)return [];
  const scope={organizationId,city:primary.city,request,localData:searchData};
  const verify=check||buildVerifier(scope);
  const main=verify(branch.code,primary.parts);
  if(!main.ok||main.total!==primary.total)return [];
  const rows=searchData.getBuildCandidates(primary.city,branch.code);
  const index=new Map(rows.map(row=>[row.skuOver,row]));
  const base=describe(main.parts,index);
  const seen=new Set([composition(main.parts)]),candidates=[];
  const profile=require('./requirement-profile.cjs').resolveRequirements(request);
  function consider(parts){
    signal?.throwIfAborted();
    const key=composition(parts);
    if(seen.has(key))return;
    seen.add(key);
    const option=verify(branch.code,parts);
    if(!option.ok||option.total<=above||option.total>budget||!option.warnings.every(w=>main.warnings.includes(w)))return;
    const comparison=compare(base,main,option,index);
    if(rank){
      const score=comparison&&rank(option);
      if(score>0)candidates.push({...comparison,score});
      return;
    }
    if(above&&option.schedule.readyDate<main.schedule.readyDate&&
       !usefulAlternative(main,{...option,readyDate:main.schedule.readyDate},index,request,profile))return;
    if(comparison&&(usefulAlternative(main,option,index,request,profile)||
       officeCpuAlternatives&&profile.officeOnly&&comparison.processorChanged&&
       option.parts.every(p=>p.category===cpu||main.parts.some(q=>p.skuOver===q.skuOver&&p.quantity===q.quantity))))
      candidates.push(comparison);
  }
  for(const seed of seeds)consider(seed.parts);
  if(rank){
    const best=candidates.sort((a,b)=>b.score-a.score||b.saving-a.saving||
      a.option.schedule.readyDate.localeCompare(b.option.schedule.readyDate))[0];
    return best?[catalogOffer(primary,{data,branch,request,rows,index,verify,budget,urgencyPlan,...best})]:[];
  }
  for(const parts of singlePartOptions(main,rows,index,budget))consider(parts);
  if(officeCpuAlternatives&&request.purpose==='Для офиса'&&!urgencyPlan){
    for(const parts of officeProcessorOptions(main,rows,index,budget,request,searchData,branch,signal))consider(parts);
  }
  candidates.sort((a,b)=>a.priority-b.priority||
    a.option.schedule.readyDate.localeCompare(b.option.schedule.readyDate)||b.saving-a.saving);
  const processorAlternative=officeCpuAlternatives?candidates.find(candidate=>candidate.processorChanged):null;
  const picked=processorAlternative?[processorAlternative]:[];
  for(const distinctFocus of [true,false]){
    for(const candidate of candidates){
      if(picked.length===2)break;
      if(picked.some(p=>p.signature===candidate.signature||distinctFocus&&p.focus===candidate.focus))continue;
      picked.push(candidate);
    }
  }
  return picked.map(({option,tradeoff})=>catalogOffer(primary,{data,branch,request,option,rows,index,verify,budget,tradeoff,urgencyPlan}));
}

function catalogOffer(primary,{data,branch,request,option,rows,index,verify,budget,tradeoff,urgencyPlan}){
  const productRows=new Map(data.getBuildCandidates(primary.city,branch.code).map(row=>[row.skuOver,row]));
  const parts=option.parts.map(p=>({...p,productUrl:productRows.get(p.skuOver)?.product?.productUrl||null,
    ...(urgencyPlan?{inCity:index.get(p.skuOver)?.offer.local===true}:{})}));
  const pickupOptions=[];
  for(const target of data.getBranches(primary.city)){
    const verified=target.code===branch.code?option:verify(target.code,parts);
    if(!verified.ok||verified.total>budget||!verified.warnings.every(w=>option.warnings.includes(w)))continue;
    pickupOptions.push({code:target.code,name:target.name,city:target.city,address:target.address,total:verified.total,
      ...verified.schedule,maxTransferBusinessDays:Math.max(...verified.parts.map(p=>p.transferBusinessDays))});
  }
  const enclosure=caseAppearance(index.get(parts.find(p=>p.category==='Корпуса')?.skuOver));
  const gameBenchmark=buildGameBenchmark(parts,rows,request);
  const {city,purpose,tasks,createdAt,expiresAt,priceValidDays,assemblyFree,rulesVersion,urgent,paymentPricing,budgetPayment,deliveryPriority}=primary;
  return {city,purpose,tasks,budget:request.budget,effectiveBudget:budget,createdAt,expiresAt,priceValidDays,assemblyFree,rulesVersion,urgent,
    ...(paymentPricing?{paymentPricing}:{}),...(budgetPayment?{budgetPayment}:{}),
    total:option.total,overBudget:false,parts,...(option.bios?{bios:option.bios}:{}),warnings:option.warnings,...option.schedule,
    maxTransferBusinessDays:Math.max(...parts.map(p=>p.transferBusinessDays)),advantages:buildAdvantages(parts,rows,request),
    pickupOptions,pickupBranch:primary.pickupBranch?pickupOptions.find(p=>p.code===branch.code):null,
    ...(enclosure?{caseAppearance:{...enclosure,branchCode:branch.code}}:{}),
    ...(urgencyPlan?{urgency:urgencyDetails(data,city,branch,parts,urgencyPlan)}:{}),
    ...(gameBenchmark?{gameBenchmark}:{}),...(deliveryPriority?{deliveryPriority}:{}),
    comparisonVersion:1,catalogTradeoff:[tradeoff,...verifiedOptionDetails(primary,parts,index,request)].filter(Boolean).join(' '),
    catalogFallback:true,buildEngine:'validated'};
}

module.exports={catalogBuildOptions,strongerGamingBuild,verifiedGamingDetails,gamingShortlist};
