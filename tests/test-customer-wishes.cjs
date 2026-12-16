'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {review,dialogue}=require('../tools/customer-wishes.cjs');
const {analyzeGames}=require('../tools/game-context.cjs');
const build=(sku,total=100,day=10)=>({total,readyDate:'2026-12-'+day,caseAppearance:{sku},parts:[{skuOver:sku,quantity:1,name:sku}]});
const input=offers=>({offers,rows:[],request:{budget:150},conversation:[{role:'user',text:'стиль киберпанк'}]});
const response=choice=>({choice,findings:[{status:'partial'}],reason:'Ближе к запросу'});
test('style and game are distinct, sensitive fields and contacts stay out',()=>{
 assert.deepEqual(analyzeGames('в стиле киберпанк').titles,[]);
 assert.deepEqual(analyzeGames('играю в Cyberpunk 2077').titles,['Cyberpunk 2077']);
 const turns=dialogue([{role:'user',content:JSON.stringify({message:'Тихий ПК +7 777 111 22 33 x@example.org',profile:'secret'})}]);
 assert.deepEqual(turns,[{role:'user',text:'Тихий ПК [скрыто][скрыто]'}]);
});
test('only timely affordable validated cases can be promoted and are independently reviewed again',async()=>{
 const offers=[{...build('basic'),caseOptions:[build('late',120,11),build('expensive',180),build('glass',125)]}];
 let calls=0;
 const result=await review({...input(offers),provider:async({input})=>{
  const data=JSON.parse(input[0].content);
  assert.deepEqual(data.options.map(x=>x.case.sku),['basic','glass']);
  assert.equal(data.current,calls++);
  return response(1);
 }});
 assert.equal(calls,2);
 assert.equal(offers[0].caseAppearance.sku,'glass');
 assert.equal(result.changes[0].to,125);
 assert.equal(offers[0].caseOptions[0].caseAppearance.sku,'basic');
});
test('cycles, the two correction cap and invalid choices are handled',async()=>{
 const options=()=>[build('a'),build('b'),build('c'),build('d')];
 for(const list of [[1,0],[1,2,3]]){
  const result=await review({...input(options()),provider:async()=>response(list.shift())});
  assert.equal(list.length,0);assert.equal(result.state,'unresolved');
 }
 await assert.rejects(review({...input(options()),provider:async()=>response(12)}),/invalid_wish_audit/);
});
