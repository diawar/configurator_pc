'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {once}=require('node:events');
const {createServer}=require('../tools/preview-app.cjs');
const {createGateway}=require('../tools/phone-miniapp-gateway.cjs');
const {signedClientAddress}=require('../tools/chat-request-limiter.cjs');

async function listen(server){
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return server.address().port;
}
test('a client can run two calculations and starts a new one when a slot is released',async t=>{
  const pending=[];
  const server=createServer({chatService:{},buildQueue:{
    run(){return new Promise(resolve=>pending.push(resolve));},
    close:async()=>{},
  }});
  const port=await listen(server);
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+port;
  const submit=()=>fetch(origin+'/mini-app/api/pc-build',{
    method:'POST',headers:{origin,'content-type':'application/json'},body:'{"buildEngine":"local"}',
  });
  const first=submit(),second=submit();
  for(let i=0;i<100&&pending.length<2;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(pending.length,2);
  const third=await submit();
  assert.equal(third.status,429);
  assert.equal((await third.json()).error,'build_client_busy');
  for(const complete of pending.splice(0))complete({status:422,payload:{error:'no_build'}});
  assert.equal((await first).status,422);
  assert.equal((await second).status,422);
  const fourth=submit();
  for(let i=0;i<100&&!pending.length;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(pending.length,1);
  pending.pop()({status:422,payload:{error:'no_build'}});
  assert.equal((await fourth).status,422);
});

test('public gateway exposes Mini App paths and signs ingress identity only in Cloudflare mode',async t=>{
  const secret='test-only-signing-key-for-mini-app-gateway';
  const upstream=http.createServer((req,res)=>res.end(JSON.stringify({
    client:signedClientAddress(req,secret),cookie:req.headers.cookie||null,
  })));
  const upstreamPort=await listen(upstream);
  t.after(()=>{upstream.closeAllConnections();upstream.close();});
  for(const cloudflareIngress of [false,true]){
    const publicHost='mini.example.test';
    const gateway=createGateway({publicHost,upstreamPort,cloudflareIngress,proxySecret:secret});
    const port=await listen(gateway);
    t.after(()=>{gateway.closeAllConnections();gateway.close();});
    const headers={Host:publicHost,'CF-Connecting-IP':'198.51.100.10',Cookie:'unrelated=value'};
    const request=path=>new Promise((resolve,reject)=>{
      http.get({host:'127.0.0.1',port,path,headers},async response=>{
        let body='';
        for await(const chunk of response)body+=chunk;
        resolve({status:response.statusCode,headers:response.headers,body});
      }).on('error',reject);
    });
    const allowed=await request('/mini-app/api/status');
    assert.equal(allowed.status,200);
    assert.match(allowed.headers['strict-transport-security'],/max-age=/);
    assert.deepEqual(JSON.parse(allowed.body),{client:cloudflareIngress?'198.51.100.10':'127.0.0.1',cookie:null});
    const privateRoute=await request('/admin/orders');
    assert.equal(privateRoute.status,404);
  }
});
