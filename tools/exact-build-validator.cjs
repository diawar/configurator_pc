'use strict';
const {allowedCpuChipsets}=require('./cpu-chipset-policy.cjs');
const {allowsDrive}=require('./ssd-preference.cjs');
const {editingSsdFloor}=require('./storage-power-quality.cjs');
const {colorCategories,colorIssue}=require('./build-color.cjs');
const {ramPlatformFit}=require('./ram-platform-fit.cjs');
// Checks exact AI/client proposals; never ranks or replaces selected products.
const {createHash}=require('node:crypto');
const {CATEGORY_FACT,socketName,chipsetSocket,driveBayFit,cpuPowerConnectorFit,gpuPowerFit,
  motherboardCaseFit,caseSupportsRadiator,frontUsbWarnings,isDesktopRamFormFactor,uncheckedRules,
  caseFanHeaderFit,m2MountFit,resolutionRequirements,bonusPriceForQuantity}=require('./pc-builder.cjs');
const {cpuCoolingPower}=require('./cpu-cooling-power.cjs');
const psuPolicy=require('./psu-policy.cjs');
const {coolerThermalFit,coolingReserve}=require('./cooler-thermal-fit.cjs');
const {loadTest}=require('./cooler-load-evidence.cjs');
const {coolingConnectionFit}=require('./cooling-connectors.cjs');
const {platformCpuFit}=require('./platform-cpu-fit.cjs');
const {loanPriceForQuantity}=require('./pc-builder.cjs');
const {assignM2Drives,storageWarnings}=require('./m2-storage.cjs');
const {biosStatus,biosWarning}=require('./board-bios-evidence.cjs');
const {buildSchedule}=require('./branch-calendar.cjs');
const {validSku}=require('./catalog-sku.cjs');
const {validatePartPreferences}=require('./part-preferences.cjs');
const {resolveRequirements}=require('./requirement-profile.cjs');
const {workloadGpuIssue}=require('./workload-profile.cjs');
const {gpuEvidence,gpuRankingValue,gpuResolutionReferenceFps,gpuReferenceEvidence,cpuEvidence,cpuUtilityFromEvidence,getBenchmarkData}=require('./performance-evidence.cjs');
const C={cpu:'Процессоры',board:'Материнские платы',ram:'Оперативная память',gpu:'Видеокарты',
  ssd:'Твердотельные диски (SSD)',hdd:'Жесткие диски 3.5" (для ПК)',psu:'Блоки питания',
  case:'Корпуса',air:'Кулеры для процессоров',aio:'Системы водяного / жидкостного охлаждения (СЖО)',fan:'Охлаждение для корпусов ПК'};
const {requiredCaseFans,fansPerUnit,availableFanMounts,availableAdditionalFanMounts}=require('./case-airflow.cjs');
const EDITOR_QUANTITY_LIMIT=20;
const editableQuantity=category=>[C.ram,C.ssd,C.hdd,C.fan].includes(category);
const positive=v=>Number.isFinite(v)&&v>0;
const specification=row=>row.component?.facts?.[CATEGORY_FACT[row.category]]?.value;

function memoryTypeFit(cpu,board,ram){
  if(!Array.isArray(cpu.memoryTypes)||!board.memoryType||!ram.memoryType||!ram.formFactor)return 'review';
  return cpu.memoryTypes.includes(ram.memoryType)&&ram.memoryType===board.memoryType&&isDesktopRamFormFactor(ram.formFactor)?'yes':'no';
}
function memoryCapacityFit(cpu,board,ram,quantity){
  if(![ram.capacityGB,ram.moduleCount,board.memorySlots,board.maxMemoryGB,cpu.maxMemoryGB].every(positive))return 'review';
  return ram.moduleCount*quantity<=board.memorySlots&&
    ram.capacityGB*quantity<=Math.min(board.maxMemoryGB,cpu.maxMemoryGB)?'yes':'no';
}

function memoizePair(check){
  const byFirst=new Map();
  return (first,second)=>{
    let values=byFirst.get(first);
    if(!values){values=new Map();byFirst.set(first,values);}
    if(!values.has(second))values.set(second,check(first,second));
    return values.get(second);
  };
}

