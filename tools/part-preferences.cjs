'use strict';
const {requestedColorScope}=require('./build-color.cjs');
const {validSku}=require('./catalog-sku.cjs');
const {validateWorkload}=require('./workload-profile.cjs');
const {ssdCapacityFloor}=require('./storage-power-quality.cjs');

const CATEGORIES = [
  'Процессоры', 'Материнские платы', 'Оперативная память', 'Видеокарты',
  'Твердотельные диски (SSD)', 'Жесткие диски 3.5" (для ПК)',
  'Блоки питания', 'Корпуса', 'Кулеры для процессоров',
  'Системы водяного / жидкостного охлаждения (СЖО)', 'Охлаждение для корпусов ПК'
];
const AIR = 'Кулеры для процессоров';
const AIO = 'Системы водяного / жидкостного охлаждения (СЖО)';
const optionalParts={gpu:'Видеокарты',hdd:'Жесткие диски 3.5" (для ПК)',fan:'Охлаждение для корпусов ПК'};
const categoryByType={cpu:'Процессоры',board:'Материнские платы',ram:'Оперативная память',psu:'Блоки питания',
  case:'Корпуса',ssd:'Твердотельные диски (SSD)',cooling:AIR,...optionalParts};
const optionalPreference={gpu:'includeGpu',hdd:'includeHdd',fan:'includeCaseFans'};
const CATEGORY_PATTERN = [
  [/корпусн.*(?:вентилятор|кулер)|вентилятор/i,'Охлаждение для корпусов ПК'],
  [/кулер|охлажден|\bсжо\b|\baio\b/i,AIR],
  [/процессор|\bcpu\b|\bryzen\b|\bcore\s+(?:i[3579]|ultra)/i,'Процессоры'],
  [/материнск|\bmotherboard\b|плат[ау]/i,'Материнские платы'],
  [/оперативн|памят|озу|\bрам\b|\bram\b|\bddr[345]\b/i,'Оперативная память'],
  [/видеокарт|\bgpu\b|\brtx\b|\bradeon\b/i,'Видеокарты'],
  [/(?:^|[^\p{L}])(?:ssd|ссд)(?![\p{L}])|твердотельн/iu,'Твердотельные диски (SSD)'],
  [/\bhdd\b|жестк.*диск/i,'Жесткие диски 3.5" (для ПК)'],
  [/блок.*питан|(?:^|[^\p{L}])(?:бп|псу|psu)(?!\p{L})/iu,'Блоки питания'],
  [/корпус|\bcase\b/i,'Корпуса']
];
const normalized = value => String(value||'').toLocaleLowerCase('ru-RU')
  .replace(/ё/g,'е').replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\s+/g,' ');
const isCheaperRequest = message => /дешев|подешев|эконом|сниз\S*\s+(?:цен|стоим)|уменьш\S*\s+(?:цен|стоим)/i.test(normalized(message));
const isQuietRequest = message => /тише|тихий|тихую|бесшумн|меньше\s+шума|сниз\S*\s+шум/i.test(normalized(message));

// Model-family requests need not reproduce the shop's entire product title.
// Keep every meaningful token; do not fuzzy-match digits or silently choose a variant.
const searchText=value=>normalized(String(value||'').replace(/(\d+(?:[.,]\d+)?)\s*(тб|tb|гб|gb)(?![\p{L}])/giu,
  (_,n,u)=>` ${Number(n.replace(',','.'))* (/^(тб|tb)$/i.test(u)?1000:1)}gb `));
function modelQueryTokens(value){
  return searchText(value).split(' ').filter(t=>t&&!/^(?:замен\S*|постав\S*|установ\S*|добав\S*|помен\S*|хочу|нужен|нужна|нужно|нужны|пожалуйста|на|мне|в|сборку|объем\S*|емкост\S*|ssd|ссд|диск|накопител\S*|твердотельн\S*|процессор|видеокарт\S*|кулер|оперативн\S*|память|озу|ram)$/u.test(t));
}
function partChangeErrorPayload(error){
  return {error:error.message,...(error.candidates?{candidates:error.candidates,reasons:error.reasons||[
    'Найдено несколько исполнений. Уточните вариант или артикул; это ещё не проверка совместимости со сборкой.',
    ...error.candidates.map(candidateLine)
  ]}:{})};
}
const candidate=row=>({skuOver:row.skuOver,name:row.product?.name||row.component?.officialModel||row.skuOver,
  article:row.product?.article||null,category:row.category,price:row.offer.price});
