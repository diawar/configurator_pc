'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {submitOrder,resumeOrder,quoteIdentity,downloadOrderPdf}=require('../tools/order-checkout.cjs');
const {Readable}=require('node:stream');
const {EventEmitter}=require('node:events');
const {createServer}=require('../tools/preview-app.cjs');
function setup(){
 const build={city:'Алматы',purpose:'Для офиса',tasks:'Word',total:167784,budget:167784,rulesVersion:'v1',calendarVersion:'c1',createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+86400000).toISOString(),
  parts:[{skuOver:'sku',quantity:1,price:167784,name:'CPU',category:'Процессоры'}],pickupBranch:{code:'ALP',name:'Филиал',readyDate:'2026-11-20'}};
 return {build,body:{sessionId:'a'.repeat(48),requestId:'b'.repeat(48),name:'Тест',contact:'test@example.invalid',paymentMethod:'Удалённая оплата Kaspi',consent:true,buildConsent:true,consentVersion:'order-contact-v2',quote:quoteIdentity(build)},chatService:{recordedCheckout:()=>({build,profile:{cpu:'AMD',budget:130000}})}};
}
for(const method of ['Удалённая оплата Kaspi','Рассрочка Kaspi'])test('promotion checkout '+method,async t=>{
 const old=process.env.SESSION_SECRET; process.env.SESSION_SECRET='test-only';
 t.after(()=>{if(old===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=old;});
 const {build,body,chatService}=setup();
 build.total=236000;
 Object.assign(build.parts[0],{quantity:2,price:236000,bonusPrice:213454,
   promotion:{name:'Акция',percent:7,start:'2020-01-01',end:'2099-12-31',base:229520}});
 body.paymentMethod=method;body.quote=quoteIdentity(build,method);
 let stored;
 await submitOrder(body,{organizationId:1,chatService,revalidate:async()=>({status:200,payload:{build}}),
   post:async(path,org,data)=>{if(path.endsWith('/receipt'))return {status:404};stored=data.snapshot;return {status:200};}});
 assert.equal(stored.total,method==='Рассрочка Kaspi'?236000:213454);
 assert.equal(stored.parts[0].price,stored.total);
 assert.equal(stored.clubPricing.promotion.base,229520);
});

test('a shorter promotional deadline applies even when the original price has not changed yet',async t=>{
 const old=process.env.SESSION_SECRET; process.env.SESSION_SECRET='test-only';
 t.after(()=>{if(old===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=old;});
 const {build,body,chatService}=setup();
 build.expiresAt='2026-12-30T19:00:00Z';
 const deadline='2026-12-30T14:00:00Z';
 let stored;
 const send=now=>submitOrder(body,{organizationId:1,chatService,now:()=>now,
   revalidate:async()=>({status:200,payload:{build:{...build,expiresAt:deadline}}}),
   post:async(path,org,data)=>{if(path.endsWith('/receipt'))return {status:404};stored=data.snapshot;return {status:200};}});
 const expired=await send(Date.parse(deadline));
 assert.equal(expired.status,409);
 assert.equal(expired.payload.error,'quote_changed');
 assert.equal(stored,undefined);
 await send(Date.parse(deadline)-1);
 assert.equal(stored.expiresAt,deadline);
});

test('an intercity calculation cannot be submitted as a pickup order',async()=>{
 const {build,body,chatService}=setup();
 build.deliveryCity='Шымкент';
 const result=await submitOrder(body,{organizationId:1,chatService,
  revalidate:async()=>assert.fail('must not revalidate for pickup'),
  post:async()=>assert.fail('must not write a pickup order')});
 assert.deepEqual(result,{status:409,payload:{error:'delivery_confirmation_required'}});
});
test('checkout uses the server quote, revalidates, stores once, then returns the durable receipt without revalidation',async()=>{
 const old=process.env.SESSION_SECRET;process.env.SESSION_SECRET='test-only';
 try{const f=setup();let stored,checks=0,writes=0;const options={organizationId:1,chatService:f.chatService,revalidate:async request=>{checks++;assert.equal(request.budget,167784);assert.deepEqual(request.proposalParts,[{skuOver:'sku',quantity:1}]);return {status:200,payload:{build:f.build}};},post:async(path,org,data)=>{
  if(path.endsWith('receipt'))return stored?{status:200,payload:{id:12,status:'new'}}:{status:404};
  writes++;stored=data;return {status:200,payload:{id:12,status:'new'}};
 }};
 assert.equal((await submitOrder(f.body,options)).payload.id,12);
 assert.equal((await submitOrder(f.body,options)).payload.id,12);assert.equal(checks,1);assert.equal(writes,1);assert.equal(stored.contact,'test@example.invalid');assert.ok(!JSON.stringify(stored.snapshot).includes('test@example.invalid'));
 }finally{if(old===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=old;}
});
for(const problem of ['consent','buildConsent','price','expired','session'])test(`checkout refuses ${problem} without saving a request`,async()=>{
 const old=process.env.SESSION_SECRET;process.env.SESSION_SECRET='test-only';try{
 const f=setup();if(problem==='consent')f.body.consent=false;if(problem==='buildConsent')f.body.buildConsent=false;if(problem==='expired')f.build.expiresAt='2000-01-01';if(problem==='session')f.chatService.recordedCheckout=()=>null;
 let saved=0;
 const result=await submitOrder(f.body,{organizationId:1,chatService:f.chatService,post:async path=>{if(!path.endsWith('receipt'))saved++;return {status:404};},revalidate:async()=>({status:200,payload:{build:{...f.build,total:f.build.total+1}}})});
 assert.ok(result.status>=400);assert.equal(saved,0);
 }finally{if(old===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=old;}
});

test('a saved calculation confirms the new price before sending the same exact parts to the manager',async t=>{
 const oldSecret=process.env.SESSION_SECRET;
 process.env.SESSION_SECRET='test-only';
 t.after(()=>{if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;});
 const {build}=setup();
 const snapshot={...build,expiresAt:'2020-01-01',
  parts:build.parts.map(part=>({...part,category:'Оперативная память',quantity:2,productUrl:'https://over-shop.kz/catalog/ram/73210/'}))};
 const fresh={...snapshot,expiresAt:build.expiresAt,total:180000,parts:[{...snapshot.parts[0],price:180000}]};
 const token='a'.repeat(32)+'.'+'b'.repeat(32);
 const body={action:'resume_checkout',resumeToken:token,paymentMethod:'В рассрочку',
  buildConsent:true,consentVersion:'order-contact-v2',consent:true,name:'Тест',contact:'test@example.invalid'};
 const commits=[];
 const options={organizationId:1,
  revalidate:async request=>{
    assert.deepEqual(request.proposalParts,[{skuOver:'sku',quantity:2}]);
    return {status:200,payload:{build:fresh}};
  },
  post:async(path,org,data)=>{
    if(data.handoff){commits.push(data);return {status:200,payload:{id:50,status:'new'}};}
    return {status:200,payload:{id:50,snapshot}};
  }};
 const original=await resumeOrder({...body,action:'resume_view'},options);
 assert.equal(original.payload.build.total,167784);
 assert.equal(original.payload.build.tasks,undefined);
 const updated=await resumeOrder(body,options);
 assert.equal(updated.payload.build.total,180000);
 assert.equal(commits.length,0);
 const confirmed=await resumeOrder({...body,confirmation:updated.payload.confirmation},options);
 assert.equal(confirmed.payload.id,50);
 assert.equal(commits.length,1);
 assert.equal(commits[0].handoff.total,180000);
 assert.equal(commits[0].handoff.parts[0].quantity,2);
 assert.equal(commits[0].handoff.checkoutUrl,undefined);
 assert.equal(commits[0].manager.contact,body.contact);
 assert.equal(commits[0].manager.consent_version,'order-contact-v2');
});

test('installment prices for multiple identical modules use integer minor units, including saved quotes',async()=>{
 const {loanPriceForQuantity}=require('../tools/pc-builder.cjs');
 const {paymentPricedBuild}=require('../app/quote-part-order.js');
 const quantity=3,unitLoanPrice=10000.05;
 assert.equal(loanPriceForQuantity({loanPrice:unitLoanPrice},quantity).loanPrice,30000.15);
 const {build}=setup();
 const oldLoanPrice=unitLoanPrice*quantity;
 assert.notEqual(oldLoanPrice,30000.15);
 Object.assign(build,{budgetPayment:'full',parts:[{...build.parts[0],category:'Оперативная память',quantity,loanPrice:oldLoanPrice}]});
 const priced=paymentPricedBuild(build,'В рассрочку');
 assert.equal(priced.parts[0].quantity,3);
 assert.equal(priced.parts[0].price,30000.15);
 assert.equal(priced.total,30000.15);
});

for(const [category,quantity] of [['Жесткие диски 3.5" (для ПК)',2],['Твердотельные диски (SSD)',3]]){
 test(`saved calculations retain manual validation for ${quantity} units of ${category}`,async t=>{
  const previous=process.env.SESSION_SECRET;
  process.env.SESSION_SECRET='test-only';
  t.after(()=>{if(previous===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=previous;});
  const {build,body,chatService}=setup();
  build.manualEdit=true;
  build.parts[0]={...build.parts[0],category,quantity};
  let snapshot,handoff;
  const options={organizationId:1,chatService,
   revalidate:async(request,reference)=>{
    assert.equal(reference.manualEdit,true);
    assert.deepEqual(request.proposalParts,[{skuOver:'sku',quantity}]);
    return {status:200,payload:{build}};
   },
   post:async(path,_organization,data)=>{
    if(path.endsWith('/receipt'))return {status:404};
    if(path.endsWith('/resume')){
     if(!data.handoff)return {status:200,payload:{snapshot}};
     handoff=data.handoff;
    }else snapshot=data.snapshot;
    return {status:200,payload:{id:12}};
   }};
  const quote=quoteIdentity(build);
  const calculation={sessionId:body.sessionId,requestId:body.requestId,buildConsent:true,
   action:'calculation_only',paymentMethod:null,quote};
  assert.equal((await submitOrder(calculation,options)).status,200);
  assert.equal(snapshot.manualEdit,true);
  const resume={...body,quote,action:'resume_checkout',resumeToken:'a'.repeat(32)+'.'+'b'.repeat(32)};
  assert.equal((await resumeOrder(resume,options)).status,200);
  assert.equal(handoff.parts[0].quantity,quantity);
  delete snapshot.manualEdit;
  handoff=null;
  assert.equal((await resumeOrder(resume,options)).status,200);
  assert.equal(handoff.parts[0].quantity,quantity);
 });
}

test('P1 fallback installment price reaches order and PDF with exact quantities',async t=>{
 const oldSecret=process.env.SESSION_SECRET,oldApi=process.env.CORELAB_INTERNAL_API;
 process.env.SESSION_SECRET='test-only';
 process.env.CORELAB_INTERNAL_API='http://pdf.test';
 t.after(()=>{
   if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;
   if(oldApi===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldApi;
 });
 const {createCorelabData}=require('../tools/corelab-data.cjs');
 const {loanPriceForQuantity}=require('../tools/pc-builder.cjs');
 const city='Павлодар';
 const data=createCorelabData([
   {skuOver:'88945599',name:'Gigabyte Radeon RX 9070 GRE',category:'Видеокарты',attributes:{},
    offers:[{price:'510510.00',priceBonus:'484985.00',dealersData:['OVER PAV (1)']}]},
   {skuOver:'88951425',name:'Hiksemi Hiker',category:'Оперативная память',attributes:{},
    offers:[{price:'30001.00',priceBonus:'30195.00',dealersData:['OVER PAV (5)'],
             cityPrices:{Павлодар:{price:31784}}}]},
 ],undefined,{paymentPricing:'p1',operations:{branches:[{code:'PAV',city,active:true,source_label:'OVER PAV'}]}});
 const {build,body,chatService}=setup();
 const parts=data.getBuildCandidates(city,'PAV',{budgetPayment:'full'}).map(({offer,product,category,skuOver})=>{
   const quantity=skuOver==='88945599'?1:2;
   return {skuOver,name:product.name,category,quantity,price:offer.price*quantity,
     bonusPrice:offer.bonusPrice*quantity,...loanPriceForQuantity(offer,quantity)};
 });
 Object.assign(build,{city,pickupBranch:{...build.pickupBranch,code:'PAV'},paymentPricing:'p1',budgetPayment:'full',
   parts,total:parts.reduce((sum,part)=>sum+part.price,0)});
 body.paymentMethod='В рассрочку';
 body.quote=quoteIdentity(build,body.paymentMethod);

 let snapshot;
 const order=await submitOrder(body,{organizationId:1,chatService,
   revalidate:async request=>{
     assert.equal(request.budgetPayment,'full');
     return {status:200,payload:{build}};
   },
   post:async(path,_org,data)=>{
     if(path.endsWith('/receipt'))return {status:404};
     snapshot=data.snapshot;
     return {status:200,payload:{id:1}};
   }});
 assert.equal(order.status,200);
 assert.equal(snapshot.total,574080);
 assert.deepEqual(snapshot.parts.map(part=>[part.skuOver,part.quantity,part.price]),[
   ['88951425',2,63570],['88945599',1,510510]
 ]);

 const post=t.mock.method(global,'fetch',async()=>new Response('%PDF-1.4'));
 const pdf=await downloadOrderPdf({...body,preview:true,scope:'selected'},1,chatService);
 assert.equal(pdf.status,200);
 const payload=JSON.parse(post.mock.calls[0].arguments[1].body);
 assert.equal(payload.payment_method,'В рассрочку');
 assert.equal(payload.snapshots[0].total,snapshot.total);
 assert.deepEqual(payload.snapshots[0].parts.map(({skuOver,quantity,price})=>[skuOver,quantity,price]),
   snapshot.parts.map(({skuOver,quantity,price})=>[skuOver,quantity,price]));
});

test('confirmed urgent checkout persists its flag and invalidates a changed date',async()=>{
 const old=process.env.SESSION_SECRET;process.env.SESSION_SECRET='test-only';
 try{
  const f=setup();
  f.build.urgent=true;f.build.sameDayAssembly=true;
  let saved;
  const options={organizationId:1,chatService:f.chatService,
   post:async(path,org,data)=>{
    if(path.endsWith('/receipt'))return {status:404};
    saved=data.snapshot;
    return {status:200,payload:{id:12,status:'new'}};
   }};
  const updated={...f.build,pickupBranch:{...f.build.pickupBranch,readyDate:'2026-11-22'}};
  const rejected=await submitOrder(f.body,{...options,revalidate:async()=>({status:200,payload:{build:updated}})});
  assert.equal(rejected.payload.error,'quote_changed');assert.equal(saved,undefined);
  assert.equal((await submitOrder(f.body,{...options,revalidate:async()=>({status:200,payload:{build:f.build}})})).status,200);
  assert.equal(saved.urgent,true);assert.equal(saved.sameDayAssembly,true);
 }finally{if(old===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=old;}
});

test('the OVER confirmation relay preserves signed bytes and only targets the dedicated backend route',async t=>{
 const stamp=String(Math.floor(Date.now()/1000)),signature='a'.repeat(64);
 const expected=Buffer.from('{ "quote_ref": "'+'e'.repeat(32)+'", "order_number": "42" }');
 const original=process.env.CORELAB_INTERNAL_API;
 process.env.CORELAB_INTERNAL_API='http://corelab.test';
 t.after(()=>{if(original===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=original;});
 const forward=t.mock.method(global,'fetch',async()=>Response.json({status:'website_order_placed'}));
 const server=createServer({chatService:{}});
 async function send(suffix,heads,raw=expected){
  const req=Object.assign(Readable.from([raw]),{
   method:'POST',url:'/mini-app/api/orders/over-shop-confirmation'+suffix,socket:{remoteAddress:'127.0.0.1'},
   headers:{host:'localhost:5173','content-type':'application/json',...heads}});
  const res=new EventEmitter();
  res.writeHead=status=>{res.status=status;};
  res.end=content=>{res.body=content;};
  await server.listeners('request')[0](req,res);
  return res;
 }
 const signed={'x-over-shop-timestamp':stamp,'x-over-shop-signature':signature};
 assert.equal((await send('',{})).status,403);
 assert.equal((await send('?organization_id=2',signed)).status,404);
 assert.equal(forward.mock.callCount(),0);
 const called=await send('',signed);
 assert.equal(called.status,200);
 assert.deepEqual(JSON.parse(called.body),{status:'website_order_placed'});
 const [url,options]=forward.mock.calls[0].arguments;
 assert.equal(url,'http://corelab.test/api/v1/internal/orders/over-shop-confirmation');
 assert.deepEqual(options.body,expected);
 assert.equal(options.headers['X-Over-Shop-Signature'],signature);
 assert.equal(options.headers['X-Over-Shop-Timestamp'],stamp);
 assert.equal(options.redirect,'error');
});

test('calculation and submitted-order PDF links support GET and HEAD and stay scoped to the issuing organization',async t=>{
 const pdf=Buffer.from('%PDF-1.4');
 const render=t.mock.method(require('../tools/order-checkout.cjs'),'downloadOrderPdf',async()=>({status:200,bytes:pdf}));
 const server=createServer({chatService:{}});
 async function request(method,path,body){
  const req=Object.assign(Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]),{
   method,url:'/mini-app/api/orders/pdf'+path,socket:{remoteAddress:'127.0.0.1'},
   headers:{host:'localhost:5173',origin:'http://localhost:5173','content-type':'application/json'}});
  const res=new EventEmitter();
  res.writeHead=(status,headers)=>Object.assign(res,{status,headers});
  res.end=content=>{res.body=content;};
  await server.listeners('request')[0](req,res);
  return res;
 }
 const created=await request('POST','',{preview:true,downloadLink:true});
 assert.equal(created.status,200);
 const {token}=JSON.parse(created.body);
 assert.match(token,/^[a-f0-9]{48}$/);
 const url='?token='+token;
 const head=await request('HEAD',url);
 assert.equal(head.status,200);
 assert.equal(head.headers['Content-Length'],pdf.length);
 assert.equal(head.body,undefined);
 const downloaded=await request('GET',url);
 assert.deepEqual(downloaded.body,pdf);
 assert.equal(downloaded.headers['Cache-Control'],'no-store');
 assert.equal((await request('GET',url+'&organization_id=2')).status,404);
 assert.equal((await request('GET','')).status,404);
 assert.equal((await request('POST','',{preview:false,downloadLink:true})).status,400);
 const order={preview:false,downloadLink:true,sessionId:'a'.repeat(48),requestId:'b'.repeat(48)};
 assert.equal((await request('POST','',{...order,shareLink:true})).status,400);
 const issued=await request('POST','',order);
 assert.equal(issued.status,200);
 assert.deepEqual(render.mock.calls[1].arguments[0],order);
 const orderUrl='?token='+JSON.parse(issued.body).token;
 const orderPdf=await request('GET',orderUrl);
 assert.equal(orderPdf.status,200);
 assert.deepEqual(orderPdf.body,pdf);
 assert.equal(orderPdf.headers['Access-Control-Allow-Origin'],'https://web.telegram.org');
 assert.match(orderPdf.headers['Content-Disposition'],/^attachment/);
 assert.equal((await request('GET',orderUrl+'&organization_id=2')).status,404);
 assert.equal(render.mock.callCount(),2);
});

for(const [paymentMethod,expected] of [['Удалённая оплата Kaspi',149999.95],['Удалённая оплата картой',149999.95],['В рассрочку',167784]])
test(`checkout persists the catalogue prices for ${paymentMethod}`,async()=>{
 const old=process.env.SESSION_SECRET;process.env.SESSION_SECRET='test-only';
 try{
  const f=setup();f.build.paymentPricing='p1';f.build.parts[0].bonusPrice=149999.95;
  f.body.paymentMethod=paymentMethod;f.body.quote=quoteIdentity(f.build,paymentMethod);
  let stored;
  const result=await submitOrder(f.body,{organizationId:1,chatService:f.chatService,
    revalidate:async()=>({status:200,payload:{build:f.build}}),
    post:async(path,org,data)=>{if(path.endsWith('/receipt'))return {status:404};stored=data.snapshot;return {status:200};}});
  assert.equal(result.status,200);
  assert.equal(stored.total,expected);
  assert.equal(stored.parts[0].price,expected);
  assert.equal(stored.pickupBranch.total??stored.total,expected);
  assert.equal(stored.clubPricing.total,149999.95);
  assert.equal(stored.clubPricing.discount.amount,17784.05);
 }finally{if(old===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=old;}
});

test('calculation PDF sends each variant with its own club price and savings',async t=>{
 const oldSecret=process.env.SESSION_SECRET,oldApi=process.env.CORELAB_INTERNAL_API;
 process.env.SESSION_SECRET='test-only';process.env.CORELAB_INTERNAL_API='http://pdf.test';
 try{
  const {build,body}=setup();
  const first={...build,total:789020,parts:[{...build.parts[0],price:789020,bonusPrice:750700}]};
  const second={...build,total:750700,budgetPayment:'full',
    parts:[{...build.parts[0],skuOver:'other',price:750700,bonusPrice:750700,loanPrice:789020}]};
  const post=t.mock.method(global,'fetch',async()=>new Response('%PDF-1.4'));
  const result=await downloadOrderPdf({...body,preview:true,scope:'calculation'},1,
    {recordedCheckout:()=>({build:first,quotedOffers:[first,second]})});
  assert.equal(result.status,200);
  const payload=JSON.parse(post.mock.calls[0].arguments[1].body);
  assert.deepEqual(payload.snapshots.map(s=>s.total),[789020,750700]);
  assert.deepEqual(payload.snapshots.map(s=>s.clubPricing.discount.amount),[38320,38320]);
  assert.ok(payload.snapshots.every(s=>s.clubPricing.total===750700));
  const picked=await downloadOrderPdf({...body,preview:true,scope:'selected',paymentMethod:null},1,
    {recordedCheckout:()=>({build:second,quotedOffers:[first,second]})});
  assert.equal(picked.status,200);
  const selected=JSON.parse(post.mock.calls[1].arguments[1].body);
  assert.equal(selected.payment_method,null);
  assert.deepEqual(selected.snapshots.map(s=>s.total),[750700]);
 }finally{
  if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;
  if(oldApi===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldApi;
 }
});

for(const intercity of [false,true])test('OVER manager checkout saves '+(intercity?'a delivery':'a pickup')+' request and reuses the receipt',async()=>{
 const old=process.env.SESSION_SECRET;process.env.SESSION_SECRET='test-only';
 try{
  const f=setup();
  if(intercity){f.build.intercityDelivery=true;f.body.deliveryCity='Шымкент';}
  f.body.paymentMethod='В рассрочку';
  f.body.quote=quoteIdentity(f.build);
  let stored,receipt,writes=0,checks=0;
  const options={organizationId:1,chatService:f.chatService,
    revalidate:async(request,_quote,exact)=>{
      checks++;
      assert.equal(exact,true);
      assert.equal(request.intercityDelivery,intercity||undefined);
      assert.equal(request.deliveryCity,intercity?'Шымкент':undefined);
      assert.equal(request.pickupBranch,f.build.pickupBranch.code);
      return {status:200,payload:{build:f.build}};
    },
    post:async(path,_org,data)=>{
      if(path.endsWith('/receipt'))return receipt||{status:404};
      stored=data;writes++;
      return receipt={status:200,payload:{id:37,status:'new'}};
    }};
  const first=await submitOrder(f.body,options);
  assert.deepEqual(first.payload,{id:37,status:'new'});
  assert.equal(stored.payment_method,'В рассрочку');
  assert.equal(stored.consent_version,'order-contact-v2');
  assert.equal(stored.contact,f.body.contact);
  assert.equal(stored.snapshot.checkoutUrl,undefined);
  assert.equal(stored.snapshot.total,f.build.total);
  assert.equal(stored.snapshot.intercityDelivery,intercity||undefined);
  if(intercity)assert.equal(stored.snapshot.deliveryCity,'Шымкент');
  assert.deepEqual(await submitOrder(f.body,options),first);
  assert.equal(writes,1);
  assert.equal(checks,1);
  assert.equal((await submitOrder({...f.body,paymentMethod:null},options)).payload.error,'manager_checkout_required');
 }finally{if(old===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=old;}
});

test('a missing or changed P1 bonus price cannot be used for full payment',async()=>{
 const old=process.env.SESSION_SECRET;process.env.SESSION_SECRET='test-only';
 try{
  const f=setup();f.build.paymentPricing='p1';
  const options={organizationId:1,chatService:f.chatService,post:async path=>{
    assert.ok(path.endsWith('/receipt'));return {status:404};
  },revalidate:async()=>({status:200,payload:{build:{...f.build,parts:[{...f.build.parts[0],bonusPrice:150000}]}}})};
  assert.equal((await submitOrder(f.body,options)).payload.error,'payment_price_unavailable');
  f.build.parts[0].bonusPrice=149999.95;f.body.quote=quoteIdentity(f.build,f.body.paymentMethod);
  assert.equal((await submitOrder(f.body,options)).payload.error,'quote_changed');
 }finally{if(old===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=old;}
});
