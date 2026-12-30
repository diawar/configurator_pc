'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {review,dialogue}=require('../tools/customer-wishes.cjs');
const {analyzeGames}=require('../tools/game-context.cjs');
const build=(sku,total=100,day=10)=>({total,readyDate:'2026-12-'+day,caseAppearance:{sku},parts:[{skuOver:sku,quantity:1,name:sku}]});
const input=offers=>({offers,rows:[],request:{budget:150},conversation:[{role:'user',text:'стиль киберпанк'}]});
test('external requests survive an incorrect hard rejection but required PC outputs stay binding',async()=>{
 for(const [wish,scope,blocked] of [['с клавой и мышкой',undefined,false],['можно пока к нему подключить?',undefined,false],
   ['Спрашивает стоимость с клавиатурой и мышью, но бюджет пока не указан.','external',false],
   ['Нужен сканер','external',false],['Два выхода HDMI для мониторов','external',true],['32 ГБ памяти','system',true]]){
   const offers=[build('box')];
   const result=await review({...input(offers),provider:async()=>({choice:0,reason:'Проверка',findings:[
     {wish,priority:'required',interpretation:wish,checks:{v0:{scope,status:'unmet',verifiedConflict:true,evidence:'Нет в сборке'}}}
   ]})});
   assert.equal(result.state,blocked?'unresolved':'reviewed',wish);
   if(!blocked)assert.ok(offers[0].preferenceNotes?.length);
 }
});
test('style and game are distinct, sensitive fields and contacts stay out',()=>{
 assert.deepEqual(analyzeGames('в стиле киберпанк').titles,[]);
 assert.deepEqual(analyzeGames('играю в Cyberpunk 2077').titles,['Cyberpunk 2077']);
 const turns=dialogue([{role:'user',content:JSON.stringify({message:'Тихий ПК +7 777 111 22 33 x@example.org',profile:'secret'})}]);
 assert.deepEqual(turns,[{role:'user',text:'Тихий ПК [скрыто][скрыто]'}]);
});
const verdict=(choice,statuses)=>({choice,reason:'По размерам',findings:[{wish:'Маленький ПК',priority:'required',interpretation:'Площадь',
 checks:Object.fromEntries(statuses.map((status,i)=>['v'+i,{status,evidence:'Обоснование '+i}]))}]});