const candidateLine=c=>`${c.name} — ${c.price} ₸; артикул ${c.article||c.skuOver}`;
function searchReplacementCatalog(query,inventory){
  const category=CATEGORY_PATTERN.find(([pattern])=>pattern.test(query))?.[1];
  const tokens=modelQueryTokens(query).filter(token=>!/^(?:найти|найди|поиск)$/u.test(token));
  return inventory.filter(row=>!category||row.category===category||(category===AIR&&row.category===AIO))
    .map(row=>{
      const text=new Set(searchText([row.skuOver,row.product?.article,row.product?.name].filter(Boolean).join(' ')).split(' '));
      const capacity=row.component?.facts?.solidStateDriveSpecifications?.value?.capacityGB;
      const score=tokens.filter(token=>text.has(token)||
        /^\d+gb$/.test(token)&&Number.isFinite(capacity)&&ssdCapacityFloor(capacity)===ssdCapacityFloor(Number(token.slice(0,-2)))).length;
      return {row,score};
    })
    .filter(item=>item.score>0||category&&tokens.length===0)
    .sort((a,b)=>b.score-a.score||a.row.offer.price-b.row.offer.price)
    .slice(0,8).map(({row})=>{
      const item=candidate(row);
      return {...item,name:item.name.slice(0,160),article:item.article?.slice(0,120)??null};
    });
}
function checkSsdChange(matches,inventory,currentBuild){
  const boardPart=currentBuild?.parts?.find(p=>p.category==='Материнские платы');
  const boardRow=boardPart&&inventory.find(r=>r.skuOver===boardPart.skuOver);
  const board=boardRow?.component?.facts?.motherboardSpecifications?.value;
  if(!board||!matches.length||matches.some(r=>r.category!=='Твердотельные диски (SSD)'))return;
  // Lazy import: pc-builder also uses preference validation.
  const {m2MountFit}=require('./pc-builder.cjs');
  const spec=r=>r.component?.facts?.solidStateDriveSpecifications?.value;
  const fit=r=>/m[.]2/i.test(spec(r)?.formFactor||'')?m2MountFit(board,spec(r)):'review';
  if(matches.every(r=>fit(r)==='yes'))return;
  if(matches.length===1&&!/m[.]2/i.test(spec(matches[0])?.formFactor||''))return;
  const safe=matches.filter(r=>fit(r)==='yes');
  const exact=matches.length===1?matches[0]:null;
  let suggestions=safe;
  if(exact){
    const tokens=new Set(searchText(exact.product?.name).split(' '));
    const relevance=r=>searchText(r.product?.name).split(' ').filter(t=>tokens.has(t)&&/[a-z]/.test(t)).length;
    suggestions=inventory.filter(r=>r.category===exact.category&&spec(r)?.capacityGB===spec(exact)?.capacityGB&&fit(r)==='yes')
      .sort((a,b)=>relevance(b)-relevance(a)||a.offer.price-b.offer.price).slice(0,1);
  }
  const code=exact?(fit(exact)==='no'?'part_request_incompatible':'part_request_needs_review'):'part_request_options';
  const error=Error(code);
  error.candidates=suggestions.map(candidate);
  error.reasons=[exact
    ? `${candidate(exact).name}: ${fit(exact)==='no'?'размер или интерфейс этого SSD не поддерживается текущей платой':'крепление этого SSD не подтверждено для текущей платы'} ${boardRow.product?.name||boardPart.name||boardRow.skuOver}.`
    : 'Для текущей платы сначала предлагаем варианты с подтверждённым креплением и интерфейсом SSD.',
    ...(suggestions.length?['Подтвердите подходящий вариант. После согласия проверим весь состав и итоговую цену.',...error.candidates.map(candidateLine)]
      :['Подходящих вариантов с подтверждённым креплением в доступном каталоге не найдено. Можно обсудить другой SSD или изменение платформы.'])];
  throw error;
}

