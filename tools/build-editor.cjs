'use strict';
const {validSku}=require('./catalog-sku.cjs');
const {quoteWithCase}=require('./case-quote-options.cjs');
const {withIntercityBuild,isIntercityDelivery}=require('./organization-logistics.cjs');
const {offerForQuantity,withQuantityOffers}=require('./urgent-build.cjs');
const {calculateAiBuildResponse}=require('./ai-build-service.cjs');
const {createExactBuildValidator,editableQuantity,EDITOR_QUANTITY_LIMIT}=require('./exact-build-validator.cjs');
const {validDeliveryDate}=require('./delivery-deadline.cjs');
const {AIR,AIO}=require('./part-preferences.cjs');
const {requiredCaseFans,fansPerUnit}=require('./case-airflow.cjs');

const response=(status,payload)=>({status,payload});
const sameSlot=(a,b)=>a===b||[AIR,AIO].includes(a)&&[AIR,AIO].includes(b);
const editHints={
  platform_mismatch:'Выберите материнскую плату с сокетом и чипсетом для этого процессора или замените процессор.',
  cpu_chipset_tier_mismatch:'Выберите материнскую плату с подходящим чипсетом для этого процессора.',
  cpu_chipset_unsupported:'Выберите материнскую плату, которая поддерживает поколение процессора.',
  memory_type_mismatch:'Выберите память того типа, который поддерживают материнская плата и процессор.',
  ram_platform_restriction:'Выберите память, которая поддерживает выбранную платформу.',
  memory_capacity_exceeded:'Уменьшите объём или число модулей памяти либо выберите плату с подходящими слотами.',
  gpu_too_long:'Выберите более короткую видеокарту или корпус с большим местом под неё.',
  cooler_too_tall:'Выберите более низкий кулер или корпус с большим запасом по высоте.',
  cooling_mismatch:'Выберите кулер или СЖО с подходящим креплением и мощностью для этого процессора.',
  cooling_wiring:'Проверьте разъёмы на материнской плате. Можно выбрать другую плату или систему охлаждения.',
  psu_insufficient:'Выберите блок питания достаточной мощности для этой связки.',
  unsupported_quantity:'Проверьте количество выбранной детали.',
  sata_insufficient:'Для выбранного количества накопителей не хватает портов SATA.',
  drive_bays:'Проверьте число свободных отсеков для накопителей в корпусе.',
  fan_mounts_insufficient:'Для выбранного количества вентиляторов не хватает свободных креплений в корпусе.',
  fan_mounts_unknown:'Для этого корпуса не подтверждено количество свободных креплений для вентиляторов.',
  case_fan_headers:'Проверьте разъёмы для выбранного количества вентиляторов.',
  psu_too_long:'Выберите более короткий блок питания или корпус с большим местом под него.',
  psu_format_mismatch:'Выберите блок питания того форм-фактора, который поддерживает корпус.',
  gpu_power_connectors:'Нужен блок питания с подходящими разъёмами для видеокарты.',
  cpu_power_connectors:'Нужен блок питания с подходящими кабелями питания для материнской платы.',
  board_case_fit:'Выберите корпус, в который помещается материнская плата, или плату меньшего форм-фактора.',
  radiator_fit:'Выберите корпус с подходящим креплением для радиатора или СЖО с радиатором меньшего размера.',
  m2_mount:'Выберите SSD с интерфейсом, который поддерживает материнская плата, или другую плату.',
  two_m2_mounts:'Выберите плату, на которой можно установить все выбранные SSD M.2.',
  case_fans_required:'Выберите корпус со штатными вентиляторами или оставьте прежний корпус.',
  graphics_missing:'Выберите процессор со встроенной графикой либо вернитесь к сборке с видеокартой.',
  budget_exceeded:'Выбранные детали превысили допустимую сумму. Попробуйте более доступный вариант.',
  duplicate_sku:'Этот артикул уже используется в другой позиции. Выберите другой вариант.',
  sku_unavailable:'Одной из выбранных деталей больше нет в доступном каталоге. Выберите замену.',
  offer_unavailable:'Для одной из деталей не хватает доступного остатка. Выберите другую модель.',
};
function describeIssues(findings=[]){
  return [...new Set(findings.map(({code,detail})=>{
    if(code==='psu_insufficient'&&detail?.startsWith('Нужен блок питания'))return detail;
    if(code==='cooling_wiring'&&detail?.includes('USB 2.0'))return detail;
    return editHints[code]||(!detail||detail==='Несовместимо'||detail==='Недостаточно подтверждённых характеристик'
      ?'Не удалось подтвердить совместимость выбранной пары. Попробуйте заменить одну из деталей.'
      :detail.replace(/[.!?]$/u,'')+'.');
  }))].slice(0,5);
}