test('retry reuses only complete wish checks for an identical snapshot, dialogue and offer',async()=>{
 const {createStepJournal}=require('../tools/build-step-journal.cjs');
 let checkpoint=[],calls=0;
 const run=async({snapshot='catalog',price=100,text='Тихий ПК',invalid=false}={})=>{
  const journal=createStepJournal(snapshot,checkpoint,steps=>{checkpoint=structuredClone(steps);},{});
  const args=input([build('box',price)]);
  args.conversation[0].text=text;
  return review({...args,provider:journal.wrap('wish_audit',async()=>{
   calls++;
   return verdict(0,invalid?[]:['met']);
  })});
 };
 await assert.rejects(run({invalid:true}),/wish_audit_unavailable/);
 assert.equal(checkpoint.length,0);
 const first=await run();
 assert.deepEqual(await run(),first);
 assert.equal(calls,2);
 await run({price:110});
 await run({price:110,text:'Маленький ПК'});
 await run({price:110,text:'Маленький ПК',snapshot:'updated'});
 assert.equal(calls,5);
});
test('each build and each swap gets its own verdict, later performance date remains valid',async()=>{
 const offers=[{...build('basic'),offerRole:'earliest',caseOptions:[build('late',120,11),build('expensive',180),build('small',125)]},
  {...build('large',125,14),offerRole:'performance',caseOptions:[build('small',140,14),build('tiny',141,14)]}];
 let calls=0;
 const audit=await review({...input(offers),provider:async({input})=>{
  const data=JSON.parse(input[0].content);
  if(!calls++){
   assert.deepEqual(data.options.map(x=>x.case.sku),['basic','small']);
   return verdict(0,['met','unknown']);
  }
  assert.equal(data.wishes[0].wish,'Маленький ПК');
  assert.deepEqual(data.options.map(x=>x.case.sku),['large','small','tiny']);
  return verdict(1,['unmet','met','met']);
 }});
 assert.equal(calls,2);
 assert.equal(offers[0].caseOptions,undefined);
 assert.equal(offers[1].offerRole,'performance');
 assert.equal(offers[1].caseAppearance.sku,'small');
 assert.equal(offers[1].caseOptions[0].caseAppearance.sku,'tiny');
 assert.equal(audit.groups[1].changes[0].to,140);
 assert.equal(audit.groups[1].cases[1].findings[0].evidence,'Обоснование 2');
});
test('five days preferred over six without overriding wishes or deadlines',async()=>{
 for(const city of ['Павлодар','Астана']){
  for(const strict of [false,true]){
   const offers=[{...build('local'),city,...(strict?{offerRole:'earliest'}:{}),caseOptions:[
    {...build('standard',110,18),city,maxTransferBusinessDays:5},
    {...build('long',105,19),city,maxTransferBusinessDays:6}]}];
   await review({...input(offers),provider:async({input})=>{
    const cases=JSON.parse(input[0].content).options.map(x=>x.case.sku);
    assert.deepEqual(cases,strict?['local']:['local','standard','long']);
    return strict?verdict(0,['met']):verdict(2,['partial','met','met']);
   }});
   assert.equal(offers[0].caseAppearance.sku,strict?'local':'standard');
   if(!strict){
    assert.equal(offers[0].caseOptions[0].caseAppearance.sku,'long');
    await review({...input(offers),provider:async()=>verdict(1,['unmet','met'])});
    assert.equal(offers[0].caseAppearance.sku,'long');
   }
  }
 }
});
test('only fully matching groups remain and a missing check never passes',async()=>{
 const offers=[build('a'),build('b'),{...build('c'),caseOptions:[build('d')]}];
 let calls=0;
 const audit=await review({...input(offers),provider:async()=>verdict(0,[calls++?'met':'unmet'])});
 assert.equal(calls,3);assert.equal(audit.omitted,2);
 assert.deepEqual(offers.map(o=>o.caseAppearance.sku),['b']);
 await assert.rejects(review({...input([build('a')]),provider:async()=>verdict(3,['met'])}),/unavailable/);
});
test('when nothing fully matches the remaining compromise has an explicit explanation',async()=>{
 const offers=[build('a'),build('b')];
 const audit=await review({...input(offers),provider:async()=>verdict(0,['partial'])});
 assert.equal(audit.state,'unresolved');assert.equal(offers.length,1);
 assert.deepEqual(offers[0].preferenceNotes,['Обоснование 0']);
});
test('the same approved case can appear on distinct builds without automatic switches',()=>{
 const {distinctCaseQuotes}=require('../app/quote-part-order.js');
 const offers=['cpu1','cpu2','cpu3'].map(cpu=>{
  const offer={...build('same'),wishesChecked:true,caseOptions:[build(cpu+'-alt')]};
  offer.parts.push({skuOver:cpu,quantity:1});return offer;
 });
 assert.deepEqual(distinctCaseQuotes(offers).map(o=>o.quote.caseAppearance.sku),['same','same','same']);
 assert.equal(distinctCaseQuotes(offers,{1:'cpu2-alt'})[1].quote.caseAppearance.sku,'cpu2-alt');
});

test('joint audit remaps global verdicts to the right cases and drops a rejected group',async()=>{
 const offers=[{...build('first'),caseOptions:[build('small')]},build('second'),build('third')];
 let calls=0;
 const report=await review({...input(offers),batch:true,provider:async({input})=>{
   calls++;
   assert.deepEqual(JSON.parse(input[0].content).options.map(o=>o.case.sku),['first','second','third','small']);
   return verdict(3,['unmet','met','unknown','met']);
 }});
 assert.equal(calls,1);
 assert.equal(report.omitted,1);
 assert.deepEqual(offers.map(o=>o.caseAppearance.sku),['small','second']);
 assert.equal(report.groups[0].findings[0].evidence,'Обоснование 3');
 assert.equal(report.groups[1].findings[0].evidence,'Обоснование 1');
});