function createExactBuildValidator({localData,organizationId,city,pickupBranch,request,minimumEstimate=false}){
  if(!Number.isSafeInteger(organizationId)||organizationId<1||typeof city!=='string'||!city.trim())throw Error('invalid_scope');
  if(!request||!Number.isSafeInteger(request.budget)||request.budget<1||
    !['AMD','Intel','На усмотрение специалиста'].includes(request.cpu)||
    !['Для офиса','Для игр','Для работы и творчества'].includes(request.purpose))throw Error('invalid_customer_request');
  request=structuredClone(request);
  const preferences=validatePartPreferences(request.partPreferences);
  const {isUrgent,offerForQuantity}=require('./urgent-build.cjs');
  const urgent=isUrgent(request,preferences);
  const editingFloor=editingSsdFloor(request);
  const manualEdit=request.manualEdit===true;
  const requiredColors=manualEdit?null:colorCategories(preferences,request.tasks);
  const policy=resolveRequirements({...request,partPreferences:preferences});
  const workload=policy.hw;
  const branches=localData.getBranches?.(city);
  if(branches&&!branches.some(b=>b.code===pickupBranch))throw Error('exact_destination_required');
  // One branch only: never merge mutually unreachable stock from several destinations.
  const rows=structuredClone(localData.getBuildCandidates(city,pickupBranch));
  const rules=structuredClone(localData.getRules?.()||[]),operations=structuredClone(localData.getOperations?.()||{});
  const rulesVersion=localData.getRulesVersion?.()||null;
  const index=new Map();
  for(const row of rows){
    if(!validSku(row.skuOver)||index.has(row.skuOver))throw Error('invalid_catalog_snapshot');
    index.set(row.skuOver,row);
  }
  // Each check depends only on the listed parts from this immutable snapshot.
  // Reuse the facts when the same parts occur in different full proposals.
  const boardCpuFit=memoizePair((cpuRow,board)=>{
    const socket=socketName(specification(cpuRow).socket);
    const boardSocket=socketName(board.socket),chipset=chipsetSocket(board.chipset);
    const issue=!socket||!boardSocket||!chipset?'platform_unknown':
      socket!==boardSocket||socket!==chipset?'platform_mismatch':
        !allowedCpuChipsets(cpuRow,board.chipset)?'cpu_chipset_tier_mismatch':null;
    return {socket,issue,supported:platformCpuFit(cpuRow.component.officialModel||cpuRow.product?.name,board)};
  });
  const ramVendorFit=memoizePair(ramPlatformFit);
  const boardCase=memoizePair(motherboardCaseFit);
  const cpuCableFit=memoizePair(cpuPowerConnectorFit);
  const gpuCableFit=memoizePair(gpuPowerFit);
  const storageFit=memoizePair(m2MountFit);
  const coolerFit=(cpuRow,coolerRow)=>coolerThermalFit(coolerRow.component.facts.cpuCoolerSpecifications.value,
    cpuRow.component.facts.processorSpecifications.value,{cpuModel:cpuRow.component.officialModel,
      coolerModel:coolerRow.component.officialModel,coolerManufacturer:coolerRow.product?.manufacturer});
  const ratedCoolerFit=memoizePair(coolerFit);
  const coolingWiring=memoizePair((board,coolerRow)=>{
    const cooler=coolerRow.component.facts.cpuCoolerSpecifications.value;
    return memoizePair((caseFan,quantity)=>coolingConnectionFit(board,cooler,
      {liquid:coolerRow.category===C.aio,caseFan,quantity}));
  });
  const snapshotId=createHash('sha256').update(JSON.stringify({organizationId,city,pickupBranch,rows,rules,operations,rulesVersion,request,...(minimumEstimate?{minimumEstimate:true}:{})})).digest('hex');
  // Parts from the same suppliers use the same routes for this branch and snapshot.
  // Expire at the next minute so a result never crosses a local calendar-day boundary.
  const schedules=new Map();
  let scheduleMinute=null;
  function scheduleFor(parts){
    const now=new Date();
    const minute=Math.floor(now.getTime()/60000);
    if(scheduleMinute!==minute){schedules.clear();scheduleMinute=minute;}
    const transferDays=Math.max(...parts.map(p=>p.transferBusinessDays));
    const suppliers=[...new Set(parts.map(p=>p.supplier))].sort();
    const key=JSON.stringify([transferDays,suppliers]);
    if(!schedules.has(key)){
      const schedule=buildSchedule(now.toISOString(),transferDays,operations,
        {parts,destinationCity:city,destinationBranch:pickupBranch,urgent,requireBranches:!!branches});
      schedules.set(key,schedule);
    }
    return {...schedules.get(key)};
  }
  // A validator owns one immutable product snapshot and one customer request.
  // Cache missing observations too; refreshed benchmark data invalidates both maps.
  const gpuBenchmarks=new Map(),cpuScores=new Map();
  let benchmarkData=getBenchmarkData();
  function gpuBenchmark(spec){
    if(!gpuBenchmarks.has(spec))gpuBenchmarks.set(spec,gpuEvidence(spec,request.tasks||'',preferences.gamingResolution));
    return gpuBenchmarks.get(spec);
  }
  function cpuScore(row,spec){
    if(!cpuScores.has(row))cpuScores.set(row,cpuUtilityFromEvidence(cpuEvidence(row.product,spec,row.component.officialModel)));
    return cpuScores.get(row);
  }

  const gaming=policy.gaming;
  const resolutionFloor=gaming&&resolutionRequirements(preferences.gamingResolution);
  function refreshBenchmarks(){
    if(benchmarkData!==getBenchmarkData()){
      benchmarkData=getBenchmarkData();
      gpuBenchmarks.clear();cpuScores.clear();
    }
  }
  // Speculative search needs only a proof of rejection. Never use this as
  // approval or for diagnostics. Return the exact price for budgeting a swap.
  function rejectCandidate(proposal){
    if(manualEdit)return null; // The editor always needs full validation with recommendations.
    if(proposal?.snapshotId!==snapshotId||proposal.budget!==undefined||!Array.isArray(proposal.parts))return null;
    const selected=Object.create(null);
    let total=0;
    for(const part of proposal.parts){
      const row=index.get(part?.skuOver),quantity=part?.quantity;
      if(!row||!Number.isInteger(quantity)||quantity<1||!positive(row.offer?.price))return null;
      const offer=offerForQuantity(row,quantity);
      if(!Number.isSafeInteger(offer?.quantity))return {ok:false};
      const spec=specification(row);
      if(!spec||selected[row.category])return null;
      selected[row.category]={spec,row,quantity};
      total+=offer.price*quantity;
    }
    const processor=selected[C.cpu],board=selected[C.board]?.spec,ram=selected[C.ram];
    if(!processor||!board||!ram)return null;
    const reject={ok:false,total};
    const {row:cpuRow,spec:cpu}=processor;
    const platform=boardCpuFit(cpuRow,board);
    if(platform.issue||!platform.supported||memoryTypeFit(cpu,board,ram.spec)!=='yes'||
      memoryCapacityFit(cpu,board,ram.spec,ram.quantity)!=='yes'||
      ramVendorFit(ram.row,cpuRow.product?.manufacturer)!=='yes')return reject;
    const gpu=selected[C.gpu]?.spec,psu=selected[C.psu]?.spec,box=selected[C.case]?.spec;
    if(gpu&&psu&&(gpuCableFit(gpu.powerConnectors,psu)!=='yes'||!psuPolicy.eligible(gpu,psu)))return reject;
    if(gpu&&box&&gpu.dimensions?.lengthMm>box.maxGpuLengthMm)return reject;
    if(gpu&&resolutionFloor){
      refreshBenchmarks();
      const fps=gpuResolutionReferenceFps(gpuBenchmark(gpu),preferences.gamingResolution);
      if(gpu.memoryGB<resolutionFloor.memoryGB||!Number.isFinite(fps)||fps<resolutionFloor.referenceFps)return reject;
    }
    const ssd=selected[C.ssd]?.spec,cooling=selected[C.air]||selected[C.aio],fan=selected[C.fan];
    if(box&&boardCase(board,box)!=='yes')return reject;
    if(ssd&&/m\.2/i.test(ssd.formFactor)&&storageFit(board,ssd)!=='yes')return reject;
    if(cooling&&coolingWiring(board,cooling.row)(fan?.spec||null,fan?.quantity||0).fit!=='yes')return reject;
    return null;
  }
  // Only recommendations may be waived by a server-authorized manual edit.
  // All other findings (including missing compatibility data) remain blocking.
  const advice=manualEdit?new Map([
    ['sata_ssd_not_requested','Выбран SSD SATA. Для более высокой скорости рекомендуем NVMe.'],
    ['gaming_storage_insufficient','Для игр рекомендуем SSD от '+(policy.minSsdGB===1000?'1 ТБ':policy.minSsdGB+' ГБ')+'. На меньшем накопителе останется меньше места для игр и обновлений.'],
    ['gaming_memory_insufficient','Для игр рекомендуем не менее 16 ГБ оперативной памяти.'],
    ['requested_memory_insufficient','Объём оперативной памяти ниже запрошенного или рекомендованного для ваших задач.'],
    ['requested_ssd_capacity','Объём SSD отличается от первоначального запроса.'],
    ['requested_hdd_capacity','Объём жёсткого диска отличается от первоначального запроса.'],
    ['editing_storage_insufficient','Для исходников и кэша рекомендуем SSD от '+editingFloor+' ГБ.'],
    ['workload_gpu_required','Без дискретной видеокарты производительности для ваших задач может не хватить.'],
    ['vram_unknown','Объём видеопамяти не подтверждён.'],
    ['vram_insufficient','Видеопамяти может не хватить для выбранных задач.'],
    ['cuda_required','Выбранная видеокарта не поддерживает CUDA.'],
    ['premiere_gpu_architecture_unsupported','Видеокарта не соответствует требованиям Adobe Premiere.'],
    ['resolution_requirement_unmet','Видеокарта может не обеспечить нужную частоту кадров в выбранном разрешении.'],
    ['resolution_cpu_insufficient','Процессор может ограничивать частоту кадров в играх.'],
    ['graphics_preference_unmet','Производительность видеокарты ниже запрошенной.'],
    ['cpu_chipset_tier_mismatch','Для этого процессора рекомендуем плату с более подходящим чипсетом.'],
    ['cpu_brand_mismatch','Производитель процессора отличается от первоначального запроса.'],
    ['pinned_part_mismatch','Выбрана другая модель комплектующего.'],
    ['required_optional_part','В сборке нет одной из первоначально выбранных дополнительных деталей.'],
    ['excluded_optional_part','Добавлено комплектующее, которое изначально не планировалось.'],
    ['ssd_count','Количество SSD отличается от первоначального запроса.'],
    ['platform_preference_mismatch','Платформа отличается от первоначального запроса.'],
    ['cooler_preference_mismatch','Тип охлаждения отличается от первоначального запроса.'],
    ['noise_limit','Уровень шума выше запрошенного.'],
    ['noise_unknown','Уровень шума не подтверждён.'],
    ['part_price_limit','Цена комплектующего выше указанного ограничения.'],
    ['cheaper_part_required','Замена не снижает цену комплектующего.'],
    ['case_fans_required','Рекомендуем добавить корпусные вентиляторы для отвода тепла.'],
    ...['resolution_vram_unknown','resolution_evidence_unknown','resolution_cpu_unknown','graphics_preference_unknown']
      .map(code=>[code,'Недостаточно данных для оценки производительности в играх.'])
  ]):null;
  function validate(proposal){
    refreshBenchmarks();
    const violations=[],unknowns=[],warnings=[];
    function record(target,code,detail){
      const note=advice?.get(code);
      if(!note)target.push({code,detail});
      else if(!warnings.includes(note))warnings.push(note);
    }
    const issue=(code,detail)=>record(violations,code,detail);
    const unknown=(code,detail)=>record(unknowns,code,detail);
    const fit=(code,result)=>result==='review'?unknown(code,'Недостаточно подтверждённых характеристик'):result!=='yes'?issue(code,'Несовместимо'):null;
    const result=()=>({ok:!violations.length&&!unknowns.length,snapshotId,organizationId,city,pickupBranch,rulesVersion,violations,unknowns,warnings});
    if(!proposal||proposal.snapshotId!==snapshotId){issue('snapshot_mismatch','Нужен актуальный снимок выбранной организации и филиала');return result();}
    if(proposal.budget!==undefined&&proposal.budget!==request.budget){issue('customer_budget_mismatch','AI не может менять бюджет клиента');return result();}
    if(!Array.isArray(proposal.parts)||!proposal.parts.length||proposal.parts.length>12){issue('invalid_proposal','Неверный список товаров');return result();}
    const selected=new Map(),seen=new Set(),drives=[];
    for(const part of proposal.parts){
      if(!part||!validSku(part.skuOver)||!Number.isSafeInteger(part.quantity)||part.quantity<1||part.quantity>32){issue('invalid_part','Неверный SKU или количество');continue;}
      if(seen.has(part.skuOver)){issue('duplicate_sku',part.skuOver);continue;}seen.add(part.skuOver);
      const row=index.get(part.skuOver);
      if(!row){issue('sku_unavailable',part.skuOver);continue;}
      if(!Object.values(C).includes(row.category)||selected.has(row.category)&&row.category!==C.ssd){
        issue('unsupported_composition',selected.has(row.category)?
          `Категория ${row.category}: выбраны ${selected.get(row.category).row.skuOver} и ${part.skuOver}. Оставьте один SKU; несколько одинаковых вентиляторов задайте quantity.`:
          `Категория ${row.category} (SKU ${part.skuOver}) не поддерживается в составе ПК`);continue;
      }
      if(!allowsDrive(row,preferences))issue('sata_ssd_not_requested',part.skuOver);
      if(part.category!==undefined&&part.category!==row.category)issue('category_mismatch',part.skuOver);
      const supportsQuantity=request.manualEdit===true
        ? editableQuantity(row.category)&&part.quantity<=EDITOR_QUANTITY_LIMIT
        : [C.ram,C.fan].includes(row.category)||(row.category===C.ssd&&part.quantity===2);
      if(part.quantity!==1&&!supportsQuantity)issue('unsupported_quantity',part.skuOver);
      const offer=offerForQuantity(row,part.quantity);
      if(!positive(offer?.price)||!Number.isSafeInteger(offer?.quantity))issue('offer_unavailable',part.skuOver);
      if(offer&&(!Number.isInteger(offer.days)||offer.days<0))unknown('delivery_unknown',part.skuOver);
      const spec=specification(row);
      if(!spec)unknown('specifications_missing',part.skuOver);
      const entry={row,offer,spec:spec||{},quantity:part.quantity};
      if(row.category===C.ssd)drives.push(entry);
      if(!selected.has(row.category))selected.set(row.category,entry);
    }
    for(const cat of [C.cpu,C.board,C.ram,C.ssd,C.psu,C.case,...rules.filter(r=>r.required).map(r=>r.category)])
      if(!selected.has(cat))issue('missing_category',cat);
    if(Number(selected.has(C.air))+Number(selected.has(C.aio))!==1)issue('cooling_required','Нужно ровно одно охлаждение CPU');
    const driveCount=drives.reduce((sum,drive)=>sum+drive.quantity,0);
    if((request.manualEdit!==true&&driveCount>2)||preferences.ssdCount&&driveCount!==preferences.ssdCount)
      issue('ssd_count','Количество SSD');
    if(violations.length||unknowns.length)return result();
    const item=k=>selected.get(C[k]);
    const cpu=item('cpu').spec,board=item('board').spec,ram=item('ram').spec,ssd=item('ssd').spec,
      psu=item('psu').spec,enclosure=item('case').spec,gpu=item('gpu')?.spec,
      cooling=item('air')||item('aio'),cooler=cooling.spec,liquid=selected.has(C.aio),fan=item('fan');
    const caseName=item('case').row.product.name||'';
    const psuMention=/(?:^|[\s,(])(?:с\s+БП|with\s+PSU)(?:[\s,)]|$)|(?:^|[\s,(])[1-9]\d{2,3}\s*(?:W|Вт)(?:[\s,)]|$)/i;
    if(enclosure.includesPsu===true||(enclosure.includesPsu!==false&&psuMention.test(caseName)&&
      !/(?:без\s+(?:БП|блока питания)|without\s+PSU|PSU\s+not included)/i.test(caseName)))
      warnings.push('В характеристиках или названии корпуса указан БП либо его мощность. В смете есть отдельный блок питания. Проверьте комплектацию и обоснуйте выбор корпуса.');
    for(const [category,sku] of Object.entries(preferences.skus))
      if(selected.get(category)?.row.skuOver!==sku)issue('pinned_part_mismatch',category);
    if(request.cpu!=='На усмотрение специалиста'&&item('cpu').row.product.manufacturer!==request.cpu)issue('cpu_brand_mismatch',request.cpu);
    if(preferences.platformPreference&&socketName(cpu.socket)!==preferences.platformPreference)issue('platform_preference_mismatch',preferences.platformPreference);
    if(preferences.coolerType&&liquid!==(preferences.coolerType==='aio'))issue('cooler_preference_mismatch',preferences.coolerType);
    for(const [key,cat] of [['includeGpu',C.gpu],['includeHdd',C.hdd],['includeCaseFans',C.fan]])
      if(preferences[key]===true&&!selected.has(cat))issue('required_optional_part',cat);
      else if(preferences[key]===false&&selected.has(cat))issue('excluded_optional_part',cat);
    const gpuRequired=policy.requiresGpu;
    if(gpuRequired&&!gpu)issue('workload_gpu_required','Для задач клиента нужна GPU');
    const gpuIssue=gpu&&workloadGpuIssue(gpu,workload,preferences.workloadGpu?.minVramGB);
    if(gpuIssue==='vram_unknown')unknown(gpuIssue,'Объём VRAM');
    if(gpuIssue==='vram_insufficient')issue(gpuIssue,String(Math.max(workload.minVramGB,preferences.workloadGpu?.minVramGB||0)));
    if(gpuIssue==='premiere_gpu_architecture_unsupported')issue(gpuIssue,'Для Adobe Premiere на Windows требуется GeForce поколения Maxwell или новее');
    if(preferences.workloadGpu?.technology==='cuda'&&gpu&&!/\b(?:GeForce|Quadro|NVIDIA)\b/i.test(gpu.gpu||''))issue('cuda_required','Требуется CUDA');
    if(!request.manualEdit&&!require('./customer-constraints.cjs').memoryFits(ram,item('ram').quantity,preferences.memoryLayout))
      issue('requested_memory_layout','Не соблюдены тип, количество или объём модулей ОЗУ');
    if(ram.capacityGB*item('ram').quantity<policy.minMemoryGB&&
      (!gaming||policy.minMemoryGB>16))issue('requested_memory_insufficient','Объём RAM');
    if(!manualEdit){
      for(const [category,{row,spec}] of selected){
        const colorProblem=colorIssue(row,spec,requiredColors,preferences,request.tasks);
        if(colorProblem==='color_unknown')unknown(colorProblem,category);
        else if(colorProblem)issue(colorProblem,category);
      }
    }
    for(const [limit,part] of [[preferences.maxCoolerNoiseDba,cooling],[preferences.maxFanNoiseDba,fan]])if(limit!==undefined){
      if(!positive(part?.spec.noiseDba))unknown('noise_unknown','Нет подтверждённого уровня шума');
      else if(part.spec.noiseDba>=limit)issue('noise_limit','Не выполнено требование снизить шум');
    }
    for(const [cat,limit] of Object.entries(preferences.cheaperThan||{})){
      const part=[C.air,C.aio].includes(cat)?cooling:selected.get(cat);
      if(!part||part.row.offer.price>=limit)issue('cheaper_part_required',cat);
    }
    for(const [cat,limit] of Object.entries(preferences.partPriceLimits||{})){
      const entries=cat===C.ssd?drives:[cat===C.air?cooling:selected.get(cat)];
      if(entries.some(part=>!part||part.row.offer.price*(cat===C.ssd?1:part.quantity)>limit))issue('part_price_limit',cat);
    }
    const ssdTier=require('./storage-power-quality.cjs').ssdCapacityFloor;
    const second=drives.length>1?drives[1]:driveCount>=2?drives[0]:null;
    if(preferences.ssdCapacityGB&&ssdTier(ssd.capacityGB)!==ssdTier(preferences.ssdCapacityGB))issue('requested_ssd_capacity','Объём первого SSD');
    if(preferences.secondSsdCapacityGB&&ssdTier(second?.spec.capacityGB)!==ssdTier(preferences.secondSsdCapacityGB))issue('requested_ssd_capacity','Объём второго SSD');
    if(editingFloor && !(ssd.capacityGB >= editingFloor))
      issue('editing_storage_insufficient',`Для исходников и кэша нужен SSD с подтверждённой ёмкостью от ${editingFloor} ГБ`);
    if(gaming&&ssd.capacityGB<policy.minSsdGB&&(!manualEdit||drives.reduce((n,d)=>n+d.quantity*d.spec.capacityGB,0)<policy.minSsdGB))
      issue('gaming_storage_insufficient','Для игровой сборки нужен SSD не менее '+policy.minSsdGB+' ГБ');
    if(gaming&&ram.capacityGB*item('ram').quantity<16)issue('gaming_memory_insufficient','Для игровой сборки нужно не менее 16 ГБ RAM');
    if(gaming&&gpu){
      const resolution=preferences.gamingResolution;
      const evidence=gpuBenchmark(gpu);
      const floor=resolutionFloor;
      if(!evidence)warnings.push('Нет подтверждённого игрового теста GPU; производительность не оценена.');
      if(floor){
        if(!positive(gpu.memoryGB))unknown('resolution_vram_unknown','Нет подтверждённого объёма VRAM');
        else if(gpu.memoryGB<floor.memoryGB)issue('resolution_requirement_unmet',resolution);
        const fps=gpuResolutionReferenceFps(evidence,resolution);
        if(!Number.isFinite(fps))unknown('resolution_evidence_unknown','Нет подтверждённого теста для требуемого разрешения');
        else if(fps<floor.referenceFps)issue('resolution_requirement_unmet',resolution);
        if(floor.cpuScore){
          const score=cpuScore(item('cpu').row,cpu);
          if(!Number.isFinite(score))unknown('resolution_cpu_unknown','Нет подтверждённого теста CPU');
          else if(score<floor.cpuScore)issue('resolution_cpu_insufficient',resolution);
        }
      }
    }
    if(request.graphicsPreference){
      const resolution=preferences.gamingResolution;
      const reference=gpuRankingValue(gpuReferenceEvidence(request.graphicsPreference,resolution,request.tasks));
      const score=gpuRankingValue(gpu&&gpuBenchmark(gpu));
      if(reference===null||!Number.isFinite(score))unknown('graphics_preference_unknown','Нет сопоставимого теста запрошенного уровня GPU');
      else if(score<reference)issue('graphics_preference_unmet',request.graphicsPreference);
    }
    for(const reason of uncheckedRules(rules,new Set(selected.keys())))unknown('unchecked_required_rule',reason);
    const cpuRow=item('cpu').row,platform=boardCpuFit(cpuRow,board);
    const bios=request.buildEngine==='local'?biosStatus(cpuRow,item('board').row):null;
    const biosNote=bios&&biosWarning(bios);
    if(biosNote)warnings.push(biosNote);
    const {socket}=platform;
    if(platform.issue==='platform_unknown')unknown('platform_unknown','Сокет CPU/платы или чипсет');
    else if(platform.issue==='platform_mismatch')issue('platform_mismatch','Сокет CPU, платы и чипсет');
    else if(platform.issue==='cpu_chipset_tier_mismatch')issue('cpu_chipset_tier_mismatch','Для этого процессора выберите плату из разрешённой группы чипсетов');
    if(!platform.supported)issue('cpu_chipset_unsupported','Поколение CPU не поддерживается чипсетом платы согласно таблице AMD');
    if(!gpu){if(cpu.integratedGraphics===false)issue('graphics_missing','Нет дискретной или встроенной графики');else if(cpu.integratedGraphics!==true)unknown('graphics_unknown','Встроенная графика');}
    fit('ram_platform_restriction',ramVendorFit(item('ram').row,cpuRow.product?.manufacturer));
    const memoryType=memoryTypeFit(cpu,board,ram);
    if(memoryType==='review')unknown('memory_type_unknown','Тип памяти');
    else if(memoryType==='no')issue('memory_type_mismatch','Тип/форм-фактор памяти');
    const memoryCapacity=memoryCapacityFit(cpu,board,ram,item('ram').quantity);
    if(memoryCapacity==='review')unknown('memory_capacity_unknown','Объём и слоты памяти');
    else if(memoryCapacity==='no')issue('memory_capacity_exceeded','Превышены слоты или предел RAM');
    const power=cpuCoolingPower(cpu,`${cpuRow.component.officialModel||''} ${cpuRow.product?.name||''}`);
    // Manufacturer support can expire while the snapshot is open.
    const thermal=cooler.officialCpuSupport?.length?coolerFit(cpuRow,cooling.row):ratedCoolerFit(cpuRow,cooling.row);
    const reserve=request.coolingReserve?coolingReserve(cooler,thermal,loadTest(cooling.row.product?.manufacturer,cooling.row.component.officialModel)):null;
    if(!positive(power)||thermal.fit==='review'||!Array.isArray(cooler.mountingSockets))unknown('cooling_unknown','Мощность, официальная оценка пары CPU–кулер или крепление охлаждения');
    else if(thermal.fit==='no'||!cooler.mountingSockets.some(s=>socketName(s)===socket))issue('cooling_mismatch','Крепление или недостаточная мощность охлаждения');
    else if(reserve&&!reserve.basis){
      if(manualEdit)warnings.push('Базовое охлаждение подходит, но дополнительный запас не подтверждён.');
      else violations.push({code:'cooling_reserve_insufficient',detail:'Не подтверждён запас охлаждения процессора',context:reserve});
    }
    const caseCompatibility=boardCase(board,enclosure);
    fit('board_case_fit',caseCompatibility);
    if(caseCompatibility!=='yes'&&enclosure.maxMicroAtxBoardWidthMm>0){
      const finding=(caseCompatibility==='review'?unknowns:violations).at(-1);
      finding.context={boardFormFactor:board.formFactor??null,boardWidthMm:board.boardWidthMm??null,
        maxMicroAtxBoardWidthMm:enclosure.maxMicroAtxBoardWidthMm};
    }
    if(liquid)fit('radiator_fit',caseSupportsRadiator(enclosure.radiatorSupport,cooler.radiatorSizeMm));
    else if(!positive(cooler.dimensionsMm?.heightMm)||!positive(enclosure.maxCpuCoolerHeightMm))unknown('cooler_height_unknown','Высота охлаждения');
    else if(cooler.dimensionsMm.heightMm>enclosure.maxCpuCoolerHeightMm)issue('cooler_too_tall','Высота охлаждения');
    fit('cpu_power_connectors',cpuCableFit(board.cpuPowerConnectors,psu.cpuConnectors));
    if(gpu){
      fit('gpu_power_connectors',gpuCableFit(gpu.powerConnectors,psu));
      const powerFinding=[...unknowns,...violations].find(v=>v.code==='gpu_power_connectors');
      if(powerFinding)powerFinding.context={gpuSku:item('gpu').row.skuOver,psuSku:item('psu').row.skuOver,
        gpuPowerConnectors:gpu.powerConnectors??null,psuPcieConnectors:psu.pcieConnectors??null,
        hint:'Check connector kinds, plug counts AND separately documented cable counts. Multiple GPU sockets require the existing validator cable rule; cables:null is unknown, not equal to count. More PSU watts does not resolve missing cables. Inspect another PSU with recorded cables or another GPU, keeping workload and budget constraints. Never invent cables from raw text.'};
      if(!board.pcieX16)unknown('gpu_slot_unknown','Слот PCIe x16');
      if(!positive(gpu.dimensions?.lengthMm)||!positive(enclosure.maxGpuLengthMm))unknown('gpu_length_unknown','Длина GPU');
      else if(gpu.dimensions.lengthMm>enclosure.maxGpuLengthMm)issue('gpu_too_long','Длина GPU');
    }
    const rule=positive(power)?psuPolicy.requirements(gpu,power,driveCount,item('hdd')?.quantity||0):null;
    if(!rule||!positive(psu.ratedPowerW))unknown('psu_power_unknown','Мощность БП');
    else if(!psuPolicy.meets(psu,rule)){
      const rating=rule.grade?' с сертификатом 80 PLUS '+['','Standard','Bronze','Gold'][rule.grade]+' или выше':'';
      if(manualEdit&&psu.ratedPowerW>=rule.watts)
        warnings.push('Рекомендуем блок питания'+rating+'.');
      else issue('psu_insufficient','Нужен блок питания от '+rule.watts+' Вт'+(manualEdit?'':rating)+'.');
    }
    if(!positive(psu.lengthMm)||!positive(enclosure.maxPsuLengthMm))unknown('psu_length_unknown','Длина БП');
    else if(psu.lengthMm>enclosure.maxPsuLengthMm)issue('psu_too_long','Длина БП');
    const formats=Array.isArray(enclosure.psuFormFactors)?enclosure.psuFormFactors:[enclosure.psuFormFactors];
    const format=String(psu.formFactor||'').toUpperCase().match(/ATX|SFX-L|SFX/)?.[0];
    if(!format||!formats.some(Boolean))unknown('psu_format_unknown','Форм-фактор БП');
    else if(!formats.some(v=>String(v).toUpperCase().startsWith(format)))issue('psu_format_mismatch','Форм-фактор БП');
    const m2Drives=[];
    let sataSsds=0;
    for(const drive of drives){
      const {spec,quantity}=drive;
      if(!spec.formFactor||!spec.interface||!positive(spec.capacityGB))unknown('storage_unknown','Интерфейс/форм-фактор SSD');
      else if(/m\.2/i.test(spec.formFactor)){
        for(let i=0;i<quantity;i++)m2Drives.push(spec);
        fit('m2_mount',storageFit(board,spec));
        const mountFinding=[...unknowns,...violations].find(v=>v.code==='m2_mount'&&!v.context);
        if(mountFinding)mountFinding.context={boardSku:item('board').row.skuOver,ssdSku:drive.row.skuOver,
        hint:'Search boards with recordedM2NvmeSizes contains the SSD length (or recordedM2SataSizes for SATA M.2), inspect a documented matching mount, or inspect a SATA 2.5-inch SSD and validate the full build. Do not infer SSD mounting from a Key-E Wi-Fi slot or from the mere presence of M.2.'};
      }else if(/2[.,]5/.test(spec.formFactor)&&/sata/i.test(spec.interface))sataSsds+=quantity;
      else unknown('storage_unsupported','Неподдерживаемый интерфейс SSD');
    }
    if(m2Drives.length&&!Number.isInteger(board.m2Slots))unknown('m2_unknown','Количество слотов M.2');
    const hardDisks=item('hdd')?.quantity??0;
    const sata=sataSsds+hardDisks;
    if(m2Drives.length>=2||m2Drives.length&&sata&&(board.m2SlotDetails||request.buildEngine==='local')){
      const assignment=assignM2Drives(board,m2Drives,{cpuName:cpuRow.product.name,sataDevices:sata});
      if(assignment.blockedSata)issue('sata_shared_with_m2','После установки M.2 остаётся недостаточно портов SATA');
      else fit(m2Drives.length>=2?'two_m2_mounts':'m2_mount',assignment.fit);
    }
    if(request.buildEngine==='local')warnings.push(...storageWarnings(board,m2Drives,cpuRow.product.name,sata));
    if(sata){if(!Number.isInteger(board.sataPorts))unknown('sata_unknown','Порты SATA');else if(board.sataPorts<sata)issue('sata_insufficient','Порты SATA');}
    fit('drive_bays',driveBayFit(enclosure,sataSsds,hardDisks));
    if(item('hdd')){
      const hdd=item('hdd').spec;
      if(!positive(hdd.capacityGB)||!hdd.formFactor||!hdd.interface||!hdd.connection)unknown('hdd_unknown','Ёмкость, интерфейс или форм-фактор HDD');
      else if(!/3[.,]5/.test(hdd.formFactor)||!/sata/i.test(hdd.interface)||!/sata/i.test(hdd.connection))issue('hdd_interface_mismatch','Нужен HDD 3.5 SATA');
      if(preferences.hddCapacityGB&&hdd.capacityGB!==preferences.hddCapacityGB)issue('requested_hdd_capacity','Объём HDD');
    }
    if(fan){
      fit('case_fan_headers',caseFanHeaderFit(fan.spec.connector,fan.quantity,board.fanHeaders,board.usb2Headers));
      const size=Number(String(fan.spec.size||'').match(/\d{2,3}/)?.[0]);
      if(!size||!Array.isArray(enclosure.fanMounts))unknown('fan_mounts_unknown','Крепления вентиляторов');
      else {
        const motors=fansPerUnit(fan.spec,fan.row.product.name);
        const mountingCapacity=request.manualEdit===true?availableAdditionalFanMounts:availableFanMounts;
        const mounts=mountingCapacity(enclosure,size,liquid?cooler.radiatorSizeMm:null);
        if(!motors)unknown('fan_pack_wiring','Количество вентиляторов и схема подключения комплекта');
        else if(mounts===null)unknown('fan_mounts_unknown','Свободные крепления после учёта заводских вентиляторов');
        else if(mounts<fan.quantity*motors)issue('fan_mounts_insufficient','Крепления вентиляторов');
      }
    }
    const minimumFans=requiredCaseFans(enclosure.preinstalledFans,request.purpose);
    if(minimumFans===null)unknown('case_fans_unknown','Штатные вентиляторы корпуса');
    else if((fan?fan.quantity*fansPerUnit(fan.spec,fan.row.product.name):0)<minimumFans)
      issue('case_fans_required',`Для корпуса без штатных вентиляторов требуется корпусное охлаждение, минимум ${minimumFans} шт.`);
    const wiring=coolingWiring(board,cooling.row)(fan?.spec||null,fan?.quantity||0);
    fit('cooling_wiring',wiring.fit);
    if(wiring.fit!=='yes'){
      const finding=[...unknowns,...violations].find(v=>v.code==='cooling_wiring');
      const missingEvidence=[];
      if(wiring.usb2?.fit==='review')missingEvidence.push('board.internalUsbHeaders.usb2_9pin');
      if(!Array.isArray(board.coolingHeaders))missingEvidence.push('board.coolingHeaders');
      else board.coolingHeaders.forEach((h,i)=>{if(!Array.isArray(h.control))missingEvidence.push(`board.coolingHeaders[${i}].control`);if(!Number.isInteger(h.pins))missingEvidence.push(`board.coolingHeaders[${i}].pins`);if(!Number.isFinite(h.max_current_a))missingEvidence.push(`board.coolingHeaders[${i}].max_current_a`);});
      for(const [path,connectors] of [['cooler.fanConnectors',cooler.fanConnectors],
        ...(liquid?[['cooler.pumpConnectors',cooler.pumpConnectors]]:[]),
        ...(fan?[['caseFan.connector',fan.spec.connector]]:[])]){
        if(!Array.isArray(connectors)){missingEvidence.push(path);continue;}
        connectors.forEach((connector,i)=>{
          if(connector.kind==='none')return;
          if(path==='cooler.pumpConnectors'&&connector.kind==='usb2_9pin'&&connector.count>0)return;
          if(!['fan_pwm_4pin','fan_dc_3pin'].includes(connector.kind))missingEvidence.push(`${path}[${i}].kind`);
          if(!Number.isFinite(connector.current_a)||connector.current_a<=0)missingEvidence.push(`${path}[${i}].current_a`);
        });
      }
      const hint='Review missingEvidence for the exact device or motherboard that lacks recorded data. A 4-pin label alone does not confirm control mode or current. Inspect documented alternatives and submit the complete composition for validation. Do not invent values.'
        +(missingEvidence.some(path=>path.startsWith('board.coolingHeaders'))?' Search motherboards using hasRecordedCpuFanHeader eq true for recorded CPU header pins, control and current; this filter does not certify the complete wiring. Changing only the cooler cannot fill missing board fields.':'')
        +(wiring.usb2&&wiring.usb2.fit!=='yes'?' Check documented internal USB 2.0 (9-pin) headers for the AIO display. External USB and other internal USB headers do not satisfy this connection.':'');
      if(finding){
        if(wiring.usb2?.fit==='no')finding.detail=`Для дисплея СЖО нужно ${wiring.usb2.required} внутренних USB 2.0, на плате доступно ${wiring.usb2.available}.`;
        if(wiring.usb2?.fit==='review'&&wiring.fit==='review')finding.detail='Не подтверждено число внутренних разъёмов USB 2.0 для дисплея СЖО';
        finding.context={missingEvidence,hint,
          ...(wiring.usb2?{displayUsb2:wiring.usb2}:{}),
          boardSku:selected.get(C.board).row.skuOver,boardCoolingHeaders:board.coolingHeaders??null,
          coolerFanConnectors:cooler.fanConnectors??null,coolerPumpConnectors:liquid?(cooler.pumpConnectors??null):null};
      }
    }
    if(fan&&wiring.missingLightingHeader&&!manualEdit&&!preferences.skus?.['Охлаждение для корпусов ПК']&&
        !coolingWiring(board,cooling.row)(null,0).missingLightingHeader)
      issue('cooling_lighting_header_missing','Для подсветки не хватает совместимых разъёмов на плате');
    warnings.push(...(wiring.warnings||[]),...frontUsbWarnings(enclosure.frontUsbHeaders,board.internalUsbHeaders,wiring.usb2));
    const parts=[...selected.values(),...drives.slice(1)].map(({row,offer,quantity})=>({skuOver:row.skuOver,category:row.category,name:row.product.name,
      quantity,price:Math.round(offer.price*quantity*100)/100,...bonusPriceForQuantity(offer.bonusPrice,quantity,offer.promotion),...loanPriceForQuantity(offer,quantity),
      supplier:offer.supplier,transferBusinessDays:offer.days}));
    const total=parts.reduce((sum,p)=>sum+Math.round(p.price*100),0)/100;
    const budget=Math.min(request.budget,preferences.maxTotal??Infinity);
    if(total>budget&&manualEdit)warnings.push('Стоимость сборки превышает указанный бюджет.');
    else if(total>budget&&!minimumEstimate)issue('budget_exceeded',`${total} > ${budget}`);
    let schedule;
    try{schedule=scheduleFor(parts);}
    catch{unknown('calendar_unknown','Календарь склада/филиала');}
    return {...result(),total,parts,...(bios?{bios}:{}),coolingAssessment:{...thermal,...(reserve?{reserve}:{})},...(schedule?{schedule}:{})};
  }
  return {snapshotId,organizationId,city,pickupBranch,validate,rejectCandidate};
}
module.exports={createExactBuildValidator,editableQuantity,EDITOR_QUANTITY_LIMIT};
