'use strict';
const {coolingConnectionFit}=require('./cooling-connectors.cjs');
const {caseSupportsRadiator,motherboardCaseFit}=require('./pc-builder.cjs');
const {air,liquid,coolingChoices,isCooler,coversLoad}=require('./cooler-load-evidence.cjs');
const {caseFanOptions,fanCategory}=require('./case-fan-options.cjs');
const board='Материнские платы',enclosure='Корпуса';

function caseFeatures(spec={}){
 return {gpuRoom:spec.maxGpuLengthMm,driveBays:spec.driveBays35};
}
function coolingLabel(category,spec={}){
 if(category===air)return 'Воздушное';
 if(category===liquid&&spec.radiatorSizeMm>0)return 'СЖО '+spec.radiatorSizeMm+' мм';
 return null;
}

function coolingCaseOptions(catalog,baseline,ceiling,{onlyCooling=false}={}){
 const slots=baseline.parts,find=cat=>slots.find(p=>p.category===cat);
 const cooler=find(air)||find(liquid),mb=find(board),box=find(enclosure);
 if(!cooler||!mb||!box)return [];
 const headroom=ceiling-baseline.total;
 const details=sku=>catalog.details({skus:[sku]}).items[0];
 const cabinet=details(box.skuOver),motherboard=details(mb.skuOver);
 if(!cabinet?.specifications||!motherboard?.specifications)return [];
 const request=catalog.customerRequest?.();
 function read(category,limit,filters=[]){
  if(limit<=0)return [];
  let offset=0;const result=[];
  do{
   const page=catalog.search({category,maxPrice:limit,filters,offset,limit:40,sort:'price_asc'});
   for(let i=0;i<page.items.length;i+=8)result.push(...catalog.details({skus:page.items.slice(i,i+8).map(p=>p.skuOver)}).items.filter(p=>p.specifications));
   offset=page.nextOffset;
  }while(Number.isSafeInteger(offset)&&offset>0);
  return result;
 }
 const originalCooler=details(cooler.skuOver);
 const fixed=slots.filter(p=>![enclosure,board,fanCategory,air,liquid].includes(p.category));
 const fixedPrice=fixed.reduce((sum,p)=>sum+p.price,0);
 const fixedParts=fixed.map(p=>({skuOver:p.skuOver,quantity:p.quantity||1}));
 const gpu=find('Видеокарты'),psu=find('Блоки питания');
 const gpuLength=gpu&&details(gpu.skuOver)?.specifications?.dimensions?.lengthMm;
 const psuLength=psu&&details(psu.skuOver)?.specifications?.lengthMm;
 const fitsCase=(b,c)=>!(gpuLength>c.specifications.maxGpuLengthMm)&&
  !(psuLength>c.specifications.maxPsuLengthMm)&&motherboardCaseFit(b.specifications,c.specifications)!=='no';
 const originalFans=slots.filter(p=>p.category===fanCategory);
 let fans;
 function check(item,b=motherboard,c=cabinet){
  if(!fitsCase(b,c))return null;
  const parts=[...fixedParts,...[item,b,c].map(p=>({skuOver:p.skuOver,quantity:1}))];
  const room=ceiling-fixedPrice-item.price-b.price-c.price;
  if(room<0)return null;
  function validate(fanParts){
   const proposal=[...parts,...fanParts];
   const v=catalog.validate({snapshotId:catalog.snapshotId,parts:proposal});
   const warnings=v.warnings||[];
   const allowable=request?.coolingReserve?warnings.every(w=>(baseline.warnings||[]).includes(w)):!warnings.length;
   return v.ok&&v.total<=ceiling&&allowable?{parts:proposal,total:v.total,warnings,
     ...(v.coolingAssessment?.reserve?{coolingAssessment:v.coolingAssessment}:{}),schedule:v.schedule}:null;
  }
  if(c.skuOver===box.skuOver&&b.skuOver===mb.skuOver){
   const first=validate(originalFans.map(({skuOver,quantity})=>({skuOver,quantity})));
   if(first)return first;
  }
  fans??=read(fanCategory,ceiling-fixedPrice);
  for(const option of caseFanOptions(request||{},fans,c.specifications,b.specifications,item.specifications)){
   if(option.cost>room)break;
   const result=validate(option.parts);
   if(result)return result;
  }
  return null;
 }
 const originalFanCost=originalFans.reduce((sum,p)=>sum+p.price,0);
 const cases=read(enclosure,headroom+box.price+mb.price+cooler.price+originalFanCost);
 const current=caseFeatures(cabinet.specifications),witnesses=new Map();
 function retain(key,row){
  if(row&&(!witnesses.has(key)||row.total<witnesses.get(key).total))witnesses.set(key,row);
 }
 for(const item of onlyCooling?[]:cases){
  if(item.skuOver===box.skuOver||item.price>headroom+box.price+originalFanCost)continue;
  const next=caseFeatures(item.specifications);
  const gains=Object.keys(next).filter(k=>Number.isFinite(current[k])&&next[k]>current[k]);
  if(!gains.length)continue;
  const row=check(originalCooler,motherboard,item);
  for(const gain of gains)retain(gain,row);
 }
 const platformParts=fixedParts.filter(p=>[find('Процессоры')?.skuOver,find('Оперативная память')?.skuOver].includes(p.skuOver));
 const platforms=read(board,headroom+mb.price+cooler.price+box.price+originalFanCost,motherboard.specifications.socket?[{field:'socket',op:'eq',value:motherboard.specifications.socket}]:[])
  .filter(b=>!catalog.rejectCandidate?.({snapshotId:catalog.snapshotId,parts:[...platformParts,{skuOver:b.skuOver,quantity:1}]}));
 const pinned=Object.keys(request?.partPreferences?.skus||{}).some(isCooler);
 const candidates=pinned?[]:read(liquid,headroom+cooler.price+mb.price+box.price+originalFanCost);
 const towers=cooler.category===liquid||request?read(air,headroom+cooler.price+box.price+originalFanCost):[];
 function compatibleCase(item,c){
  const s=item.specifications;
  if(item.category===liquid)return caseSupportsRadiator(c.specifications.radiatorSupport,s.radiatorSizeMm)==='yes';
  return s.dimensionsMm?.heightMm>0&&s.dimensionsMm.heightMm<=c.specifications.maxCpuCoolerHeightMm;
 }
 if(request?.coolingReserve&&!pinned){
  let baselineAir,testedAir;
  const required=baseline.coolingAssessment?.reserve?.requiredW;
  for(const item of towers){
   const couldHaveEvidence=coversLoad(item,required)||item.specifications.officialCpuSupport?.length;
   const fitsCurrent=compatibleCase(item,cabinet);
   const direct=fitsCurrent&&(!baselineAir||couldHaveEvidence)?check(item):null;
   if(direct&&!baselineAir)baselineAir={...direct,skuOver:item.skuOver};
   if(!couldHaveEvidence)continue;
   const directEvidence=['load_test','official_headroom'].includes(direct?.coolingAssessment?.reserve?.basis);
   if(directEvidence){
    testedAir={...direct,skuOver:item.skuOver};
    break;
   }
   for(const c of cases){
    if(c.skuOver===box.skuOver||!compatibleCase(item,c)||fixedPrice+item.price+mb.price+c.price>ceiling)continue;
    const row=check(item,motherboard,c);
    if(!['load_test','official_headroom'].includes(row?.coolingAssessment?.reserve?.basis))continue;
    if(!testedAir||row.total<testedAir.total)testedAir={...row,skuOver:item.skuOver};
   }
  }
  if(baselineAir?.skuOver!==cooler.skuOver)retain('rated_air',baselineAir);
  if(testedAir?.skuOver!==cooler.skuOver)retain('verified_air',testedAir);
 }else if(request){
  const cpu=find('Процессоры');
  for(const choice of coolingChoices({start:baseline,cpu:cpu&&details(cpu.skuOver),current:details(cooler.skuOver),
    candidates:[...towers,...candidates],cat:catalog,budget:ceiling,request})){
   if(choice.skuOver!==cooler.skuOver)retain(choice.reason,choice);
  }
 }
 if(cooler.category===liquid&&!request?.coolingReserve&&!pinned)candidates.push(...towers);
 for(const item of candidates){
  if(item.skuOver===cooler.skuOver)continue;
  const aio=item.category===liquid,s=item.specifications,key=coolingLabel(item.category,s);
  if(!key)continue;
  const boards=aio?platforms.filter(b=>coolingConnectionFit(b.specifications,s,{liquid:true}).fit==='yes'):[motherboard];
  const boxes=aio?cases.filter(c=>compatibleCase(item,c)):[cabinet];
  const resource=request?.coolingReserve&&aio?'liquid':key;
  const priorTotal=witnesses.get(resource)?.total??Infinity;
  const minimumHardware=Math.min(...boards.map(b=>b.price))+Math.min(...boxes.map(c=>c.price));
  if(fixedPrice+item.price+minimumHardware>=priorTotal)continue;
  // Prefer keeping existing hardware. Compare totals within the same number of replacements.
  let best=null,leastChanges=Infinity;
  for(const b of boards)for(const c of boxes){
   const changes=Number(b.skuOver!==mb.skuOver)+Number(c.skuOver!==box.skuOver);
   const minimum=fixedPrice+item.price+b.price+c.price;
   if(minimum>ceiling||changes>leastChanges||changes===leastChanges&&minimum>=best.total)continue;
   const row=check(item,b,c);
   if(row&&(changes<leastChanges||row.total<best.total)){best=row;leastChanges=changes;}
  }
  retain(resource,best);
 }
 const seen=new Set();
 return [...witnesses].filter(([,row])=>{const key=JSON.stringify(row.parts);if(seen.has(key))return false;seen.add(key);return true;})
  .map(([resource,row])=>({kind:'cooling_case',resource,category:'Охлаждение и корпус',finiteBoard:true,candidates:[row],
    ...(request?.coolingReserve&&['rated_air','verified_air','liquid'].includes(resource)?{coolingComparison:true}:{})}));
}
module.exports={coolingCaseOptions,coolingLabel,caseFeatures,air,liquid};
