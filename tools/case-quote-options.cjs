'use strict';
const {transferPriority}=require('./organization-logistics.cjs');
const {createExactBuildValidator}=require('./exact-build-validator.cjs');
const {caseFanOptions,fanCategory}=require('./case-fan-options.cjs');
const {requiredCaseFans,fansPerUnit}=require('./case-airflow.cjs');
const {isCooler}=require('./cooler-load-evidence.cjs');
const {buildAdvantages,memoryTradeoff}=require('./build-advantages.cjs');
const {consultantPoints,storageUpgrade,capacityUpgrade}=require('./customer-advice.cjs');
const {urgencyDetails}=require('./urgent-build.cjs');
const {partKey}=require('./customer-offer-comparison.cjs');
const {colorCategories,colorIssue}=require('./build-color.cjs');

const enclosure='Корпуса';
const CASE_MENU_VERSION=4;
const appearanceLabels={mesh:'Сетчатый',panoramic:'Панорамный',compact:'Компактный',vented:'С вентиляционными секциями',
  combined:'С комбинированной передней панелью',solid:'Со сплошной панелью',other:'Другой корпус'};

function requestedArgbPanoramicCase(tasks){
  const text=String(tasks||'').toLowerCase().replace(/ё/g,'е');
  return /аквариум|панорамн/u.test(text)&&/\ba[ -]?rgb\b|аргб|адресн\p{L}*\s+подсвет/u.test(text)&&
    !/без\s+(?:a[ -]?rgb|аргб|подсвет|аквариум)|(?:аквариум|панорамный корпус)\s+не\s+нуж/u.test(text);
}

function matchesRequestedStyle(meta,requested){
  return requested&&meta?.kind==='panoramic'&&/\ba[ -]?rgb\b/i.test(meta.installedFans||'');
}

function appearance(row){
  const s=row?.component?.facts?.caseSpecifications?.value;
  if(!s)return null;
  const dimensions=[s.widthMm,s.heightMm,s.depthMm];
  const kind=s.frontPanel==='Сетка'?'mesh':
    s.frontPanel==='Стекло'&&s.sidePanel==='Стекло'?'panoramic':
    s.frontPanel==='Комбинированная'?'combined':
    s.frontPanel==='Перфорированная'?'vented':null;
  return {sku:row.skuOver,name:row.product.name,kind,frontPanel:s.frontPanel,sidePanel:s.sidePanel,
    dimensions:dimensions.every(n=>Number.isFinite(n)&&n>0)?dimensions:null,
    installedFans:s.preinstalledFans};
}

const volume=meta=>meta?.dimensions?.reduce((a,b)=>a*b,1)??Infinity;
const casePart=parts=>parts.find(part=>part.category===enclosure);

function installedFanCount(layout){
  const text=String(layout||'').trim();
  if(requiredCaseFans(text,'Для игр')>0)return 0;
  const simple=text.match(/^([1-9]\d*)\s*(?:шт\.?|fans?)?$/i);
  if(simple)return Number(simple[1]);
  if(/\b(?:or|optional|up to|not included)\b|или|опциональ|до\s+\d/iu.test(text))return null;
  const counts=[...text.matchAll(/\b([1-9]\d*)\s*[xх×]\s*\d{2,3}\b/giu)].map(match=>Number(match[1]));
  return counts.length?counts.reduce((sum,count)=>sum+count,0):null;
}

