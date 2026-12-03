'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {replayFingerprint}=require('../tools/verify-ai-decision.cjs');
test('explicit resume ignores only the countdown, retaining request, catalog, limits, instructions and history',()=>{
 const data={providerOptions:{organizationId:1},instructions:'compare',schema:{type:'object'},input:[{role:'user',content:JSON.stringify({
  request:{budget:450000},catalog:{snapshotId:'original'},remainingCalls:18,remainingTimeSeconds:400})},{role:'user',content:'{"tool":"details","result":{"price":100}}'}]};
 const changed=structuredClone(data),first=JSON.parse(changed.input[0].content);first.remainingTimeSeconds=450;changed.input[0].content=JSON.stringify(first);
 assert.notEqual(replayFingerprint(data),replayFingerprint(changed));assert.equal(replayFingerprint(data,true),replayFingerprint(changed,true));
 for(const mutate of [d=>{d.instructions='different';},d=>{d.providerOptions.organizationId=2;},d=>{d.input[1].content='different';},
  d=>{const f=JSON.parse(d.input[0].content);f.request.budget=500000;d.input[0].content=JSON.stringify(f);},
  d=>{const f=JSON.parse(d.input[0].content);f.catalog.snapshotId='changed';d.input[0].content=JSON.stringify(f);},
  d=>{const f=JSON.parse(d.input[0].content);f.remainingCalls=20;d.input[0].content=JSON.stringify(f);}]){
  const other=structuredClone(changed);mutate(other);assert.notEqual(replayFingerprint(data,true),replayFingerprint(other,true));
 }
});
