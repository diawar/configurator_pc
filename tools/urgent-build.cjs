'use strict';

const {buildSchedule,calendarDate,beforeSameDayCutoff}=require('./branch-calendar.cjs');

function requestedUrgency(message){
  const text=String(message||'').toLowerCase().replace(/ё/g,'е');
  if(/(?:не\s+срочно|срочность\s+не\s+важна|могу\s+подождать)/u.test(text))return false;
  if(/(?:^|[^\p{L}])(?:срочно|срочный|срочная|срочную)(?!\p{L})/u.test(text))return true;
}

const localStockRequested=message=>/без\s+межгорода|только\s+из\s+наличия/iu.test(message||'');

function isUrgent(body,preferences){
  return requestedUrgency(body.changeRequest)??preferences.urgent??requestedUrgency(body.tasks)??false;
}

function prioritizesLocalStock(body,preferences){
  return isUrgent(body,preferences)||preferences.localStock===true||localStockRequested(body.changeRequest)||localStockRequested(body.tasks);
}

// A willingness to wait broadens the comparison only for an initial
// recommendation. Never remove a deadline, a local-stock rule or a pin.
function canWaitForFit(request){
  const prefs=request.partPreferences||{};
  if(request.deliveryDeadline||request.deliveryPriority||request.changeRequest||request.manualEdit||
     prefs.minimumCost||prioritizesLocalStock(request,prefs))return false;
  const text=String(request.customerWishes||request.tasks||'').split('\nОбязательные условия, нарушенные')[0];
  if(/(?:не\s+(?:могу|хочу|готов[аы]?|буду|стану)\s+(?:\S+ ){0,2}(?:подо)?ждать|(?:подо)?ждать (?:не|нельзя)|(?:только|нуж\p{L}*) (?:сегодня|завтра)|не позднее|ждать (?:до )?\d+|до \d{1,2}[./]\d{1,2})/iu.test(text))return false;
  return /(?:^|[^\p{L}])(?:не (?:спешу|тороплюсь|срочно)|сроки? (?:не (?:важ\p{L}*|критич\p{L}*|горят)|терп\p{L}*)|(?:могу|можно|готов[аы]?|есть смысл|соглас\p{L}*)\s+(?:немного\s+)?(?:подо)?ждать|подожду)(?!\p{L})/iu.test(text);
}

function logistics(data,createdAt,expedited=false){
  const operations=data.getOperations?.()||{};
  const sources=new Map((operations.branches||[]).filter(b=>b.active).map(b=>[b.source_label||b.code,b.city]));
  const dates=new Map();
  const local=(row,city)=>sources.has(row.offer.supplier)?sources.get(row.offer.supplier)===city:row.offer.local===true;
  function ready(row,city,branch){
    const {supplier,days}=row.offer;
    const key=JSON.stringify([city,branch,supplier,days]);
    if(!dates.has(key)){
      let date=null;
      try{
        date=buildSchedule(createdAt,days,operations,{destinationCity:city,destinationBranch:branch,
          parts:[{supplier}],urgent:expedited,requireBranches:typeof data.getBranches==='function'}).readyDate;
      }catch(error){if(!(error instanceof Error))throw error;}
      dates.set(key,date);
    }
    return dates.get(key);
  }
  return {local,ready};
}

function scopeData(data,plan,createdAt=new Date().toISOString()){
  if(!plan||plan.mode==='unresolved')return data;
  const {local,ready}=logistics(data,createdAt,plan.expedited);
  const scoped=new Map();
  const sameDayWindowClosed=plan.sameDay&&!beforeSameDayCutoff(createdAt)||
    plan.sameDay&&calendarDate(createdAt)!==plan.readyBy;
  const readyBy=sameDayWindowClosed?null:plan.readyBy;
  return {...data,getBuildCandidates(city,branch){
    const key=JSON.stringify([city,branch]);
    if(scoped.has(key))return scoped.get(key);
    const bySku=new Map();
    for(const row of data.getBuildCandidates(city,branch,{allOffers:true})){
      if(plan.mode==='local'&&!local(row,city))continue;
      if(sameDayWindowClosed&&(branch!==plan.branch.code||row.offer.supplier!==(plan.branch.source_label||plan.branch.code)))continue;
      const date=ready(row,city,branch);
      if(!date||(readyBy&&date>readyBy))continue;
      const offers=bySku.get(row.skuOver)||[];
      offers.push({row,date});
      bySku.set(row.skuOver,offers);
    }
    const matching=[...bySku.values()].map(offers=>{
      offers.sort((a,b)=>a.row.offer.price-b.row.offer.price||b.row.offer.quantity-a.row.offer.quantity||a.date.localeCompare(b.date));
      const {row}=offers[0];
      if(!plan.earliest||offers.length===1)return row;
      let stock=row.offer.quantity;
      const largerOffers=[];
      for(const {row:other} of offers.slice(1)){
        if(other.offer.quantity<=stock)continue;
        largerOffers.push(other.offer);
        stock=other.offer.quantity;
      }
      return largerOffers.length?{...row,largerOffers}:row;
    });
    scoped.set(key,matching);
    return matching;
  }};
}

