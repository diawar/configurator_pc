'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createBuildQueue}=require('../tools/build-queue.cjs');
const {createServer}=require('../tools/preview-app.cjs');
function fixture(options={}){
  const workers=[];
  const queue=createBuildQueue({...options,workerFactory:data=>{
    const worker=new EventEmitter();worker.data=data;worker.stopped=false;
    worker.terminate=async()=>{worker.stopped=true;};workers.push(worker);return worker;
  }});
  return {queue,workers};
}
const result=w=>w.emit('message',{type:'result',status:200,payload:{organizationId:w.data.organizationId}});
test('shared capacity, FIFO and bounded admission preserve organization results',async()=>{
  const {queue,workers}=fixture({concurrency:1,maxPending:1});
  const first=queue.run({organizationId:1}),second=queue.run({organizationId:2});
  await assert.rejects(queue.run({organizationId:3}),{code:'build_queue_full'});
  assert.deepEqual(queue.stats(),{active:1,pending:1});result(workers[0]);
  assert.equal((await first).payload.organizationId,1);assert.equal(workers[0].stopped,true);
  result(workers[1]);assert.equal((await second).payload.organizationId,2);
  assert.deepEqual(queue.stats(),{active:0,pending:0});await queue.close();
});
test('disconnect cancels pending and running jobs without starting cancelled work',async()=>{
  const {queue,workers}=fixture({concurrency:1});
  const a=new AbortController(),b=new AbortController();
  const first=queue.run({}, {signal:a.signal}),second=queue.run({}, {signal:b.signal});
  b.abort();await assert.rejects(second,{code:'build_cancelled'});
  a.abort();await assert.rejects(first,{code:'build_cancelled'});
  assert.equal(workers.length,1);assert.equal(workers[0].stopped,true);
  assert.deepEqual(queue.stats(),{active:0,pending:0});await queue.close();
});
test('deadline stops workers and unexpected clean exit does not hang the queue',async()=>{
  const {queue,workers}=fixture({timeoutMs:20,concurrency:1});
  await assert.rejects(queue.run({}),{code:'build_timeout'});
  assert.equal(workers[0].stopped,true);
  const next=queue.run({});workers[1].emit('exit',0);
  await assert.rejects(next,{code:'build_failed'});await queue.close();
});
test('server shutdown rejects queued and running work',async()=>{
  const {queue}=fixture({concurrency:1});
  const jobs=[queue.run({}),queue.run({})];
  const checks=jobs.map(job=>assert.rejects(job,{code:'build_unavailable'}));
  await queue.close();await Promise.all(checks);
  await assert.rejects(queue.run({}),{code:'build_unavailable'});
});
test('JSON and streamed HTTP builds use the same queue and pass tenant context',async()=>{
  const calls=[];
  const queue={close:async()=>{},run:async(data,options)=>{
    calls.push(data);assert.ok(options.signal);
    options.onProgress?.({type:'progress',phase:'inventory'});
    return {status:422,payload:{error:'needs_review'}};
  }};
  const server=createServer({buildQueue:queue,chatService:{recordBuildError(){}}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  try{
    for(const accept of ['application/json','application/x-ndjson']){
      const response=await fetch(base+'/api/pc-build?organization_id=7',{method:'POST',
        headers:{Origin:base,'Content-Type':'application/json',Accept:accept},body:'{}'});
      const text=await response.text();assert.match(text,/needs_review/);
      if(accept==='application/json')assert.equal(response.status,422);
      else assert.match(text,/'queued'|"queued"/);
    }
    assert.equal(calls.length,2);assert.ok(calls.every(call=>call.organizationId===7));
  }finally{await new Promise(resolve=>server.close(resolve));}
});

test('queue reports waiting and worker time separately without changing the build response',async()=>{
 const {queue,workers}=fixture({concurrency:1});const metrics=[];
 const first=queue.run({}),second=queue.run({},{onTiming:t=>metrics.push(t)});
 await new Promise(resolve=>setTimeout(resolve,15));workers[0].emit('message',{type:'result',status:200,payload:{ok:1}});await first;
 await new Promise(resolve=>setTimeout(resolve,10));workers[1].emit('message',{type:'result',status:200,payload:{ok:2}});
 assert.deepEqual(await second,{status:200,payload:{ok:2}});
 assert.equal(metrics.length,1);assert.ok(metrics[0].queueWaitMs>=10);assert.ok(metrics[0].workerMs>=5);
 assert.equal(metrics[0].totalMs,metrics[0].queueWaitMs+metrics[0].workerMs);await queue.close();
});
test('a new planner step renews the idle deadline while duplicate progress cannot keep a worker alive',async()=>{
 const {queue,workers}=fixture({timeoutMs:100});
 const job=queue.run({});
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 await pause(65);
 workers[0].emit('message',{type:'progress',phase:'audit',step:2});
 await pause(55);
 assert.equal(workers[0].stopped,false);
 workers[0].emit('message',{type:'progress',phase:'audit',step:2});
 await assert.rejects(job,{code:'build_timeout'});
 await queue.close();
});


test('AI cannot take the worker and admission reserved for catalog builds',async t=>{
  const {queue,workers}=fixture({concurrency:2,maxPending:2});
  t.after(()=>queue.close());
  const ai=()=>queue.run({body:{buildEngine:'ai'}});
  const running=ai(), queued=ai();
  void Promise.allSettled([running,queued]);
  assert.deepEqual(queue.stats(),{active:1,pending:1});
  await assert.rejects(ai(),{code:'build_queue_full'});
  const local=queue.run({body:{buildEngine:'local'}});
  void local.catch(()=>{});
  assert.equal(workers[1].data.body.buildEngine,'local');
  result(workers[1]);await local;
  assert.equal(workers.length,2);
  result(workers[0]);await running;
  assert.equal(workers[2].data.body.buildEngine,'ai');
  result(workers[2]);await queued;
});

test('local build replays the same in-flight and completed result without another worker',async()=>{
  const release=Promise.withResolvers();
  let calls=0;
  const server=createServer({buildQueue:{close:async()=>{},run:async(_data,options)=>{
    calls++;
    options.onProgress({type:'progress',phase:'compare'});
    await release.promise;
    return {status:200,payload:{build:{total:430000}}};
  }},chatService:{recordLocalBuild:()=> 'a'.repeat(48)}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  const body={buildEngine:'local',sessionId:null,requestId:'b'.repeat(48),budget:430000};
  const request=({resume=false,signal,organization=1,data=body}={})=>fetch(`${base}/api/pc-build?organization_id=${organization}`,{
    method:'POST',signal,headers:{Origin:base,'Content-Type':'application/json',Accept:'application/x-ndjson',
      ...(resume?{'X-Build-Resume':'1'}:{})},body:JSON.stringify(data)
  });
  const lastEvent=async response=>JSON.parse((await response.text()).trim().split('\n').at(-1));
  try{
    const original=await request();
    const controller=new AbortController();
    const interrupted=await request({resume:true,signal:controller.signal});
    const reader=interrupted.body.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value),/"phase":"queued"/);
    controller.abort();
    release.resolve();
    const expected=await lastEvent(original);
    assert.deepEqual(expected,{type:'result',status:200,payload:{build:{total:430000},sessionId:'a'.repeat(48)}});
    assert.deepEqual(await lastEvent(await request({resume:true})),expected);
    assert.deepEqual(await lastEvent(await request()),expected);
    const changed=await request({resume:true,data:{...body,budget:500000}});
    assert.equal(changed.status,409);assert.equal((await changed.json()).error,'request_conflict');
    assert.equal((await request({resume:true,organization:2})).status,409);
    assert.equal(calls,1);
  }finally{
    release.resolve();
    await new Promise(resolve=>server.close(resolve));
  }
});

test('prepared candidates go only to the owning job and are never streamed as progress',async()=>{
  const {queue,workers}=fixture({concurrency:2});
  const progress=[],starts=[];
  const first=queue.run({organizationId:1},{onPreparedStart:start=>starts.push(start),onProgress:e=>progress.push(e)});
  const second=queue.run({organizationId:2,body:{buildEngine:'local'}},{onPreparedStart:()=>assert.fail('unrelated job'),onProgress:e=>progress.push(e)});
  workers[0].emit('message',{type:'prepared_start',start:{key:'snapshot',start:{options:[]}}});
  assert.equal(starts.length,1);assert.deepEqual(progress,[]);
  workers.forEach(result);await Promise.all([first,second]);await queue.close();
});