function caseUpgradeBenefits(before,after,oldParts,newParts,{creative,board,index}){
  const benefits=[];
  const fanCount=(spec,parts)=>{
    const bundled=installedFanCount(spec.preinstalledFans);
    if(bundled===null)return null;
    const added=parts.find(part=>part.category===fanCategory);
    if(!added)return bundled;
    const fan=index.get(added.skuOver);
    const motors=fan&&fansPerUnit(fan.component?.facts?.caseFanSpecifications?.value,fan.product.name);
    return motors?bundled+motors*added.quantity:null;
  };
  if(creative){
    const usbC=spec=>spec.frontUsbHeaders?.find?.(port=>port.kind==='usb_c_type_e')?.count??0;
    if(Array.isArray(before.frontUsbHeaders)&&usbC(after)>usbC(before)&&
       board.internalUsbHeaders?.some?.(port=>port.kind==='usb_c_type_e'&&port.count>=usbC(after)))
      benefits.push(usbC(before)?'Больше передних портов USB‑C':'Передний USB‑C');
    if(Number.isInteger(before.driveBays35)&&Number.isInteger(after.driveBays35)&&after.driveBays35>before.driveBays35)
      benefits.push(`Отсеков 3,5″ — до ${after.driveBays35} вместо ${before.driveBays35}`);
    if(Number.isInteger(before.driveBays25)&&Number.isInteger(after.driveBays25)&&after.driveBays25>before.driveBays25)
      benefits.push(`Отсеков 2,5″ — до ${after.driveBays25} вместо ${before.driveBays25}`);
  }
  const oldCount=fanCount(before,oldParts),newCount=fanCount(after,newParts);
  if(oldCount!==null&&newCount!==null&&newCount>oldCount)
    benefits.push(`Вентиляторов в сборке — ${newCount} вместо ${oldCount}`);
  if(before.frontPanel&&before.frontPanel!=='Сетка'&&after.frontPanel==='Сетка')
    benefits.push('Сетчатая передняя панель');
  return benefits.slice(0,2);
}

// Compare complete quotes, including any fans required for airflow.
function gamingCases(group,initial,ceiling,minimum){
  const {build,original}=group;
  const price=c=>c.original?build.total:c.checked.total;
  const meta=c=>c.original?initial:c.meta;
  const glass=c=>meta(c).sidePanel==='Стекло';
  const equipped=c=>c.original?!build.parts.some(p=>p.category===fanCategory):c.equipped;
  const cooling=c=>equipped(c)&&installedFanCount(meta(c).installedFans)>=3;
  const argb=c=>/\ba[ -]?rgb\b/i.test(meta(c).installedFans||'');
  const choices=[original,...group.candidates.filter(c=>c.checked.schedule.readyDate<=build.readyDate&&price(c)<=ceiling)];
  const cheap=(a,b)=>price(a)-price(b);
  const lowest=choices.slice().sort(cheap)[0];
  const cap=price(lowest)+Math.min(15000,price(lowest)*.03);
  const score=c=>8*cooling(c)+4*equipped(c)+2*argb(c)+Number(c.kind==='panoramic');
  const styled=choices.filter(glass).sort((a,b)=>score(b)-score(a)||cheap(a,b));
  const preferred=styled.find(c=>price(c)<=cap);
  const main=minimum?original:preferred||lowest;
  const alternatives=styled.filter(c=>c!==main);
  if(minimum||!preferred)alternatives.sort(cheap);
  const selected=main.original?build.caseAppearance:main.meta;
  selected.gamingPreferred=true;
  if(cooling(main))selected.preferredCooling=true;
  group.ranked=[main,...alternatives];
}