function validatePartPreferences(value) {
  if(value==null)return {coolerType:null,skus:{}};
  if(!value||typeof value!=='object'||Array.isArray(value)||
      ![null,'air','aio'].includes(value.coolerType??null)||
      !value.skus||typeof value.skus!=='object'||Array.isArray(value.skus))throw Error('invalid_part_preferences');
  const skus={};
  for(const [category,sku] of Object.entries(value.skus)){
    if(!CATEGORIES.includes(category)||!validSku(sku))
      throw Error('invalid_part_preferences');
    skus[category]=sku;
  }
  const result={coolerType:value.coolerType??null,skus};
  if(value.minimumCost===true)result.minimumCost=true;
  if(value.memoryLayout!=null){
    const {modules,eachGB,type}=value.memoryLayout;
    if(!Number.isInteger(modules)||modules<1||modules>8||!Number.isInteger(eachGB)||eachGB<1||eachGB>256||
       ![null,'DDR3','DDR4','DDR5'].includes(type))throw Error('invalid_part_preferences');
    result.memoryLayout={modules,eachGB,type};
  }
  if(value.allowSataSsd!==undefined){
    if(typeof value.allowSataSsd!=='boolean')throw Error('invalid_part_preferences');
    result.allowSataSsd=value.allowSataSsd;
  }
  if(value.workloadProfile!=null)result.workloadProfile=validateWorkload(value.workloadProfile);
  if(value.workloadGpu!=null){
    const gpu=value.workloadGpu;
    if(!gpu||typeof gpu!=='object'||Array.isArray(gpu)||
       !['not_required','preferred','required'].includes(gpu.mode)||
       !Number.isInteger(gpu.minVramGB)||gpu.minVramGB<0||gpu.minVramGB>192||
       ![null,'cuda'].includes(gpu.technology))throw Error('invalid_part_preferences');
    if(gpu.mode==='not_required'&&(gpu.minVramGB||gpu.technology))throw Error('invalid_part_preferences');
    result.workloadGpu={mode:gpu.mode,minVramGB:gpu.minVramGB,technology:gpu.technology};
  }
  if(value.gamingResolution!==undefined){
    if(!['1080p','1440p','4K','unknown'].includes(value.gamingResolution))
      throw Error('invalid_part_preferences');
    result.gamingResolution=value.gamingResolution;
  }
  if(value.platformPreference!==undefined){
    if(!['AM4','AM5','LGA1700','LGA1851'].includes(value.platformPreference))
      throw Error('invalid_part_preferences');
    result.platformPreference=value.platformPreference;
  }
  if(value.colorPreference!==undefined){
    if(value.colorPreference!=='white')throw Error('invalid_part_preferences');
    result.colorPreference='white';
  }
  if(value.colorScope!==undefined){
    if(value.colorPreference!=='white'||!['case','visible','strict'].includes(value.colorScope))throw Error('invalid_part_preferences');
    result.colorScope=value.colorScope;
  }
  if(value.minMemoryGB!==undefined){
    if(!Number.isInteger(value.minMemoryGB)||value.minMemoryGB<8||value.minMemoryGB>128)
      throw Error('invalid_part_preferences');
    result.minMemoryGB=value.minMemoryGB;
  }
  for(const key of ['includeGpu','includeHdd','includeCaseFans','urgent','localStock']){
    if(value[key]!==undefined){
      if(typeof value[key]!=='boolean')throw Error('invalid_part_preferences');
      result[key]=value[key];
    }
  }
  if(value.maxTotal!==undefined){
    if(!Number.isSafeInteger(value.maxTotal)||value.maxTotal<1)throw Error('invalid_part_preferences');
    result.maxTotal=value.maxTotal;
  }
  for(const key of ['ssdCapacityGB','secondSsdCapacityGB','hddCapacityGB'])if(value[key]!==undefined){
    if(!Number.isSafeInteger(value[key])||value[key]<1||value[key]>100000)throw Error('invalid_part_preferences');
    result[key]=value[key];
  }
  if(value.ssdCount!==undefined){
    if(value.ssdCount!==2)throw Error('invalid_part_preferences');
    result.ssdCount=value.ssdCount;
  }
  if(value.partPriceLimits!==undefined){
    if(!value.partPriceLimits||typeof value.partPriceLimits!=='object'||Array.isArray(value.partPriceLimits))throw Error('invalid_part_preferences');
    const limits={};
    for(const [category,price] of Object.entries(value.partPriceLimits)){
      if(!CATEGORIES.includes(category)||!Number.isSafeInteger(price)||price<1)throw Error('invalid_part_preferences');
      limits[category]=price;
    }
    result.partPriceLimits=limits;
  }
  for(const key of ['maxCoolerNoiseDba','maxFanNoiseDba']){
    if(value[key]!==undefined){
      if(typeof value[key]!=='number'||!Number.isFinite(value[key])||value[key]<=10||value[key]>80)
        throw Error('invalid_part_preferences');
      result[key]=value[key];
    }
  }
  if(value.cheaperThan!==undefined){
    if(!value.cheaperThan||typeof value.cheaperThan!=='object'||Array.isArray(value.cheaperThan))
      throw Error('invalid_part_preferences');
    const cheaperThan={};
    for(const [category,price] of Object.entries(value.cheaperThan)){
      if(!CATEGORIES.includes(category)||!Number.isSafeInteger(price)||price<1)
        throw Error('invalid_part_preferences');
      cheaperThan[category]=price;
    }
    result.cheaperThan=cheaperThan;
  }
  return result;
}

