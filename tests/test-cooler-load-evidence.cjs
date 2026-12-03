'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {air,liquid,loadTest,coolingChoices}=require('../tools/cooler-load-evidence.cjs');
const unit=(skuOver,price,brand='',model='',category=air)=>({skuOver,price,category,specifications:{loadTest:loadTest(brand,model)}});
const basic=unit('basic',6,'DeepCool','R-AG300-BKAMMG2');
const premium=unit('test',13,'ID-Cooling','SE-224-XTS BLACK');
const cpu={skuOver:'cpu',name:'Intel',specifications:{maxTurboPowerW:159}};
const start={total:106,parts:[{skuOver:'cpu',quantity:1},{skuOver:'basic',quantity:1}]};
function run({candidates,request={tasks:'Premiere'},budget=120}){
 const cat={validate:({parts})=>{
  assert.deepEqual(parts[0],start.parts[0]);
  const cooler=candidates.find(c=>c.skuOver===parts[1].skuOver);
  return {ok:cooler.skuOver!=='incompatible',warnings:cooler.skuOver==='warn'?['wiring']:[],total:100+cooler.price};
 }};
 return coolingChoices({start,request,cpu,current:basic,candidates,budget,cat});
}
test('Exact cooler revision, load coverage and cheapest feasible complete configurations',()=>{
 assert.equal(loadTest('ID-Cooling','SE-224-XTS MINI BLACK'),undefined);
 const candidates=[basic,...Array.from({length:12},(_,i)=>unit(String(i),7)),premium,
  {...premium,skuOver:'incompatible',price:9},{...premium,skuOver:'warn',price:8}];
 assert.deepEqual(run({candidates}).map(c=>[c.skuOver,c.total]),[['basic',106],['test',113]]);
 assert.deepEqual(run({candidates,budget:111}).map(c=>c.skuOver),['basic']);
 assert.deepEqual(run({candidates,request:{tasks:'Forza Horizon 5'}}).map(c=>c.skuOver),['basic']);
 assert.deepEqual(run({candidates,request:{tasks:'Premiere',partPreferences:{skus:{[air]:'basic'}}}}),[]);
});
test('Liquid and air use the same evidence rule; unknown duration remains unknown',()=>{
 const water={...premium,category:liquid,price:10,skuOver:'liquid-test'};
 const short=unit('short',8,'DeepCool','R-LE360PRO-BKAMMC-G-1',liquid);
 assert.deepEqual(run({candidates:[premium,water,basic,short]}).map(c=>c.skuOver),['basic','liquid-test']);
});