function caseChoices(build,context){
  const {scope,data,searchData=data,branch,urgencyPlan,preserveCase=false,preferCooling=false}=context;
  const {city,request}=scope;
  const requestedStyle=requestedArgbPanoramicCase(request.tasks);
  const main=casePart(build.parts);
  const original={sku:main?.skuOver??Symbol(),original:true,kind:build.caseAppearance?.kind,
    matchesRequestedStyle:matchesRequestedStyle(build.caseAppearance,requestedStyle)};
  const group={build,original,candidates:[],requestedStyle};
  if(original.matchesRequestedStyle)
    group.build={...build,caseAppearance:{...build.caseAppearance,matchesRequestedStyle:true}};
  if(build.minimumEstimate||build.overBudget)return group;
  const pinned=request.partPreferences?.skus?.[enclosure];
  const policy=context.optimizeOffice&&!preserveCase&&!build.manualEdit&&build.readyDate&&
    require('./office-pair.cjs').officePolicy(request);
  if(pinned&&!policy)return group;
  const source=searchData.getBuildCandidates(city,branch.code);
  const index=new Map(source.map(row=>[row.skuOver,row]));
  const initial=appearance(index.get(main?.skuOver));
  if(!initial)return group;
  original.kind=initial.kind;
  original.matchesRequestedStyle=matchesRequestedStyle(initial,requestedStyle);
  group.build={...build,caseAppearance:{...initial,branchCode:branch.code,
    ...(original.matchesRequestedStyle?{matchesRequestedStyle:true}:{}),
    ...(build.caseAppearance?.verifiedSwap?{verifiedSwap:true}:{})}};
  const boardPart=build.parts.find(p=>p.category==='Материнские платы');
  const coolerPart=build.parts.find(p=>isCooler(p.category));
  const board=index.get(boardPart?.skuOver)?.component?.facts?.motherboardSpecifications?.value;
  const cooler=index.get(coolerPart?.skuOver)?.component?.facts?.cpuCoolerSpecifications?.value;
  if(!board||!cooler||!build.pickupOptions?.some(target=>target.code===branch.code))return group;
  const remaining=build.parts.filter(p=>p.category!==enclosure&&p.category!==fanCategory);
  const fixedPrice=remaining.reduce((sum,p)=>sum+p.price,0);
  const parts=remaining.map(({skuOver,quantity})=>({skuOver,quantity}));
  const fanRows=source.filter(r=>r.category===fanCategory).map(r=>({
    skuOver:r.skuOver,name:r.product.name,stock:r.offer.quantity,price:r.offer.price,largerOffers:r.largerOffers,
    specifications:r.component?.facts?.caseFanSpecifications?.value}));
  const minimum=request.partPreferences?.minimumCost===true&&build.purpose==='Для игр';
  const openMinimum=minimum&&(request.priceSearch?.customerLimit===null||request.budget===Number.MAX_SAFE_INTEGER);
  const ceiling=Math.min(openMinimum?Number.MAX_SAFE_INTEGER:build.effectiveBudget??build.budget,request.partPreferences?.maxTotal||Infinity);
  const validators=new Map();
  function check(code,parts){
    if(!validators.has(code))validators.set(code,createExactBuildValidator({...scope,request:openMinimum?{...request,budget:ceiling}:request,pickupBranch:code,localData:searchData}));
    const validator=validators.get(code);
    return validator.validate({snapshotId:validator.snapshotId,parts});
  }
  const bySku=new Map(data.getBuildCandidates(city,branch.code).map(row=>[row.skuOver,row]));
  group.quote=({meta,checked,candidate,kind,matchesRequestedStyle},upgrade=null)=>{
    const pickupOptions=[];
    for(const target of build.pickupOptions||[]){
      const result=target.code===branch.code?checked:check(target.code,candidate);
      if(!result.ok||!result.warnings.every(w=>build.warnings?.includes(w)))continue;
      if(upgrade&&target.code!==branch.code){
        const base=upgrade.from.pickupOptions.find(option=>option.code===target.code);
        if(!base||result.schedule.readyDate!==base.readyDate||result.total<=base.total||result.total>ceiling)continue;
      }
      pickupOptions.push({...target,total:result.total,...result.schedule,
        maxTransferBusinessDays:Math.max(...result.parts.map(p=>p.transferBusinessDays))});
    }
    const {city,purpose,tasks,budget,effectiveBudget,createdAt,expiresAt,rulesVersion,assemblyFree,
      priceValidDays,comparisonVersion,buildEngine,urgent,fpsEstimate,memoryTradeoff,catalogFallback,catalogTradeoff,offerRole,gameBenchmark,paymentPricing,budgetPayment,deliveryPriority}=build;
    const expanded=checked.parts.map(part=>({...part,productUrl:bySku.get(part.skuOver)?.product.productUrl||null,
      ...(urgencyPlan?{inCity:index.get(part.skuOver)?.offer.local===true}:{})}));
    return {city,purpose,tasks,budget,effectiveBudget,createdAt,expiresAt,rulesVersion,assemblyFree,
      priceValidDays,comparisonVersion,buildEngine,urgent,fpsEstimate,memoryTradeoff,catalogFallback,catalogTradeoff,offerRole,total:checked.total,overBudget:false,
      ...(openMinimum?{budget:Math.ceil(checked.total),effectiveBudget:Math.ceil(checked.total)}:{}),
      ...(paymentPricing?{paymentPricing}:{}),...(budgetPayment?{budgetPayment}:{}),
      ...(gameBenchmark?{gameBenchmark}:{}),
      ...(deliveryPriority?{deliveryPriority}:{}),
      ...(upgrade?{caseUpgradeBenefits:upgrade.benefits}:{}),
      parts:expanded,...(checked.bios?{bios:checked.bios}:{}),warnings:checked.warnings,advantages:buildAdvantages(expanded,source,request),
      ...checked.schedule,maxTransferBusinessDays:Math.max(...expanded.map(p=>p.transferBusinessDays)),
      pickupOptions,pickupBranch:build.pickupBranch?pickupOptions.find(p=>p.code===branch.code):null,
      ...(urgencyPlan?{urgency:urgencyDetails(data,city,branch,expanded,urgencyPlan)}:{}),
      caseAppearance:{...meta,kind,label:appearanceLabels[kind],branchCode:branch.code,verifiedSwap:true,
        ...(matchesRequestedStyle?{matchesRequestedStyle:true}:{})}};
  };
  const requiredColors=colorCategories(request.partPreferences,request.tasks);
  if(policy){
    const best=require('./office-pair.cjs').cheapestPair({build,request,policy,source,board,boardPart,main,cooler,fanRows,
      check:parts=>check(branch.code,parts),appearance});
    if(best){
      const updated=group.quote(best);
      updated.expiresAt=require('./pc-builder.cjs').quoteExpiry(build.createdAt,updated.parts);
      updated.memoryTradeoff=memoryTradeoff(updated.parts,source,parts=>check(branch.code,parts),updated.warnings,updated.readyDate);
      if(build.deliveryDeadline)updated.deliveryDeadline=build.deliveryDeadline;
      if(build.remainingBudget!=null)updated.remainingBudget=Math.max(0,build.budget-updated.total);
      delete updated.catalogTradeoff;
      const next=caseChoices(updated,{...context,optimizeOffice:false});
      next.optimized=true;
      next.keepOfficeCase=true;
      return next;
    }
    group.keepOfficeCase=true;
  }
  if(pinned)return group;
  const style=require('./case-preferences.cjs');
  const goals=style.preferences(request);
  const appearanceRequested=!preserveCase&&!build.manualEdit&&!request.manualEdit&&
    (goals.glass||goals.lighting)&&!requestedStyle;
  const needsLight=appearanceRequested&&goals.lighting&&!style.matches(style.fromParts(build.parts,index),{lighting:goals.lighting});
  for(const row of source){
    if(row.category!==enclosure||row.skuOver===main.skuOver&&!needsLight||fixedPrice+row.offer.price>ceiling)continue;
    const meta=appearance(row);
    if(!meta)continue;
    const kind=meta.kind||(initial.dimensions&&volume(meta)<volume(initial)?'compact':
      meta.frontPanel==='Сплошная'?'solid':'other');
    const specs=row.component.facts.caseSpecifications.value;
    if(colorIssue(row,specs,requiredColors,request.partPreferences,request.tasks))continue;
    const missingLight=appearanceRequested&&goals.lighting&&
      !style.matches(style.enclosure(specs,meta.name),{lighting:goals.lighting});
    const kits=missingLight?caseFanOptions(request,fanRows,specs,board,cooler,goals.lighting):[];
    if(!kits.length&&row.skuOver===main.skuOver)continue;
    for(const fan of kits.length?kits:caseFanOptions(request,fanRows,specs,board,cooler)){
      if(fixedPrice+row.offer.price+fan.cost>ceiling)break;
      const candidate=[...parts,{skuOver:row.skuOver,quantity:1},...fan.parts];
      const checked=check(branch.code,candidate);
      if(!checked.ok||!checked.warnings.every(w=>build.warnings?.includes(w)))continue;
      const installed=meta.installedFans||'';
      const equipped=!fan.parts.length&&/\b(?:front|side|bottom)\b|спереди|сбоку|снизу|передн|боков|нижн/iu.test(installed)&&
        /\b(?:rear|top)\b|сзади|сверху|задн|верхн/iu.test(installed);
      group.candidates.push({sku:meta.sku,kind,equipped,meta,checked,candidate,
        late:transferPriority(city,Math.max(...checked.parts.map(p=>p.transferBusinessDays))),
        matchesRequestedStyle:matchesRequestedStyle(meta,requestedStyle)});
      break;
    }
  }
  group.candidates.sort((a,b)=>a.late-b.late||Number(a.kind==='other')-Number(b.kind==='other')||Number(b.equipped)-Number(a.equipped)||
    a.checked.schedule.readyDate.localeCompare(b.checked.schedule.readyDate)||a.checked.total-b.checked.total||a.sku.localeCompare(b.sku));
  const priority=!preserveCase&&!build.manualEdit&&!request.manualEdit&&require('./candidate-priorities.cjs').casePriority(request);
  if(priority){
    // Compare only complete validated builds. Keep the same hardware, budget
    // and promised date. Panel diversity must not outrank an explicit preference.
    const ranked=[original,...group.candidates.filter(c=>c.checked.schedule.readyDate<=build.readyDate)];
    for(const c of ranked)c.rank=priority.measure(index.get(c.sku).component.facts.caseSpecifications.value);
    ranked.sort((a,b)=>priority.compare(a.rank,b.rank)||
      (a.original?build.total:a.checked.total)-(b.original?build.total:b.checked.total));
    const styled=requestedStyle?ranked.filter(c=>c.matchesRequestedStyle):[];
    const pool=styled.length?styled:ranked;
    const key=priority.keys[0],best=pool[0].rank[0];
    if(Number.isFinite(best)){
      // Keep similarly small alternatives, without presenting a full-size
      // upgrade as an improvement for a space-constrained build.
      const size=['deskArea','volume','widthMm','depthMm','heightMm'].includes(key);
      group.ranked=pool.filter(c=>size?c.rank[0]<=best*1.10:c.rank[0]===best);
    }
  }
  if(appearanceRequested){
    const pool=group.ranked||[original,...group.candidates.filter(c=>c.checked.schedule.readyDate<=build.readyDate)];
    const matched=pool.filter(c=>style.matches(style.fromParts(c.original?build.parts:c.candidate,index),goals));
    if(matched.length){
      const price=c=>c.original?build.total:c.checked.total;
      const fans=c=>installedFanCount((c.original?initial:c.meta).installedFans);
      const extra=c=>(c.original?build.parts:c.candidate).some(p=>index.get(p.skuOver)?.category===fanCategory);
      // At equal quality and total leave free mounts for the customer.
      matched.sort((a,b)=>Number(fans(b)>=3)-Number(fans(a)>=3)||price(a)-price(b)||Number(extra(a))-Number(extra(b)));
      group.ranked=matched;
      return group;
    }
  }
  const specsFor=sku=>index.get(sku)?.component?.facts?.caseSpecifications?.value;
  const creative=build.purpose==='Для работы и творчества'&&build.parts.some(part=>part.category==='Видеокарты');
  // Automatic offers only. Compare complete, already validated quotes, never
  // trade away a GPU or change a customer's locked fan kit to fund the case.
  const performancePc=build.purpose==='Для игр'||creative;
  if(preferCooling&&build.purpose==='Для игр'&&!preserveCase&&!priority&&!requestedStyle&&
    !build.manualEdit&&!request.manualEdit&&!request.partPreferences?.skus?.[fanCategory]&&build.readyDate){
    if(!/без (?:стекла|подсветки|argb|rgb)|закрыт[а-яё]* корпус|глух[а-яё]* (?:стенк|панел)/iu.test([request.tasks,request.customerWishes].join(' ')))
      gamingCases(group,initial,ceiling,minimum);
    else group.ranked=[original];
    return group;
  }
  if(preferCooling&&performancePc&&!preserveCase&&!priority&&!requestedStyle&&
    !build.manualEdit&&!request.manualEdit&&!request.partPreferences?.skus?.[fanCategory]&&
    !build.parts.some(p=>p.category===fanCategory)&&build.readyDate){
    const preferred=c=>['panoramic','mesh'].includes(c.kind)&&c.equipped&&installedFanCount(c.meta.installedFans)>=3;
    const eligible=group.candidates.filter(c=>c.checked.schedule.readyDate<=build.readyDate&&c.checked.total<=ceiling);
    const better=eligible.filter(preferred).sort((a,b)=>a.late-b.late||
      a.checked.total-b.checked.total||a.sku.localeCompare(b.sku));
    const count=installedFanCount(initial.installedFans);
    const keep=['panoramic','mesh'].includes(initial.kind)&&count>=3;
    const improve=count!==null&&count<3&&better.length>0;
    if(keep)group.build.caseAppearance.preferredCooling=true;
    if(keep||improve)for(const option of better)option.meta.preferredCooling=true;
    if(improve){
      const primary=better[0];
      const rest=eligible.filter(c=>c!==primary);
      const different=rest.find(c=>preferred(c)&&c.kind!==primary.kind);
      group.ranked=[primary,...(different?[different]:[]),original,
        ...rest.filter(c=>c!==different)];
    }
  }
  if(performancePc)group.upgrade=(base,eligible)=>{
    const baseCase=casePart(base.parts);
    const before=specsFor(baseCase?.skuOver);
    if(!before||!base.readyDate)return null;
    const candidates=eligible.flatMap(option=>{
      const {checked}=option;
      if(requestedStyle&&!option.matchesRequestedStyle||checked.schedule.readyDate!==base.readyDate||
        checked.total<=base.total||checked.total>ceiling||casePart(checked.parts).price<=baseCase.price)return [];
      const benefits=caseUpgradeBenefits(before,specsFor(option.sku),base.parts,checked.parts,{creative,board,index});
      return benefits.length?[{option,benefits}]:[];
    });
    return candidates.sort((a,b)=>a.option.checked.total-b.option.checked.total||
      b.benefits.length-a.benefits.length||a.option.sku.localeCompare(b.option.sku))[0]||null;
  };
  return group;
}