const SSD='Твердотельные диски (SSD)';
const HDD='Жесткие диски 3.5" (для ПК)';
const FAN='Охлаждение для корпусов ПК';
const CASE='Корпуса',CPU='Процессоры',BOARD='Материнские платы',RAM='Оперативная память',GPU='Видеокарты',PSU='Блоки питания';
const optionalParts={[HDD]:'includeHdd',[GPU]:'includeGpu',[FAN]:'includeCaseFans'};
const canAdd=(category,slots)=>Object.hasOwn(optionalParts,category)&&!slots.some(part=>part.category===category);
const relatedParts=[
  [/^(?:platform_|cpu_chipset)/u,[CPU,BOARD]],
  [/^(?:memory_|ram_platform)/u,[CPU,BOARD,RAM]],
  [/^gpu_(?:too_long|length)/u,[GPU,CASE]],
  [/^(?:gpu_power|psu_insufficient)/u,[GPU,PSU]],
  [/^cpu_power/u,[BOARD,PSU]],
  [/^psu_(?:too_long|length|format)/u,[PSU,CASE]],
  [/^board_case/u,[BOARD,CASE]],
  [/^cooler_(?:height|too_tall)|^radiator_fit/u,[AIR,AIO,CASE]],
  [/^cooling_(?:unknown|mismatch|reserve)/u,[CPU,AIR,AIO]],
  [/^cooling_wiring|^case_fan_headers/u,[BOARD,AIR,AIO,FAN]],
  [/^case_fans|^fan_mount/u,[CASE,FAN]],
  [/^(?:m2_|two_m2|sata_|drive_bays)/u,[BOARD,SSD,HDD]],
];
function partCompatibility(parts,slots,findings=[]){
  return parts.map(({skuOver},index)=>{
    const category=slots[index].category;
    const affected=findings.filter(issue=>issue.detail===skuOver||issue.detail===category||
      relatedParts.some(([rule,categories])=>rule.test(issue.code)&&categories.includes(category)));
    return affected.some(issue=>issue.kind==='violation')?'conflict':'review';
  });
}
const linePrice=(price,quantity)=>Math.round(price*quantity*100)/100;

function draftPreferences(preferences,original,slots,parts,{replacementSlot=-1,quantitySlot=-1,addCategory}={}){
  const result=structuredClone(preferences);
  result.skus={...result.skus};
  for(const {category} of slots.slice(original.length))result[optionalParts[category]]=true;
  if(addCategory)result[optionalParts[addCategory]]=true;
  let ssdQuantity=0;
  let probeSsd=false;
  let changedSsd=false;
  original.forEach(({category,skuOver,quantity},index)=>{
    const part=parts[index];
    if(category===SSD){
      ssdQuantity+=part.quantity;
      probeSsd ||= index===quantitySlot;
      changedSsd ||= part.quantity!==quantity;
    }
    if(index!==replacementSlot&&part.skuOver===skuOver)return;
    delete result.skus[category];
    if([AIR,AIO].includes(category))result.coolerType=null;
    if(category==='Процессоры')delete result.platformPreference;
  });
  if(probeSsd||changedSsd)delete result.ssdCount;
  if(probeSsd||changedSsd&&ssdQuantity<2)delete result.secondSsdCapacityGB;
  return result;
}

function quantityOptions(parts,slots,bySku,validatorFor,deadline,signal){
  const quantityLimits=parts.map(()=>null);
  const allowedQuantities=parts.map((part,index)=>{
    const row=bySku.get(part.skuOver);
    if(!row||!sameSlot(row.category,slots[index].category)){
      quantityLimits[index]='Нет подтверждённого остатка выбранной модели.';
      return [];
    }
    if(!editableQuantity(row.category))return [1];
    const stock=Math.max(row.offer.quantity,...(row.largerOffers||[]).map(offer=>offer.quantity));
    const maximum=Math.min(EDITOR_QUANTITY_LIMIT,stock);
    const validator=validatorFor({quantitySlot:index});
    const draft=parts.map(p=>({...p}));
    const quantities=[];
    let nextLimit=null;
    for(let quantity=1;quantity<=maximum;quantity++){
      signal?.throwIfAborted();
      draft[index].quantity=quantity;
      const report=validator.validate({snapshotId:validator.snapshotId,parts:draft});
      if(report.ok&&(!deadline||report.schedule?.readyDate<=deadline))quantities.push(quantity);
      else if(quantity===part.quantity+1){
        nextLimit=report.ok?'При увеличении количества сдвинется дата готовности.':
          describeIssues([...report.violations,...report.unknowns])[0];
      }
    }
    if(quantities.length===1&&quantities[0]===part.quantity)
      quantityLimits[index]=nextLimit||(part.quantity>=stock
        ?`У одного поставщика доступно не больше ${stock} шт. этой модели.`
        :`Для этой сборки подтверждено не больше ${quantities[0]} шт.`);
    if(!quantities.length)
      quantityLimits[index]='Проверьте состав сборки и наличие выбранной модели.';
    return quantities;
  });
  return {allowedQuantities,quantityLimits};
}

