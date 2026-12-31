'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createBuildRequestReceipts}=require('../tools/build-request-receipts.cjs');
const body={sessionId:'s',requestId:'a'.repeat(48),buildEngine:'ai',budget:650000};
test('repeated worker failure uses one clean catalogue attempt and persists the result',async()=>{
 const session={},run=createBuildRequestReceipts({sessions:new Map([['s',session]])});
 const issue={reason:'build_type_error',phase:'finalization'};
 const request={...body,queuePolicy:'ai_required'};
 let calls=0;
 const out=await run(request,async(_,ctx)=>{
   if(++calls<3){
     ctx.onCheckpoint([{stage:'selection'}]);
     return {status:503,payload:{error:'build_worker_failed',calculationIssue:issue}};
   }
   assert.deepEqual(ctx,{catalogRecoveryIssue:issue});
   return {status:200,payload:{build:{catalogFallback:true,parts:[{skuOver:'1',quantity:1}]}}};
 });
 assert.equal(calls,3);
 assert.deepEqual(out.payload.calculationIssue,issue);
 assert.deepEqual(session.buildReceipts[body.requestId].parts,[{skuOver:'1',quantity:1}]);
});
test('an unavailable catalogue stops even without checkpoints',async()=>{
 const run=createBuildRequestReceipts({sessions:new Map([['s',{}]])});
 const request={...body,queuePolicy:'ai_required'};
 let count=0;
 const fail=async()=>{count++;return {status:503,payload:{error:'corelab_catalog_unavailable'}};};
 assert.equal((await run(request,fail)).status,202);
 for(let i=0;i<3;i++)assert.equal((await run(request,fail,{resumeOnly:true})).status,503);
 assert.equal(count,3);
});
test('completed replay revalidates exact parts and persists before any paid execution',async()=>{
 let saved=null,paid=0,checked=0;
 const session={};const store={save:(_,s)=>{saved=structuredClone(s);}};
 let run=createBuildRequestReceipts({sessions:new Map([['s',session]]),sessionStore:store});
 const execute=async request=>{
  assert.ok(saved.buildReceipts[body.requestId]);
  if(request.proposalParts){checked++;assert.deepEqual(request.proposalParts,[{skuOver:'ram',quantity:2}]);
   return {status:422,payload:{error:'needs_review'}};}
  paid++;return {status:200,payload:{build:{parts:[{skuOver:'ram',quantity:2}],total:10},partPreferences:{minMemoryGB:32}}};
 };
 assert.equal((await run(body,execute)).status,200);
 // Recreate the service from its persisted state, as after a restart.
 run=createBuildRequestReceipts({sessions:new Map([['s',saved]]),sessionStore:store});
 assert.equal((await run(body,execute)).status,422);
 assert.equal(paid,1);assert.equal(checked,1);
 assert.equal((await run({...body,budget:800000},execute)).payload.error,'request_conflict');
});
test('interruption and concurrent duplicate cannot restart paid generation',async()=>{
 const sessions=new Map([['s',{}]]),run=createBuildRequestReceipts({sessions});let attempts=0;
 const execute=async()=>{attempts++;throw Error('cancelled');};
 await assert.rejects(run(body,execute),/cancelled/);
 assert.equal((await run(body,execute)).payload.error,'build_request_interrupted');assert.equal(attempts,1);
 assert.equal((await run({...body,sessionId:'foreign'},execute)).payload.error,'session_expired');
});
test('a hard timeout without progress is terminal for this request, even after reconnect',async()=>{
 const session={};
 const run=createBuildRequestReceipts({sessions:new Map([['s',session]])});
 let calls=0;
 const execute=async()=>{calls++;throw Object.assign(Error(),{code:'build_timeout'});};
 const result=await run(body,execute,{onPending:()=>assert.fail('must not enqueue identical work')});
 assert.equal(result.status,503);
 assert.equal(result.payload.error,'build_timeout');
 assert.deepEqual(await run(body,execute,{resumeOnly:true}),result);
 assert.equal(calls,1);
 await run({...body,requestId:'b'.repeat(48)},execute);
 assert.equal(calls,2);
});

test('worker timeout continues from saved steps and a temporary outage resumes the same receipt after restart',async()=>{
 let saved,attempts=0;
 const session={};
 const store={save:(_,s)=>{saved=structuredClone(s);}};
 let run=createBuildRequestReceipts({sessions:new Map([['s',session]]),sessionStore:store});
 const steps=[{key:'a',answer:{action:'select'}}];
 const first=await run(body,async(_,ctx)=>{
   if(!attempts++){ctx.onCheckpoint(steps);throw Object.assign(Error(),{code:'build_timeout'});}
   assert.deepEqual(ctx.checkpoint,steps);
   return {status:503,payload:{error:'build_temporarily_unavailable'}};
 });
 assert.equal(first.status,202);
 run=createBuildRequestReceipts({sessions:new Map([['s',saved]]),sessionStore:store});
 const done=await run(body,async(_,ctx)=>{assert.deepEqual(ctx.checkpoint,steps);
   return {status:200,payload:{build:{parts:[{skuOver:'a',quantity:1}]}}};
 },{resumeOnly:true});
 assert.equal(done.status,200);
});
test('step journal reuses identical decisions but never an audit of a different comparison',async()=>{
 const {createStepJournal}=require('../tools/build-step-journal.cjs');let saved=[],calls=0;
 const create=()=>createStepJournal('snapshot',saved,x=>{saved=structuredClone(x)});
 const args=t=>({input:[{role:'user',content:JSON.stringify({remainingTimeSeconds:t,budget:100})}]});
 const provider=async()=>({n:++calls});
 let journal=create();await journal.wrap('selection',provider)(args(8));await journal.wrap('audit',provider)(args(8));
 journal=create();assert.equal((await journal.wrap('selection',provider)(args(5))).n,1);
 assert.equal((await journal.wrap('audit',provider)({input:[{role:'user',content:'changed comparison'}]})).n,3);
});