// Assign free cases first. Move an earlier assignment when that is the only way
// to give another slot a compatible case.
function assignCase(slot,owners,visited=new Set()){
  const choices=slot.choices().filter(choice=>!visited.has(choice.sku));
  function take(choice){
    if(slot.choice)owners.delete(slot.choice.sku);
    owners.set(choice.sku,slot);
    slot.choice=choice;
    return true;
  }
  const free=choices.find(choice=>!owners.has(choice.sku));
  if(free)return take(free);
  for(const choice of choices){
    const owner=owners.get(choice.sku);
    if(owner===slot||visited.has(choice.sku))continue;
    visited.add(choice.sku);
    if(assignCase(owner,owners,visited))return take(choice);
  }
  return false;
}

function withCaseMenus(offers,contexts,limit=2,upgrades){
  const menus=assembleMenus(offers,contexts,limit);
  if(!contexts[0]?.optimizeOffice||offers[0]?.purpose!=='Для офиса')return addAdvice(menus,contexts,upgrades);
  const seen=new Set(),kept=[];
  const distinct=menus.filter((menu,i)=>{
    const key=partKey(menu.parts);
    if(seen.has(key))return false;
    seen.add(key);
    kept.push(contexts[i]);
    return true;
  });
  return addAdvice(distinct,kept,upgrades);
}

