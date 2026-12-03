'use strict';

const {createExactBuildValidator}=require('./exact-build-validator.cjs');
const {validatePartPreferences,AIR,AIO}=require('./part-preferences.cjs');
const {requestedColorScope}=require('./build-color.cjs');
const {requestsLargerSsd,catalogBuildChange,componentPriceLimit,splitPartChanges}=require('../app/build-intake.js');
const {ssdCategory,ssdCapacityFloor}=require('./storage-power-quality.cjs');
const {gpuEvidence,gpuUtilityFromEvidence,cpuEvidence,cpuUpgradeEvidence}=require('./performance-evidence.cjs');
const {cpuModel}=require('./model-identity.cjs');
const {caseFanOptions}=require('./case-fan-options.cjs');
const cooling=[AIR,AIO];
const gpu='Видеокарты',hdd='Жесткие диски 3.5" (для ПК)',fan='Охлаждение для корпусов ПК';
const ram='Оперативная память',enclosure='Корпуса',power='Блоки питания';
const cpu='Процессоры';
const optional={ [gpu]:'includeGpu',[hdd]:'includeHdd',[fan]:'includeCaseFans' };
const composition=parts=>parts.map(({skuOver,quantity})=>({skuOver,quantity}));
const ssdCapacity=row=>ssdCapacityFloor(row?.component?.facts?.solidStateDriveSpecifications?.value?.capacityGB);

function ssdChoices(rows,original,preferences,change){
  const pinned=preferences.skus[ssdCategory];
  const capacity=preferences.ssdCapacityGB;
  const primary=rows.filter(row=>(!pinned||row.skuOver===pinned)&&(!capacity||ssdCapacity(row)===ssdCapacityFloor(capacity)));
  const part=row=>({skuOver:row.skuOver,quantity:1});
  const prior=original[0];
  if(preferences.ssdCount!==2)return primary.map(row=>({parts:[part(row)],price:row.offer.price}));
  const extraCapacity=preferences.secondSsdCapacityGB;
  const added=rows.filter(row=>!extraCapacity||ssdCapacity(row)===ssdCapacityFloor(extraCapacity));
  const preservePrimary=change?.ssdCount===2&&!change.bothSsds;
  const preserveSeparateSecond=change?.ssdCount===1&&original.length===2;
  const starts=preservePrimary?primary.filter(row=>row.skuOver===prior?.skuOver):primary;
  const ends=preserveSeparateSecond?added.filter(row=>row.skuOver===original[1].skuOver):added;
  const choices=[];
  for(const first of starts)for(const second of ends){
    if(first.skuOver===second.skuOver&&first.offer.quantity<2)continue;
    choices.push({parts:first.skuOver===second.skuOver?[{skuOver:first.skuOver,quantity:2}]:[part(first),part(second)],
      price:first.offer.price+second.offer.price});
  }
  return choices;
}

