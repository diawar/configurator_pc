'use strict';
const {timings,memoryProfileSupport}=require('./component-budget.cjs');
const ramCategory='Оперативная память';
const ramComparisonGuidance='Compare installed RAM price, capacity and module count across kits. Faster MT/s or CAS is a gain only if RAM and SSD capacities hold. Explain tradeoffs and unknown timings.';

function kitShape(s){
  return [s.memoryType,s.capacityGB,s.moduleCount].join('|');
}

// CL first, then comparable secondary timings. Missing values never win a comparison.
function compareTimings(a,b){
  const left=timings(a).ns,right=timings(b).ns;
  if(!left||!right)return 0;
  for(let i=0;i<left.length;i++){
    if(left[i]!=null&&right[i]!=null&&left[i]!==right[i])return left[i]-right[i];
  }
  return 0;
}
function timingPool(cards,groupLimit=Infinity){
  const groups=new Map();
  for(const c of cards){
    const key=[kitShape(c.specifications),c.specifications.speedMTs].join('|');
    if(!groups.has(key)){
      if(groups.size>=groupLimit)continue;
      groups.set(key,{base:c,best:null});
    }
    const group=groups.get(key);
    if(timings(c.specifications).ns&&(!group.best||compareTimings(c.specifications,group.best.specifications)<0))
      group.best=c;
  }
  return [...new Set([...groups.values()].flatMap(g=>[g.base,g.best]).filter(Boolean))];
}
function sameCapacityQuantity(original,quantity,candidate){
  const units=original.capacityGB*quantity/candidate.capacityGB;
  return original.memoryType===candidate.memoryType&&Number.isSafeInteger(units)&&units>0?units:null;
}

function ratedComparison(a,b,selectedQuantity=1,alternativeQuantity=1){
  if(!a||!b||!a.memoryType||sameCapacityQuantity(a,selectedQuantity,b)!==alternativeQuantity||
    !(a.moduleCount>0)||!(b.moduleCount>0))return null;
  const left=timings(a).ns,right=timings(b).ns;
  if(!compareTimings(a,b))return null;
  return {selectedNs:left,alternativeNs:right,selectedModules:a.moduleCount*selectedQuantity,
    alternativeModules:b.moduleCount*alternativeQuantity};
}

function betterRatedMemory(original,candidate){
  const left=timings(original).ns,right=timings(candidate).ns;
  return Boolean(left&&right&&candidate.speedMTs>=original.speedMTs&&
    compareTimings(candidate,original)<0&&right.every((value,i)=>value===null||left[i]===null||value<=left[i]));
}

// Resolve a price/latency pair on the actual complete platform before packing the ten starts.
function timingStarts(starts,{cards,index,request,budget,cat,preferBetterValue=false}){
  if(request.partPreferences?.skus?.[ramCategory])return starts;
  const memory=cards.filter(c=>c.category===ramCategory);
  let best=null,first=starts[0];
  const savings=[];
  for(const start of starts){
    if(!start)continue;
    const slot=start.parts.findIndex(p=>index.get(p.skuOver)?.category===ramCategory);
    if(slot<0)continue;
    const part=start.parts[slot],original=index.get(part.skuOver);
    const selectedPrice=original.price*part.quantity;
    const options=memory.flatMap(card=>{
      const quantity=sameCapacityQuantity(original.specifications,part.quantity,card.specifications);
      const price=card.price*quantity;
      return quantity&&quantity<=(card.stock??Infinity)&&timings(card.specifications).ns&&
        start.total+price-selectedPrice<=budget?[{card,quantity,price}]:[];
    }).sort((a,b)=>a.price-b.price||compareTimings(a.card.specifications,b.card.specifications));
    if(!options.length||options.every(o=>o.card===original))continue;
    const base=cat.validate({snapshotId:cat.snapshotId,parts:start.parts});
    if(!base.ok)continue;
    const verified=new Map();
    function checked(option){
      const {card,quantity}=option;
      if(card===original)return start;
      if(verified.has(option))return verified.get(option);
      const parts=start.parts.map((p,i)=>i===slot?{skuOver:card.skuOver,quantity}:p);
      const v=cat.validate({snapshotId:cat.snapshotId,parts});
      const result=v.ok&&v.total<=budget&&v.warnings.every(w=>base.warnings.includes(w))?
        {parts,total:v.total,warnings:v.warnings,schedule:v.schedule}:null;
      verified.set(option,result);
      return result;
    }
    const board=start.parts.map(p=>index.get(p.skuOver)).find(c=>c?.category==='Материнские платы')?.specifications;
    const supports=option=>memoryProfileSupport(option.card.specifications,board).tuningAllowed;
    const fasterSavings=options.filter(o=>o.price<selectedPrice&&betterRatedMemory(original.specifications,o.card.specifications))
      .sort((a,b)=>Number(supports(b))-Number(supports(a))||a.price-b.price);
    const peer=fasterSavings.find(checked);
    if(peer)savings.push({start,alternative:checked(peer)});
    if(preferBetterValue&&start===starts[0]&&base.schedule?.readyDate){
      const current=timings(original.specifications).ns;
      for(const option of fasterSavings){
        if(!supports(option)||option.quantity*option.card.specifications.moduleCount!==part.quantity*original.specifications.moduleCount)continue;
        const ns=timings(option.card.specifications).ns;
        if(!current||ns[0]>=current[0]||!current.every((v,i)=>v===null||ns[i]!==null&&ns[i]<=v))continue;
        const better=checked(option);
        if(better?.schedule?.readyDate&&better.schedule.readyDate<=base.schedule.readyDate){first=better;break;}
      }
    }
    const cheap=options.find(checked);
    if(!cheap)continue;
    const upgrades=options.filter(o=>compareTimings(o.card.specifications,cheap.card.specifications)<0)
      .sort((a,b)=>Number(supports(b))-Number(supports(a))||a.price-b.price||compareTimings(a.card.specifications,b.card.specifications));
    for(const option of upgrades){
      const supported=supports(option),extra=option.price-cheap.price;
      if(best&&(best.supported&&!supported||best.supported===supported&&extra>=best.extra))break;
      const alternative=checked(option);
      if(alternative){best={cheapBuild:checked(cheap),alternative,supported,extra};break;}
    }
  }
  const saving=savings.find(s=>s.start===starts[0])||savings.sort((a,b)=>
    (b.start.total-b.alternative.total)-(a.start.total-a.alternative.total))[0];
  if(saving||best)return [first,...(saving?[saving.alternative,saving.start]:[]),
    ...(best?[best.cheapBuild,best.alternative]:[]),...starts.slice(1)];
  return first===starts[0]?starts:[first,...starts.slice(1)];
}
module.exports={ramCategory,ramComparisonGuidance,timingPool,compareTimings,ratedComparison,timingStarts,sameCapacityQuantity,betterRatedMemory};