function addAdvice(menus,contexts,upgrades){
  for(const [i,menu] of menus.entries()){
    const {scope,branch,data,searchData=data}=contexts[i];
    const inventory=searchData.getBuildCandidates(scope.city,branch.code);
    const request=scope.request;
    let validator;
    const check=parts=>{
      validator??=createExactBuildValidator({...scope,pickupBranch:branch.code,localData:searchData});
      return validator.validate({snapshotId:validator.snapshotId,parts});
    };
    for(const offer of [menu,...(menu.caseOptions||[])]){
      delete offer.suggestedUpgrade;
      if(offer.minimumEstimate||offer.overBudget)continue;
      if(offer.readyDate&&offer.budget>=offer.total&&!offer.manualEdit&&!request.manualEdit){
        const pinned=request.partPreferences?.skus||{};
        if(!upgrades||offer===menu){
          const quote={...offer,budget:Math.min(offer.budget,offer.effectiveBudget??Infinity)};
          const memoryAllowed=!pinned['Оперативная память'];
          const ram=memoryAllowed&&memoryTradeoff(offer.parts,inventory,check,offer.warnings,offer.readyDate,quote);
          const ssd=(!ram||upgrades)&&!pinned['Твердотельные диски (SSD)']&&storageUpgrade(quote,inventory,check);
          if(upgrades){
            const moreRam=memoryAllowed&&!request.partPreferences?.memoryLayout&&capacityUpgrade(quote,inventory,check);
            upgrades.set(offer,[ram,moreRam,ssd].filter(Boolean));
          }else if(ram||ssd)offer.suggestedUpgrade=ram||ssd;
        }
      }
      offer.consultantPoints=consultantPoints(offer,request,installedFanCount,inventory);
    }
  }
  return menus;
}

