'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {once,EventEmitter}=require('node:events');
const {createCustomerBuildQueue,issueCatalogFallback,allowsCatalogFallback}=require('../tools/customer-build-queue.cjs');

test('a third pending response cannot schedule another cycle',async t=>{
 const bus=new EventEmitter();
 let claimed=false;
 const queue=createCustomerBuildQueue({
   async request(action,org,data){
     if(action==='claim'){
       if(claimed)return {status:204};
       claimed=true;
       return {status:200,payload:{job:{id:1,organizationId:1,attempts:3,request:{wire:'{}'}}}};
     }
     if(action==='finish')bus.emit('finish',data);
     return {status:200,payload:{}};
   },
   async execute(){return {status:202,payload:{calculationIssue:{reason:'build_type_error',phase:'finalization'}}};}
 });
 t.after(()=>queue.close());
 const done=once(bus,'finish',{signal:AbortSignal.timeout(3000)});
 queue.kick();
 const [result]=await done;
 assert.equal(result.retryAfterMs,undefined);
 assert.equal(result.status,503);
 assert.equal(result.payload.calculationIssue.phase,'finalization');
});

test('a temporary provider limit returns the same calculation to the queue',async t=>{
  const bus=new EventEmitter();
  const job={id:1,organizationId:1,lease:'a'.repeat(48),attempts:1,
    request:{wire:JSON.stringify({sessionId:'a'.repeat(48),requestId:'b'.repeat(48),buildEngine:'ai'})}};
  const queue=createCustomerBuildQueue({
    async request(action,_org,data){
      if(action==='claim')return {status:200,payload:{job}};
      assert.equal(action,'finish');
      bus.emit('finish',data);
      return {status:200,payload:{retrying:true}};
    },
    async execute(job){
      assert.equal(job.request.buildEngine,'ai');
      return {status:429,payload:{error:'ai_temporarily_limited',retryAfterMs:30000}};
    },
    notify(){assert.fail('Temporary provider busy is not a terminal notification');},
  });
  t.after(()=>queue.close());
  const done=once(bus,'finish',{signal:AbortSignal.timeout(3000)});
  queue.kick();
  const [result]=await done;
  assert.equal(result.id,1);
  assert.equal(result.retryAfterMs,30000);
  assert.equal(result.payload.error,'ai_temporarily_limited');
});

test('the queue releases the slot after the worker deadline without another identical run',async t=>{
 const bus=new EventEmitter();
 let count=0;
 const queue=createCustomerBuildQueue({
   async request(action,org,data){
     if(action==='claim')return count++?{status:204}:{status:200,payload:{job:{
       id:3,organizationId:1,attempts:1,lease:'a'.repeat(48),request:{wire:'{}'}
     }}};
     if(action==='finish')bus.emit('finish',data);
     return {status:200,payload:{}};
   },
   async execute(){return {status:503,payload:{error:'build_timeout'}};}
 });
 t.after(()=>queue.close());
 const done=once(bus,'finish',{signal:AbortSignal.timeout(2000)});
 queue.kick();
 const [output]=await done;
 assert.equal(output.payload.error,'build_timeout');
 assert.equal(output.retryAfterMs,undefined);
});

test('third provider limit ends the wait and allows a catalog alternative',async t=>{
 const bus=new EventEmitter();
 let claimed=false;
 const queue=createCustomerBuildQueue({
  async request(action,_org,data){
   if(action==='claim'){
    if(claimed)return {status:204};
    claimed=true;
    return {status:200,payload:{job:{id:1,organizationId:1,lease:'a'.repeat(48),attempts:3,request:{wire:'{}'}}}};
   }
   if(action==='finish')bus.emit('finish',data);
   return {status:200,payload:{}};
  },
  async execute(){return {status:429,payload:{error:'ai_temporarily_limited'}};},
  async notify(){}
 });
 t.after(()=>queue.close());
 const done=once(bus,'finish',{signal:AbortSignal.timeout(3000)});
 queue.kick();
 const [result]=await done;
 assert.equal(result.payload.error,'ai_provider_unavailable');
 assert.equal(result.retryAfterMs,undefined);
});

test('drain a backlog immediately and stop polling once it is empty',async t=>{
  let claims=0,finished=0;
  const bus=new EventEmitter();
  const queue=createCustomerBuildQueue({interval:60000,
    request:async action=>{
      if(action==='claim'){
        claims++;
        if(claims===4){bus.emit('empty');return {status:200,payload:{}};}
        return {status:200,payload:{job:{id:claims,request:{wire:'{}'},attempts:1}}};
      }
      finished++;
      return {status:200,payload:{}};
    },
    execute:async()=>({status:200,payload:{}})
  });
  t.after(()=>queue.close());
  const done=once(bus,'empty',{signal:AbortSignal.timeout(2000)});
  queue.kick();
  await done;
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual([claims,finished],[4,3]);
});

test('catalog fallback approval is tenant scoped and signed',()=>{
  const old=process.env.CORELAB_INTERNAL_SECRET;process.env.CORELAB_INTERNAL_SECRET='test-only-secret';
  try{
    const token=issueCatalogFallback(1);
    assert.equal(allowsCatalogFallback(1,token),true);
    assert.equal(allowsCatalogFallback(2,token),false);
    assert.equal(allowsCatalogFallback(1,'unverified'),false);
  }finally{
    if(old===undefined)delete process.env.CORELAB_INTERNAL_SECRET;
    else process.env.CORELAB_INTERNAL_SECRET=old;
  }
});