function selectQuoteReplacement({quote,message,rows,scope,localData,baselineRows=rows,previousPreferences,signal}){
  const {request}=scope;
  const preferences=request.partPreferences;
  const previous=validatePartPreferences(previousPreferences);
  const clauses=splitPartChanges(message);
  const direct=clauses.map(catalogBuildChange);
  const pins=new Map(Object.entries(preferences.skus).filter(([category,sku])=>previous.skus[category]!==sku));
  const cheaper=Object.keys(preferences.cheaperThan||{}).filter(category=>previous.cheaperThan?.[category]!==preferences.cheaperThan[category]);
  const priceCaps=Object.keys(preferences.partPriceLimits||{}).filter(category=>previous.partPriceLimits?.[category]!==preferences.partPriceLimits[category]);
  const categories=new Set([...pins.keys(),...cheaper,...priceCaps]);
  const fasterCpu=clauses.some(clause=>catalogBuildChange(componentPriceLimit(clause)?.text||clause)?.fasterCpu);
  if(fasterCpu)categories.add(cpu);
  if(preferences.minMemoryGB!==previous.minMemoryGB||direct.some(change=>change?.minMemoryGB))categories.add(ram);
  const ssdChange=direct.find(change=>change?.ssdCount);
  if(ssdChange||preferences.ssdCapacityGB!==previous.ssdCapacityGB||preferences.secondSsdCapacityGB!==previous.secondSsdCapacityGB)categories.add(ssdCategory);
  if(preferences.hddCapacityGB!==previous.hddCapacityGB)categories.add(hdd);
  if(requestedColorScope(message)==='case'||preferences.colorScope==='case'&&previous.colorScope!=='case'||direct.some(change=>change?.swapCase))categories.add(enclosure);
  for(const [category,key] of Object.entries(optional))if(preferences[key]!==previous[key])categories.add(category);
  for(const change of direct)if(change?.optionalPart)categories.add({gpu,hdd,fan}[change.optionalPart]);
  if(preferences.coolerType!==previous.coolerType||preferences.maxCoolerNoiseDba!==previous.maxCoolerNoiseDba||direct.some(change=>change?.cooling))
    categories.add(preferences.coolerType==='aio'?AIO:AIR);
  if(preferences.maxFanNoiseDba!==previous.maxFanNoiseDba)categories.add(fan);
  if(cooling.some(category=>categories.has(category))){
    cooling.forEach(category=>categories.delete(category));
    categories.add('cooling');
  }
  if(!categories.size)return {error:'replacement_scope_required'};
  const bySku=new Map(rows.map(row=>[row.skuOver,row]));
  const specFor=(category,fact)=>bySku.get(quote.parts.find(part=>part.category===category)?.skuOver)?.component?.facts?.[fact]?.value;
  const cardLength=specFor(gpu,'graphicsCardSpecifications')?.dimensions?.lengthMm;
  const currentLimit=specFor(enclosure,'caseSpecifications')?.maxGpuLengthMm;
  const repairCase=fasterCpu&&categories.size===1&&!preferences.skus[enclosure]&&currentLimit>0&&cardLength>currentLimit;
  if(repairCase)categories.add(enclosure);
  const targetFor=category=>cooling.includes(category)?'cooling':repairCase&&category===fan?enclosure:category;
  const original=category=>quote.parts.filter(part=>targetFor(part.category)===category);
  const cpuData=row=>row&&({model:cpuModel(row.component?.officialModel||row.product?.name,row.product?.manufacturer),
    gaming:cpuEvidence(row.product,row.component?.facts?.processorSpecifications?.value,row.component?.officialModel)});
  const baselineCpu=fasterCpu?cpuData(baselineRows.find(row=>row.skuOver===original(cpu)[0]?.skuOver)):null;
  if(fasterCpu&&!baselineCpu?.model)return {error:'faster_cpu_baseline_unknown'};
  const cpuImprovements=new Map();
  const larger=categories.has(ssdCategory)&&clauses.some((clause,i)=>requestsLargerSsd(clause)||direct[i]?.largerSsd);
  const previousCapacity=larger?ssdCapacity(baselineRows.find(row=>row.skuOver===original(ssdCategory)[0]?.skuOver)):null;
  if(larger&&previousCapacity===null)return {error:'larger_ssd_baseline_unknown'};
  const previewPreferences=larger?{...preferences,skus:{...preferences.skus}}:preferences;
  if(larger)delete previewPreferences.skus[ssdCategory];
  const validator=createExactBuildValidator({...scope,request:{...request,partPreferences:previewPreferences},localData});
  const fixed=composition(quote.parts.filter(part=>!categories.has(targetFor(part.category))));
  const platform=composition(quote.parts.filter(part=>['Материнские платы',ram].includes(part.category)&&!categories.has(part.category)));
  const eligible=target=>rows.filter(row=>{
    const cat=row.category;
    if(targetFor(cat)!==target)return false;
    if(repairCase&&target===enclosure)return cat===enclosure&&row.component?.facts?.caseSpecifications?.value?.maxGpuLengthMm>=cardLength;
    const pin=previewPreferences.skus[cat];
    if(pin&&cat!==ssdCategory&&pin!==row.skuOver)return false;
    const price=row.offer.price;
    const cap=preferences.partPriceLimits?.[cat]??(target==='cooling'?preferences.partPriceLimits?.[AIR]:undefined);
    const cheaperThan=preferences.cheaperThan?.[cat]??(target==='cooling'?preferences.cheaperThan?.[AIR]??preferences.cheaperThan?.[AIO]:undefined);
    if(cap!==undefined&&price>cap||cheaperThan!==undefined&&price>=cheaperThan)return false;
    if(target===ram)return row.component?.facts?.memorySpecifications?.value?.capacityGB*4>=(preferences.minMemoryGB||0);
    if(target===hdd&&preferences.hddCapacityGB)return row.component?.facts?.hardDriveSpecifications?.value?.capacityGB===preferences.hddCapacityGB;
    if(target===enclosure&&direct.some(change=>change?.swapCase))return row.skuOver!==original(enclosure)[0]?.skuOver;
    return !larger||target!==ssdCategory||ssdCapacity(row)>previousCapacity;
  });
  const groups=[];
  const fanCards=repairCase?rows.filter(row=>row.category===fan).map(row=>({skuOver:row.skuOver,name:row.product.name,
    stock:row.offer.quantity,price:row.offer.price,specifications:row.component?.facts?.caseFanSpecifications?.value})):[];
  const replacementFans=repairCase?{
    board:specFor('Материнские платы','motherboardSpecifications'),
    cooler:specFor(AIR,'cpuCoolerSpecifications')||specFor(AIO,'cpuCoolerSpecifications')
  }:null;
  const preserveGamingPerformance=cheaper.includes(gpu)&&request.purpose==='Для игр';
  for(const target of categories){
    const existing=original(target);
    const candidates=eligible(target);
    let options;
    if(optional[target]&&preferences[optional[target]]===false)options=[{parts:[],price:0}];
    else if(repairCase&&target===enclosure){
      const {board,cooler}=replacementFans;
      options=board&&cooler?candidates.flatMap(row=>caseFanOptions(request,fanCards,row.component.facts.caseSpecifications.value,board,cooler)
        .map(option=>({parts:[{skuOver:row.skuOver,quantity:1},...option.parts],price:row.offer.price+option.cost}))):[];
    }
    else if(target===ssdCategory)options=ssdChoices(candidates,existing,previewPreferences,ssdChange).map(option=>({...option,
      tier:larger?ssdCapacity(candidates.find(row=>row.skuOver===option.parts[0].skuOver)):0}));
    else options=candidates.flatMap(row=>{
      const spec=row.component?.facts?.graphicsCardSpecifications?.value;
      let performance=target===gpu&&preserveGamingPerformance&&spec
        ?gpuUtilityFromEvidence(gpuEvidence(spec,request.tasks,preferences.gamingResolution))||0:0;
      if(target===cpu&&fasterCpu){
        const gain=cpuUpgradeEvidence(baselineCpu,cpuData(row),{gaming:request.purpose==='Для игр'});
        if(!gain)return [];
        const parts=[...platform,{skuOver:row.skuOver,quantity:1}];
        if(validator.rejectCandidate({snapshotId:validator.snapshotId,parts}))return [];
        cpuImprovements.set(row.skuOver,gain);
        performance=gain.gain;
      }
      if(target===gpu&&preserveGamingPerformance&&!performance)return [];
      const quantities=target===ram?[1,2,4]:target===fan&&!existing.length?[1,2,3]:[existing[0]?.quantity||1];
      return quantities.filter(quantity=>row.offer.quantity>=quantity)
        .map(quantity=>({parts:[{skuOver:row.skuOver,quantity}],price:row.offer.price*quantity,performance}));
    });
    options.sort((a,b)=>(a.tier||0)-(b.tier||0)||(b.performance||0)-(a.performance||0)||a.price-b.price);
    if(!options.length)return {error:target===cpu&&fasterCpu?'faster_cpu_unavailable':'replacement_no_fit',reasons:preferences.partPriceLimits&&priceCaps.length?
      ['Нет доступной детали по заданной цене.']:[]};
    groups.push(options);
  }
  const budget=Math.min(request.budget,preferences.maxTotal??Infinity);
  const priceBySku=new Map(rows.map(row=>[row.skuOver,row.offer.price]));
  const priceOf=parts=>parts.reduce((sum,part)=>sum+(priceBySku.get(part.skuOver)||0)*part.quantity,0);
  const powerIssues=new Set(['gpu_power_connectors','psu_insufficient','psu_power_unknown']);
  const originalKey=JSON.stringify(composition(quote.parts).sort((a,b)=>a.skuOver.localeCompare(b.skuOver)));
  let best=null,overBudget=null,rejected=null,checks=0;
  const needsPower=[];
  function inspect(parts,tier,performance){
    signal?.throwIfAborted();
    const key=JSON.stringify([...parts].sort((a,b)=>a.skuOver.localeCompare(b.skuOver)));
    if(key===originalKey&&!request.deliveryPriority?.readyBy)return;
    checks++;
    const result=validator.validate({snapshotId:validator.snapshotId,parts});
    if(result.ok){
      const ready=result.schedule?.readyDate||'';
      if(request.deliveryPriority?.readyBy&&(!ready||ready>request.deliveryPriority.readyBy))return;
      if(!best||tier<best.tier||tier===best.tier&&(performance>best.performance||performance===best.performance&&
          (result.total<best.total||result.total===best.total&&ready<best.ready)))
        best={parts,total:result.total,tier,ready,performance};
      return;
    }
    const issues=[...result.violations,...result.unknowns];
    if(!result.unknowns.length&&issues.length&&issues.every(issue=>issue.code==='budget_exceeded'))
      overBudget=Math.min(overBudget??Infinity,result.total);
    else if(!rejected||issues.length<rejected.length)rejected=issues;
    if(categories.has(gpu)&&!categories.has(power)&&!preferences.skus[power]&&issues.some(issue=>powerIssues.has(issue.code))&&
      issues.every(issue=>powerIssues.has(issue.code)||issue.code==='budget_exceeded'))needsPower.push({parts,tier,performance});
  }
  const remainingPerformance=[0];
  for(const options of [...groups].reverse()){
    const maximum=options.reduce((best,option)=>Math.max(best,option.performance||0),0);
    remainingPerformance.unshift(remainingPerformance[0]+maximum);
  }
  function combine(index,parts,price,tier,performance){
    if(index===groups.length){inspect(parts,tier,performance);return;}
    for(const option of groups[index]){
      if(checks>=12000)return;
      const nextTier=tier+(option.tier||0),nextPrice=price+option.price;
      const nextPerformance=performance+(option.performance||0);
      const potential=nextPerformance+remainingPerformance[index+1];
      if(best&&(nextTier>best.tier||nextTier===best.tier&&
        (potential<best.performance||potential===best.performance&&nextPrice>best.total)))continue;
      if(overBudget!==null&&nextPrice>budget&&nextPrice>=overBudget)continue;
      combine(index+1,[...parts,...option.parts],nextPrice,nextTier,nextPerformance);
    }
  }
  combine(0,fixed,priceOf(fixed),0,0);
  const psu=quote.parts.find(part=>part.category===power);
  if(!best&&psu&&needsPower.length){
    const supplies=eligible(power).filter(row=>row.skuOver!==psu.skuOver).sort((a,b)=>a.offer.price-b.offer.price);
    for(const candidate of needsPower)for(const supply of supplies){
      const parts=[...candidate.parts.filter(part=>part.skuOver!==psu.skuOver),{skuOver:supply.skuOver,quantity:1}];
      const expected=priceOf(parts);
      if(best&&candidate.tier===best.tier&&candidate.performance<=best.performance&&expected>best.total||checks>=16000)break;
      inspect(parts,candidate.tier,candidate.performance);
    }
  }
  if(best)return {parts:best.parts,total:best.total,readyDate:best.ready,
    ...(fasterCpu?{cpuUpgrade:best.parts.map(part=>cpuImprovements.get(part.skuOver)).find(Boolean)}:{}),
    ...(repairCase?{caseConflict:true}:{}),
    ...(larger?{ssdSku:best.parts.find(part=>rows.find(row=>row.skuOver===part.skuOver)?.category===ssdCategory)?.skuOver}:{})};
  if(overBudget!==null)return {error:'replacement_over_budget',minimumTotal:overBudget};
  return {error:fasterCpu?'faster_cpu_incompatible':'replacement_no_fit',reasons:(rejected||[]).slice(0,4).map(item=>item.detail)};
}

module.exports={selectQuoteReplacement};