function assembleMenus(offers,contexts,limit){
  if(offers.length>1&&(contexts.some(c=>c.scope.request.customerWishes)||offers.some(offer=>offer.offerRole==='performance'||offer.wishesChecked))){
    const menus=offers.map((offer,index)=>assembleMenus([offer],[contexts[index]],limit)[0]);
    if(menus.some((menu,i)=>partKey(menu.parts)!==partKey(offers[i].parts))){
      for(const menu of menus){
        delete menu.choiceExplanation;delete menu.choiceSummary;delete menu.customerTradeoff;
      }
    }
    return menus;
  }
  const groups=offers.map((build,i)=>caseChoices(build,contexts[i]));
  const baseOwners=new Map();
  for(const group of groups){
    if(group.ranked){
      group.preferred=group.ranked;
      group.base={choice:group.ranked[0]};
      continue;
    }
    // Two different hardware configurations may share the best case.
    if(group.keepOfficeCase||group.build.caseAppearance?.preferredCooling){
      group.base={choice:group.original};
      group.preferred=[];
      continue;
    }
    const choices=[group.original,...group.candidates];
    group.preferred=choices.filter(choice=>choice.matchesRequestedStyle);
    group.base={choices:()=>group.preferred.length?group.preferred:choices};
    if((!group.preferred.length||group.original.matchesRequestedStyle)&&!baseOwners.has(group.original.sku)){
      group.base.choice=group.original;
      baseOwners.set(group.original.sku,group.base);
    }
  }
  for(const {base,preferred,original} of groups){
    if(base.choice)continue;
    if(preferred.length&&preferred.every(choice=>baseOwners.has(choice.sku)))base.choice=preferred[0];
    else if(!assignCase(base,baseOwners))base.choice=original;
  }
  const active=groups.filter(group=>group.base.choice);
  for(const group of active){
    if(group.ranked){
      group.alternatives=group.ranked.slice(1,limit+1);
      continue;
    }
    const available=group.candidates.filter(choice=>choice.sku!==group.base.choice.sku&&
      (!group.preferred.length||choice.matchesRequestedStyle));
    group.upgradeCandidates=available.slice();
    group.alternatives=[];
    const usedKinds=new Set([group.base.choice.kind]);
    while(group.alternatives.length<limit&&available.length){
      const different=available.findIndex(choice=>choice.late===available[0].late&&choice.kind!=='other'&&!usedKinds.has(choice.kind));
      const [alternative]=available.splice(Math.max(0,different),1);
      group.alternatives.push(alternative);
      usedKinds.add(alternative.kind);
    }
  }
  const changed=active.some(group=>group.optimized||!group.base.choice.original);
  // Audited prose compares the original prices and compositions. The client
  // falls back to verified part and delivery facts if those defaults changed.
  return groups.map(group=>{
    const choice=group.base.choice??group.original;
    const build=choice.original?{...group.build}:group.quote(choice);
    build.caseMenuVersion=CASE_MENU_VERSION;
    if(group.requestedStyle)build.caseStyleChecked=true;
    delete build.variants;
    delete build.caseOptions;
    if(changed){delete build.choiceExplanation;delete build.customerTradeoff;delete build.choiceSummary;}
    const upgrade=!group.ranked&&group.upgrade?.(build,group.upgradeCandidates);
    const choices=(group.alternatives||[]).filter(option=>option!==upgrade?.option);
    const options=choices.map(option=>{
      if(!option.original)return group.quote(option);
      const {variants,caseOptions,choiceExplanation,customerTradeoff,choiceSummary,...prior}=group.build;
      return {...prior,caseMenuVersion:CASE_MENU_VERSION};
    });
    if(upgrade)options.push(group.quote(upgrade.option,{from:build,benefits:upgrade.benefits}));
    if(options.length){
      if(build.caseAppearance&&!build.caseAppearance.kind&&build.caseAppearance.dimensions&&
        options.every(o=>volume(o.caseAppearance)>volume(build.caseAppearance)))
        build.caseAppearance={...build.caseAppearance,label:appearanceLabels.compact};
      build.caseOptions=options;
    }
    return build;
  });
}