test('evidenced suitability with limitations keeps the offer and discloses the limitation',async()=>{
 const offers=[build('basic')];
 const audit=await review({...input(offers),provider:async args=>{
  assert.match(args.instructions,/Один модуль вместо двух/);
  const result=verdict(0,['met_with_limitations']);
  result.findings[0]={...result.findings[0],wish:'AutoCAD 3D',interpretation:'Базовые модели',
    checks:{v0:{status:'met_with_limitations',evidence:'Для базовых моделей. Для тяжёлых проектов запас ограничен.'}}};
  return result;
 }});
 assert.equal(audit.state,'reviewed');
 assert.equal(offers[0].wishesChecked,true);
 assert.deepEqual(offers[0].preferenceNotes,['Для базовых моделей. Для тяжёлых проектов запас ограничен.']);
});

test('wish audit receives the requested and the actual quote price basis',async()=>{
 const offers=[{...build('basic'),paymentPricing:'p1',budgetPayment:'full'}, {...build('other'),paymentPricing:'p1'}];
 const args=input(offers);
 args.request.budgetPayment='full';
 const audit=await review({...args,batch:true,provider:async({input})=>{
  const data=JSON.parse(input[0].content);
  assert.equal(data.requestedPriceBasis,'full');
  assert.deepEqual(data.options.map(o=>o.priceBasis),['full','installment']);
  return verdict(0,['met','unmet']);
 }});
 assert.equal(audit.state,'reviewed');
 assert.equal(offers.length,1);
 assert.equal(offers[0].budgetPayment,'full');
});

test('AutoCAD audit gets scoped baseline evidence from exact GPU article and installed RAM',async()=>{
 const {autocadHardwareEvidence}=require('../tools/autocad-hardware-evidence.cjs');
 const offer=build('cpu');
 offer.parts.push({skuOver:'ram',quantity:2},{skuOver:'gpu',quantity:1});
 const rows=[
  {skuOver:'cpu',category:'Процессоры',product:{name:'Ryzen 5 4500 3.6 GHz OEM'},component:{facts:{processorSpecifications:{value:{threads:12}}}}},
  {skuOver:'ram',category:'Оперативная память',component:{facts:{memorySpecifications:{value:{capacityGB:8}}}}},
  {skuOver:'gpu',category:'Видеокарты',product:{article:'OCVARX580G8XE'},component:{facts:{graphicsCardSpecifications:{value:{memoryGB:8}}}}}
 ];
 const args=input([offer]);
 args.rows=rows;
 args.request.tasks='3D-моделирование в AutoCAD';
 await review({...args,provider:async({input})=>{
  const data=JSON.parse(input[0].content);
  const evidence=data.options[0].autocadEvidence;
  assert.equal(evidence.meetsBasicCpuRamGraphics,true);
  assert.equal(evidence.ramGB,16);
  assert.equal(evidence.recommendedRamGB,32);
  return verdict(0,['met_with_limitations']);
 }});
 rows[2].product.article='different SKU';
 assert.equal(autocadHardwareEvidence(offer,new Map(rows.map(row=>[row.skuOver,row]))),null);
});

test('benchmark evidence identifies the exact GPU separately for both named games',async()=>{
 const {gameAuditEvidence}=require('../tools/performance-evidence.cjs');
 const skuOver='test-5080';
 const parts=[{skuOver,category:'Видеокарты',quantity:1}];
 const spec={gpu:'GeForce RTX 5080',memoryGB:16};
 const index=new Map([[skuOver,{component:{facts:{graphicsCardSpecifications:{value:spec}}}}]]);
 const evidence=gameAuditEvidence(parts,index,'Cyberpunk 2077 и S.T.A.L.K.E.R. 2');
 assert.deepEqual(evidence.map(({title,averageFps})=>[title,averageFps]),
   [['Cyberpunk 2077',143.1],['S.T.A.L.K.E.R. 2',96]]);
 assert.ok(evidence.every(entry=>entry.conditions.includes('2560×1440')&&entry.url.startsWith('https://www.computerbase.de/')));
 assert.equal(gameAuditEvidence(parts,index,'Cyberpunk 2077').length,1);
 spec.memoryGB=12;
 assert.deepEqual(gameAuditEvidence(parts,index,'Cyberpunk 2077 и S.T.A.L.K.E.R. 2'),[]);
});