test('quality recovery resumes without the service outage delay',async()=>{
 const run=createBuildRequestReceipts({sessions:new Map([['s',{}]])});
 const recover=await run(body,async()=>({status:422,payload:{error:'ai_quality_unresolved'}}));
 assert.equal(recover.payload.phase,'review_recovery');
 assert.equal(recover.payload.retryAfterMs,undefined);
 const outage=await run(body,async()=>({status:503,payload:{error:'build_waiting_for_service'}}),{resumeOnly:true});
 assert.equal(outage.payload.retryAfterMs,300000);
});

test('repeated quality failures reach a terminal result and cannot restart on reconnect',async()=>{
 const run=createBuildRequestReceipts({sessions:new Map([['s',{}]])});
 const failure={status:422,payload:{error:'ai_quality_unresolved'}};
 let attempts=0;
 const execute=async()=>{attempts++;return failure;};
 assert.equal((await run(body,execute)).status,202);
 assert.equal((await run(body,execute,{resumeOnly:true})).status,202);
 assert.deepEqual(await run(body,execute,{resumeOnly:true}),failure);
 assert.deepEqual(await run(body,execute,{resumeOnly:true}),failure);
 assert.equal(attempts,3);
});

test('a rejected provider request is never automatically retried or replayed',async()=>{
 const run=createBuildRequestReceipts({sessions:new Map([['s',{}]])});
 const failure={status:503,payload:{error:'ai_review_request_failed'}};
 let attempts=0;
 const execute=async(_,ctx)=>{attempts++;ctx.onCheckpoint([{key:'choice'}]);return failure;};
 assert.deepEqual(await run(body,execute),failure);
 assert.deepEqual(await run(body,execute,{resumeOnly:true}),failure);
 assert.equal(attempts,1);
});

test('completed CS2 receipt retains all issued cards across a restart without invoking selection again',async()=>{
 const {offers}=require('./fixtures/cs2-visible-offers.json');
 const [main,...variants]=offers;
 let stored;
 const first=createBuildRequestReceipts({sessions:new Map([['s',{}]]),sessionStore:{save:(_,s)=>{stored=structuredClone(s);}}});
 await first(body,async()=>({status:200,payload:{build:{...main,variants}}}));
 const resume=createBuildRequestReceipts({sessions:new Map([['s',stored]])});
 await resume(body,async(request,recovery)=>{
  assert.deepEqual(request.proposalParts,main.parts.map(({skuOver,quantity})=>({skuOver,quantity})));
  assert.deepEqual(recovery.restoreOffers.map(x=>x.total),[1052897,1070148,1099300]);
  assert.deepEqual(recovery.restoreOffers.map(x=>x.parts),offers.map(x=>x.parts.map(({skuOver,quantity,price,name})=>({skuOver,quantity,price,name}))));
  return {status:200,payload:{}};
 },{resumeOnly:true});
});

test('a catalog calculation restores alternative comparisons after a restart',async()=>{
 const tradeoff='SSD — 2 ТБ NVMe вместо 1 ТБ NVMe.';
 const main={total:300000,catalogFallback:true,parts:[{skuOver:'ssd1',quantity:1}]};
 const alternate={total:315000,catalogFallback:true,catalogTradeoff:tradeoff,parts:[{skuOver:'ssd2',quantity:1}]};
 let stored;
 const first=createBuildRequestReceipts({sessions:new Map([['s',{}]]),sessionStore:{save:(_,s)=>{stored=structuredClone(s);}}});
 await first(body,async()=>({status:200,payload:{build:{...main,variants:[alternate]}}}));
 const resume=createBuildRequestReceipts({sessions:new Map([['s',stored]])});
 await resume(body,async(request,{restoreOffers})=>{
  assert.deepEqual(request.proposalParts,main.parts);
  assert.equal(restoreOffers[1].catalogTradeoff,tradeoff);
  return {status:200,payload:{build:restoreOffers[0]}};
 },{resumeOnly:true});
});

test('charged calls survive a resumed job even after replacing the repair checkpoint',async()=>{
 let saved;
 const run=session=>createBuildRequestReceipts({sessions:new Map([['s',session]]),
   sessionStore:{save:(_,s)=>{saved=structuredClone(s);}}});
 const result=await run({})(body,async(_,hooks)=>{
   assert.equal(hooks.callsUsed,0);
   hooks.onCall();hooks.onCheckpoint([{stage:'selection'}]);hooks.onCall();hooks.onRepair({options:[]});
   return {status:503,payload:{error:'ai_quality_unresolved'}};
 });
 assert.equal(result.status,202);
 const stop=await run(saved)(body,async(_,hooks)=>{
   assert.equal(hooks.callsUsed,2);
   return {status:422,payload:{error:'build_call_limit'}};
 },{resumeOnly:true});
 assert.equal(stop.status,422);
 assert.deepEqual(await run(saved)(body,()=>assert.fail('must never restart')),stop);
});