async function buildEditor(action,body,{organizationId,chatService,loadData,signal}){
  if(!['catalog','check','quantities','add-categories'].includes(action)||!/^[a-f0-9]{48}$/.test(body?.sessionId||'')||
     !Number.isSafeInteger(body.variant)||body.variant<0||
     body.keepReadyDate!==undefined&&typeof body.keepReadyDate!=='boolean'||
     body.caseSku!=null&&!validSku(body.caseSku))
    return response(400,{error:'invalid_request'});
  const saved=chatService.recordedCheckout?.(body.sessionId);
  const offers=saved?.quotedOffers;
  const source=offers?.[0]?.createdAt===body.quoteDate&&offers?.[body.variant]&&quoteWithCase(offers[body.variant],body.caseSku);
  if(!source||!(Date.parse(source.expiresAt)>Date.now()))return response(409,{error:'editor_source_expired'});
  const deadline=body.keepReadyDate?(source.pickupBranch?.readyDate||source.readyDate):null;
  if(body.keepReadyDate&&!validDeliveryDate(deadline))
    return response(409,{error:'editor_ready_date_unavailable'});
  const original=source.parts;
  const added=body.addedCategories===undefined?[]:body.addedCategories;
  if(!Array.isArray(added)||original.length+added.length>12||new Set(added).size!==added.length||
     added.some(category=>typeof category!=='string'||!canAdd(category,original)))
    return response(400,{error:'invalid_request'});
  const slots=[...original,...added.map(category=>({category,quantity:1}))];
  const adding=action==='catalog'&&body.addCategory!==undefined;
  if(action==='catalog'&&((adding?(slots.length>=12||body.slot!==slots.length||typeof body.addCategory!=='string'||!canAdd(body.addCategory,slots)):
       (!Number.isSafeInteger(body.slot)||body.slot<0||!slots[body.slot]))||
     typeof body.query!=='string'||body.query.length>120||typeof body.compatibleOnly!=='boolean'||
     (body.inStockOnly!==undefined&&typeof body.inStockOnly!=='boolean')||
     !Number.isSafeInteger(body.offset)||body.offset<0||body.offset>5000||
     (body.sort!==undefined&&!['asc','desc'].includes(body.sort))||
     [body.minPrice,body.maxPrice].some(value=>value!=null&&(!Number.isFinite(value)||value<0||value>10**13))||
     (body.minPrice!=null&&body.maxPrice!=null&&body.minPrice>body.maxPrice)))
    return response(400,{error:'invalid_request'});
  if(!Array.isArray(body.skus)||body.skus.length!==slots.length||body.skus.some(sku=>!validSku(sku)))
    return response(400,{error:'invalid_request'});
  const quantities=body.quantities===undefined?slots.map(part=>part.quantity):body.quantities;
  if(!Array.isArray(quantities)||quantities.length!==slots.length||
     quantities.some(quantity=>!Number.isSafeInteger(quantity)||quantity<1||quantity>EDITOR_QUANTITY_LIMIT))
    return response(400,{error:'invalid_request'});
  const parts=slots.map((part,index)=>({skuOver:body.skus[index],quantity:quantities[index]}));

  const baseData=await loadData();
  signal?.throwIfAborted();
  const profile=saved.profile;
  const baseBranch=source.pickupBranch?.code||source.urgency?.branchCode||source.deliveryPriority?.branchCode||
    source.caseAppearance?.branchCode||source.pickupOptions?.[0]?.code;
  const budgetPayment=source.budgetPayment==='full'?'full':undefined;
  const catalog=budgetPayment?{...baseData,getBuildCandidates(city,branch,options){
    return baseData.getBuildCandidates(city,branch,{...options,budgetPayment});
  }}:baseData;
  const request={...profile,...(isIntercityDelivery(source)?{intercityDelivery:true}:{}),
    ...(saved.build.deliveryCity?{deliveryCity:saved.build.deliveryCity}:{}),...(budgetPayment?{budgetPayment}:{}),
    buildEngine:saved.localCheckout?'local':'ai'};

  const verified=await withIntercityBuild(request,catalog,organizationId,async(bodyRequest,scopedData)=>{
    const quantityData=withQuantityOffers(scopedData);
    const branch=bodyRequest.pickupBranch||baseBranch;
    if(!quantityData.getBranches(profile.city).some(candidate=>candidate.code===branch))
      return response(409,{error:'editor_source_expired'});
    const inventory=quantityData.getBuildCandidates(profile.city,branch);
    const data={...quantityData,getBuildCandidates(city,code,options){
      if(city===profile.city&&code===branch&&!options)return inventory;
      return quantityData.getBuildCandidates(city,code,options);
    }};
    const bySku=new Map(inventory.map(row=>[row.skuOver,row]));
    if(parts.some((part,index)=>bySku.has(part.skuOver)&&!sameSlot(bySku.get(part.skuOver).category,slots[index].category)))
      return response(400,{error:'invalid_request'});
    const validatorFor=edit=>{
      const preferences=draftPreferences(saved.partPreferences,original,slots,parts,edit);
      delete preferences.maxTotal;
      return createExactBuildValidator({localData:data,organizationId,city:profile.city,pickupBranch:branch,
        request:{...bodyRequest,budget:Number.MAX_SAFE_INTEGER,cpu:'На усмотрение специалиста',manualEdit:true,partPreferences:preferences,
          assemblyCapabilities:{biosUpdate:process.env.BUILDER_BIOS_UPDATE_AVAILABLE!=='false'}}});
    };
    const quantityInfo=()=>quantityOptions(parts,slots,bySku,validatorFor,deadline,signal);
    if(action==='quantities')return response(200,{
      ...quantityInfo(),productUrls:parts.map(part=>bySku.get(part.skuOver)?.product?.productUrl??null)
    });
    const candidateOffers=(category,slot,append)=>{
      const currentCase=parts.find((_,index)=>slots[index].category===CASE);
      const caseSpecs=bySku.get(currentCase?.skuOver)?.component?.facts?.caseSpecifications?.value;
      const minFans=append&&category===FAN?requiredCaseFans(caseSpecs?.preinstalledFans,profile.purpose):0;
      return inventory.filter(row=>sameSlot(row.category,category)).flatMap(row=>{
        const fanCount=minFans?fansPerUnit(row.component?.facts?.caseFanSpecifications?.value,row.product.name):0;
        const wanted=append?(fanCount?Math.ceil(minFans/fanCount):1):quantities[slot];
        const quantity=append&&!offerForQuantity(row,wanted)?1:wanted;
        const offer=offerForQuantity(row,quantity);
        return offer?[{row,offer,quantity}]:[];
      });
    };
    if(action==='add-categories'){
      const categories=slots.length>=12?[]:Object.keys(optionalParts).filter(category=>{
        if(!canAdd(category,slots))return false;
        const candidates=candidateOffers(category,parts.length,true);
        if(!candidates.length)return false;
        const validator=validatorFor({addCategory:category});
        const draft=[...parts,null];
        return candidates.some(({row,quantity})=>{
          signal?.throwIfAborted();
          draft[parts.length]={skuOver:row.skuOver,quantity};
          const report=validator.validate({snapshotId:validator.snapshotId,parts:draft});
          return report.ok&&(!deadline||report.schedule?.readyDate<=deadline);
        });
      });
      return response(200,{categories});
    }
    if(action==='catalog'){
      const category=adding?body.addCategory:slots[body.slot].category;
      const query=body.query.trim().toLocaleLowerCase('ru-RU').split(/\s+/u).filter(Boolean);
      const offers=candidateOffers(category,body.slot,adding);
      const prices=offers.map(({offer})=>offer.price);
      const priceBounds=prices.length?{min:Math.floor(Math.min(...prices)),max:Math.ceil(Math.max(...prices))}:null;
      const items=offers.filter(({row,offer})=>(!body.inStockOnly||offer.local===true&&offer.days===0)&&
        (body.minPrice==null||offer.price>=body.minPrice)&&
        (body.maxPrice==null||offer.price<=body.maxPrice)&&
        query.every(word=>[row.product.name,row.product.article,row.skuOver].join(' ').toLocaleLowerCase('ru-RU').includes(word)))
        .sort((a,b)=>(body.sort==='desc'?b.offer.price-a.offer.price:a.offer.price-b.offer.price)||
          a.row.product.name.localeCompare(b.row.product.name,'ru')||a.row.skuOver.localeCompare(b.row.skuOver));
      const validator=validatorFor(adding?{addCategory:category}:{replacementSlot:body.slot});
      const draft=parts.map(part=>({...part}));
      const page=[];
      let offset=body.offset;
      while(offset<items.length&&page.length<30){
        signal?.throwIfAborted();
        const {row,offer,quantity}=items[offset++];
        draft[body.slot]={skuOver:row.skuOver,quantity};
        const report=validator.validate({snapshotId:validator.snapshotId,parts:draft});
        const readyDate=report.ok?report.schedule?.readyDate:undefined;
        if((deadline&&(!readyDate||readyDate>deadline))||(body.compatibleOnly&&!report.ok))continue;
        page.push({skuOver:row.skuOver,name:row.product.name,category:row.category,productUrl:row.product.productUrl??null,
          price:linePrice(offer.price,quantity),unitPrice:offer.price,quantity,inCity:offer.local,transferBusinessDays:offer.days,
          compatibility:report.ok?'compatible':report.violations.length?'conflict':'review',readyDate});
      }
      return response(200,{items:page,nextOffset:offset,more:offset<items.length,priceBounds});
    }

    const preferences=draftPreferences(saved.partPreferences,original,slots,parts);
    let expectedTotal=0;
    for(let i=0;i<parts.length;i++){
      const row=bySku.get(parts[i].skuOver);
      const offer=row&&offerForQuantity(row,parts[i].quantity);
      if(!Number.isFinite(offer?.price))
        return response(422,{error:'editor_incompatible',...quantityInfo(),
          partCompatibility:parts.map((_,index)=>index===i?'conflict':'review'),
          hints:[`Для позиции «${slots[i].category}» нет нужного остатка. Измените количество или выберите другую модель.`]});
      expectedTotal+=Math.round(offer.price*parts[i].quantity*100);
    }
    const budget=Math.max(profile.budget,Math.ceil(expectedTotal/100));
    if(Number.isFinite(preferences.maxTotal))preferences.maxTotal=Math.max(preferences.maxTotal,budget);
    const result=await calculateAiBuildResponse({...bodyRequest,pickupBranch:branch,budget,partPreferences:preferences,proposalParts:parts},{
      organizationId,initialData:data,loadData:async()=>data,signal,manualEdit:true
    });
    if(result.status!==200){
      const hints=describeIssues(result.payload.compatibilityIssues);
      return response(result.status,{error:'editor_incompatible',...quantityInfo(),
        partCompatibility:partCompatibility(parts,slots,result.payload.compatibilityIssues),
        hints:hints.length?hints:result.payload.reasons});
    }
    Object.assign(result.payload,quantityInfo());
    return result;
  });
  if(action!=='check'||verified.status!==200)return verified;
  const {build,partPreferences,allowedQuantities,quantityLimits}=verified.payload;
  if(deadline&&(!build.readyDate||build.readyDate>deadline)){
    const date=deadline.split('-').reverse().join('.');
    return response(422,{error:'editor_ready_date_changed',allowedQuantities,quantityLimits,
      partCompatibility:parts.map(()=> 'compatible'),
      hints:[`К исходной дате ${date} сборка с этой заменой не готова. Выберите другой вариант или снимите фильтр по дате.`]});
  }
  if(!isIntercityDelivery(build))build.pickupBranch=null;
  signal?.throwIfAborted();
  const staged=chatService.stageReplacement?.(body.sessionId,{...profile,variantQuoteDate:body.quoteDate,partPreferences},
    {build,partPreferences,replacement:{previousTotal:source.total,previousReadyDate:source.readyDate}});
  if(!staged)return response(409,{error:'editor_source_expired'});
  const pricedParts=new Map(build.parts.map(part=>[part.skuOver,part]));
  const checked=response(200,{replacementId:staged.replacement.id,total:build.total,readyDate:build.readyDate,
    parts:parts.map(part=>pricedParts.get(part.skuOver)),allowedQuantities,quantityLimits,warnings:build.warnings,expiresAt:build.expiresAt});
  // Keep the server-verified starting variant separate from the public response.
  checked.editorSource=source;
  return checked;
}
module.exports={buildEditor};
