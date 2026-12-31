'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {once}=require('node:events');
const {createServer}=require('../tools/preview-app.cjs');
const {createBuildNotifications}=require('../tools/build-notifications.cjs');
const {replyToStart}=require('../tools/telegram-start.cjs');
const bots={shop:{token:'test-token',organization_id:1}};
test('manager deep links connect the private chat without opening the customer menu',async()=>{
 const delivery=[],claims=[];
 const user={chat:{type:'private',id:123},from:{id:123},text:'/start manager_'+ 'm'.repeat(32)};
 const options={linkManager:async data=>{claims.push(data);return {status:'linked'};}};
 const send=async(method,data)=>delivery.push({method,data});
 await replyToStart({...user,from:{id:321}},'shop',send,options);
 await replyToStart(user,'shop',send,options);
 assert.deepEqual(claims,[{code:'m'.repeat(32),chat_id:123}]);
 assert.deepEqual(delivery.map(({method})=>method),['sendMessage']);
 assert.match(delivery[0].data.text,/Telegram подключён/);
});
function signed(){
  const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id:123})});
  const secret=crypto.createHmac('sha256','WebAppData').update(bots.shop.token).digest();
  p.set('hash',crypto.createHmac('sha256',secret).update([...p].map(([k,v])=>k+'='+v).join('\n')).digest('hex'));
  return p.toString();
}
test('notifications require the active ticket, the matching shop and a signed Telegram identity',async()=>{
 const sent=[],n=createBuildNotifications({bots,send:async(...args)=>sent.push(args)});
 assert.equal(n.start(2),null);
 const job=n.start(1),request={ticket:job.ticket,alias:'shop',initData:signed()};
 assert.equal(n.subscribe(2,request),false);
 assert.equal(n.subscribe(1,{...request,initData:request.initData.replace('123','124')}),false);
 await n.finish(job,{});assert.equal(n.subscribe(1,request),false);assert.equal(sent.length,0);
});
test('a PDF share is prepared for the signed Telegram user and carries a protected PDF URL',async()=>{
 const prepared=[];
 const n=createBuildNotifications({bots,menuUrl:async()=>'https://mini.example/mini-app/?bot=shop',prepareMessage:async(...args)=>{
  prepared.push(args);return 'prepared-pdf';
 }});
 const request={initData:signed(),pdfToken:'a'.repeat(48),scope:'calculation'};
 assert.equal(await n.preparePdfShare(2,request),null);
 assert.equal(await n.preparePdfShare(1,{...request,initData:request.initData.replace('123','124')}),null);
 assert.equal(await n.preparePdfShare(1,request),'prepared-pdf');
 assert.equal(prepared.length,1);
 assert.equal(prepared[0][1],123);
 const doc=prepared[0][2];
 assert.equal(doc.type,'document');
 assert.equal(doc.mime_type,'application/pdf');
 const url=new URL(doc.document_url);
 assert.equal(url.pathname,'/mini-app/api/orders/pdf');
 assert.equal(url.searchParams.get('token'),request.pdfToken);
 assert.equal(url.searchParams.get('organization_id'),'1');
 assert.equal(await n.preparePdfShare(1,{...request,asLink:true}),'prepared-pdf');
 const link=prepared[1][2];
 assert.equal(link.type,'article');
 const {message_text,entities}=link.input_message_content;
 assert.equal(entities[0].url,doc.document_url);
 assert.equal(message_text.slice(entities[0].offset,entities[0].offset+entities[0].length),'Открыть PDF');
});
test('a subscribed calculation finishes after its response stream closes and sends the verified build once',async t=>{
 let complete,delivered;
 const receipt=new Promise(resolve=>{delivered=resolve;});
 const notifications=createBuildNotifications({bots,send:async(token,id,text)=>delivered({id,text})});
 let workerSignal;
 const server=createServer({notifications,chatService:{},buildQueue:{close(){},run:(_,options)=>{
   workerSignal=options.signal;return new Promise(resolve=>{complete=resolve;});
 }}});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 const base='http://127.0.0.1:'+server.address().port;
 const headers={'Content-Type':'application/json',Origin:base};
 const ctl=new AbortController();
 const stream=await fetch(base+'/api/pc-build',{method:'POST',headers:{...headers,Accept:'application/x-ndjson','X-Build-Notification':'telegram'},body:'{}',signal:ctl.signal});
 const {value}=await stream.body.getReader().read(),event=JSON.parse(new TextDecoder().decode(value).trim());
 const sub=await fetch(base+'/api/build-notification',{method:'POST',headers,body:JSON.stringify({ticket:event.notificationTicket,initData:signed(),alias:'shop'})});
 assert.equal(sub.status,200);ctl.abort();
 await new Promise(resolve=>setTimeout(resolve,30));assert.equal(workerSignal.aborted,false);
 const address='г. Павлодар, ул. Желтоксан, 7 (бывшая Володарского)';
 complete({status:200,payload:{build:{city:'Павлодар',total:789020,parts:[{name:'SSD NVMe',quantity:1,price:789020,bonusPrice:750700}],
   pickupOptions:[{name:'OVER PAV',address}]}}});
 const message=await receipt;assert.equal(message.id,123);assert.match(message.text,/SSD NVMe/);
 assert.match(message.text,/Клубная цена \(при оплате сразу\) — 750\s700 ₸ · скидка 4,86\s*% · экономия 38\s320 ₸/);
 assert.ok(message.text.includes('<b>'+address+'</b>'));
 assert.doesNotMatch(message.text,/OVER PAV/);
});
test('refresh rejoins one running calculation without a Telegram subscription',async t=>{
 let complete,workerSignal,calls=0;
 const server=createServer({chatService:{},buildQueue:{close(){},run:(_,options)=>{
   calls++;workerSignal=options.signal;
   options.onProgress({type:'progress',phase:'comparison'});
   return new Promise(resolve=>{complete=resolve;});
 }}});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 const base='http://127.0.0.1:'+server.address().port;
 const headers={'Content-Type':'application/json',Origin:base,Accept:'application/x-ndjson'};
 const body=JSON.stringify({sessionId:'test',buildEngine:'ai',requestId:'d'.repeat(48)});
 const controller=new AbortController();
 const first=await fetch(base+'/api/pc-build',{method:'POST',headers,body,signal:controller.signal});
 await first.body.getReader().read();controller.abort();
 const second=await fetch(base+'/api/pc-build',{method:'POST',headers:{...headers,'X-Build-Resume':'1'},body});
 assert.equal(calls,1);assert.equal(workerSignal.aborted,false);
 complete({status:200,payload:{build:{total:926395}}});
 const events=(await second.text()).trim().split('\n').map(row=>JSON.parse(row));
 assert.ok(events.some(e=>e.phase==='comparison'));assert.equal(events.at(-1).payload.build.total,926395);
});
test('Telegram shows promotion separately from installments',async()=>{
 const messages=[],notifications=createBuildNotifications({bots,send:async(_token,_id,text)=>messages.push(text)});
 const job=notifications.start(1);
 assert.ok(notifications.subscribe(1,{ticket:job.ticket,alias:'shop',initData:signed()}));
 await notifications.finish(job,{status:200,payload:{build:{city:'Астана',total:236000,
   parts:[{name:'RAM',quantity:2,price:236000,bonusPrice:213454,
     promotion:{name:'Зима',percent:7,start:'2026-12-01',end:'2026-12-30',end_time:'19:00',base:229520}}]}}});
 assert.match(messages[0],/до 30\.12\.2026 19:00 по времени Астаны/);
 assert.match(messages[0],/213\s454 ₸[\s\S]*Зима · −7%[\s\S]*30\.12\.2026[\s\S]*229\s520/);
});