test('mixed CS2 and 3ds Max requests get scoped evidence even if work is the primary purpose',async()=>{
 const offer=build('box');
 offer.parts.push({skuOver:'cpu',quantity:1},{skuOver:'ram',quantity:2},{skuOver:'gpu',quantity:1});
 const graphics={gpu:'GeForce RTX 5060',memoryGB:8};
 const args={...input([offer]),conversation:[{role:'user',text:'CS2, 3д макс и рендеринг на видеокарте'}]};
 args.request={budget:150,purpose:'Для работы',tasks:'CS2, 3д макс и рендеринг на видеокарте'};
 args.rows=[
  {skuOver:'cpu',category:'Процессоры',product:{name:'AMD Ryzen 7 5700 OEM'}},
  {skuOver:'ram',category:'Оперативная память',component:{facts:{memorySpecifications:{value:{capacityGB:32}}}}},
  {skuOver:'gpu',category:'Видеокарты',component:{facts:{graphicsCardSpecifications:{value:graphics}}}}
 ];
 const result=await review({...args,provider:async({input})=>{
  const [option]=JSON.parse(input[0].content).options;
  const [cs2]=option.gameEvidence;
  assert.deepEqual([cs2.title,cs2.resolution,cs2.testCpu,cs2.averageFps,cs2.onePercentLow],
   ['Counter-Strike 2','1080p','Ryzen 7 9800X3D',339.5,160]);
  const max=option.maxGpuEvidence;
  assert.deepEqual([max.baselineSupported,max.referenceRenderer,max.ramGB,max.vramGB],
   [true,'Arnold GPU',64,8]);
  return verdict(0,['met_with_limitations']);
 }});
 assert.equal(result.state,'reviewed');
 const {maxGpuHardwareEvidence}=require('../tools/3ds-max-hardware-evidence.cjs');
 const index=new Map(args.rows.map(row=>[row.skuOver,row]));
 assert.equal(maxGpuHardwareEvidence(offer,index,{...args.request,tasks:'CS2 и CPU-рендеринг в 3ds Max'}),null);
 graphics.gpu='Radeon RX 7600';
 assert.equal(maxGpuHardwareEvidence(offer,index,args.request),null);
});

test('only missing FPS measurements are advisory across game names, purposes and audit batches',async()=>{
 const game='Cosmic Rally';
 const request={budget:150,purpose:'Для работы и творчества',tasks:'Blender и '+game,
  partPreferences:{workloadProfile:{version:1,tasks:[
    {application:'blender',operation:'interactive',priority:'primary',complexity:'basic'},
    {application:'gaming',operation:'interactive',priority:'secondary',complexity:'basic'}],
   needs:[{name:game,application:'gaming',cpu:'balanced',graphics:'dedicated',memoryGB:16,spaceGB:50}]}}};
 for(const [text,strict] of [['Full HD',false],['FPS не важен',false],['60+ FPS',true],['от 100 фпс',true],
    ['FPS от 120',true],['60 кадров в секунду',true],['144 к/с',true]]){
  const offers=[build('a'),build('b')];
  const r=await review({offers,request,rows:[],batch:true,conversation:[{role:'user',text:game+' '+text},
    {role:'assistant',text:'Нужно 144 FPS?'}],provider:async({input,schema})=>{
    const d=JSON.parse(input[0].content);
    assert.equal(d.requirements.frameRateRequired,strict,text);
    assert.ok(schema.properties.findings.items.properties.checks.properties.v0.properties.status.enum.includes('fps_unmeasured'));
    return {choice:0,reason:'Оценка',findings:[{wish:game,priority:'required',interpretation:'Игра',
     checks:{v0:{status:'fps_unmeasured',evidence:'Нет данных FPS'},v1:{status:'unmet',evidence:'Видеокарта не поддерживает игру.'}}}]};
   }});
  assert.equal(r.state,strict?'unresolved':'reviewed',text);
  assert.equal(r.findings[0].status,strict?'unknown':'met_with_limitations',text);
  assert.equal(offers.length,1);
 }
});
test('the reserved call audits both hardware builds before any optional cases',async()=>{
 const offers=[{...build('fast'),offerRole:'earliest',caseOptions:[build('fast-case')]},
   {...build('gpu',140),offerRole:'performance',caseOptions:[build('gpu-case',145)]}];
 const result=await review({...input(offers),batch:true,provider:async({input})=>{
  assert.deepEqual(JSON.parse(input[0].content).options.map(option=>option.case.sku),['fast','gpu']);
  return verdict(0,['met','met']);
 }});
 assert.equal(result.omitted,0);
 assert.deepEqual(offers.map(offer=>offer.offerRole),['earliest','performance']);
});
