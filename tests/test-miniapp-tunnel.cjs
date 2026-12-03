'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const {Readable}=require('node:stream');
const {createGateway}=require('../tools/phone-miniapp-gateway.cjs');
const {createServer}=require('../tools/preview-app.cjs');
const publicHost='comply-genetics-custom-luxury.trycloudflare.com';
test('static assets deliver a bounded gzip body identical to the original and honor HEAD and gzip refusal',async()=>{
 const app=createServer({chatService:{status:()=>({})}});await new Promise(r=>app.listen(0,'127.0.0.1',r));
 const base=`http://127.0.0.1:${app.address().port}`;
 const raw=async options=>new Promise((resolve,reject)=>{
  http.get(base+'/app.js',options,res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({headers:res.headers,body:Buffer.concat(chunks)}));}).on('error',reject);
 });
 try{
  const compressed=await raw({headers:{'Accept-Encoding':'gzip'}}),plain=await raw({headers:{'Accept-Encoding':'gzip;q=0'}});
  assert.equal(compressed.headers['content-encoding'],'gzip');assert.equal(plain.headers['content-encoding'],undefined);
  assert.deepEqual(require('node:zlib').gunzipSync(compressed.body),plain.body);
  assert.ok(compressed.body.length<plain.body.length/2);
  assert.equal(Number(compressed.headers['content-length']),compressed.body.length);
  const head=await raw({method:'HEAD',headers:{'Accept-Encoding':'gzip'}});
  assert.equal(head.body.length,0);assert.equal(head.headers['content-length'],compressed.headers['content-length']);
 }finally{await new Promise(r=>app.close(r));}
});
function request(url,{method='GET',headers={},body,signal}={}){
 return new Promise((resolve,reject)=>{
  const req=http.request(url,{method,headers,signal},res=>resolve({status:res.statusCode,
   headers:{get:name=>res.headers[name]},get body(){return Readable.toWeb(res);},
   text:async()=>{let value='';for await(const chunk of res)value+=chunk;return value;}}));
  req.on('error',reject);req.end(body);
 });
}
test('slow calculation streams heartbeats and a final result through the restricted gateway',async()=>{
 let finish;
 const app=createServer({chatService:{recordBuild(){}},buildStreamHeartbeatMs:10,
  buildQueue:{close:async()=>{},run:()=>new Promise(resolve=>{finish=resolve;})}});
 await new Promise(r=>app.listen(0,'127.0.0.1',r));
 const gate=createGateway({publicHost,upstreamPort:app.address().port});
 await new Promise(r=>gate.listen(0,'127.0.0.1',r));
 const abort=new AbortController();const timeout=setTimeout(()=>abort.abort(),2000);
 try{
  const response=await request(`http://127.0.0.1:${gate.address().port}/mini-app/api/pc-build`,{method:'POST',
   headers:{Host:publicHost,Origin:'https://'+publicHost,'Content-Type':'application/json',Accept:'application/x-ndjson'},body:'{}',signal:abort.signal});
  assert.equal(response.status,200);assert.match(response.headers.get('cache-control'),/no-transform/);
  assert.equal(response.headers.get('x-accel-buffering'),'no');
  const reader=response.body.getReader(),decoder=new TextDecoder();let text='';
  while(!text.includes('heartbeat')){const chunk=await reader.read();assert.equal(chunk.done,false);text+=decoder.decode(chunk.value,{stream:true});}
  assert.match(text,/queued/);assert.doesNotMatch(text,/"type":"result"/);
  finish({status:200,payload:{build:{total:123,parts:[]}}});
  for(;;){const chunk=await reader.read();if(chunk.done)break;text+=decoder.decode(chunk.value,{stream:true});}
  const events=text.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(events.at(-1).type,'result');assert.equal(events.at(-1).payload.build.total,123);
 }finally{clearTimeout(timeout);abort.abort();finish?.({status:503,payload:{error:'test_end'}});await new Promise(r=>gate.close(r));await new Promise(r=>app.close(r));}
});
test('gateway preserves the public origin restriction and blocks admin and other organizations',async()=>{
 let forwarded=0;
 const app=http.createServer((req,res)=>{forwarded++;res.end(req.headers.origin||'none');});
 await new Promise(r=>app.listen(0,'127.0.0.1',r));
 const gate=createGateway({publicHost,upstreamPort:app.address().port});await new Promise(r=>gate.listen(0,'127.0.0.1',r));
 const base=`http://127.0.0.1:${gate.address().port}`;
 try{
  const headers={Host:publicHost,Origin:'https://foreign.invalid'};
  assert.equal(await(await request(base+'/mini-app/api/chat',{method:'POST',headers,body:'{}'})).text(),'https://foreign.invalid');
  const pdf=await request(base+'/mini-app/api/orders/pdf?token=one-time-test-link',{headers:{Host:publicHost}});
  assert.equal(pdf.status,200);
  assert.equal(await pdf.text(),'none');
  const before=forwarded;
  for(const route of ['/api/v1/users','/api/v1/internal/builder/products','/@fs/etc/passwd','/mini-app/api/status?organization_id=2','/mini-app/api/orders/pdf?organization_id=2'])
   assert.equal((await request(base+route,{headers:{Host:publicHost}})).status,404);
  assert.equal(forwarded,before);
 }finally{await new Promise(r=>gate.close(r));await new Promise(r=>app.close(r));}
});
test('a replacement tunnel accepts only explicitly configured hosts and their matching origins',async()=>{
 const replacement='replacement-preview.trycloudflare.com';
 const alternative='012345abcdef.app.lhr.life';
 const app=http.createServer((req,res)=>res.end(req.headers.origin||'none'));
 await new Promise(r=>app.listen(0,'127.0.0.1',r));
 const gate=createGateway({publicHost,additionalPublicHosts:[replacement,alternative],upstreamPort:app.address().port});
 await new Promise(r=>gate.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${gate.address().port}`;
 try{
  for(const host of [publicHost,replacement,alternative]){
   assert.equal(await(await request(base+'/mini-app/api/chat',{method:'POST',headers:{Host:host,Origin:'https://'+host},body:'{}'})).text(),'http://localhost:5173');
   assert.equal((await request(base+'/api/v1/users',{headers:{Host:host}})).status,404);
  }
  assert.equal((await request(base+'/mini-app/api/status',{headers:{Host:'unlisted.trycloudflare.com'}})).status,421);
  assert.equal(await(await request(base+'/mini-app/api/chat',{method:'POST',headers:{Host:replacement,Origin:'https://'+publicHost},body:'{}'})).text(),'https://'+publicHost);
 }finally{await new Promise(r=>gate.close(r));await new Promise(r=>app.close(r));}
});

test('stream backs off repeated failures and resets after a newly saved selection or audit',async()=>{
 const {createBuildRequestReceipts}=require('../tools/build-request-receipts.cjs');
 const {createStepJournal}=require('../tools/build-step-journal.cjs');
 const runBuild=createBuildRequestReceipts({sessions:new Map([['s',{}]])});
 // Thirteen attempts, including immediate retries inside a receipt.
 const completedSteps=[0,0,0,0,2,3,4,4,6,7,8,8,11];
 const stages=['selection','selection','audit','selection','selection','selection','selection','audit','selection','selection','audit'];
 const delays=[],calls=[];
 let attempts=0;
 const app=createServer({chatService:{runBuild},waitForBuildRetry:async ms=>{delays.push(ms);},
  buildQueue:{close:async()=>{},run:async(data,options)=>{
   const completed=completedSteps[attempts++];
   assert.ok(Number.isInteger(completed));
   const journal=createStepJournal('catalog',data.checkpoint,options.onCheckpoint);
   for(let i=0;i<completed;i++){
    await journal.wrap(stages[i],async()=>{calls.push(i);return {step:i};})({input:[{content:JSON.stringify({step:i})}]});
   }
   if(completed===stages.length)return {status:200,payload:{build:{parts:[],total:100}}};
   // Preserve the observed five-minute first pause as an explicit service delay.
   return {status:503,payload:{error:attempts===1?'build_waiting_for_service':'build_temporarily_unavailable'}};
  }}});
 await new Promise(r=>app.listen(0,'127.0.0.1',r));
 try{
  const origin='http://127.0.0.1:'+app.address().port;
  const res=await request(origin+'/api/pc-build',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Accept:'application/x-ndjson'},
   body:JSON.stringify({sessionId:'s',requestId:'a'.repeat(48),buildEngine:'ai'})});
  const outcome=JSON.parse((await res.text()).trim().split('\n').at(-1));
  assert.equal(outcome.status,200);
  assert.equal(attempts,13);
  assert.deepEqual(calls,stages.map((_,i)=>i));
  assert.deepEqual(delays,[300000,6000,12000,24000,3000,3000,3000,3000]);
 }finally{await new Promise(r=>app.close(r));}
});