test('Telegram receives each verified variant with its own parts and price once',async()=>{
 const messages=[],notifications=createBuildNotifications({bots,send:async(_token,_id,text)=>messages.push(text)});
 const job=notifications.start(1);
 assert.ok(notifications.subscribe(1,{ticket:job.ticket,alias:'shop',initData:signed()}));
 const output={status:200,payload:{build:{city:'Павлодар',total:100,parts:[{name:'Корпус A'}],advantages:['32 ГБ ОЗУ для монтажа.'],
   variants:[{total:125,parts:[{name:'Корпус B'}],advantages:['SSD на 2 ТБ для исходников.'],customerTradeoff:'Больше места для дисков.'},
     {total:80,parts:[{name:'Корпус A'}],readyDate:'2026-12-01',catalogTradeoff:'ОЗУ — 16 ГБ вместо 32 ГБ.'}]}}};
 await notifications.finish(job,output);await notifications.finish(job,output);
 assert.equal(messages.length,3);assert.match(messages[0],/Вариант 1 из 3[\s\S]*100 ₸[\s\S]*32 ГБ ОЗУ[\s\S]*Корпус A/);
 assert.match(messages[1],/Вариант 2 из 3[\s\S]*125 ₸[\s\S]*SSD на 2 ТБ[\s\S]*На 25 ₸ дороже варианта 1[\s\S]*места для дисков[\s\S]*Корпус B/);
 assert.match(messages[2],/Вариант 3 из 3[\s\S]*На 20 ₸ дешевле варианта 1[\s\S]*ОЗУ — 16 ГБ вместо 32 ГБ[\s\S]*01\.12\.2026/);
});
test('OVER Telegram offers direct intercity customers to the manager checkout',async()=>{
 const sent=[];
 const notifications=createBuildNotifications({bots,menuUrl:async()=>'https://mini.example/mini-app/',send:async(...args)=>sent.push(args)});
 await notifications.deliver(1,{id:123,alias:'shop'},{status:200,payload:{build:{
   city:'Алматы',deliveryCity:'Шымкент',intercityDelivery:true,paymentPricing:'p1',total:618115,parts:[],
   pickupBranch:{code:'OVER_ALP',name:'OVER ALP',readyDate:'2026-12-09'},
   deliveryPolicy:{terms:'Согласуйте доставку с менеджером.'}
 }}},'offer-key');
 assert.equal(sent.length,1);
 assert.match(sent[0][2],/Срок и стоимость доставки согласует менеджер OVER/);
 assert.match(sent[0][2],/Город доставки — Шымкент/);
 assert.match(sent[0][2],/г\. Алматы, проспект Абылай хана, 7 \(вход со стороны ул\. Тузова\)/);
 assert.doesNotMatch(sent[0][2],/OVER ALP/);
 assert.equal(sent[0][3].inline_keyboard[0][0].text,'Оформить с доставкой');
});