function deliveryPlans({data,city,branches,expedited,now=new Date().toISOString()}){
  const {local,ready}=logistics(data,now,expedited);
  const today=calendarDate(now);
  const tiers={local:[],transfer:[]};
  for(const branch of branches){
    const rows=data.getBuildCandidates(city,branch.code,{allOffers:true});
    for(const mode of Object.keys(tiers)){
      const eligible=mode==='local'?rows.filter(row=>local(row,city)):rows;
      const dates=[...new Set(eligible.map(row=>ready(row,city,branch.code)).filter(Boolean))];
      for(const readyBy of dates)tiers[mode].push({mode,readyBy,branch,expedited,
        sameDay:mode==='local'&&expedited&&branch.same_day_urgent===true&&readyBy===today&&beforeSameDayCutoff(now)});
    }
  }
  return tiers;
}

function planUrgent({data,request,branches,search,now=new Date().toISOString()}){
  const expedited=isUrgent(request,request.partPreferences||{});
  const tiers=deliveryPlans({data,city:request.city,branches,expedited,now});
  let memoryFallback=null;
  for(const candidates of Object.values(tiers)){
    candidates.sort((a,b)=>a.readyBy.localeCompare(b.readyBy));
    for(const plan of candidates){
      const scoped=scopeData(data,plan,now);
      const seed=search(scoped,plan.branch);
      if(!seed)continue;
      if(!seed.build?.singleMemoryFallback)return {...plan,seed};
      memoryFallback??={...plan,seed};
    }
  }
  return memoryFallback||{mode:'unresolved',branch:branches[0]};
}

// Keep quantity on one supplier and price the requested units at the cheapest
// supplier with sufficient stock inside the chosen assembly window.
function withQuantityOffers(data){
  return {...data,getBuildCandidates(city,branch,options){
    return data.getBuildCandidates(city,branch,{...options,quantityOffers:true});
  }};
}

function offerForQuantity(row,quantity){
  if(row?.offer.quantity>=quantity)return row.offer;
  return row?.largerOffers?.find(offer=>offer.quantity>=quantity);
}

function planEarliestBuild({data,request,branches,search,now=new Date().toISOString()}){
  if(canWaitForFit(request))return null;
  const inventory=new Map();
  const source={...data,getBuildCandidates(city,branch,options){
    if(!options?.allOffers)return data.getBuildCandidates(city,branch,options);
    if(!inventory.has(branch))inventory.set(branch,data.getBuildCandidates(city,branch,options));
    return inventory.get(branch);
  }};
  const {transfer}=deliveryPlans({data:source,city:request.city,branches,expedited:false,now});
  transfer.sort((a,b)=>a.readyBy.localeCompare(b.readyBy));
  let best=null;
  for(const tier of transfer){
    if(best&&!best.seed.singleMemoryFallback&&tier.readyBy>best.readyBy)break;
    const plan={...tier,earliest:true};
    const seed=search(scopeData(source,plan,now),plan);
    if(!seed)continue;
    if(!best||best.seed.singleMemoryFallback&&!seed.singleMemoryFallback||
      Boolean(seed.singleMemoryFallback)===Boolean(best.seed.singleMemoryFallback)&&
      tier.readyBy===best.readyBy&&seed.total<best.seed.total)best={...plan,seed};
  }
  return best;
}

function urgencyDetails(data,city,branch,parts,plan){
  if(!plan)return undefined;
  const {local}=logistics(data,new Date().toISOString());
  const warehouses=data.getBuildCandidates(city,branch.code,{allOffers:true});
  const transfers=parts.filter(part=>{
    const row=warehouses.find(r=>r.skuOver===part.skuOver&&r.offer.supplier===part.supplier);
    return row&&!local(row,city);
  }).map(({category,name,quantity,transferBusinessDays})=>({category,name,quantity,transferBusinessDays}));
  return {mode:transfers.length?'transfer':'local',branchCode:branch.code,branchName:branch.name||branch.code,transfers,
    ...(plan.mode==='unresolved'?{withinBudgetSearch:false}:{})};
}

module.exports={canWaitForFit,requestedUrgency,localStockRequested,isUrgent,prioritizesLocalStock,scopeData,deliveryPlans,planUrgent,planEarliestBuild,withQuantityOffers,offerForQuantity,urgencyDetails};
