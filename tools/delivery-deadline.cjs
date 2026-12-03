'use strict';

const {calendarDate}=require('./branch-calendar.cjs');
const {deliveryPlans,scopeData}=require('./urgent-build.cjs');
const {buildPc}=require('./pc-builder.cjs');
const {createAiCatalogSession}=require('./ai-catalog-session.cjs');
const {prepare}=require('./hybrid/prepare.cjs');

function deliveryCalendar(now){
  const today=calendarDate(now);
  const tomorrow=new Date(Date.parse(today)+86400000).toISOString().slice(0,10);
  return {today,tomorrow};
}

function deliveryDateOptions(data,city,localOnly,now=new Date().toISOString()){
  const tiers=deliveryPlans({data,city,branches:data.getBranches(city),expedited:true,now});
  const plans=localOnly?tiers.local:[...tiers.local,...tiers.transfer];
  const dates=[...new Set(plans.map(plan=>plan.readyBy))].sort();
  const {today,tomorrow}=deliveryCalendar(now);
  return dates.map(date=>({date,label:date===today?'Сегодня':date===tomorrow?'Завтра':null}));
}

function validDeliveryDate(value){
  return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
    Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
}

function findDeadlineBuild({data,organizationId,request,deadline,signal,selectReplacement,now=new Date().toISOString()}){
  const {city}=request;
  const branches=data.getBranches(city);
  const localOnly=request.partPreferences.localStock===true;
  const dates=deliveryDateOptions(data,city,localOnly,now).map(option=>option.date);
  const first=dates.filter(date=>date<=deadline).at(-1);
  const targets=[...(first?[first]:[]),...dates.filter(date=>date>deadline)];
  for(const readyBy of targets){
    const matches=[];
    for(const branch of branches){
      signal?.throwIfAborted();
      const plan={mode:localOnly?'local':'transfer',readyBy,branch,expedited:true,sameDay:readyBy===calendarDate(now)};
      const scoped=scopeData(data,plan,now);
      const criteria={...request,deliveryPriority:{readyBy,localOnly}};
      const scope={organizationId,city,pickupBranch:branch.code,request:criteria};
      if(selectReplacement){
        const replacement=selectReplacement(scope,scoped);
        if(replacement.parts)matches.push({plan,replacement});
        continue;
      }
      const catalog=createAiCatalogSession({...scope,localData:scoped});
      const check=parts=>{
        const selection=catalog.validate({snapshotId:catalog.snapshotId,parts});
        return selection.ok&&selection.schedule?.readyDate<=readyBy?selection:null;
      };
      const result=buildPc({...criteria,localData:scoped,pickupBranch:branch.code});
      let candidate=result.ok&&!result.build.overBudget&&check(result.build.parts.map(({skuOver,quantity})=>({skuOver,quantity})));
      if(!candidate&&request.buildEngine!=='local'){
        let seed;
        try{seed=prepare({cat:catalog,localData:scoped,scope});}
        catch(error){if(!/minimum not verified|unproven office minimum/.test(error.message))throw error;}
        for(const option of seed?.options||[]){
          candidate=check(option.parts);
          if(candidate)break;
        }
      }
      if(candidate)matches.push({plan,candidate});
    }
    if(matches.length){
      if(selectReplacement){
        matches.sort((a,b)=>a.replacement.readyDate.localeCompare(b.replacement.readyDate)||a.replacement.total-b.replacement.total);
        const {plan,replacement}=matches[0];
        return {...plan,...replacement};
      }
      matches.sort((a,b)=>a.candidate.schedule.readyDate.localeCompare(b.candidate.schedule.readyDate)||a.candidate.total-b.candidate.total);
      const {plan,candidate}=matches[0];
      return {...plan,sameDay:candidate.schedule.sameDayAssembly===true,
        parts:candidate.parts.map(({skuOver,quantity})=>({skuOver,quantity}))};
    }
  }
  return null;
}

module.exports={deliveryCalendar,deliveryDateOptions,findDeadlineBuild,validDeliveryDate};