test('Telegram pickup quotes resolve legacy OVER labels and prefer a configured address',async()=>{
 const sent=[];
 const notifications=createBuildNotifications({bots,send:async(_token,_id,text)=>sent.push(text)});
 const offer={city:'Астана',total:600000,parts:[],pickupOptions:[
   {name:'OVER AS',readyDate:'2026-12-09',total:600000},
   {code:'OVER_PAV',name:'OVER PAV',address:'  г. Павлодар, ул. Желтоксан, 7  ',readyDate:'2026-12-10',total:601000}
 ]};
 await notifications.deliver(1,{id:123,alias:'shop'},{status:200,payload:{build:offer}});
 assert.match(sent[0],/<b>г\. Астана, проспект Республики, 72 \(со стороны Республики\)<\/b>/);
 assert.match(sent[0],/<b>г\. Павлодар, ул\. Желтоксан, 7<\/b>/);
 assert.doesNotMatch(sent[0],/OVER (AS|PAV)|бывшая Володарского/);
 assert.match(sent[0],/Итого в этом филиале — 601\s000 ₸/);
});

test('a late Telegram subscription sends the completed calculation once',async()=>{
 let links=0;
 const sent=[],notifications=createBuildNotifications({bots,menuUrl:async()=>'https://example.org/mini-app/',send:async(...args)=>sent.push(args)});
 const job=notifications.start(1);
 await notifications.finish(job,{status:200,payload:{build:{total:926395,parts:[{name:'SSD NVMe'}]}}},recipient=>{
   links++;assert.equal(recipient.id,123);return 'a'.repeat(48);
 });
 assert.ok(notifications.subscribe(1,{ticket:job.ticket,alias:'shop',initData:signed()}));
 await Promise.all([notifications.sendCompleted(job.ticket),notifications.sendCompleted(job.ticket)]);
 assert.equal(sent.length,1);
 assert.equal(links,1);
 assert.match(sent[0][2],/926\s395/);
 assert.equal(sent[0][3].inline_keyboard.length,2);
});
test('Telegram shows verified case choices with their total and opens the exact alternative',async()=>{
 const sent=[];
 const notifications=createBuildNotifications({bots,menuUrl:async()=>'https://example.org/mini-app/',send:async(...args)=>sent.push(args)});
 const expiresAt=new Date(Date.now()+100000).toISOString();
 const option={total:499445,expiresAt,caseAppearance:{sku:'58922',name:'X-Game Dark Shadow'}};
 const offer={total:497076,parts:[],expiresAt,caseAppearance:{sku:'88908813'},caseOptions:[option]};
 await notifications.deliver(1,{id:123,alias:'shop'},{status:200,payload:{build:offer}},'a'.repeat(48));
 const [, ,text,markup]=sent[0];
 assert.match(text,/Варианты корпуса[\s\S]*X-Game Dark Shadow · доплата 2\s369 ₸ · итог сборки 499\s445 ₸/);
 assert.doesNotMatch(text,/\p{Extended_Pictographic}/u);
 const [button]=markup.inline_keyboard[2];
 assert.match(button.text,/Корпус 1/);
 const url=new URL(button.web_app.url);
 assert.equal(url.searchParams.get('action'),'case');
 assert.equal(url.searchParams.get('caseSku'),'58922');
 const sessionId='b'.repeat(48);
 const service=require('../tools/corelab-ai.cjs').createChatService({sessionStore:{
   load:()=>new Map([[sessionId,{profile:{},quotedOffers:[offer,{...offer,caseOptions:[]}]}]]),save(){},
 }});
 const key=service.linkTelegramOffer(sessionId,{id:123,alias:'shop'});
 assert.ok(service.openTelegramOffer(key,123,'shop',0,'58922'));
 assert.equal(service.openTelegramOffer(key,123,'shop',1,'58922'),null);
 assert.equal(service.openTelegramOffer(key,456,'shop',0,'58922'),null);
});
test('each Telegram action opens its quoted variant and prices include quantities and validity',async()=>{
 const sent=[],date='2026-11-20T08:00:00Z',parts=[{name:'ОЗУ <Kit>',category:'Оперативная память',skuOver:'42',quantity:2,price:40000}];
 const n=createBuildNotifications({bots,menuUrl:async()=>'https://example.org/mini-app/',send:async(...args)=>sent.push(args)});
 const job=n.start(1);n.subscribe(1,{ticket:job.ticket,alias:'shop',initData:signed()});
 const offer={city:'Алматы',parts,total:40000,expiresAt:date,pickupOptions:[{name:'Филиал А',readyDate:'2026-11-24',arrivalDate:'2026-11-22',address:'Тестовая, 2',total:40000}]};
 await n.finish(job,{status:200,payload:{build:{...offer,variants:[offer]}}},'a'.repeat(48));
 assert.equal(sent.length,2);
 for(const [index,[,id,text,markup]] of sent.entries()){
   assert.equal(id,123);assert.match(text,/ОЗУ &lt;Kit&gt;/);assert.match(text,/Арт\. 42 · 2 шт\. · 20\s000 ₸ за шт\. · сумма 40\s000 ₸/);
   assert.match(text,/24\.11\.2026/);assert.match(text,/Цена действует до/);assert.match(text,/▪ Оперативная память/);assert.match(text,/22\.11\.2026/);assert.match(text,/Тестовая, 2/);
   for(const [n,row] of markup.inline_keyboard.entries()){
     assert.equal(row[0].style,n?'primary':'success');
     const url=new URL(row[0].web_app.url);
     assert.equal(url.searchParams.get('variant'),String(index));assert.equal(url.searchParams.get('action'),n?'edit':'choose');
   }
 }
});
test('offer retrieval is tied to the recipient, bot, current quote and variant',()=>{
 const sessionId='c'.repeat(48),offer={total:40000,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+100000).toISOString(),parts:[]};
 const service=require('../tools/corelab-ai.cjs').createChatService({sessionStore:{load:()=>new Map([[sessionId,{profile:{},quotedOffers:[offer,offer]}]]),save(){}}});
 const key=service.linkTelegramOffer(sessionId,{id:123,alias:'shop'});
 assert.equal(service.openTelegramOffer(key,123,'shop',1).build.variants.length,1);
 for(const args of [[456,'shop',0],[123,'other',0],[123,'shop',2]])assert.equal(service.openTelegramOffer(key,...args),null);
 offer.expiresAt='2020-01-01';assert.equal(service.openTelegramOffer(key,123,'shop',0),null);
});
