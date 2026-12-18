'use strict';
const {coolingCaseOptions}=require('./cooling-case-options.cjs');
const {isCooler}=require('./cooler-load-evidence.cjs');
const {partKey}=require('./customer-offer-comparison.cjs');

const object=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
const reason={type:'string',minLength:1,maxLength:280};
const compactPart=({skuOver,name,category,price,quantity})=>({skuOver,name,category,price,quantity});

function coolingOfferBoard(catalog,offer,ceiling){
  const validate=parts=>catalog.validate({snapshotId:catalog.snapshotId,parts:parts.map(({skuOver,quantity})=>({skuOver,quantity}))});
  const base=validate(offer.parts);
  if(!base.ok||!base.coolingAssessment?.reserve?.basis||base.total!==offer.total||partKey(base.parts)!==partKey(offer.parts))return null;
  const describe=(id,group,checked)=>{
    const cooler=checked.parts.find(p=>isCooler(p.category));
    const spec=catalog.details({skus:[cooler.skuOver]}).items[0].specifications;
    const signature=p=>p.skuOver+':'+p.quantity;
    const original=new Set(base.parts.map(signature)),next=new Set(checked.parts.map(signature));
    return {id,group,cooler:compactPart(cooler),reserve:checked.coolingAssessment.reserve,
      lighting:spec.lightingConnectors??null,radiatorMm:spec.radiatorSizeMm??null,
      total:checked.total,delta:checked.total-base.total,readyDate:checked.schedule?.readyDate,warnings:checked.warnings,
      removed:base.parts.filter(p=>!next.has(signature(p))).map(compactPart),
      added:checked.parts.filter(p=>!original.has(signature(p))).map(compactPart)};
  };
  const groups=coolingCaseOptions(catalog,base,ceiling,{onlyCooling:true}).filter(g=>g.coolingComparison);
  const baseline=describe('current','current',base);
  const options=groups.map((g,i)=>describe('k'+i,g.resource,validate(g.candidates[0].parts)));
  return {cpu:compactPart(base.parts.find(p=>p.category==='Процессоры')),
    gpu:base.parts.find(p=>p.category==='Видеокарты')?.name||null,baseline,options};
}

const guidance='Every option is a compatible, budget-eligible complete build on the SAME CPU and GPU. Only the cooler and documented dependencies can change. Use exact recorded cooler model, temperatures and test conditions. A rating is a paper reserve, not a measured temperature. An independent test on another rig documents sustained load capacity only, not a temperature or noise win on this exact CPU. Unknown is not confirmed. A higher watt rating, radiator size, or lighting alone does not justify an upgrade. Compare every option against the customer build and any basic air option before judging the cost. Respect the requested workload and cooling preferences. Reply in Russian.';

async function reviewOfferCooling({catalog,offers,ceiling,select,audit,signal}){
  const boards=offers.map((offer,index)=>{
    const board=coolingOfferBoard(catalog,offer,ceiling);
    return board&&{...board,index};
  }).filter(Boolean);
  if(!boards.some(board=>board.options.length))return {status:'no_alternatives',boards,approved:[]};
  const request=catalog.customerRequest();
  const inputs={purpose:request.purpose,tasks:request.tasks,budget:ceiling,boards};
  const choices=Object.fromEntries(boards.flatMap(({index,options})=>options.map(option=>['o'+index+option.id,option])));
  const schema=fields=>object(Object.fromEntries(Object.keys(choices).map(key=>[key,object(fields)])));
  const call=(provider,instructions,schema,data)=>provider({
    input:[{role:'user',content:JSON.stringify(data)}],instructions:guidance+' '+instructions,schema,signal});
  const verify=(data,field)=>{
    if(!data||Object.keys(data).length!==Object.keys(choices).length||
      Object.keys(choices).some(key=>typeof data[key]?.[field]!=='boolean'||
        typeof data[key].reason!=='string'||!data[key].reason.trim()||data[key].reason.length>280))
      throw Error('invalid_cooling_review');
  };
  const proposed=await call(select,'For every ID explain the actual tradeoff and set recommend=true only if the premium or saving makes sense for this customer. These are optional recommendations for this exact build.',
    schema({recommend:{type:'boolean'},reason}),inputs);
  verify(proposed,'recommend');
  const verdict=await call(audit,'Use supplied totals and deltas. Independently check the changed parts, the cooling reserve, and every proposed reason/recommendation. Set justified=true only when the recommendation or rejection follows from the exact comparison. Do not approve unsupported ARGB, noise, or cooling claims. Write one complete Russian sentence within 180 characters. Omit prices and references to server calculations.',
    schema({justified:{type:'boolean'},reason}),{...inputs,proposed});
  verify(verdict,'justified');
  const approved=boards.flatMap(({index,options})=>options.flatMap(option=>{
    const id='o'+index+option.id;
    return proposed[id].recommend&&verdict[id].justified?[{index,...option,reason:verdict[id].reason}]:[];
  }));
  return {status:'reviewed',boards,proposed,verdict,approved};
}

function customerReason({reserve,reason}){
  const {ratingW,requiredW}=reserve||{};
  if(reserve?.basis==='rated_capacity'&&ratingW>=requiredW&&requiredW>0)
    return 'Кулер рассчитан на '+ratingW+' Вт при требовании '+requiredW+' Вт. Запас по паспорту — '+(ratingW-requiredW)+' Вт.';
  const text=require('./build-price-narrative.cjs').withoutMoney(reason).trim();
  return text.replace(/[^.!?]*$/u,'').trim()||'Совместимость проверена для этой сборки.';
}
module.exports={customerReason,coolingOfferBoard,reviewOfferCooling};
