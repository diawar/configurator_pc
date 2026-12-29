'use strict';
const {allowsDrive}=require('./ssd-preference.cjs');
const {editingSsdFloor,ssdCategory}=require('./storage-power-quality.cjs');
const {ramPlatformFit}=require('./ram-platform-fit.cjs');
const {offerForQuantity}=require('./urgent-build.cjs');
// Server-owned catalog snapshot. The model cannot supply tenant or branch.
const {supportSummary}=require('./cooler-thermal-fit.cjs');
const {createExactBuildValidator}=require('./exact-build-validator.cjs');
const {CATEGORY_FACT}=require('./pc-builder.cjs');
const {resolveRequirements}=require('./requirement-profile.cjs');
const {assessWorkload,workloadGpuIssue}=require('./workload-profile.cjs');
const {cpuModel}=require('./model-identity.cjs');
const {cpuEvidence,gpuEvidence,gameResolution}=require('./performance-evidence.cjs');
const cohorts=require('./performance-models.json').workloadObservations;
const {validatePartPreferences}=require('./part-preferences.cjs');
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const clean=v=>String(v??'').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,512);
// Observed prices, not performance tiers or recommended allocations.
function priceStats(items){
  const prices=items.map(r=>r.offer.price).sort((a,b)=>a-b);
  if(!prices.length)return null;
  const at=p=>prices[Math.floor((prices.length-1)*p)];
  return {count:prices.length,min:prices[0],p25:at(.25),median:at(.5),p75:at(.75),max:prices.at(-1)};
}
function keys(value,allowed){if(!object(value)||Object.keys(value).some(k=>!allowed.includes(k)))throw Error('invalid_catalog_query');}
function createAiCatalogSession({localData,organizationId,city,pickupBranch,request,minimumEstimate=false}){
  if(!Number.isSafeInteger(organizationId)||organizationId<1||typeof city!=='string'||!city.trim())throw Error('invalid_scope');
  const branches=localData.getBranches?structuredClone(localData.getBranches(city)):null;
  if(branches&&!branches.some(b=>b.code===pickupBranch))throw Error('exact_destination_required');
  // Capture once. Search, details and validation must see the exact same offers.
  const rows=structuredClone(localData.getBuildCandidates(city,pickupBranch));
  const rules=structuredClone(localData.getRules?.()||[]),operations=structuredClone(localData.getOperations?.()||{});
  const rulesVersion=localData.getRulesVersion?.()||null;
  request=structuredClone(request);
  const snapshotData={getBuildCandidates:()=>rows,getRules:()=>rules,getOperations:()=>operations,getRulesVersion:()=>rulesVersion,
    ...(branches?{getBranches:()=>branches}:{})};
  const validator=createExactBuildValidator({localData:snapshotData,organizationId,city,pickupBranch,request,minimumEstimate});
  const preferences=validatePartPreferences(request.partPreferences);
  const gamingResolution=gameResolution(request.tasks,preferences.gamingResolution);
  const policy=resolveRequirements({...request,partPreferences:preferences});
  const {workload:profile,hw:workload}=policy;
  const color=require('./build-color.cjs'),requiredColors=color.colorCategories(request.partPreferences,request.tasks);
  const editingFloor=editingSsdFloor(request);
  const eligible=rows.filter(r=>(!editingFloor||r.category!==ssdCategory||r.component?.facts?.solidStateDriveSpecifications?.value?.capacityGB>=editingFloor)&&
    allowsDrive(r,request.partPreferences)&&!color.colorIssue(r,r.component?.facts?.[CATEGORY_FACT[r.category]]?.value,requiredColors,request.partPreferences,request.tasks)&&(r.category!=='Оперативная память'||!['AMD','Intel'].includes(request.cpu)||ramPlatformFit(r,request.cpu)==='yes')&&Object.hasOwn(CATEGORY_FACT,r.category)&&Number.isFinite(r.offer?.price)&&r.offer.price>0&&
    Number.isSafeInteger(r.offer.quantity)&&r.offer.quantity>0&&
    (r.category!=='Видеокарты'||!workloadGpuIssue(r.component?.facts?.graphicsCardSpecifications?.value||{},workload,preferences.workloadGpu?.minVramGB)));
  const bySku=new Map(eligible.map(r=>[r.skuOver,r]));
  const byCategory=new Map();
  for(const row of eligible){
    if(!byCategory.has(row.category))byCategory.set(row.category,[]);
    byCategory.get(row.category).push(row);
  }
  const searchResults=new Map();
  const context={snapshotId:validator.snapshotId,organizationId,city,pickupBranch,rulesVersion,
    catalogTextIsUntrustedData:true,pricesArePerCatalogUnit:true};
  const spec=r=>r.component?.facts?.[CATEGORY_FACT[r.category]]?.value||{};
  const measurementCache=new Map();
  const measurementMetadata=r=>{
    if(!measurementCache.has(r.skuOver)){
      const cpu=r.category==='Процессоры',s=spec(r);
      const gaming=cpu?cpuEvidence(r.product,s,r.component.officialModel):gpuEvidence(s,'',gamingResolution);
      const workload=assessWorkload(profile,cpu?'cpu':'gpu',cpu?cpuModel(r.component.officialModel||r.product.name,r.product.manufacturer):s.gpu,cpu?null:s.memoryGB,cohorts);
      measurementCache.set(r.skuOver,{hasGamingMeasurement:gaming!==null,workloadMeasurementStatus:workload.status});
    }
    return measurementCache.get(r.skuOver);
  };
  // Search metadata only: recorded header evidence is not a compatibility verdict.
  const searchableSpec=r=>{
    const s=spec(r);
    if(['Процессоры','Видеокарты'].includes(r.category))return {...s,...measurementMetadata(r)};
    if(r.category==='Блоки питания'){
      const cables=kind=>{
        if(!Array.isArray(s.pcieConnectors)||!s.pcieConnectors.length||s.pcieConnectors.some(row=>!row||typeof row!=='object'))return null;
        const rows=s.pcieConnectors.filter(row=>row.kind===kind);
        if(!rows.length||rows.some(row=>!Number.isInteger(row.cables)||row.cables<0))return null;
        return rows.reduce((sum,row)=>sum+row.cables,0);
      };
      return {...s,recordedPcie8CableCount:cables('pcie_8'),recordedPcie16CableCount:cables('pcie_16')};
    }
    if(r.category!=='Материнские платы')return s;
    const slots=require('./m2-storage.cjs').storageSlots(s);
    const sizesFor=bus=>[...new Set(slots.filter(slot=>slot[bus]).flatMap(slot=>slot.sizes))];
    return {...s,recordedM2NvmeSizes:sizesFor('nvme'),recordedM2SataSizes:sizesFor('sata'),
      hasRecordedCpuFanHeader:Array.isArray(s.coolingHeaders)&&s.coolingHeaders.some(h=>
      h&&Number.isInteger(h.count)&&h.count>0&&
      (['cpu_fan_header','cpu_opt_header'].includes(h.kind)||h.roles?.some(role=>['cpu_fan','cpu_opt'].includes(role)))&&
      [3,4].includes(h.pins)&&Array.isArray(h.control)&&h.control.some(mode=>['pwm','dc'].includes(mode))&&
      Number.isFinite(h.max_current_a)&&h.max_current_a>0)};
  };
  const brief=r=>({skuOver:r.skuOver,category:r.category,name:clean(r.product?.name),manufacturer:clean(r.product?.manufacturer),
    price:r.offer.price,stock:r.offer.quantity,transferBusinessDays:r.offer.days});
  function summary(){
    const categories=[...byCategory.keys()].sort().map(category=>{
      const items=byCategory.get(category),prices=items.map(r=>r.offer.price);
      const fields={};for(const item of items)for(const [key,value] of Object.entries(searchableSpec(item))){if(value!=null&&!['object'].includes(typeof value))fields[key]=typeof value;else if(Array.isArray(value)&&value.every(v=>typeof v==='string'))fields[key]='string[]';}
      const filterValues={};
      for(const field of ['socket','formFactor','memoryType','workloadMeasurementStatus']){
        const values=[...new Set(items.map(item=>searchableSpec(item)[field]).filter(v=>typeof v==='string'))];
        if(values.length&&values.length<=16)filterValues[field]=values;
      }
      return {category,count:items.length,minPrice:Math.min(...prices),maxPrice:Math.max(...prices),priceDistribution:priceStats(items),filterFields:fields,filterValues};
    });
    return {...context,total:eligible.length,categories};
  }
  function search(query={}){
    keys(query,['category','text','minPrice','maxPrice','minStock','filters','sort','offset','limit']);
    const {category,text='',minPrice=0,maxPrice=Number.MAX_SAFE_INTEGER,minStock=1,filters=[],sort='sku',offset=0,limit=20}=query;
    if(category!==undefined&&!Object.hasOwn(CATEGORY_FACT,category)||typeof text!=='string'||text.length>160||
      ![minPrice,maxPrice].every(v=>Number.isFinite(v)&&v>=0)||minPrice>maxPrice||
      !Number.isSafeInteger(minStock)||minStock<1||!Number.isSafeInteger(offset)||offset<0||
      !Number.isSafeInteger(limit)||limit<1||limit>40||!['sku','price_asc','price_desc'].includes(sort)||
      !Array.isArray(filters)||filters.length>8)throw Error('invalid_catalog_query');
    for(const f of filters){
      keys(f,['field','op','value']);
      if(typeof f.field!=='string'||!/^[a-zA-Z][a-zA-Z0-9]{0,63}$/.test(f.field)||
        ['constructor','prototype','__proto__'].includes(f.field)||!['eq','gte','lte','contains'].includes(f.op)||
        !['string','number','boolean'].includes(typeof f.value)||typeof f.value==='string'&&f.value.length>160||
        typeof f.value==='number'&&!Number.isFinite(f.value)||['gte','lte'].includes(f.op)&&typeof f.value!=='number')throw Error('invalid_catalog_query');
    }
    const norm=v=>String(v).toLocaleLowerCase('ru-RU');
    const tokens=norm(text).trim().split(/\s+/).filter(Boolean);
    // Offsets paginate an immutable result. Filter and sort once per query.
    const searchKey=JSON.stringify([category,tokens,minPrice,maxPrice,minStock,filters.map(f=>[f.field,f.op,f.value]),sort]);
    let result=searchResults.get(searchKey);
    if(!result){
      const pool=category?(byCategory.get(category)||[]):eligible;
      const candidates=minStock===1?pool:pool.flatMap(row=>{
        const offer=offerForQuantity(row,minStock);
        return !offer?[]:offer===row.offer?[row]:[{...row,offer}];
      });
      const matchingRequirements=candidates.filter(r=>
        r.offer.quantity>=minStock&&tokens.every(token=>norm([r.skuOver,r.product?.name,r.product?.article,r.product?.manufacturer,...Object.values(spec(r)).flatMap(v=>typeof v==='string'||typeof v==='number'?[v]:Array.isArray(v)?v.filter(x=>typeof x==='string'||typeof x==='number'):[])].join(' ')).includes(token))&&
        filters.every(f=>{
          const s=searchableSpec(r);if(!Object.hasOwn(s,f.field)||s[f.field]==null)return false;
          const value=s[f.field];
          if(f.op==='gte'||f.op==='lte')return typeof value==='number'&&(f.op==='gte'?value>=f.value:value<=f.value);
          if(f.op==='contains')return Array.isArray(value)?value.some(v=>typeof v!=='object'&&norm(v)===norm(f.value)):
            typeof value==='string'&&norm(value).includes(norm(f.value));
          return typeof value===typeof f.value&&(typeof value==='string'?norm(value)===norm(f.value):value===f.value);
        }));
      const matched=matchingRequirements.filter(r=>r.offer.price>=minPrice&&r.offer.price<=maxPrice).sort((a,b)=>(sort==='price_asc'?a.offer.price-b.offer.price:sort==='price_desc'?b.offer.price-a.offer.price:0)||a.skuOver.localeCompare(b.skuOver));
      const availableFields=filters.length?new Set(candidates.flatMap(r=>Object.keys(searchableSpec(r)))):null;
      result={matched,stats:priceStats(matchingRequirements),unknownFilterFields:filters.filter(f=>!availableFields.has(f.field)).map(f=>f.field)};
      if(searchResults.size>=128)searchResults.clear();
      searchResults.set(searchKey,result);
    }
    const {matched,stats,unknownFilterFields}=result;
    const items=matched.slice(offset,offset+limit).map(brief);
    const withoutText=!matched.length&&tokens.length?search({...query,text:'',offset:0,limit:1}):null;
    return {...context,total:matched.length,offset,items,nextOffset:offset+items.length<matched.length?offset+items.length:null,
      matchingPriceDistribution:stats?{...stats}:null,
      ...(withoutText?.total?{textRestriction:{tokens,matchingAllTokens:true,matchesWithoutText:withoutText.total,suggestedQuery:{...query,text:'',offset:0},note:'Suggestion only; these products do not necessarily match the requested text. Structured filters, stock and price constraints are unchanged.'}}:{}),
      ...(!matched.length?{hint:'No matches. Remove optional preferences you introduced (for example ATX-only form factor) before relaxing required socket or recorded evidence. A prior candidate is NOT proven to match this query.'}:{}),
      ...(unknownFilterFields.length?{unknownFilterFields:unknownFilterFields.slice()}:{}),
      ...(!matched.length&&stats?{outsidePriceRange:{count:stats.count,minPrice:stats.min,maxPrice:stats.max}}:{})};
  }
  function details(query){
    keys(query,['skus']);
    if(!Array.isArray(query.skus)||!query.skus.length||query.skus.length>8||query.skus.some(s=>typeof s!=='string'||s.length>120))throw Error('invalid_catalog_query');
    const items=[],missing=[];
    for(const sku of [...new Set(query.skus)]){
      const row=bySku.get(sku);if(!row){missing.push(sku);continue;}
      const specifications=structuredClone(spec(row));
      if(JSON.stringify(specifications).length>16000){items.push({...brief(row),detailsUnavailable:'specifications_too_large'});continue;}
      if(row.category==='Процессоры'&&row.product.manufacturer==='AMD'&&specifications.socket==='AM4'){
        const reference=require('./cpu-reference-specs.json');
        const facts=reference.models[cpuModel(row.component.officialModel||row.product.name,row.product.manufacturer)];
        if(facts){
          for(const [field,value] of Object.entries(facts))if(specifications[field]==null)specifications[field]=value;
          specifications.referenceSource=reference.source;
        }
      }
      const cooling=require('./cooler-load-evidence.cjs');
      if(cooling.isCooler(row.category)){
        const test=cooling.loadTest(row.product.manufacturer,row.component.officialModel);
        if(test)specifications.loadTest=test;
      }
      let performance=null;
      if(row.category==='Процессоры')performance={workload:assessWorkload(profile,'cpu',cpuModel(row.component.officialModel||row.product.name,row.product.manufacturer),null,cohorts),
        gaming:cpuEvidence(row.product,specifications,row.component.officialModel)};
      if(row.category==='Видеокарты')performance={workload:assessWorkload(profile,'gpu',specifications.gpu,specifications.memoryGB,cohorts),
        gaming:gpuEvidence(specifications,'',gamingResolution)};
      items.push({...brief(row),specifications,performance,missingValuesAreUnknown:true,
        ...(['Процессоры','Видеокарты'].includes(row.category)?{searchMetadata:measurementMetadata(row)}:{}),
        ...(row.category==='Блоки питания'?{searchMetadata:{recordedPcie8CableCount:searchableSpec(row).recordedPcie8CableCount,recordedPcie16CableCount:searchableSpec(row).recordedPcie16CableCount}}:{}),
        ...(row.category==='Материнские платы'?{searchMetadata:{hasRecordedCpuFanHeader:searchableSpec(row).hasRecordedCpuFanHeader,
          recordedM2NvmeSizes:searchableSpec(row).recordedM2NvmeSizes,recordedM2SataSizes:searchableSpec(row).recordedM2SataSizes}}:{})});
    }
    return {...context,items,missing};
  }
  function validate(proposal){return validator.validate(proposal);}
  function overview(){
    const ceiling=minimumEstimate?Infinity:Math.min(request.budget,request.partPreferences?.maxTotal||Infinity);
    const required=['Процессоры','Материнские платы','Оперативная память','Твердотельные диски (SSD)','Блоки питания','Корпуса'];
    if(policy.requiresGpu)required.push('Видеокарты');
    // Only an arithmetic lower bound excludes offers; no platform, quality rank
    // or budget allocation is selected by the server. Cooling is left at zero
    // in this bound because it can be supplied by an included CPU cooler.
    const minima=new Map(required.map(c=>[c,Math.min(...eligible.filter(r=>r.category===c).map(r=>r.offer.price))]));
    const minimum=[...minima.values()].reduce((a,b)=>a+b,0);
    const fields=['socket','cores','threads','memoryTypes','memoryType','capacityGB','moduleCount','speedMTs','timings','profiles','memoryProfiles','gpu','memoryGB','tdpW','pptW','maxTurboPowerW','officialCpuSupport','formFactor','mountingSockets','heightMm','lengthMm','ratedPowerW','tbw','efficiencyCertification','cybeneticsNoise230VDba','recommendedPsuW','boardPowerW','motherboardFormFactors','maxCpuCoolerHeightMm','maxGpuLengthMm','preinstalledFans','fanMounts','interface','recordedPcie8CableCount','recordedPcie16CableCount','recordedM2NvmeSizes','recordedM2SataSizes','hasRecordedCpuFanHeader'];
    const ranking=require('./candidate-priorities.cjs');
    const priorities=ranking.priorities(request);
    const groups=[...new Set(eligible.map(r=>r.category))].sort().map(category=>{
      const rows=eligible.filter(r=>r.category===category&&r.offer.price+minimum-(minima.get(category)||0)<=ceiling).sort((a,b)=>a.offer.price-b.offer.price||a.skuOver.localeCompare(b.skuOver));
      if(priorities.length){
        const keys=category==='Корпуса'?ranking.casePriority(request)?.keys||[]:
          priorities.filter(k=>['noiseDba','capacityGB','memoryGB','tbw','ratedPowerW'].includes(k));
        const ranks=new Map(rows.map(r=>[r,ranking.rank(keys,spec(r))]));
        rows.sort((a,b)=>ranking.compare(ranks.get(a),ranks.get(b)));
      }
      const extra=category==='Корпуса'&&priorities.length?['widthMm','depthMm','frontPanel','sidePanel']:[];
      if(priorities.includes('noiseDba'))extra.push('noiseDba');
      const used=[...fields,...extra].filter(k=>rows.some(r=>searchableSpec(r)[k]!==undefined));
      return {category,minimumOtherRequiredCategories:minimum-(minima.get(category)||0),items:rows.map(r=>{
        const s=searchableSpec(r);
        const area=category==='Корпуса'&&priorities.length&&s.widthMm>0&&s.depthMm>0?s.widthMm*s.depthMm/100:null;
        return {...(area?{deskAreaCm2:area,...(s.heightMm>0?{volumeL:Math.round(area*s.heightMm/100)/100}:{})}:{}),skuOver:r.skuOver,price:r.offer.price,stock:r.offer.quantity,name:clean(r.component?.officialModel||r.product?.name).slice(0,65),...Object.fromEntries(used.filter(k=>s[k]!==undefined&&s[k]!==null).map(k=>k==='officialCpuSupport'?['officialCpuSupportSummary',supportSummary(s[k])]:[k,s[k]]))};
      })};
    });
    return {groups,total:groups.reduce((n,g)=>n+g.items.length,0),excluded:'Only offers whose unit price plus minimum prices of other required categories exceeds the total ceiling. This optimistic lower bound is not a compatible build. All remaining platforms and brands are included; unknown values are null. Full selected/alternative cards are loaded and validated by the server.'};
  }
  return Object.freeze({snapshotId:validator.snapshotId,customerRequest:()=>({...structuredClone(request),...(minimumEstimate?{budgetPolicy:'minimum_required'}:{})}),summary,search,details,validate,overview,
    rejectCandidate:validator.rejectCandidate,
    forMinimumEstimate:()=>createAiCatalogSession({localData:snapshotData,organizationId,city,pickupBranch,request,minimumEstimate:true}),
    forBudgetTarget:()=>createAiCatalogSession({localData:snapshotData,organizationId,city,pickupBranch,request,minimumEstimate:false})});
}
module.exports={createAiCatalogSession};
