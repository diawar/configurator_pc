'use strict';
// Bounded examples of exact repairs, never an automatic replacement or ranking.
const {caseFanOptions}=require('./case-fan-options.cjs');
const CASE='Корпуса',FAN='Охлаждение для корпусов ПК',BOARD='Материнские платы';
const COOLERS=['Кулеры для процессоров','Системы водяного / жидкостного охлаждения (СЖО)'];
function buildRepairOptions({catalog,parts,validation,cards}){
 const codes=new Set([...(validation.violations||[]),...(validation.unknowns||[])].map(f=>f.code));
 const categories=new Set();
 if([...codes].some(c=>['case_fans_required','case_fans_unknown','case_fan_headers','fan_mounts_unknown','fan_mounts_insufficient','cooling_wiring'].includes(c)))categories.add(CASE);
 if(codes.has('cooling_wiring')){categories.add(FAN);categories.add(BOARD);for(const c of COOLERS)categories.add(c);}
 if(codes.has('cooling_mismatch')||codes.has('cooling_reserve_insufficient'))for(const c of COOLERS)categories.add(c);
 if(codes.has('m2_mount'))categories.add(BOARD);
 if(!categories.size)return [];
 const known=new Map(cards.map(c=>[c.skuOver,c]));
 const request=catalog.customerRequest(),ceiling=Math.min(request.budget,request.partPreferences?.maxTotal||Infinity);
 const available=new Set((catalog.summary().categories||[]).map(c=>c.category)),options=[];
 if(codes.has('case_fans_required') && available.has(FAN)){
  const selected=parts.map(p=>known.get(p.skuOver)),spec=category=>selected.find(c=>c?.category===category)?.specifications;
  const board=spec(BOARD),enclosure=spec(CASE),cooler=spec(COOLERS[0])||spec(COOLERS[1]);
  if(board&&enclosure&&cooler){
   const fans=[];
   for(let offset=0;;offset+=40){
    const page=catalog.search({category:FAN,sort:'price_asc',limit:40,offset});
    for(let i=0;i<page.items.length;i+=8)fans.push(...catalog.details({skus:page.items.slice(i,i+8).map(c=>c.skuOver)}).items);
    if(page.nextOffset==null)break;
   }
   const previous=selected.find(c=>c?.category===FAN);
   for(const choice of caseFanOptions(request,fans,enclosure,board,cooler)){
    const proposal=parts.filter(p=>p.skuOver!==previous?.skuOver).concat(choice.parts);
    const checked=catalog.validate({snapshotId:catalog.snapshotId,parts:proposal});
    if(!checked.ok)continue;
    const card=fans.find(c=>c.skuOver===choice.parts[0].skuOver);
    options.push({ok:true,replacedSku:previous?.skuOver||null,candidateSku:card.skuOver,category:FAN,name:card.name,
     removedSkus:previous?[previous.skuOver]:[],total:checked.total,warnings:checked.warnings||[],parts:proposal});
    break;
   }
  }
 }
 for(const category of categories){
  if(!available.has(category))continue;
  const original=parts.find(p=>known.get(p.skuOver)?.category===category);if(!original)continue;
  const removed=category===CASE?parts.filter(p=>known.get(p.skuOver)?.category===FAN):[];
  const removedIds=new Set(removed.map(p=>p.skuOver));
  const freed=removed.reduce((n,p)=>n+(known.get(p.skuOver)?.price||0)*p.quantity,0);
  const maxPrice=Number.isFinite(validation.total)?
   (ceiling-validation.total+(known.get(original.skuOver)?.price||0)*original.quantity+freed)/original.quantity:ceiling;
  if(maxPrice<=0)continue;
  const page=catalog.search({category,maxPrice,sort:'price_asc',limit:40});
  for(const candidate of page.items){
   if(candidate.skuOver===original.skuOver)continue;
   const proposal=parts.filter(p=>!removedIds.has(p.skuOver)).map(p=>({
    skuOver:p.skuOver===original.skuOver?candidate.skuOver:p.skuOver,quantity:p.quantity}));
   const checked=catalog.validate({snapshotId:catalog.snapshotId,parts:proposal});
   // Pinned parts, explicitly requested fans and all physical rules remain authoritative.
   if(!checked.ok)continue;
   options.push({ok:true,replacedSku:original.skuOver,candidateSku:candidate.skuOver,category,name:candidate.name,
    removedSkus:[...removedIds],total:checked.total,warnings:checked.warnings||[],parts:proposal});
   if(options.length===4)return options;
  }
 }
 return options;
}
module.exports={buildRepairOptions};
