'use strict';

// Read the supplied catalogue only. No Mini App sessions or customer orders.
const {createCorelabData,componentFromAttributes}=require('./corelab-data.cjs');
const {buildPc,gpuPowerFit,CATEGORY_FACT}=require('./pc-builder.cjs');
const {cpuCoolingPower}=require('./cpu-cooling-power.cjs');
const {requirements,meets}=require('./psu-policy.cjs');

function checkPower(items,sets){
  const index=new Map(items.map(item=>[String(item.skuOver),item]));
  return sets.map(parts=>{
    const selected=parts.map(p=>({...index.get(String(p.sku)),quantity:p.quantity}));
    if(selected.some(p=>!p.category))return false;
    const count=category=>selected.reduce((n,p)=>n+(p.category===category?p.quantity:0),0);
    function spec(category){
      const p=selected.find(p=>p.category===category);
      return p&&componentFromAttributes(category,p.attributes||{})?.facts[CATEGORY_FACT[category]]?.value;
    }
    const cpu=selected.find(p=>p.category==='Процессоры');
    const cpuW=cpuCoolingPower(spec('Процессоры'),cpu?.name);
    const gpu=spec('Видеокарты'),psu=spec('Блоки питания');
    if(!cpuW||!psu||count('Видеокарты')!==(gpu?1:0))return false;
    return meets(psu,requirements(gpu,cpuW,count('Твердотельные диски (SSD)'),count('Жесткие диски 3.5" (для ПК)'))) &&
      (!gpu||gpuPowerFit(gpu.powerConnectors,psu)==='yes');
  });
}

function buildPost(localData,{city,budget,purpose}){
  const result=buildPc({city,purpose,budget:budget||100000000,localData,
    cpu:'На усмотрение специалиста',buildEngine:'local',
    editorialStorageFallback:true,minimizeOfficeCaseCost:purpose==='Для офиса'});
  if(!result.ok)return {code:result.code};
  const {parts,total}=result.build;
  if(budget && total>budget)return {code:'over_budget'};
  return {purpose,parts:parts.map(({skuOver,quantity,name,category})=>({skuOver,quantity,name,category}))};
}

if(require.main===module){
  const {feed,...request}=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
  const result=request.checkParts?checkPower(feed.items,request.checkParts):
    buildPost(createCorelabData(feed.items,undefined,{...feed,paymentPricing:'p1'}),request);
  process.stdout.write(JSON.stringify(result));
}

module.exports={buildPost,checkPower};