function quoteWithCase(build,sku){
  return !sku||build?.caseAppearance?.sku===sku?build:build?.caseOptions?.find(option=>option.caseAppearance?.sku===sku);
}

function findQuotedComposition(offers,parts){
  if(!Array.isArray(parts)||!parts.every(p=>p&&typeof p.skuOver==='string'&&Number.isInteger(p.quantity)))return null;
  const composition=parts=>partKey(parts.map(({skuOver,quantity})=>({skuOver,quantity})));
  const key=composition(parts);
  for(const [index,offer] of offers.entries()){
    const match=[offer,...(offer.caseOptions||[])].find(option=>composition(option.parts)===key);
    if(match)return {index,quote:match};
  }
  return null;
}
// Manual case choices are independent quotes. Never move a paid choice
// into the default selection or change the customer's budget.
function restoreCaseChoices(offer,{organizationId,branch,data,request,searchData=data,urgencyPlan}){
  const prior=offer.caseOptions||[];
  if(!branch||prior.length>=2||offer.manualEdit||!offer.caseAppearance?.sku)return;
  const budget=Math.min(offer.effectiveBudget??offer.budget,request.partPreferences?.maxTotal??Infinity);
  const {maxTotal,...prefs}=request.partPreferences||{skus:{}};
  const scope={organizationId,city:offer.city,pickupBranch:branch.code,
    request:{...request,budget:Number.MAX_SAFE_INTEGER,partPreferences:prefs}};
  const style=require('./case-preferences.cjs');
  const goals=style.preferences(request);
  const index=new Map(searchData.getBuildCandidates(offer.city,branch.code).map(row=>[row.skuOver,row]));
  const group=caseChoices({...offer,budget:Number.MAX_SAFE_INTEGER,effectiveBudget:Number.MAX_SAFE_INTEGER,
    minimumEstimate:false,overBudget:false},{scope,branch,data,searchData,urgencyPlan,preserveCase:true});
  const used=new Set([offer,...prior].map(o=>o.caseAppearance?.sku));
  const choices=group.candidates.filter(c=>!used.has(c.sku)&&
    (!group.requestedStyle||c.matchesRequestedStyle)&&
    (!offer.overBudget||c.checked.total>offer.total)&&
    require('./organization-logistics.cjs').caseWithinSchedule(offer,{...c.checked.schedule,
      maxTransferBusinessDays:Math.max(...c.checked.parts.map(p=>p.transferBusinessDays))})&&
    style.matches(style.fromParts(c.checked.parts,index),goals)&&
    require('./customer-constraints.cjs').satisfies(c.checked,index,request.constraints||[]))
    .sort((a,b)=>Number(a.checked.total>budget)-Number(b.checked.total>budget)||
      a.late-b.late||a.checked.total-b.checked.total);
  if(!choices.length)return;
  const options=choices.slice(0,2-prior.length).map(choice=>{
    const o=group.quote(choice);
    const deficit=Math.max(0,o.total-budget);
    return {...o,budget:offer.budget,effectiveBudget:budget,overBudget:deficit>0,
      ...(deficit?{budgetDeficit:deficit}:{}),manualCaseChoice:true,
      ...(offer.optionalBudget?{optionalBudget:offer.optionalBudget}:{}),
      expiresAt:offer.createdAt?require('./pc-builder.cjs').quoteExpiry(offer.createdAt,o.parts):offer.expiresAt,
      preferenceNotes:['Замена корпуса проверена по каталогу.']};
  });
  offer.caseMenuVersion=CASE_MENU_VERSION;
  offer.caseOptions=[...prior,...options];
}
module.exports={restoreCaseChoices,CASE_MENU_VERSION,withCaseMenus,addAdvice,quoteWithCase,findQuotedComposition,caseAppearance:appearance,requestedArgbPanoramicCase};