function resolvePartChange(message,inventory,current,currentBuild=null) {
  // Only the interactive Mini App has the dialogue parser mounted.
  const {requestsLargerSsd,catalogBuildChange,componentPriceLimit,componentTypes,splitPartChanges}=require('../app/build-intake.js');
  const preferences=validatePartPreferences(current);
  const text=normalized(message);
  if(!text||text.length>500)throw Error('invalid_part_request');
  const clauses=splitPartChanges(message);
  if(clauses.length>1){
    let next=preferences,maxTotal;
    for(const [index,clause] of clauses.entries()){
      try{next=resolvePartChange(clause,inventory,next,currentBuild);}
      catch(error){
        const cap=componentPriceLimit(clause);
        if(error.candidates)error.candidates=error.candidates.map(candidate=>{
          const category=candidate.category||categoryByType[componentTypes(clause)[0]];
          const choice=candidate.changeRequest||`Заменить ${category} на ${candidate.skuOver}${cap?` до ${cap.value} ₸`:''}`;
          return {...candidate,changeRequest:clauses.map((item,i)=>i===index?choice:item).join('; ')};
        });
        throw error;
      }
      if(next.maxTotal!==undefined)maxTotal=Math.min(maxTotal??Infinity,next.maxTotal);
    }
    return {...next,...(maxTotal!==undefined?{maxTotal}:{})};
  }
  const limit=componentPriceLimit(message);
  if(limit){
    const category=categoryByType[limit.type];
    const constrained={...preferences,partPriceLimits:{...preferences.partPriceLimits,[category]:limit.value}};
    if(/^(?:(?:хочу|нужен|подбери(?:те)?|постав(?:ь|ьте))\s+)?(?:ssd|ссд|накопитель|видеокарт[ау]|корпус|бп|блок питания|(?:оперативная )?память|озу|hdd|кулер)[.!?]?$/iu.test(limit.text.trim())){
      delete constrained.skus[category];
      return constrained;
    }
    try{return resolvePartChange(limit.text,inventory,constrained,currentBuild);}
    catch(error){
      if(error.candidates)error.candidates=error.candidates.map(candidate=>({...candidate,
        changeRequest:`Заменить ${candidate.category||category} на ${candidate.skuOver} до ${limit.value} ₸`}));
      throw error;
    }
  }
  const direct=catalogBuildChange(message);
  if(direct?.fasterCpu){
    if(!currentBuild?.parts?.some(part=>part.category==='Процессоры'))throw Error('faster_cpu_baseline_unknown');
    delete preferences.skus['Процессоры'];
    return preferences;
  }
  if(direct?.optionalPart){
    const category=optionalParts[direct.optionalPart];
    const next={...preferences,[optionalPreference[direct.optionalPart]]:direct.include};
    delete next.maxTotal;
    if(!direct.include){delete next.skus[category];if(direct.optionalPart==='hdd')delete next.hddCapacityGB;}
    else if(direct.optionalPart==='hdd'){
      const capacity=searchText(message).match(/\b(\d+)gb\b/)?.[1];
      if(capacity)next.hddCapacityGB=Number(capacity);
    }
    return next;
  }
  if(direct?.swapCase){delete preferences.skus['Корпуса'];return preferences;}
  if(direct?.ssdCount){
    const next={...preferences};
    if(direct.ssdCount===2){
      next.ssdCount=2;
      if(direct.ssdCapacityGB)next.secondSsdCapacityGB=direct.ssdCapacityGB;
    }
    if(direct.ssdCapacityGB&&(direct.ssdCount!==2||direct.bothSsds)){
      next.ssdCapacityGB=direct.ssdCapacityGB;
      delete next.skus[categoryByType.ssd];
    }
    return validatePartPreferences(next);
  }
  if(direct?.minMemoryGB!==undefined){
    const {minMemoryGB}=direct;
    if(minMemoryGB<8||minMemoryGB>128)throw Error('invalid_memory_request');
    const {maxTotal,...next}=preferences;
    delete next.skus['Оперативная память'];
    return {...next,minMemoryGB};
  }
  if(requestsLargerSsd(message)||direct?.largerSsd){
    const category='Твердотельные диски (SSD)';
    const boardPart=currentBuild?.parts?.find(part=>part.category==='Материнские платы');
    const drivePart=currentBuild?.parts?.find(part=>part.category===category);
    const board=inventory.find(row=>row.skuOver===boardPart?.skuOver)?.component?.facts?.motherboardSpecifications?.value;
    const capacity=row=>row?.component?.facts?.solidStateDriveSpecifications?.value?.capacityGB;
    const currentCapacity=capacity(inventory.find(row=>row.skuOver===drivePart?.skuOver));
    if(!board||!Number.isFinite(currentCapacity))throw Error('larger_ssd_baseline_unknown');
    const {m2MountFit}=require('./pc-builder.cjs');
    const selected=inventory.filter(row=>row.category===category&&
      ssdCapacityFloor(capacity(row))>ssdCapacityFloor(currentCapacity)&&
      m2MountFit(board,row.component.facts.solidStateDriveSpecifications.value)==='yes')
      .sort((a,b)=>ssdCapacityFloor(capacity(a))-ssdCapacityFloor(capacity(b))||a.offer.price-b.offer.price)[0];
    if(!selected)throw Error('larger_ssd_unavailable');
    const {maxTotal,ssdCapacityGB, ...next}=preferences;
    const cheaperThan={...preferences.cheaperThan};
    delete cheaperThan[category];
    return {...next,cheaperThan,skus:{...preferences.skus,[category]:selected.skuOver}};
  }
  const colorScope=direct?.colorScope||requestedColorScope(text);
  if(colorScope){
    const next={...preferences,colorPreference:'white',colorScope};delete next.maxTotal;
    if(direct?.colorScope)delete next.skus['Корпуса'];
    return next;
  }
  if(isQuietRequest(text)){
    if(!currentBuild||!Array.isArray(currentBuild.parts))throw Error('quiet_build_unavailable');
    const wantsCaseFan=/корпусн|вентилятор/i.test(text);
    const caseFan=currentBuild.parts.find(part=>part.category==='Охлаждение для корпусов ПК');
    const cooler=currentBuild.parts.find(part=>part.category===AIR||part.category===AIO);
    const original=wantsCaseFan?caseFan:(caseFan&&!/кулер|сжо|процессор/i.test(text)?caseFan:cooler);
    const row=original&&inventory.find(item=>item.skuOver===original.skuOver&&item.category===original.category);
    const baseline=row?.component?.facts?.[original.category==='Охлаждение для корпусов ПК'
      ? 'caseFanSpecifications':'cpuCoolerSpecifications']?.value?.noiseDba;
    if(!Number.isFinite(baseline)||baseline<=10||baseline>80)throw Error('quiet_baseline_unknown');
    const skus={...preferences.skus};
    const next={...preferences,skus};
    if(original.category==='Охлаждение для корпусов ПК'){
      delete skus[original.category];
      const enclosure=currentBuild.parts.find(part=>part.category==='Корпуса');
      if(enclosure)skus['Корпуса']=enclosure.skuOver;
      next.includeCaseFans=true;
      next.maxFanNoiseDba=baseline;
    }else{
      delete skus[AIR];delete skus[AIO];
      next.coolerType=null;
      next.maxCoolerNoiseDba=baseline;
    }
    return next;
  }
  if(isCheaperRequest(text)){
    const category=CATEGORY_PATTERN.find(([pattern])=>pattern.test(text))?.[1];
    if(!category)throw Error('cheaper_category_required');
    if(!currentBuild||!Array.isArray(currentBuild.parts)||!Number.isFinite(currentBuild.total))
      throw Error('cheaper_build_unavailable');
    const original=currentBuild.parts.find(part=>part.category===category ||
      (category===AIR&&part.category===AIO));
    if(!original)throw Error('cheaper_part_not_in_build');
    const previousPrice=Math.floor(original.price/original.quantity);
    if(previousPrice<2||currentBuild.total<2)throw Error('cheaper_part_unavailable');
    const skus={...preferences.skus};
    delete skus[category];
    if(category===AIR){delete skus[AIR];delete skus[AIO];}
    const cheaperThan={...(preferences.cheaperThan||{}),[original.category]:previousPrice};
    const keepMemory=category===categoryByType.ram&&searchText(message).match(/(?:остав\p{L}*|сохрани\p{L}*|не меньше)\s+(\d+)gb/u);
    return {...preferences,skus,coolerType:category===AIR?null:preferences.coolerType,
      ...(keepMemory?{minMemoryGB:Number(keepMemory[1])}:{}),
      cheaperThan,maxTotal:Math.floor(currentBuild.total-1)};
  }
  const target=text.includes(' на ')?text.slice(text.lastIndexOf(' на ')+4):text;
  const cooling=direct?.cooling||/кулер|охлажден|сжо|\baio\b/.test(text);
  const avoidingAio=/без\s+(?:сжо|жидкостн|водян)|не\s+хочу\s+(?:сжо|жидкостн|водян)|убер\S*\s+сжо/.test(text);
  const air=avoidingAio||/воздушн|башн|\bair\b/.test(target);
  const aio=!avoidingAio&&/жидкостн|водян|сжо|\baio\b/.test(target);
  const requestedCapacities=searchText(target).match(/\b\d+(?:[.,]\d+)?gb\b/g)||[];
  const matchesSsdCapacity=(row,token)=>{
    const actual=row.component?.facts?.solidStateDriveSpecifications?.value?.capacityGB;
    const requested=Number(token.slice(0,-2));
    return Number.isFinite(actual)&&ssdCapacityFloor(actual)===ssdCapacityFloor(requested);
  };
  const hasRequestedCapacity=row=>{
    const tokens=new Set(searchText([row.product?.name,row.component?.officialModel].filter(Boolean).join(' ')).split(' '));
    return requestedCapacities.every(c=>row.category==='Твердотельные диски (SSD)'&&matchesSsdCapacity(row,c)||tokens.has(c));
  };
  const mentions=inventory.filter(row=>{
    if(!hasRequestedCapacity(row))return false;
    const model=row.component?.officialModel;
    const modelTail=typeof model==='string'?model.trim().split(/\s+/).slice(1).join(' '):null;
    const names=[row.skuOver,row.product?.article,model,modelTail,row.product?.name]
      .filter(value=>typeof value==='string'&&normalized(value).length>=4);
    return names.some(value=>{
      const needle=normalized(value);
      return (` ${target} `).includes(` ${needle} `);
    });
  });
  const queryTokens=modelQueryTokens(target);
  const expectedCategory=CATEGORY_PATTERN.find(([pattern])=>pattern.test(message))?.[1];
  const capacityOnly=expectedCategory==='Твердотельные диски (SSD)'&&queryTokens.length===1&&/^\d+gb$/.test(queryTokens[0]);
  const tokenMatches=!mentions.length&&queryTokens.length?inventory.filter(row=>{
    if(expectedCategory&&row.category!==expectedCategory&&!(expectedCategory===AIR&&row.category===AIO))return false;
    if(capacityOnly)return matchesSsdCapacity(row,queryTokens[0]);
    const haystack=new Set(searchText([row.skuOver,row.product?.article,row.component?.officialModel,row.product?.name].filter(Boolean).join(' ')).split(' '));
    return queryTokens.every(token=>haystack.has(token)||
      row.category==='Твердотельные диски (SSD)'&&requestedCapacities.includes(token)&&matchesSsdCapacity(row,token));
  }):[];
  const unique=[...new Map([...mentions,...tokenMatches].map(row=>[row.skuOver,row])).values()];
  checkSsdChange(unique,inventory,currentBuild);
  if(unique.length>1){
    const error=Error('part_request_ambiguous');
    error.candidates=unique.slice(0,8).map(candidate);
    throw error;
  }
  if(!unique.length){
    const next={...preferences};
    const sata=require('./ssd-preference.cjs').requestedSataSsd(message);
    let changed=sata!==undefined;
    if(changed){
      next.allowSataSsd=sata;
      if(!sata)delete next.skus['Твердотельные диски (SSD)'];
    }
    if(/(?:добав|постав|установ|хочу|нужн).{0,50}(?:видеокарт|\bgpu\b|\brtx\b)/i.test(text)){
      next.includeGpu=true;changed=true;
    }
    if(/(?:добав|постав|установ|хочу|нужен|нужны).{0,50}(?:\bhdd\b|жестк\S*\s+диск)/i.test(text)){
      next.includeHdd=true;changed=true;
    }
    if(/(?:добав|постав|установ|хочу|нужен|нужны).{0,50}(?:вентилятор|корпусн\S*\s+кулер)/i.test(text)){
      next.includeCaseFans=true;changed=true;
    }
    const memory=/\b(\d{1,3})\s*(?:гб|gb)\s*(?:оперативн\S*\s+)?(?:памят|озу|ram)?|(?:оперативн\S*\s+)?(?:памят|озу|ram).{0,20}?\b(\d{1,3})\s*(?:гб|gb)/i.exec(text);
    if((memory&&/(?:оперативн|памят|озу|\bram\b)/i.test(text))||
       /(?:больш|увелич|добав|постав|хочу|нужн).{0,35}(?:оперативн|памят|озу|\bram\b)/i.test(text)||
       /(?:оперативн|памят|озу|\bram\b).{0,35}(?:больш|увелич)/i.test(text)){
      const explicit=memory&&Number(memory[1]||memory[2]);
      const requested=explicit||Math.min(128,Math.max(32,(preferences.minMemoryGB||16)*2));
      if(requested<8||requested>128)throw Error('invalid_memory_request');
      next.minMemoryGB=requested;changed=true;
    }
    if(changed){delete next.maxTotal;return next;}
  }
  if(!unique.length&&cooling&&air!==aio){
    const coolerType=air?'air':'aio';
    const skus={...preferences.skus};
    delete skus[AIR];delete skus[AIO];
    const next={...preferences,coolerType,skus};delete next.maxTotal;return next;
  }
  if(!unique.length&&cooling&&!air&&!aio)throw Error('cooler_type_required');
  if(!unique.length)throw Error('part_request_not_found');
  const row=unique[0];
  const expected=CATEGORY_PATTERN.find(([pattern])=>pattern.test(message))?.[1];
  if(expected&&expected!==row.category&&
      !(expected===AIR&&row.category===AIO))throw Error('part_request_category_mismatch');
  const skus={...preferences.skus,[row.category]:row.skuOver};
  const cheaperThan={...(preferences.cheaperThan||{})};
  delete cheaperThan[row.category];
  if(row.category===AIR||row.category===AIO){
    delete skus[row.category===AIR?AIO:AIR];
    delete cheaperThan[AIR];delete cheaperThan[AIO];
    const next={...preferences,coolerType:row.category===AIR?'air':'aio',skus,cheaperThan};
    delete next.maxTotal;return next;
  }
  const next={...preferences,skus,cheaperThan};delete next.maxTotal;return next;
}

module.exports={validatePartPreferences,resolvePartChange,isCheaperRequest,isQuietRequest,partChangeErrorPayload,searchReplacementCatalog,AIR,AIO};
