'use strict';

// Read the supplied catalogue only. No Mini App sessions or customer orders.
const {createCorelabData}=require('./corelab-data.cjs');
const {buildPc}=require('./pc-builder.cjs');

function buildPost(localData,{city,budget,purpose}){
  const result=buildPc({city,purpose,budget:budget||100000000,localData,
    cpu:'На усмотрение специалиста',buildEngine:'local',
    minimizeOfficeCaseCost:purpose==='Для офиса'});
  if(!result.ok)return {code:result.code};
  const {parts,total}=result.build;
  if(budget && total>budget)return {code:'over_budget'};
  return {purpose,parts:parts.map(({skuOver,quantity,name,category})=>({skuOver,quantity,name,category}))};
}

if(require.main===module){
  const {feed,...request}=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
  const data=createCorelabData(feed.items,undefined,{...feed,paymentPricing:'p1'});
  process.stdout.write(JSON.stringify(buildPost(data,request)));
}

module.exports={buildPost};
