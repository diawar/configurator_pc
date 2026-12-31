'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {calculateAiBuildResponse:productionCalculate}=require('../tools/ai-build-service.cjs');
// Archive compatibility tests exercise the original complete-audit contract.
const rawCalculate=(body,options)=>productionCalculate(body,{...options,disputesOnly:false});
const {reviewedAudit}=require('./fixtures/audit-response.cjs');
const calculateAiBuildResponse=(body,context)=>rawCalculate(body,{...context,...(context.providerFactory?{providerFactory:options=>{const provider=context.providerFactory(options);return options.decisionAuditMode?reviewedAudit(provider):provider;}}:{})});
const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
function fixture(){
 const rows=createBuildFixture().getBuildCandidates().filter(r=>r.category!=='Видеокарты');
 const branch={code:'PAV',source_label:'OVER PAV',city:'Алматы',name:'Shop',kind:'branch',active:true};
 const data={getBuildCandidates:()=>rows,getBranches:()=>[branch],getRules:()=>[],getRulesVersion:()=> 'v1',
   getOperations:()=>({branches:[branch],routes:[],version:1})};
 const parts=rows.map(r=>({skuOver:r.skuOver,quantity:1}));
 const body={city:'Алматы',budget:500000,cpu:'AMD',purpose:'Для офиса',tasks:'Документы'};
 return {rows,data,parts,body};
}
test('late presentation errors preserve checked parts and expose only safe diagnostics',async t=>{
 const {body,data}=fixture(),events=[];
 t.mock.method(require('../tools/graphics-workload.cjs'),'annotate',()=>{throw new ReferenceError('private text');});
 const out=await productionCalculate({...body,queuePolicy:'ai_required',buildEngine:'ai',budget:null,
   partPreferences:{minimumCost:true,skus:{}}},{organizationId:1,loadData:async()=>data,onDiagnostic:e=>events.push(e),
   providerFactory:()=>async()=>({choice:0,reason:'ok',findings:[{wish:'office',priority:'required',
     interpretation:'office',checks:{v0:{status:'met',evidence:'ok'}}}]})});
 assert.equal(out.status,200);
 assert.ok(out.payload.build.wishesChecked&&out.payload.build.parts.length);
 assert.deepEqual(out.payload.calculationIssue,{reason:'build_reference_error',phase:'finalization'});
 assert.ok(events.some(e=>e.phase==='finalization'));
 assert.ok(!JSON.stringify([events,out]).includes('private text'));
});
test('server recovery uses a fresh verified quote with no new model calls',async()=>{
 const {body,data}=fixture();
 const issue={reason:'build_reference_error',phase:'finalization'};
 const out=await productionCalculate({...body,queuePolicy:'ai_required',buildEngine:'ai'},
   {organizationId:1,initialData:data,catalogRecoveryIssue:issue,providerFactory:()=>assert.fail('paid retry')});
 assert.equal(out.status,200,JSON.stringify(out.payload));
 assert.ok(out.payload.build.catalogFallback&&out.payload.build.parts.length);
 assert.deepEqual(out.payload.calculationIssue,issue);
});
test('fixed budget resource review does not require minimum-price search statistics',async()=>{
 const {body,data,rows}=fixture();
 const ram=rows.find(r=>r.category==='Оперативная память');
 ram.component.facts.memorySpecifications.value.capacityGB=8;
 ram.offer.quantity=4;
 const reports=[];
 let audits=0;
 const out=await productionCalculate({...body,queuePolicy:'ai_required',buildEngine:'ai',budget:2500000,
   partPreferences:{skus:{},workloadProfile:{version:1,tasks:[{application:'office',priority:'primary',operation:'interactive',complexity:'basic'}],
     needs:[{name:'Excel',application:'office',cpu:'basic',graphics:'integrated',spaceGB:5,memoryGB:8}]}}},
   {organizationId:1,hybrid:true,initialData:data,loadData:async()=>data,onDiagnostic:e=>reports.push(e),
   providerFactory:()=>async input=>{
     if(!input.wishAudit)return {order:[0],upgrades:[]};
     audits++;
     const {options}=JSON.parse(input.input[0].content);
     return {choice:0,reason:'ok',resourceUpgrade:{memoryGB:32,ssdGB:0,vramGB:0,cores:0},
       findings:[{wish:'office',priority:'required',interpretation:'office',
         checks:Object.fromEntries(options.map((_,i)=>['v'+i,{status:'met',evidence:'ok'}]))}]};
   }});
 assert.equal(out.status,200,JSON.stringify(out.payload));
 assert.equal(out.payload.calculationIssue,undefined,JSON.stringify(reports));
 assert.equal(audits,2);
 assert.equal(out.payload.build.parts.find(p=>p.category==='Оперативная память').quantity,4);
});
test('failure of an optional resource search keeps the original reviewed build',async()=>{
 const {body,data}=fixture();
 let audited=false;
 const out=await productionCalculate({...body,queuePolicy:'ai_required',buildEngine:'ai',budget:null,
   partPreferences:{minimumCost:true,skus:{}}},{organizationId:1,initialData:data,
   loadData:async()=>{if(audited)throw new TypeError('private');return data;},
   providerFactory:()=>async()=>{
     audited=true;
     return {choice:0,reason:'ok',resourceUpgrade:{memoryGB:32,ssdGB:0,vramGB:0,cores:0},
       findings:[{wish:'office',priority:'required',interpretation:'office',checks:{v0:{status:'met',evidence:'ok'}}}]};
   }});
 assert.equal(out.status,200);
 assert.ok(out.payload.build.wishesChecked);
 assert.deepEqual(out.payload.calculationIssue,{reason:'build_type_error',phase:'resource_review'});
 assert.ok(!JSON.stringify(out).includes('private'));
});
function reviewedProvider(f){
 let calls=0;
 return async()=>{
  if(++calls===1)return {action:'details',arguments:JSON.stringify({skus:f.parts.map(p=>p.skuOver)}),explanation:''};
  if(calls===2)return {action:'propose',arguments:JSON.stringify({parts:f.parts}),explanation:''};
  const ram=f.rows.find(r=>r.category==='Оперативная память').skuOver;
  return {action:'review',explanation:'untrusted explanation',arguments:JSON.stringify({parts:f.parts,
   review:{summary:'Выбор после сравнения объёма памяти.',comparisons:[{
    parts:f.parts.map(p=>({...p,quantity:p.skuOver===ram?2:p.quantity})),reason:'Дополнительный объём доступен, но для заявленных задач не обязателен.',
    evidence:[{selectedSku:ram,alternativeSku:ram,field:'quantity'}]}],limitations:['Сравнение ограничено изученными товарами.']}})};
 };
}
test('local CPU upgrade compares the selected quote and preserves the other parts',async()=>{
 const {calculateLocalBuildResponse}=require('../tools/preview-app.cjs');
 const f=fixture();
 const oldCpu=f.rows.find(row=>row.category==='Процессоры');
 const newCpu=structuredClone(oldCpu);
 newCpu.skuOver=newCpu.product.skuOver='101';
 newCpu.product.name=newCpu.component.officialModel='AMD Ryzen 5 7600X';
 newCpu.offer.price+=10000;
 const gpu=createBuildFixture().getBuildCandidates().find(row=>row.category==='Видеокарты');
 f.parts.push({skuOver:gpu.skuOver,quantity:1});
 f.rows.push(gpu,newCpu);
 const body={...f.body,purpose:'Для игр',buildEngine:'local',changeRequest:'процессор мощнее',
   replacementSourceParts:f.parts,replacementSourceBranch:'PAV',partPreferences:{gamingResolution:'1080p',skus:{}}};
 const result=await calculateLocalBuildResponse(body,f.data,undefined,1);
 assert.equal(result.status,200,JSON.stringify(result));
 assert.equal(result.payload.build.catalogFallback,true);
 assert.deepEqual(result.payload.build.parts.map(({skuOver,quantity})=>({skuOver,quantity})).sort((a,b)=>a.skuOver.localeCompare(b.skuOver)),
   f.parts.map(part=>part.skuOver===oldCpu.skuOver?{...part,skuOver:newCpu.skuOver}:part).sort((a,b)=>a.skuOver.localeCompare(b.skuOver)));
 const missing=await calculateLocalBuildResponse({...body,replacementSourceParts:undefined},f.data,undefined,1);
 assert.equal(missing.payload.error,'faster_cpu_baseline_unknown');
});

test('office no-AI quotes prefer a cheaper compatible case and can show another CPU',()=>{
 const {calculateBuildResponse}=require('../tools/preview-app.cjs');
 const f=fixture();
 const expensive=f.rows.find(row=>row.category==='Корпуса');
 const plain=structuredClone(expensive);
 plain.skuOver=plain.product.skuOver='102';
 plain.product.name='Plain compatible case';
 plain.offer.price=10000;
 plain.component.facts.caseSpecifications.value.preinstalledFans='rear';
 const alternateCpu=structuredClone(f.rows.find(row=>row.category==='Процессоры'));
 alternateCpu.skuOver=alternateCpu.product.skuOver='103';
 alternateCpu.product.name=alternateCpu.component.officialModel='AMD Ryzen 5 7600X';
 alternateCpu.offer.price+=5000;
 f.rows.push(plain,alternateCpu);
 const quote=calculateBuildResponse({...f.body,buildEngine:'local'},f.data);
 assert.equal(quote.status,200,JSON.stringify(quote.payload));
 assert.equal(quote.payload.build.parts.find(part=>part.category==='Корпуса').skuOver,'102');
 assert.ok(quote.payload.build.variants.some(variant=>variant.parts.some(part=>part.skuOver==='103')));
});

test('a first delivery estimate falls back to freshly verified catalog parts when AI review stalls',async()=>{
 const f=fixture();const phases=[];let refreshes=0,started=false;
 const result=await productionCalculate({...f.body,intercityDelivery:true,pickupBranch:'PAV'},
  {organizationId:1,hybrid:true,initialData:f.data,loadData:async()=>{refreshes++;return f.data;},
   intercityReviewBudgetMs:350,onProgress:event=>phases.push(event.phase),
   providerFactory:()=>async()=>{started=true;return new Promise(()=>{});}});
 assert.equal(started,true);
 assert.equal(result.status,200,JSON.stringify(result));
 assert.equal(result.payload.build.catalogFallback,true);
 assert.equal(result.payload.build.pickupBranch.code,'PAV');
 assert.ok(phases.includes('catalog_fallback'));
 assert.equal(refreshes,1);
});
for(const [purpose,tasks,budget] of [['Для офиса','Документы',500000],['Для игр','Игры Full HD',800000],['Для работы и творчества','Обработка фотографий',900000]])
test(`the same reviewed-decision contract applies to ${purpose}`,async()=>{
 const f=fixture();f.body={...f.body,purpose,tasks,budget};let audits=0;
 if(purpose!=='Для офиса'){
  const gpu=createBuildFixture().getBuildCandidates().find(r=>r.category==='Видеокарты');
  f.rows.push(gpu);f.parts.push({skuOver:gpu.skuOver,quantity:1});
 }
 const r=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,
  providerFactory:o=>o.decisionAuditMode?async input=>{
   audits++;const data=JSON.parse(input.input[0].content);assert.equal(data.request.purpose,purpose);
   assert.equal(data.selectedValidation.ok,true);return {accepted:true,findings:[]};
  }:reviewedProvider(f)});
 assert.equal(r.status,200,JSON.stringify(r));assert.equal(audits,1);
});
test('AI chooses exact inspected SKUs and fresh server data forms the public quote',async()=>{
 const f=fixture();let reads=0;
 const result=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>{reads++;return f.data;},
  providerFactory:o=>o.decisionAuditMode?async()=>({accepted:true,findings:[]}):reviewedProvider(f)});
 assert.equal(result.status,200,JSON.stringify(result));assert.equal(reads,2);
 assert.deepEqual(result.payload.build.parts.map(({skuOver,quantity})=>({skuOver,quantity})),f.parts);
 assert.equal(result.payload.build.total,240000);assert.equal(result.payload.build.buildEngine,'ai');
 assert.equal(result.payload.build.pickupOptions[0].code,'PAV');
 assert.equal(result.payload.build.pickupOptions[0].maxTransferBusinessDays,0);
 assert.equal(JSON.stringify(result).includes('untrusted explanation'),false);
});
test('original wishes reach selection and independent final review without leaking into the quote',async()=>{
 const f=fixture();
 const conversation=[{role:'user',text:'Хочу тихий ПК'}];
 let reviewed=false,seen=false;
 const select=reviewedProvider(f);
 const result=await calculateAiBuildResponse({...f.body,conversation},{organizationId:1,loadData:async()=>f.data,
  providerFactory:o=>o.decisionAuditMode?async()=>({accepted:true,findings:[]}):o.comparisonMode?async({input})=>{
   const ctx=JSON.parse(input[0].content);
   assert.deepEqual(ctx.conversation,conversation);
   assert.equal(ctx.options[0].total,240000);
   reviewed=true;
   return {choice:0,reason:'нет замеров',findings:[{wish:'Тишина',priority:'preferred',interpretation:'Низкий шум',
     checks:Object.fromEntries(ctx.options.map((_,i)=>['v'+i,{status:'unknown',evidence:'Нет замеров шума'}]))}]};
  }:async args=>{seen||=args.input.some(t=>t.content.includes('Хочу тихий ПК'));return select(args);}});
 assert.equal(result.status,200);
 assert.equal(seen,true);
 assert.equal(reviewed,true);
 assert.equal(result.payload.wishAudit.state,'reviewed');
 assert.equal(JSON.stringify(result.payload.build).includes('Хочу тихий ПК'),false);
});
test('open price with concurrent game capture compares measured graphics and audits both options',async()=>{
 const {data,body}=fixture();
 const rows=createBuildFixture().getBuildCandidates();
 const old=structuredClone(rows.find(r=>r.category==='Видеокарты'));
 old.skuOver=old.product.skuOver='99';
 old.component.facts.graphicsCardSpecifications.value.gpu=old.product.name='Radeon RX 580 2048SP';
 old.offer.price=60000;
 rows.push(old);
 data.getBuildCandidates=()=>rows;
 const tasks='Хочу играть и стримить игровой процесс на YouTube';
 const request={...body,tasks,purpose:'Для игр',budget:null,partPreferences:{skus:{},minimumCost:true,
   gamingResolution:'1080p'},queuePolicy:'ai_required',conversation:[{role:'user',text:tasks}]};
 let audits=0;
 const response=await productionCalculate(request,{organizationId:1,loadData:async()=>data,
   providerFactory:()=>async input=>{
    audits++;
    const {options}=JSON.parse(input.input[0].content);
    assert.equal(options.length,2);
    assert.ok(options.every(o=>o.graphicsEvidence.encoder.includes('NVENC')));
    return {choice:0,reason:'Проверено',findings:[{wish:tasks,priority:'required',interpretation:tasks,
      checks:Object.fromEntries(options.map((_,i)=>['v'+i,{status:'unknown',evidence:'Нет замера готовой системы'}]))}]};
   }});
 assert.equal(response.status,200,JSON.stringify(response.payload).slice(0,300));
 assert.equal(audits,1);
 const main=response.payload.build,alt=main.variants?.[0];
 assert.ok(main.parts.some(p=>p.name.includes('RTX 5060')));
 assert.ok(alt?.parts.some(p=>p.name.includes('RTX 5070')));
 for(const offer of [main,alt]){
   const memory=offer.parts.find(p=>p.category==='Оперативная память');
   const dimm=rows.find(r=>r.skuOver===memory.skuOver);
   assert.equal(dimm.component.facts.memorySpecifications.value.capacityGB*memory.quantity,32);
 }
 assert.ok(alt.total>main.total&&alt.total<=main.total*1.30);
});
test('195: simultaneous office tasks change the price search before audit, simple tasks stay cheap',async()=>{
 const f=fixture();
 const ram=f.rows.find(row=>row.category==='Оперативная память');
 ram.component.facts.memorySpecifications.value.capacityGB=8;
 ram.product.name='DDR5 8 GB DIMM';
 const tasks='Одновременно открыты две базы 1С, эксель, браузер с кучей вкладок, еще удаленно подключаюсь к рабочему столу.';
 const quote=async(text,advice)=>{
   let calls=0;
   const response=await productionCalculate({...f.body,tasks:text,queuePolicy:'ai_required',budget:null,
     partPreferences:{skus:{},minimumCost:true},conversation:[{role:'user',text}]},
    {organizationId:1,loadData:async()=>f.data,providerFactory:()=>async input=>{
     assert.ok(input.wishAudit);
     const upgrade=advice&&++calls===1;
     return {choice:0,reason:'Проверено',resourceUpgrade:upgrade?{memoryGB:32,ssdGB:0,vramGB:0,cores:0}:null,
       findings:[{wish:text,priority:'required',interpretation:text,
         checks:{v0:{status:upgrade?'partial':'met',verifiedConflict:false,evidence:upgrade?'Нужно больше ОЗУ':'Памяти хватает'}}}]};
    }});
   assert.equal(response.status,200,JSON.stringify(response.payload));
   return {qty:response.payload.build.parts.find(p=>p.skuOver===ram.skuOver).quantity,calls,notes:response.payload.build.preferenceNotes||[]};
 };
 assert.equal((await quote('Документы')).qty,1);
 assert.equal((await quote(tasks)).qty,2);
 assert.deepEqual(await quote(tasks,true),{qty:4,calls:2,notes:[]});
 ram.offer.quantity=2;
 const limited=await quote(tasks,true);
 assert.equal(limited.qty,2);
 assert.equal(limited.calls,1);
 assert.match(limited.notes.join(' '),/оперативная память.*32/);
});
for(const status of ['partial','unmet'])test('unverified multitasking speed leaves the checked quote visible: '+status,async()=>{
 const f=fixture();
 const text='Одновременно открыты две базы 1С, Excel, браузер с кучей вкладок, ещё удалённо подключаюсь к рабочему столу. Сейчас всё ужасно тормозит.';
 let checks=0;
 const response=await calculateAiBuildResponse({...f.body,tasks:text,conversation:[{role:'user',text}],
   ...(status==='partial'?{queuePolicy:'ai_required',partPreferences:{skus:{},minimumCost:true}}:{})},
  {organizationId:1,loadData:async()=>f.data,providerFactory:o=>o.decisionAuditMode?async()=>({accepted:true,findings:[]}):
   o.comparisonMode?async({input,instructions})=>{
    assert.match(instructions,/verifiedConflict/);
    checks++;
    return {choice:0,reason:'проверка',findings:[{wish:text,priority:'required',interpretation:'Многозадачность',
      checks:Object.fromEntries(JSON.parse(input[0].content).options.map((_,i)=>['v'+i,{status,verifiedConflict:false,evidence:'Скорость зависит от размера баз 1С.'}]))}]};
   }:reviewedProvider(f)});
 assert.equal(checks,1);
 assert.equal(response.status,200);
 assert.ok(response.payload.build.total>0);
 assert.match(response.payload.build.preferenceNotes.join(' '),/Скорость зависит от размера баз 1С/);
});
for(const recovered of [true,false])test('required miss triggers exactly one repair, recovered='+recovered,async()=>{
 const f=fixture();
 let checks=0;
 const response=await calculateAiBuildResponse({...f.body,conversation:[{role:'user',text:'Только тихий ПК'}]},
  {organizationId:1,loadData:async()=>f.data,providerFactory:o=>o.decisionAuditMode?async()=>({accepted:true,findings:[]}):
   o.comparisonMode?async({input})=>{
    const ctx=JSON.parse(input[0].content);
    checks++;
    if(checks===2)assert.equal(ctx.wishes[0].priority,'required');
    return {choice:0,reason:'проверка',findings:[{wish:'Тишина',priority:'required',interpretation:'Низкий шум',
      checks:Object.fromEntries(ctx.options.map((_,i)=>['v'+i,{status:checks===2&&recovered?'met':'unmet',evidence:'Факт'}]))}]};
   }:reviewedProvider(f)});
 assert.equal(checks,2);
 assert.equal(response.status,recovered?200:422);
 assert.equal(Boolean(response.payload.build),recovered);
 if(!recovered)assert.equal(response.payload.error,'requirements_unmet');
});
test('invalid confirmation profile is rejected before reading catalog or calling AI',async()=>{
 const f=fixture();
 const result=await calculateAiBuildResponse({...f.body,budget:-1,proposalParts:f.parts},{organizationId:1,
  loadData:()=>{throw Error('must not load');}});
 assert.equal(result.status,400);
});
test('a low gaming budget gets a validated local minimum instead of the individual price floor',async()=>{
 const {calculateLocalBuildResponse}=require('../tools/preview-app.cjs');
 const f=fixture();
 f.rows.push(createBuildFixture().getBuildCandidates().find(row=>row.category==='Видеокарты'));
 const body={...f.body,purpose:'Для игр',budget:110000,partPreferences:{gamingResolution:'1080p',skus:{}}};
 const expected={status:422,payload:{error:'budget_too_low',
  priceFloor:f.rows.reduce((sum,row)=>sum+row.offer.price,0),budgetLimit:115500}};
 const smallSsd=structuredClone(f.rows.find(row=>row.category==='Твердотельные диски (SSD)'));
 smallSsd.skuOver=smallSsd.product.skuOver='998';
 smallSsd.offer.price=5000;
 smallSsd.component.facts.solidStateDriveSpecifications.value.capacityGB=120;
 f.rows.push(smallSsd);
 const local=await calculateLocalBuildResponse({...body,buildEngine:'local'},f.data,undefined,1);
 assert.equal(local.status,200,JSON.stringify(local.payload));
 assert.ok(local.payload.build.minimumEstimate&&local.payload.build.overBudget);
 assert.equal(local.payload.build.budgetDeficit,local.payload.build.total-body.budget);
 assert.equal(local.payload.build.total,expected.payload.priceFloor);
 assert.ok(local.payload.build.parts.every(p=>p.skuOver!==smallSsd.skuOver));
 const direct=await productionCalculate({...body,tasks:'CS2'},{organizationId:1,initialData:f.data,hybrid:true,
  providerFactory:()=>{throw Error('no need to call AI for a plain budget shortfall');}});
 assert.equal(direct.status,200,JSON.stringify(direct.payload));
 assert.equal(direct.payload.build.total,local.payload.build.total);
 assert.equal(direct.payload.build.budgetDeficit,local.payload.build.budgetDeficit);
 assert.deepEqual(await calculateLocalBuildResponse({...body,buildEngine:'local',tasks:'CS2 от 144 FPS'},f.data,undefined,1),expected);
 assert.deepEqual(await productionCalculate(body,{organizationId:1,hybrid:true,initialData:f.data,
  providerFactory:()=>{throw Error('budget must be checked before AI selection');}}),expected);
});

test('provider HTTP 422 produces a terminal calculation error',async()=>{
 const f=fixture();
 const result=await productionCalculate(f.body,{organizationId:1,loadData:async()=>f.data,
  onCheckpoint:()=>{},providerFactory:()=>async()=>{throw Error('ai_http_422');}});
 assert.deepEqual(result,{status:503,payload:{error:'ai_review_request_failed'}});
});

test('a stalled office review completes with a checked minimum and records the recovery',async()=>{
 const f=fixture();
 const ssd=f.rows.find(row=>row.category==='Твердотельные диски (SSD)');
 ssd.component.facts.solidStateDriveSpecifications.value.capacityGB=128;
 const body={...f.body,budget:130000,queuePolicy:'ai_required',sessionId:'office',requestId:'e'.repeat(48)};
 const {createBuildRequestReceipts}=require('../tools/build-request-receipts.cjs');
 const run=createBuildRequestReceipts({sessions:new Map([['office',{}]])});
 const output=await run(body,request=>productionCalculate(request,{
   organizationId:1,hybrid:true,loadData:async()=>f.data,
   providerFactory:()=>async()=>({action:'details',arguments:JSON.stringify({skus:[ssd.skuOver]}),explanation:''})
 }));
 assert.equal(output.status,200,JSON.stringify(output.payload));
 assert.equal(output.payload.build.total,240000);
 assert.equal(output.payload.build.budgetDeficit,110000);
 assert.equal(output.payload.build.minimumEstimate,true);
 assert.equal(output.payload.build.catalogFallback,true);
 assert.deepEqual(output.payload.calculationIssue,{reason:'office_budget_example',phase:'selection'});
 const replay=await run(body,(request,context)=>productionCalculate(request,{
  ...context,organizationId:1,loadData:async()=>f.data,
  providerFactory:()=>assert.fail('Reconnection cannot spend more AI calls')
 }));
 assert.equal(replay.status,200,JSON.stringify(replay.payload));
 assert.equal(replay.payload.build.minimumEstimate,true);
 assert.equal(replay.payload.build.budgetDeficit,110000);
 assert.deepEqual(replay.payload.build.preferenceNotes,output.payload.build.preferenceNotes);
 assert.deepEqual(replay.payload.calculationIssue,output.payload.calculationIssue);
});

test('mixed workload uses verified catalogue parts after provider failure and keeps the exact GPU',async()=>{
 const f=fixture();
 f.rows.push(...createBuildFixture().getBuildCandidates().filter(row=>row.category==='Видеокарты'));
 f.data.getPaymentPricing=()=> 'p1';
 const body={...f.body,budget:800000,budgetPayment:'installment',purpose:'Для игр',queuePolicy:'ai_required',
  tasks:'CS2 и 3ds Max с GPU-рендерингом, GeForce RTX 5070',
  conversation:[{role:'user',text:'CS2 и 3ds Max, RTX 5070'}],constraints:[{part:'gpu',model:'RTX 5070',minimum:0}]};
 const run=b=>productionCalculate(b,{organizationId:1,loadData:async()=>f.data,
  providerFactory:()=>async()=>{throw Error('ai_http_402');}});
 const result=await run(body);
 assert.equal(result.status,200,JSON.stringify(result.payload));
 assert.equal(result.payload.build.parts.find(part=>part.category==='Видеокарты').name,'GeForce RTX 5070');
 assert.ok(result.payload.build.total<=body.budget);
 assert.match(result.payload.build.preferenceNotes[0],/не подтверждены/);
 assert.equal(result.payload.build.catalogFallback,true);
 assert.deepEqual(result.payload.calculationIssue,{reason:'ai_funds_exhausted',phase:'selection'});
 const absent=await run({...body,constraints:[{part:'gpu',model:'RTX 5090',minimum:0}]});
 assert.equal(absent.status,422);
 assert.equal(absent.payload.error,'requirements_unmet');
 assert.equal(absent.payload.build,undefined);
});

test('a budget-only audit rejection still delivers the catalogue minimum, with the audit phase saved',async()=>{
 const f=fixture();
 f.data.getPaymentPricing=()=> 'p1';
 const body={...f.body,budget:130000,budgetPayment:'installment',queuePolicy:'ai_required',partPreferences:{skus:{},minimumCost:true},
  conversation:[{role:'user',text:'Самый доступный офисный ПК. Бюджет 130 000 тенге.'}]};
 for(const wish of ['Бюджет 130 000 тенге.','Бюджет 130 000 тенге в рассрочку.',
  'Бюджет 130 000 тенге и бесшумное охлаждение','Бюджет 130 000 тенге при полной оплате']){
  let calls=0;
  const result=await productionCalculate(body,{organizationId:1,loadData:async()=>f.data,
   providerFactory:()=>async()=>{
    calls++;
    return {choice:0,reason:'Бюджет превышен',findings:[{wish,priority:'required',interpretation:wish,
      checks:{v0:{status:'unmet',evidence:'Минимальная цена выше лимита'}}}]};
   }});
  if(wish.endsWith('.')){
   assert.equal(calls,1);
   assert.equal(result.status,200,JSON.stringify(result.payload));
   assert.equal(result.payload.build.minimumEstimate,true);
   assert.equal(result.payload.build.budgetDeficit,110000);
   assert.equal(result.payload.build.catalogFallback,true);
   assert.deepEqual(result.payload.calculationIssue,{reason:'budget_too_low',phase:'wish_audit'});
  }else{
   assert.equal(result.status,422);
   assert.equal(result.payload.build,undefined);
  }
 }
});

test('two empty office pools switch to full catalog research without another nomination',async()=>{
 const f=fixture();
 const {createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
 const {createAiBuildPlanner}=require('../tools/ai-build-planner.cjs');
 const request={...f.body,budget:130000};
 const catalog=createAiCatalogSession({organizationId:1,city:request.city,pickupBranch:'PAV',request,localData:f.data});
 let calls=0;
 const result=await createAiBuildPlanner({catalog,serverFacts:true,hybridStart:{options:[],fallback:'minimum_unproven'},
   provider:async({input})=>{
     calls++;
     if(calls<=2)return {action:'shortlist',arguments:JSON.stringify({skus:[f.parts[calls-1].skuOver]}),explanation:''};
     const initial=JSON.parse(input[0].content);
     assert.equal(initial.request.budgetPolicy,'minimum_required');
     assert.ok(initial.selectionOptions.options.some(option=>option.total===240000));
     return {action:'stop',arguments:'{}',explanation:''};
   }}).run({requestId:'office-empty-pools'});
 assert.equal(calls,3);
 assert.equal(result.code,'no_proposal');
 assert.ok(result.trace.some(entry=>entry.action==='office_catalog_minimum'&&entry.optionCount>0));
 assert.equal(result.minimumCandidates[0].total,240000);
});

test('provider failure never falls back to legacy SKU selection',async()=>{
 const f=fixture();const r=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,
  providerFactory:()=>async()=>{throw Error('ai_http_429');}});
 assert.equal(r.status,422);assert.equal(r.payload.error,'ai_build_unavailable');assert.equal(r.payload.build,undefined);
});
test('interrupted quality review cannot publish an unjustified baseline',async()=>{
 const f=fixture();let calls=0,diagnostic;
 const r=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,
  onDiagnostic:d=>{diagnostic=d;},providerFactory:()=>async()=>{
   if(++calls===1)return {action:'details',arguments:JSON.stringify({skus:f.parts.map(p=>p.skuOver)}),explanation:''};
   if(calls===2)return {action:'propose',arguments:JSON.stringify({parts:f.parts}),explanation:''};
   throw Error('ai_http_429');
  }});
 assert.equal(r.status,422);assert.equal(diagnostic.qualityReviewComplete,false);
 assert.equal(diagnostic.code,'provider_failed');
 assert.equal(r.payload.build,undefined);
});
test('confirmation revalidates exact quantities without another paid planning call',async()=>{
 const f=fixture();const run=parts=>calculateAiBuildResponse({...f.body,proposalParts:parts},{organizationId:1,
  loadData:async()=>f.data,providerFactory:()=>{throw Error('must not call AI');}});
 assert.equal((await run(f.parts)).status,200);
 assert.equal((await run([...f.parts.slice(1),{skuOver:'foreign',quantity:1}])).status,422);
 f.rows[0].offer.price=700000;
 assert.equal((await run(f.parts)).status,422);
});

test('exact AI checkout preserves full payment when one city installment price is missing',async()=>{
 const f=fixture();
 const unavailable=f.rows[0];
 const data={...f.data,getPaymentPricing:()=> 'p1',
   getBuildCandidates:(_city,_branch,{budgetPayment}={})=>f.rows.flatMap(row=>{
     if(row===unavailable&&budgetPayment!=='full')return [];
     const bonusPrice=row.offer.price-500;
     return [{...row,offer:{...row.offer,bonusPrice,
       price:budgetPayment==='full'?bonusPrice:row.offer.price,
       ...(row!==unavailable?{loanPrice:row.offer.price}:{})}}];
   })};
 const verify=budgetPayment=>calculateAiBuildResponse({...f.body,proposalParts:f.parts,budgetPayment},
   {organizationId:1,initialData:data,confirmedOnly:true,providerFactory:()=>{throw Error('must not call AI');}});
 const full=await verify('full');
 assert.equal(full.status,200,JSON.stringify(full.payload));
 const {build}=full.payload;
 assert.equal(build.budgetPayment,'full');
 assert.equal(build.parts.find(part=>part.skuOver===unavailable.skuOver).loanPrice,undefined);
 const {paymentPricedBuild}=require('../app/quote-part-order.js');
 assert.equal(paymentPricedBuild(build,'Полная оплата').total,build.total);
 assert.equal(paymentPricedBuild(build,'В рассрочку'),null);
 assert.equal((await verify('installment')).status,422);
});

test('P1 installment selection reloads the catalogue before publishing',async()=>{
 const f=fixture();
 const paymentModes=[];
 const data={...f.data,getPaymentPricing:()=> 'p1',getBuildCandidates(city,branch,options){
   paymentModes.push(options?.budgetPayment);
   return f.data.getBuildCandidates(city,branch,options);
 }};
 let refreshes=0;
 const quote=await calculateAiBuildResponse({...f.body,budgetPayment:'installment'},{
   organizationId:1,initialData:data,loadData:async()=>{refreshes++;return data;},
   providerFactory:options=>options.decisionAuditMode
     ?async()=>({accepted:true,findings:[]})
     :reviewedProvider(f)
 });
 assert.equal(quote.status,200,JSON.stringify(quote.payload));
 assert.ok(refreshes>0);
 assert.ok(paymentModes.length>0&&paymentModes.every(mode=>mode==='installment'));
});

test('prices changing during planning cannot produce an outdated quote',async()=>{
 const f=fixture();let reads=0;
 const r=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>{
  if(++reads===2)f.rows[0].offer.price=700000;return f.data;},providerFactory:o=>o.decisionAuditMode?async()=>({accepted:true,findings:[]}):reviewedProvider(f)});
 assert.equal(r.status,422);assert.equal(r.payload.error,'needs_review');
});
for(const change of ['price','specification'])test(`review is invalidated by a changed ${change} even while still compatible and within budget`,async()=>{
 const f=fixture();let reads=0;
 const r=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>{
  if(++reads===2){
   if(change==='price')f.rows[0].offer.price+=1000;
   else f.rows.find(r=>r.category==='Оперативная память').component.facts.memorySpecifications.value.capacityGB=32;
  }return f.data;
 },providerFactory:o=>o.decisionAuditMode?async()=>({accepted:true,findings:[]}):reviewedProvider(f)});
 assert.equal(r.status,422);assert.equal(r.payload.error,'needs_review');
});
test('cold direct selection completes with one AI choice and one independent audit',async()=>{
 const f=fixture();let plans=0,audits=0;
 const ram=f.rows.find(r=>r.category==='Оперативная память').skuOver;
 const result=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,
  providerFactory:o=>o.decisionAuditMode?async()=>{audits++;return {findings:[]};}:async({input})=>{
   plans++;const initial=JSON.parse(input[0].content);assert.ok(initial.directCatalog.total>=f.parts.length);
   return {action:'review',explanation:'',arguments:JSON.stringify({parts:f.parts,review:{summary:'Выбор по каталогу.',
    comparisons:[{changes:[{skuOver:ram,quantity:2}],reason:'Альтернатива с дополнительной памятью.'}],limitations:[]}})};
  }});
 assert.equal(result.status,200,JSON.stringify(result));assert.equal(plans,1);assert.equal(audits,1);
});
for(const auditAccepted of [true,false])test(`minimum estimate keeps original budget, cannot skip independent audit (${auditAccepted})`,async()=>{
 const f=fixture();f.body.budget=100000;let plans=0,audits=0;
 const ram=f.rows.find(r=>r.category==='Оперативная память').skuOver;
 const result=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,
  providerFactory:o=>o.decisionAuditMode?async({input})=>{
   audits++;assert.equal(JSON.parse(input[0].content).request.budgetPolicy,'minimum_required');
   if(!auditAccepted)throw Error('ai_http_429');return {findings:[]};
  }:async()=>{
   if(++plans===1)return {action:'minimum',arguments:'{}',explanation:''};
   return {action:'review',explanation:'',arguments:JSON.stringify({parts:f.parts,review:{summary:'Минимальный вариант по рассмотренным условиям.',
    comparisons:[{changes:[{skuOver:ram,quantity:2}],reason:'Более дорогая память не обязательна.'}],limitations:[]}})};
  }});
 assert.equal(audits,1);
 if(auditAccepted){assert.equal(result.status,200,JSON.stringify(result));const b=result.payload.build;
  assert.equal(b.budget,100000);assert.equal(b.total,240000);assert.equal(b.overBudget,true);assert.equal(b.minimumEstimate,true);assert.equal(b.budgetDeficit,140000);
  assert.ok(b.warnings.some(w=>w.includes('140000')));
 }else{assert.equal(result.status,422);assert.equal(result.payload.build,undefined);}
});
test('public confirmation cannot request a budget waiver',async()=>{
 const f=fixture();const result=await calculateAiBuildResponse({...f.body,budget:100000,proposalParts:f.parts,minimumEstimate:true},
 {organizationId:1,loadData:async()=>f.data,providerFactory:()=>{throw Error('must not call');}});
 assert.equal(result.status,422);
});
test('AI nominates candidates and chooses its own option before independent audit, without a past assembly',async()=>{
 const f=fixture();let plans=0,audits=0,chosenParts;
 const result=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,
  providerFactory:o=>o.decisionAuditMode?async()=>{audits++;return {findings:[]};}:async({input})=>{
   plans++;const first=JSON.parse(input[0].content);
   if(plans===1){assert.equal(first.selectionOptions,undefined);return {action:'shortlist',arguments:JSON.stringify({skus:f.parts.map(p=>p.skuOver)}),explanation:''};}
   const options=first.selectionOptions.options;assert.ok(options.length>=2);
   const chosen=options.at(-1),other=options[0];chosenParts=chosen.parts;
   return {action:'review',arguments:JSON.stringify({parts:chosen.parts,review:{summary:'Самостоятельный выбор.',comparisons:[{parts:other.parts,reason:'Рассмотрен другой объём памяти.'}],limitations:[]}}),explanation:''};
  }});
 assert.equal(result.status,200,JSON.stringify(result));assert.equal(plans,2);assert.equal(audits,1);
 assert.deepEqual(result.payload.build.parts.map(({skuOver,quantity})=>({skuOver,quantity})),chosenParts);
});
test('a minimum estimate fitting the original budget returns to normal target selection',async()=>{
 const f=fixture();let plans=0,audits=0,diagnostic;const ram=f.rows.find(r=>r.category==='Оперативная память').skuOver;
 const result=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,onDiagnostic:d=>diagnostic=d,
  providerFactory:o=>o.decisionAuditMode?async({input})=>{audits++;assert.notEqual(JSON.parse(input[0].content).request.budgetPolicy,'minimum_required');return {findings:[]};}:async()=>{
   plans++;if(plans===1)return {action:'minimum',arguments:'{}',explanation:''};
   return {action:'review',arguments:JSON.stringify({parts:f.parts,review:{summary:'Нормальная сборка.',comparisons:[{changes:[{skuOver:ram,quantity:2}],reason:'Дополнительный объём памяти.'}],limitations:[]}}),explanation:''};
  }});
 assert.equal(result.status,200,JSON.stringify(result));assert.equal(result.payload.build.minimumEstimate,undefined);
 assert.equal(result.payload.build.overBudget,false);assert.equal(audits,1);
 assert.ok(diagnostic.trace.some(t=>t.error==='budget_is_sufficient'));
});
for(const chooseResearch of [true,false])test(`catalogue research never substitutes parts without the AI final choice (${chooseResearch})`,async()=>{
 const f=fixture(),ram=f.rows.find(r=>r.category==='Оперативная память');
 ram.component.facts.memorySpecifications.value.speedMTs=4800;
 const alternative=structuredClone(ram);
 alternative.skuOver='catalogue-research-memory';alternative.offer.price+=1000;
 alternative.component.facts.memorySpecifications.value.speedMTs+=800;
 f.rows.push(alternative);let plans=0,audits=0,discovered=false,feedback;
 const key=parts=>JSON.stringify(parts.map(p=>[p.skuOver,p.quantity]).sort());
 const r=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,providerFactory:o=>o.decisionAuditMode?async()=>{audits++;return {findings:[]};}:async({input})=>{
  plans++;const first=JSON.parse(input[0].content);feedback=input.map(t=>{try{return JSON.parse(t.content)}catch{return null}}).filter(t=>t?.tool==='review').at(-1);
  if(plans===1)return {action:'shortlist',arguments:JSON.stringify({skus:f.parts.map(p=>p.skuOver)}),explanation:''};
  if(plans===2)return {action:'review',arguments:JSON.stringify({parts:f.parts,review:{summary:'Начальный выбор ИИ.',comparisons:[{parts:f.parts.map(p=>({...p,quantity:p.skuOver===ram.skuOver?2:p.quantity})),reason:'Другой объём памяти.'}],limitations:[]}}),explanation:''};
  const options=first.selectionOptions.options,found=options.find(o=>o.source==='catalogue_joint_research'&&o.parts.some(p=>p.skuOver===alternative.skuOver));
  assert.ok(found);assert.ok(!first.nominatedSkus.includes(alternative.skuOver));discovered=true;
  const chosen=chooseResearch?found.parts:f.parts;
  const comparisons=[...new Map(first.comparisonRequirements.flatMap(req=>{const opt=options.find(o=>o.id===req.optionIds[0]);return key(opt.parts)===key(chosen)?[]:[[key(opt.parts),{parts:opt.parts,reason:'Реальное изменение ресурсов; производительность не обещаем.'}]];})).values()];
  return {action:'review',arguments:JSON.stringify({parts:chosen,review:{summary:'Окончательное явное решение ИИ.',comparisons,limitations:[]}}),explanation:''};
 }});
 assert.equal(r.status,200,JSON.stringify({r,feedback}));assert.equal(discovered,true);assert.equal(audits,1);
 assert.equal(r.payload.build.parts.some(p=>p.skuOver===alternative.skuOver),chooseResearch);
});
test('a failed replacement pool retains earlier AI choices and restores the catalogue for repair',async()=>{
 const f=fixture();let plans=0,audits=0,previous;
 const r=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,providerFactory:o=>o.decisionAuditMode?async()=>{audits++;return {findings:[]};}:async({input})=>{
  const first=JSON.parse(input[0].content);plans++;
  if(plans===1)return {action:'shortlist',arguments:JSON.stringify({skus:f.parts.map(p=>p.skuOver)}),explanation:''};
  if(plans===2){previous=first.selectionOptions.options;return {action:'shortlist',arguments:JSON.stringify({replacePool:true,skus:[f.parts[0].skuOver]}),explanation:''};}
  assert.deepEqual(first.selectionOptions.options,previous);
  assert.equal(first.nominatedSkus.length,f.parts.length);
  assert.ok(first.directCatalog.groups.length);
  const ram=f.rows.find(r=>r.category==='Оперативная память').skuOver;
  return {action:'review',arguments:JSON.stringify({parts:f.parts,review:{summary:'Явный выбор ИИ после исправления пула.',comparisons:[{changes:[{skuOver:ram,quantity:2}],reason:'Рассмотрен другой объём памяти.'}],limitations:[]}}),explanation:''};
 }});
 assert.equal(r.status,200,JSON.stringify(r));assert.equal(plans,3);assert.equal(audits,1);
});
test('opening a minimum estimate immediately reuses AI nominations and exposes the budget-only failure',async()=>{
 const f=fixture();f.body.budget=100000;let plans=0,audits=0;
 const r=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,providerFactory:o=>o.decisionAuditMode?async()=>{audits++;return {findings:[]};}:async({input})=>{
  plans++;const first=JSON.parse(input[0].content);
  if(plans===1)return {action:'shortlist',arguments:JSON.stringify({skus:f.parts.map(p=>p.skuOver)}),explanation:''};
  if(plans===2){assert.ok(first.selectionOptions.minimumEstimatePreview.optionCount>0);assert.equal(first.selectionOptions.minimumEstimatePreview.cheapestTotal,240000);return {action:'minimum',arguments:'{}',explanation:''};}
  assert.ok(first.selectionOptions.options.length>0);
  const ram=f.rows.find(r=>r.category==='Оперативная память').skuOver;
  return {action:'review',arguments:JSON.stringify({parts:f.parts,review:{summary:'Оценка сверх бюджета.',comparisons:[{changes:[{skuOver:ram,quantity:2}],reason:'Дополнительный объём стоит дороже.'}],limitations:[]}}),explanation:''};
 }});
 assert.equal(r.status,200,JSON.stringify(r));assert.equal(plans,3);assert.equal(audits,1);assert.equal(r.payload.build.minimumEstimate,true);
});
for(const code of ['insufficient_comparison','unresolved_warning','unjustified_tradeoff'])test(`an unchanged rejected submission (${code}) never triggers another paid audit`,async()=>{
 const f=fixture();let audits=0,diagnostic;
 const ram=f.rows.find(r=>r.category==='Оперативная память').skuOver;
 const r=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,onDiagnostic:d=>diagnostic=d,
 providerFactory:o=>o.decisionAuditMode?async()=>{audits++;return {findings:[{severity:'blocking',code,detail:'Для устранения замечания требуется новое фактическое сравнение или состав.',evidence:[{scope:'decision',skuOver:null,field:'summary'}]}]};}:async()=>({action:'review',arguments:JSON.stringify({parts:f.parts,review:{summary:'Повторное обоснование не исправляет состав.',comparisons:[{changes:[{skuOver:ram,quantity:2}],reason:'Другой объём памяти.'}],limitations:[]}}),explanation:''})});
 assert.equal(r.status,422);assert.equal(audits,1);assert.ok(diagnostic.trace.some(t=>t.action==='duplicate_audit_prevented'));
});

test('internal audited comparison prose stays private when its alternatives were not published',async()=>{
 const f=fixture();let auditedSummary;
 const r=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,
  providerFactory:o=>o.decisionAuditMode?async input=>{
   auditedSummary=JSON.parse(input.input[0].content).decision.summary;
   return {accepted:true,findings:[]};
  }:reviewedProvider(f)});
 assert.equal(r.status,200);
 assert.equal(r.payload.build.choiceExplanation,undefined);
 assert.equal(auditedSummary,'Выбор после сравнения объёма памяти.');
 assert.ok(Array.isArray(r.payload.build.advantages));
 assert.equal(JSON.stringify(r.payload.build).includes('untrusted explanation'),false);
});

test('confirmation preserves explanation only for the identical freshly verified quote',async()=>{
 const f=fixture();
 const original=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,
  providerFactory:o=>o.decisionAuditMode?async()=>({accepted:true,findings:[]}):reviewedProvider(f)});
 const referenceBuild=original.payload.build;
 const confirm=()=>calculateAiBuildResponse({...f.body,proposalParts:f.parts},{organizationId:1,referenceBuild,
  loadData:async()=>f.data,providerFactory:()=>{throw Error('no extra paid explanation call');}});
 const same=await confirm();
 assert.equal(same.payload.build.choiceExplanation,referenceBuild.choiceExplanation);
 f.rows[0].offer.price+=1000;
 const changed=await confirm();
 assert.equal(changed.status,200);
 assert.equal(changed.payload.build.choiceExplanation,undefined);
});

test('production selection uses fast effort while independent auditing keeps its full separate mode',async()=>{
 const f=fixture(),factories=[];
 const result=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,
  providerFactory:options=>{factories.push(options);return options.decisionAuditMode?async()=>({accepted:true,findings:[]}):reviewedProvider(f);}});
 assert.equal(result.status,200);
 assert.equal(factories[0].openaiEffort,'low');
 assert.equal(factories[0].structuredCommands,true);
 assert.equal(factories[1].decisionAuditMode,true);
 assert.equal(factories[1].openaiEffort,undefined);
});

test('daily application quota returns a verified catalogue quote with explicit status',async()=>{
 const f=fixture();const r=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,
  providerFactory:()=>async()=>{throw Error('ai_daily_limit');}});
 assert.equal(r.status,200);
 assert.equal(r.payload.build.catalogFallback,true);
 assert.ok(r.payload.build.parts.length>0);
});

test('catalogue transport overflow is a technical failure and never asks the customer to change requirements',async()=>{
 const f=fixture();const result=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,
  providerFactory:()=>async()=>{throw Error('ai_context_limit');}});
 assert.equal(result.status,503);assert.equal(result.payload.error,'ai_catalog_context_unavailable');
 assert.match(result.payload.reasons[0],/менять бюджет или задачи не требуется/);
});

test('independent auditor can approve corrected prose in one audit while parts, prices and comparisons stay fixed',async()=>{
 const f=fixture();let audits=0,planning=0;
 const planned=reviewedProvider(f);
 const r=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,
  providerFactory:o=>o.decisionAuditMode?async()=>{audits++;return {findings:[],approvedNarrative:{summary:'Объём памяти выбран по задачам после сравнения.',comparisonReasons:{c0:'Альтернатива увеличивает объём памяти при тех же остальных деталях.'},limitations:null}};}:
   async input=>{planning++;return planned(input);}});
 assert.equal(r.status,200,JSON.stringify(r));assert.equal(audits,1);assert.equal(planning,3);
 assert.equal(r.payload.build.choiceExplanation,undefined);
 assert.equal(r.payload.build.choiceSummary,'Объём памяти выбран по задачам после сравнения.');
 assert.equal(r.payload.build.total,240000);
 assert.deepEqual(r.payload.build.parts.map(({skuOver,quantity})=>({skuOver,quantity})),f.parts);
});

test('useful alternatives are ready before the first AI choice, but precomputation cannot publish a quote',async()=>{
 const f=fixture(),ram=f.rows.find(r=>r.category==='Оперативная память');
 ram.component.facts.memorySpecifications.value.speedMTs=4800;
 const faster=structuredClone(ram);faster.skuOver='precomputed-faster-ram';faster.offer.price+=1000;
 faster.component.facts.memorySpecifications.value.speedMTs=5600;f.rows.push(faster);
 let calls=0,audits=0,diagnostic;
 const r=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,onDiagnostic:d=>{diagnostic=d;},
  providerFactory:o=>o.decisionAuditMode?async()=>{audits++;return {findings:[]};}:async({input})=>{
   if(++calls===1)return {action:'shortlist',arguments:JSON.stringify({skus:f.parts.map(p=>p.skuOver)}),explanation:''};
   const first=JSON.parse(input[0].content);
   assert.ok(first.selectionOptions.options.some(o=>o.source==='catalogue_joint_research'&&o.parts.some(p=>p.skuOver===faster.skuOver)));
   assert.ok(first.comparisonRequirements.some(c=>c.resource==='speedMTs'));
   const progress=input.map(t=>JSON.parse(t.content)).find(t=>t.reviewProgress)?.reviewProgress;
   assert.equal(progress?.readyForReview,true);
   throw Error('ai_http_503');
  }});
 assert.equal(r.status,422);assert.equal(r.payload.build,undefined);assert.equal(audits,0);
 assert.ok(diagnostic.trace.some(t=>t.action==='provisional_budget_research'&&t.selected===false));
 assert.equal(diagnostic.qualityReviewComplete,undefined);
});

test('changing the AI final choice does not move the mandatory investigation baseline',async()=>{
 const f=fixture(),planned=reviewedProvider(f);let audits=0;
 const r=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,
  providerFactory:o=>o.decisionAuditMode?async({input})=>{
   audits++;const d=JSON.parse(input[0].content);
   assert.equal(d.decision.investigation.baselineTotal,240000);
   assert.ok(d.selectedValidation.total>240000);
   return {findings:[]};
  }:async input=>{
   const action=await planned(input);
   if(action.action==='review'){
    const a=JSON.parse(action.arguments),alternative=a.review.comparisons[0].parts;
    a.review.comparisons[0].parts=a.parts;a.parts=alternative;
    a.review.comparisons[0].reason='Выбран больший объём памяти; исходный вариант дешевле.';
    action.arguments=JSON.stringify(a);
   }
   return action;
  }});
 assert.equal(r.status,200,JSON.stringify(r));assert.equal(audits,1);
});

test('publication uses all independently rebased comparison reasons and keeps AI-selected parts immutable',async()=>{
 const f=fixture(),planned=reviewedProvider(f);let diagnostic;
 const selected=f.parts.map(p=>({...p,quantity:f.rows.find(r=>r.skuOver===p.skuOver).category==='Оперативная память'?2:1}));
 const corrected='В альтернативе вдвое меньше памяти; CPU и БП совпадают с итоговой сборкой.';
 const r=await rawCalculate({...f.body,budget:280000},{organizationId:1,loadData:async()=>f.data,onDiagnostic:d=>{diagnostic=d;},
  providerFactory:o=>o.decisionAuditMode?async({input})=>{
   const d=JSON.parse(input[0].content);assert.deepEqual(d.decision.comparisonBasis.parts,selected);
   assert.equal(d.decision.comparisons[0].componentPairs.find(p=>p.category==='Блоки питания').changed,false);
   const budget=d.decision.budgetReview;
   const evidence=Object.keys(d.evidenceIndex).find(k=>d.evidenceIndex[k][2]==='budgetReview');
   return {findings:[],...(budget?{budgetAssessment:{basisId:budget.basisId,remainingBudget:budget.remainingBudget,verdict:'justified',reason:'Итоговый объём памяти увеличен после сравнения.',evidence:[evidence],alternatives:{}}}:{}),comparisonReview:{basisId:d.decision.comparisonBasis.id,checks:{c0:{verdict:'corrected',reason:corrected}}}};
  }:async input=>{
   const action=await planned(input);if(action.action==='review'){
    const a=JSON.parse(action.arguments);a.review.comparisons[0].parts=a.parts;a.parts=selected;
    a.review.comparisons[0].reason='Вариант меняет блок питания относительно прежней сборки.';
    action.arguments=JSON.stringify(a);
   }return action;
  }});
 assert.equal(r.status,200,JSON.stringify({r,diagnostic}));
 assert.deepEqual(r.payload.build.parts.map(({skuOver,quantity})=>({skuOver,quantity})),selected);
 assert.equal(diagnostic.decisionReport.comparisons[0].reason,corrected);
 assert.equal(diagnostic.decisionReport.audit.allComparisonsRebased,true);
 assert.ok(diagnostic.trace.some(t=>t.action==='auditor_narrative_correction'&&t.compositionUnchanged));
});

test('a warning-removing complete option is available to AI even when its cooler was not nominated',async()=>{
 const f=fixture(),cooler=f.rows.find(r=>r.category==='Кулеры для процессоров');
 const plain=structuredClone(cooler);plain.skuOver='warning-free-cooler';plain.offer.price-=1000;f.rows.push(plain);
 cooler.component.facts.cpuCoolerSpecifications.value.lightingConnectors=[{kind:'argb_3pin_5v',count:1}];
 let decisions=0,sawWarningRequirement=false;
 const r=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,
  providerFactory:o=>o.decisionAuditMode?async()=>({findings:[]}):async({input})=>{
   if(++decisions===1)return {action:'shortlist',arguments:JSON.stringify({skus:f.parts.map(p=>p.skuOver)}),explanation:''};
   const first=JSON.parse(input[0].content),options=first.selectionOptions.options;
   const chosen=options.find(o=>o.source==='catalogue_warning_research'&&o.parts.some(p=>p.skuOver===plain.skuOver));
   assert.ok(chosen,'AI must be able to choose the actual warning-free complete composition');
   sawWarningRequirement ||=first.comparisonRequirements.some(r=>r.kind==='warnings');
   assert.ok(first.comparisonRequirements.length<=8);
   const alternatives=[...new Set(first.comparisonRequirements.flatMap(r=>r.optionIds))].map(id=>options.find(o=>o.id===id)).filter(o=>o.id!==chosen.id);
   if(!alternatives.length)alternatives.push(options.find(o=>o.parts.some(p=>p.skuOver===cooler.skuOver)));
   return {action:'review',explanation:'',arguments:JSON.stringify({parts:chosen.parts,review:{summary:'Выбран вариант без предупреждения подключения.',limitations:[],
    comparisons:alternatives.map(o=>({parts:o.parts,reason:'Сравнены полные ресурсы и предупреждения подключения.'}))}})};
  }});
 assert.equal(r.status,200,JSON.stringify(r));assert.equal(sawWarningRequirement,true);
 assert.ok(r.payload.build.parts.some(p=>p.skuOver===plain.skuOver));assert.deepEqual(r.payload.build.warnings,[]);
 assert.ok(decisions<=3);
});

test('explicit AI revisions refresh useful upgrades of the actual final RAM and SSD without moving the review target implicitly',async()=>{
 const f=fixture(),{selectionWire}=require('../tools/ai-selection-wire.cjs');
 const ram=f.rows.find(r=>r.category==='Оперативная память'),ssd=f.rows.find(r=>r.category==='Твердотельные диски (SSD)');
 ram.component.facts.memorySpecifications.value.capacityGB=32;ram.offer.price=100000;
 const cheaper=structuredClone(ram);cheaper.skuOver='cheaper-64gb';cheaper.offer.price=30000;cheaper.component.facts.memorySpecifications.value.capacityGB=64;
 const larger=structuredClone(ssd);larger.skuOver='larger-ssd';larger.offer.price=60000;larger.component.facts.solidStateDriveSpecifications.value.capacityGB=2000;
 const functionalCase=structuredClone(f.rows.find(r=>r.category==='Корпуса'));functionalCase.skuOver='functional-case';functionalCase.offer.price+=10000;
 functionalCase.component.facts.caseSpecifications.value.preinstalledFans='4 fans';
 f.rows.push(cheaper,larger,functionalCase);let calls=0,diagnostic,sawFreshSsd=false,sawEarlyPrice=false,staleSsdId,wholeNominations=0;
 const r=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,onDiagnostic:d=>{diagnostic=d;},
  providerFactory:o=>o.decisionAuditMode?async({input})=>{
   const d=JSON.parse(input[0].content);assert.equal(d.decision.investigation.baselineTotal,d.selectedValidation.total);
   assert.deepEqual(d.decision.investigation.referenceParts.map(p=>[p.skuOver,p.quantity]),d.selectedValidation.parts.map(p=>[p.skuOver,p.quantity]));
   return {findings:[]};
  }:async({input})=>{
   if(++calls===1)return {action:'shortlist',arguments:JSON.stringify({skus:f.parts.map(p=>p.skuOver)}),explanation:''};
   const first=JSON.parse(input[0].content),wire=selectionWire(first),options=first.selectionOptions.options;
   if(first.nearBudgetChallenge?.pending){
    wholeNominations++;assert.ok(first.directCatalog.groups.some(g=>g.items.some(c=>c.skuOver===functionalCase.skuOver)));
    assert.deepEqual(wire.schema.properties.action.enum,['shortlist']);
    assert.equal(wire.schema.properties.nominations.properties.enclosure.minItems,2);
    const nominations=Object.fromEntries(Object.entries(wire.schema.properties.nominations.properties).map(([key,field])=>[key,(field.items.enum||[]).slice(0,4)]));
    const duplicated={...nominations,enclosure:[nominations.enclosure[0],nominations.enclosure[0]]};
    assert.throws(()=>wire.decode({action:'shortlist',replacePool:true,skus:[],nominations:duplicated}),/ai_invalid_response/);
    return wire.decode({action:'shortlist',replacePool:true,skus:[],nominations});
   }
   const contains=(o,sku)=>o.parts.some(p=>p.skuOver===sku&&p.quantity===1);
   if(!first.finalReview){
    const initial=options.find(o=>contains(o,ram.skuOver)&&contains(o,ssd.skuOver));
    const arithmetic=first.priceResourceComparisons;
    assert.ok(arithmetic?.rows.some(row=>row[0]===initial.id&&options.find(o=>o.id===row[1])?.parts.some(p=>p.skuOver===cheaper.skuOver)&&row[2]>0&&row[4]>row[3]),'cheaper larger RAM must be explicit BEFORE first AI choice/audit');
    assert.equal(first.resourceAllocationMatrix.rows.length,options.length,'all allocations must be visible before first choice');
    sawEarlyPrice=true;
    const action=wire.decode({action:'choose',optionId:initial.id,comparisons:[]});assert.equal(action.action,'select');return action;
   }
   const current=options.find(o=>JSON.stringify(o.parts)===JSON.stringify(first.finalReview.parts));assert.ok(current);
   assert.ok(first.priceResourceComparisons.rows.every(row=>row[0]===current.id),'price/resource screen must rebase to the actual current choice');
   assert.equal(first.finalComparisonFacts.optionId,current.id);
   assert.equal(first.finalComparisonFacts.total,current.total);
   assert.deepEqual(first.finalComparisonFacts.parts,current.parts);
   assert.ok(first.finalComparisonFacts.alternatives.every(a=>first.comparisonRequirements.some(r=>r.optionIds.includes(a.optionId))));
   assert.ok(first.warningRepairComparisons.rows.every(r=>r.optionId===current.id));
   if(!contains(current,cheaper.skuOver)){
    staleSsdId=options.find(o=>o.source==='catalogue_joint_research'&&contains(o,larger.skuOver)&&contains(o,ram.skuOver))?.id;
    const next=options.find(o=>contains(o,cheaper.skuOver)&&contains(o,ssd.skuOver));assert.ok(next);
    assert.throws(()=>wire.decode({action:'choose',optionId:next.id,comparisons:[]}),/ai_invalid_response/);
    return wire.decode({action:'revise',revisionOptionId:next.id,optionId:null});
   }
   if(!contains(current,larger.skuOver)){
    assert.ok(!options.some(o=>o.id===staleSsdId),'stale SSD research must not reintroduce the old RAM configuration');
    const requiredIds=new Set(first.comparisonRequirements.flatMap(r=>r.optionIds));
    const next=options.find(o=>requiredIds.has(o.id)&&contains(o,cheaper.skuOver)&&contains(o,larger.skuOver));assert.ok(next,'SSD upgrade must preserve the newly selected 64GB kit');
    const requirement=first.comparisonRequirements.find(r=>r.optionIds.includes(next.id));assert.ok(requirement);
    sawFreshSsd=true;return wire.decode({action:'revise',revisionOptionId:next.id,optionId:null});
   }
   const required=Object.fromEntries(first.comparisonRequirements.map(r=>[r.key,{optionId:r.optionIds[0],reason:'Полные ресурсы и цена сопоставлены с итоговым составом.'}]));
   const extra=first.comparisonRequirements.length<2?[{optionId:options.find(o=>o.id!==current.id).id,reason:'Альтернатива итоговому составу.'}]:[];
   return wire.decode({action:'choose',optionId:current.id,revisionOptionId:null,summary:'Выбор после сравнения улучшений итогового состава.',comparisons:extra,requiredComparisons:required,limitations:[]});
  }});
 assert.equal(r.status,200,JSON.stringify({r,code:diagnostic?.code,error:diagnostic?.providerError,last:diagnostic?.trace?.slice(-4)}));assert.equal(sawFreshSsd,true);assert.equal(sawEarlyPrice,true);assert.ok(calls<=6);
 assert.ok(r.payload.build.parts.some(p=>p.skuOver===cheaper.skuOver));assert.ok(r.payload.build.parts.some(p=>p.skuOver===larger.skuOver));
 assert.equal(diagnostic.trace.filter(t=>t.action==='final_review_anchor').length,3);
 assert.equal(wholeNominations,1);assert.equal(diagnostic.decisionReport.investigation.wholeBuildSearch.challengeComplete,true);
});

test('production starts with compact independent checks and permits one shorter recovery without rerunning selection',async()=>{
 const f=fixture(),planned=reviewedProvider(f);let commands=0,audits=0,firstInput,diagnostic;
 const selected=f.parts.map(p=>({...p,quantity:f.rows.find(r=>r.skuOver===p.skuOver).category==='Оперативная память'?2:1}));
 const r=await rawCalculate({...f.body,budget:280000},{organizationId:1,loadData:async()=>f.data,onDiagnostic:d=>{diagnostic=d;},
  providerFactory:o=>o.decisionAuditMode?async({input,schema})=>{
   audits++;const checks=schema.properties.comparisonReview.properties.checks;
   assert.ok(checks);assert.equal(schema.properties.comparisonReview.properties.reasons,undefined);
   const prose=checks.properties.c0.anyOf[1].properties.reason;
   assert.equal(prose.maxLength,undefined);
   if(audits===1){assert.match(prose.description,/below 300 characters/);firstInput=JSON.stringify(input);throw Error('ai_output_limit');}
   assert.match(prose.description,/below 220 characters/);assert.equal(JSON.stringify(input),firstInput);
   const d=JSON.parse(input[0].content),budget=d.decision.budgetReview;
   return {findings:[],approvedNarrative:null,comparisonReview:{basisId:d.decision.comparisonBasis.id,
    checks:Object.fromEntries(d.decision.comparisons.map((_,i)=>['c'+i,{verdict:'verified',reason:null}]))},
    ...(budget?{budgetAssessment:{basisId:budget.basisId,remainingBudget:budget.remainingBudget,verdict:'justified',reason:'Fixture.',evidence:[Object.keys(d.evidenceIndex).find(k=>d.evidenceIndex[k][2]==='budgetReview')]}}:{})};
  }:async input=>{
   commands++;const action=await planned(input);if(action.action==='review'){
    const a=JSON.parse(action.arguments);a.review.comparisons[0].parts=a.parts;a.parts=selected;
    a.review.comparisons[0].reason='В альтернативе меньше памяти при том же CPU.';action.arguments=JSON.stringify(a);
   }return action;
  }});
 assert.equal(r.status,200,JSON.stringify({r,diagnostic}));assert.equal(commands,3);assert.equal(audits,2);assert.equal(diagnostic.calls,5);
 assert.equal(diagnostic.decisionReport.audit.accepted,true);assert.equal(diagnostic.decisionReport.audit.allComparisonsRebased,true);
 assert.equal(diagnostic.trace.find(t=>t.action==='audit_output_recovery').reasonLimit,220);
 assert.deepEqual(r.payload.build.parts.map(({skuOver,quantity})=>({skuOver,quantity})),selected);
});

test('a weak rationale can be corrected for the same complete alternatives but still needs a second independent verdict',async()=>{
 const f=fixture(),plan=reviewedProvider(f);let audits=0,reviews=0,diagnostic;
 const r=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,onDiagnostic:d=>{diagnostic=d;},
  providerFactory:o=>o.decisionAuditMode?async()=>{
   audits++;return {findings:audits===1?[{severity:'blocking',code:'unjustified_tradeoff',detail:'Указаны полные альтернативы, но не объяснён приоритет выбранного объёма памяти.',evidence:[{scope:'decision',skuOver:null,field:'comparisons.0.reason'}]}]:[]};
  }:async input=>{
   const action=await plan(input);
   if(action.action==='review'){
    const args=JSON.parse(action.arguments);reviews++;
    args.review.comparisons[0].reason=reviews===1?'Память отличается.':'Альтернатива даёт больше памяти за доплату; для указанных документов сохраняется выбранный объём. Это выбор ресурса, не обещание большей скорости.';
    action.arguments=JSON.stringify(args);
   }
   return action;
  }});
 assert.equal(r.status,200,JSON.stringify({r,diagnostic}));assert.equal(audits,2);assert.equal(reviews,2);
 assert.deepEqual(r.payload.build.parts.map(({skuOver,quantity})=>({skuOver,quantity})),f.parts);
 assert.ok(!diagnostic.trace.some(t=>t.action==='duplicate_audit_prevented'));
 assert.deepEqual(diagnostic.trace.filter(t=>t.action==='decision_audit').map(t=>t.ok),[false,true]);
});

test('a feasible shortlist on the last search turn reserves a choice, its final review, and a separate audit',async()=>{
 const f=fixture(),{createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
 const {createAiBuildPlanner}=require('../tools/ai-build-planner.cjs'),{selectionWire}=require('../tools/ai-selection-wire.cjs');
 const catalog=createAiCatalogSession({organizationId:1,city:f.body.city,pickupBranch:'PAV',request:{...f.body,budget:1200000},localData:f.data});
 let turns=0,audits=0;
 const action=(action,args)=>({action,arguments:JSON.stringify(args),explanation:''});
 const planner=createAiBuildPlanner({catalog,maxCalls:3,maxAuditCalls:2,maxInputChars:400000,serverFacts:true,reviewFirstBuild:true,requireQualityEvidence:true,
  provider:async({input})=>{
   const s=JSON.parse(input[0].content),wire=selectionWire(s);turns++;
   if(turns===1||turns===3){
    if(turns===3)assert.ok(s.nearBudgetChallenge.pending);
    return action('shortlist',{replacePool:true,skus:f.parts.map(p=>p.skuOver)});
   }
   if(turns===2)return action('select',{parts:f.parts});
   const current=s.finalComparisonFacts.optionId,options=s.selectionOptions.options;
   if(turns===4){
    assert.ok(s.reservedChoice);assert(!wire.schema.properties.action.enum.includes('shortlist'));
    return wire.decode({action:'revise',revisionOptionId:options.find(o=>o.id!==current).id,optionId:null});
   }
   if(turns===5){assert(s.reservedReview);assert.deepEqual(wire.schema.properties.action.enum,['choose']);}
   else assert(s.auditCorrection.findings.length);
   return wire.decode({action:'choose',optionId:current,summary:turns===5?'Сравнение полных вариантов.':'По замечанию аудита уточнена ценность объёма памяти.',limitations:[],
    comparisons:[{optionId:options.find(o=>o.id!==current).id,reason:'Другой объём памяти.'}],
    requiredComparisons:Object.fromEntries(s.comparisonRequirements.map(r=>[r.key,{optionId:r.optionIds[0],reason:'Проверена полная конфигурация.'}]))});
  },decisionAuditor:reviewedAudit(async({input})=>{audits++;assert(JSON.parse(input[0].content).selectedValidation.ok);return {findings:audits===1?[{severity:'blocking',code:'unjustified_tradeoff',detail:'Обоснуйте выбор памяти.',evidence:[{scope:'decision',skuOver:null,field:'summary'}]}]:[]};})});
 const r=await planner.run({requestId:'closing-choice'});
 assert.equal(r.code,'validated',JSON.stringify(r.trace.slice(-4)));
 assert.equal(turns,6);assert.equal(audits,2);assert.deepEqual(r.trace.filter(t=>t.action==='decision_audit').map(t=>t.ok),[false,true]);assert.equal(r.decisionReport.audit.accepted,true);
});

test('oversized independent audit has its own customer error',async()=>{
 const f=fixture();
 const result=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,
  providerFactory:o=>o.decisionAuditMode?async()=>{throw Error('ai_context_limit');}:reviewedProvider(f)});
 assert.equal(result.status,503);
 assert.equal(result.payload.error,'ai_audit_context_unavailable');
 assert.equal(result.payload.build,undefined);
});

test('Mini App publishes a clear validated choice without contacting an independent model',async()=>{
 const f=fixture(),plan=reviewedProvider(f);
 f.body.budget=241000; // Both one-module quotes fit. Doubling the selected kit does not.
 const ram=f.rows.find(r=>r.category==='Оперативная память');
 const less=structuredClone(ram);less.skuOver='smaller-costlier';less.offer.price+=1000;
 less.component.facts.memorySpecifications.value.capacityGB=ram.component.facts.memorySpecifications.value.capacityGB/2;
 f.rows.push(less);
 let diagnostic;
 const result=await productionCalculate(f.body,{organizationId:1,loadData:async()=>f.data,onDiagnostic:d=>diagnostic=d,
  providerFactory:o=>o.decisionAuditMode?()=>assert.fail('unexpected audit'):async args=>{
   const next=await plan(args);
   if(next.action==='details'){const a=JSON.parse(next.arguments);a.skus.push(less.skuOver);next.arguments=JSON.stringify(a);}
   if(next.action==='review'){
    const a=JSON.parse(next.arguments);a.review.comparisons=[{parts:f.parts.map(p=>p.skuOver===ram.skuOver?{...p,skuOver:less.skuOver}:p),reason:'Меньший объём дороже.'}];
    next.arguments=JSON.stringify(a);
   }
   return next;
  }});
 assert.equal(result.status,200,JSON.stringify(diagnostic));
 assert.equal(diagnostic.decisionReport.programCheck.status,'clear');
 assert.equal(diagnostic.decisionReport.audit,undefined);
});

test('Mini App requires a verdict for each flagged option and retains the AI selection',async()=>{
 const f=fixture();let calls=0,diagnostic;
 const result=await productionCalculate(f.body,{organizationId:1,loadData:async()=>f.data,onDiagnostic:d=>diagnostic=d,
  providerFactory:o=>o.decisionAuditMode?async({input})=>{
   calls++;const {disputes,selected}=JSON.parse(input[0].content);assert.equal(selected.total,240000);
   assert.deepEqual(disputes.map(x=>x.flags),[['more_ram']]);return {customerOffers:[],c0:{verdict:'justified',reason:'Доплата за память оценена.'}};
  }:reviewedProvider(f)});
 assert.equal(result.status,200);assert.equal(calls,1);
 assert.equal(diagnostic.decisionReport.audit.mode,'disputes');
 assert.deepEqual(result.payload.build.parts.map(({skuOver,quantity})=>({skuOver,quantity})),f.parts);
});

test('Mini App cannot publish a disputed choice on an empty auditor verdict',async()=>{
 const f=fixture();let calls=0;
 const result=await productionCalculate(f.body,{organizationId:1,loadData:async()=>f.data,
  providerFactory:o=>o.decisionAuditMode?async()=>{calls++;return {};}:reviewedProvider(f)});
 assert.equal(calls,1);assert.equal(result.payload.build,undefined);
 assert.notEqual(result.status,200);
});

for(const [phrase,scope,white] of [
 ['Word и 1С, хочу белый корпус','case',['Корпуса']],
 ['Word и 1С, белые видимые детали','visible',['Корпуса','Материнские платы','Оперативная память','Кулеры для процессоров']],
 ['Word и 1С, строго белая сборка','strict',['Корпуса','Материнские платы','Оперативная память','Кулеры для процессоров','Блоки питания']]
])test('first message, exact build and independent color audit: '+scope,async()=>{
 const f=fixture();
 const chat=require('../tools/corelab-ai.cjs').createChatService({config:()=>({}),minInterval:0,
  provider:async()=>({reply:'Задачи понятны.',tasksClear:true,profile:{...f.body,tasks:'Word и 1С'},action:{kind:'answer',changeRequest:null,platformSocket:null}})});
 const initial=await chat.chat({stage:'tasks',message:phrase,profile:f.body});
 assert.equal(initial.partPreferences.colorScope,scope);
 const confirmed=await chat.chat({sessionId:initial.sessionId,stage:'initial_build',message:'AMD',selection:{cpu:'AMD',budget:f.body.budget},profile:f.body});
 assert.equal(confirmed.partPreferences.colorScope,scope);
 const {CATEGORY_FACT}=require('../tools/pc-builder.cjs');
 for(const row of f.rows)row.component.facts[CATEGORY_FACT[row.category]].value.color=white.includes(row.category)?'Белый':'Чёрный';
 const body={...f.body,partPreferences:confirmed.partPreferences};
 let auditCalls=0;
 const result=await productionCalculate(body,{organizationId:1,loadData:()=>f.data,providerFactory:o=>o.decisionAuditMode?async({input})=>{
  auditCalls++;const {request,selected,disputes,facts}=JSON.parse(input[0].content);
  assert.equal(request.partPreferences.colorScope,scope);
  const check=disputes.find(d=>d.id==='color');assert.ok(check);
  for(const p of selected.parts){
   const card=facts.find(c=>c.skuOver===p.skuOver);
   assert.equal(check.requiredCategories.includes(card.category),white.includes(card.category));
   if(check.requiredCategories.includes(card.category))assert.equal(card.specifications.color,'Белый');
  }
  return {customerOffers:[],...Object.fromEntries(disputes.map(d=>[d.id,{verdict:'justified',reason:'Проверены условия теста.'}]))};
 }:reviewedProvider(f)});
 assert.equal(auditCalls,1);assert.equal(result.status,200);
 const enclosure=f.rows.find(r=>r.category==='Корпуса');
 for(const color of ['Чёрный',null]){
  enclosure.component.facts[CATEGORY_FACT[enclosure.category]].value.color=color;
  const rejected=await productionCalculate({...body,proposalParts:f.parts},{organizationId:1,loadData:()=>f.data});
  assert.equal(rejected.status,422);
 }
});
test('when the first review budget is exhausted a new review carries the rejected alternatives and reaches acceptance',async()=>{
 const f=fixture();let audits=0,continued=false,diagnostic;
 const ram=f.rows.find(r=>r.category==='Оперативная память').skuOver;
 const result=await calculateAiBuildResponse(f.body,{organizationId:1,loadData:async()=>f.data,onDiagnostic:d=>diagnostic=d,
   providerFactory:options=>options.decisionAuditMode?async()=>{
     audits++;
     return {findings:continued?[]:[{severity:'blocking',code:'unjustified_tradeoff',detail:'Объясните доплату за второй комплект.',evidence:[{scope:'decision',skuOver:null,field:'summary'}]}]};
   }:async({input})=>{
     const first=JSON.parse(input[0].content);
     if(first.previousReview){
       assert.equal(first.previousReview.findings[0].code,'unjustified_tradeoff');
       assert.ok(first.previousReview.alternatives.length);
       continued=true;
     }
     return {action:'review',arguments:JSON.stringify({parts:f.parts,review:{summary:continued?'Выбран один комплект памяти с учётом стоимости.':'Первоначальное предложение.',comparisons:[{changes:[{skuOver:ram,quantity:2}],reason:continued?'Второй комплект увеличивает объём памяти, но повышает стоимость системы.':'Больше памяти.'}],limitations:[]}}),explanation:''};
   }});
 assert.equal(result.status,200,JSON.stringify(result.payload));assert.equal(audits,2);
 assert.equal(diagnostic.decisionReport.audit.accepted,true);
});

test('a retry reuses hybrid preparation only for the same catalogue and customer request',async()=>{
 const f=fixture(),prepare=require('../tools/hybrid/prepare.cjs');
 const stub=test.mock.method(prepare,'prepare',()=>({options:[]}));
 let preparedStart;
 async function interrupt(body){
   const stages={};
   const result=await productionCalculate(body,{organizationId:1,loadData:async()=>f.data,hybrid:true,stages,
     preparedStart,onPreparedStart:start=>{preparedStart=start;},providerFactory:()=>async()=>{throw Error('ai_http_502');}});
   assert.equal(result.payload.error,'build_temporarily_unavailable');
   return stages.reusedStart;
 }
 try{
   assert.equal(await interrupt(f.body),false);
   assert.equal(await interrupt(f.body),true);
   f.rows[0].offer.price+=1;
   assert.equal(await interrupt(f.body),false);
   assert.equal(await interrupt({...f.body,budget:f.body.budget+1000}),false);
   assert.equal(stub.mock.callCount(),3);
 }finally{stub.mock.restore();}
});

test('receipt replay rechecks every variant and preserves audited copy only at the original prices',async()=>{
 const f=fixture(),loadData=async()=>f.data;
 const main=await productionCalculate({...f.body,proposalParts:f.parts},{organizationId:1,loadData});
 const parts=f.parts.map(p=>({...p,quantity:f.rows.find(r=>r.skuOver===p.skuOver).category==='Оперативная память'?2:1}));
 const second=await productionCalculate({...f.body,proposalParts:parts},{organizationId:1,loadData});
 const restoreOffers=[main.payload.build,{...second.payload.build,choiceExplanation:'Вдвое больше памяти.'}];
 const resume=()=>productionCalculate({...f.body,proposalParts:f.parts},{restoreOffers,organizationId:1,loadData,providerFactory:()=>assert.fail('unexpected generation')});
 const replay=await resume();assert.equal(replay.status,200);assert.equal(replay.payload.build.variants[0].choiceExplanation,'Вдвое больше памяти.');
 restoreOffers[1]={...restoreOffers[1],total:second.payload.build.total+1};
 assert.equal((await resume()).payload.error,'needs_review');
});

test('urgent AI calculation selects locally stocked parts before considering transfers',async()=>{
 const f=fixture();
 const ssd=f.rows.find(r=>r.category.startsWith('Твердотельные'));
 const alternative=structuredClone(ssd);alternative.skuOver='90';
 alternative.offer={...alternative.offer,local:false,days:1,supplier:'REMOTE'};
 f.rows.push(alternative);
 f.data.getOperations=()=>({branches:[f.data.getBranches()[0],{code:'REMOTE',city:'Павлодар',active:true}],
   routes:[{from_branch:'REMOTE',to_branch:'PAV',workdays:1}]});
 const provider=o=>o.decisionAuditMode?async()=>({accepted:true,findings:[]}):reviewedProvider(f);
 const result=await calculateAiBuildResponse({...f.body,tasks:'Word, срочно'},{
   organizationId:1,loadData:async()=>f.data,providerFactory:provider});
 assert.equal(result.status,200,JSON.stringify(result));
 assert.equal(result.payload.build.urgency.mode,'local');
 assert.equal(result.payload.build.maxTransferBusinessDays,0);
 assert.ok(result.payload.build.readyDate);
 assert.deepEqual(result.payload.build.urgency.transfers,[]);
});

test('urgent AI calculation excludes slower incoming stock and lists missing local parts',async()=>{
 const f=fixture();
 const ssd=f.rows.find(r=>r.category.startsWith('Твердотельные'));
 ssd.offer={...ssd.offer,local:false,days:1,supplier:'QUICK'};
 const alternative=structuredClone(ssd);alternative.skuOver='90';alternative.name='Slower SSD';
 alternative.offer={...alternative.offer,days:4,supplier:'SLOW'};
 f.rows.push(alternative);
 const target=f.data.getBranches()[0];
 f.data.getOperations=()=>({assembly_workdays:2,branches:[target,
   {code:'QUICK',city:'Павлодар',active:true},{code:'SLOW',city:'Астана',active:true}],
   routes:[{from_branch:'QUICK',to_branch:'PAV',workdays:1},{from_branch:'SLOW',to_branch:'PAV',workdays:4}]});
 const result=await calculateAiBuildResponse({...f.body,tasks:'Word, срочно'},{
   organizationId:1,loadData:async()=>f.data,
   providerFactory:o=>o.decisionAuditMode?async()=>({accepted:true,findings:[]}):reviewedProvider(f)});
 assert.equal(result.status,200,JSON.stringify(result));
 assert.equal(result.payload.build.maxTransferBusinessDays,1);
 assert.equal(result.payload.build.assemblyBusinessDays,2);
 assert.ok(result.payload.build.readyDate);
 assert.deepEqual(result.payload.build.urgency.transfers,[{category:ssd.category,name:ssd.product.name,quantity:1,transferBusinessDays:1}]);
 assert.equal(result.payload.build.parts.some(part=>part.skuOver==='90'),false);
});

test('the same-day estimate survives the shortlist and is rechecked after the cutoff',async t=>{
 const f=fixture();
 const branch=f.data.getBranches()[0];
 branch.weekly_days_off=[];
 branch.same_day_urgent=true;
 const clock=t.mock.timers;
 clock.enable({apis:['Date'],now:Date.parse('2026-11-21T09:59:00Z')});
 const result=await calculateAiBuildResponse({...f.body,tasks:'Срочно, Word'},{
   organizationId:1,loadData:async()=>f.data,
   providerFactory:o=>o.decisionAuditMode?async()=>({accepted:true,findings:[]}):reviewedProvider(f)});
 assert.equal(result.status,200,JSON.stringify(result));
 const quote=result.payload.build;
 assert.equal(quote.readyDate,'2026-11-21');
 assert.equal(quote.sameDayAssembly,true);
 assert.equal(quote.urgent,true);
 clock.tick(60000);
 const refreshed=await calculateAiBuildResponse({...f.body,tasks:'Срочно, Word',proposalParts:f.parts},
  {organizationId:1,loadData:async()=>f.data,referenceBuild:quote,providerFactory:()=>{throw Error('must not call AI');}});
 assert.equal(refreshed.status,200,JSON.stringify(refreshed));
 assert.equal(refreshed.payload.build.readyDate,'2026-11-23');
 assert.equal(refreshed.payload.build.sameDayAssembly,undefined);
 assert.equal(refreshed.payload.build.urgent,true);
});

test('local stock alone does not qualify for same-day assembly',async t=>{
 const f=fixture();
 const branch=f.data.getBranches()[0];
 branch.weekly_days_off=[];
 branch.same_day_urgent=true;
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-11-21T09:59:00Z')});
 const result=await calculateAiBuildResponse({...f.body,tasks:'Word, только из наличия'},{
   organizationId:1,loadData:async()=>f.data,
   providerFactory:o=>o.decisionAuditMode?async()=>({accepted:true,findings:[]}):reviewedProvider(f)});
 assert.equal(result.status,200,JSON.stringify(result));
 assert.equal(result.payload.build.urgency.mode,'local');
 assert.equal(result.payload.build.readyDate,'2026-11-23');
 assert.equal(result.payload.build.sameDayAssembly,undefined);
 assert.equal(result.payload.build.urgent,undefined);
});

test('gaming quotes keep fast local stock and offer a measured GPU upgrade with a compatible PSU',async()=>{
 const {calculateBuildResponse}=require('../tools/preview-app.cjs');
 const f=fixture(), target=f.data.getBranches()[0];
 target.city='Астана';
 const fast=createBuildFixture().getBuildCandidates().find(r=>r.product.name==='GeForce RTX 5070');
 const faster=structuredClone(fast), psu=structuredClone(f.rows.find(r=>r.category==='Блоки питания'));
 faster.skuOver=faster.product.skuOver='90';
 faster.product.name='GeForce RTX 5080';
 Object.assign(faster.component.facts.graphicsCardSpecifications.value,{gpu:'GeForce RTX 5080',memoryGB:16,recommendedPsuW:850});
 faster.offer={...fast.offer,price:1100000,days:5,supplier:'REMOTE',local:false};
 psu.skuOver=psu.product.skuOver='91';
 psu.component.facts.powerSupplySpecifications.value.ratedPowerW=850;
 psu.offer={...psu.offer,price:85000,days:5,supplier:'REMOTE',local:false};
 f.rows.push(fast,faster,psu);
 f.parts.push({skuOver:fast.skuOver,quantity:1});
 f.data.getOperations=()=>({assembly_workdays:1,branches:[target,{code:'REMOTE',city:'Алматы',active:true}],
   routes:[{from_branch:'REMOTE',to_branch:target.code,workdays:5}]});
 const body={...f.body,city:'Астана',purpose:'Для игр',tasks:'Full HD',budget:4000000};
 const local=calculateBuildResponse({...body,buildEngine:'local'},f.data);
 const ai=await calculateAiBuildResponse(body,{organizationId:1,loadData:async()=>f.data,
   providerFactory:o=>o.decisionAuditMode?async()=>({accepted:true,findings:[]}):reviewedProvider(f)});
 for(const result of [local,ai]){
   assert.equal(result.status,200,JSON.stringify(result.payload));
   const main=result.payload.build;
   assert.equal(main.offerRole,'earliest');
   assert.equal(main.variants.length,1);
   const [upgrade]=main.variants;
   assert.equal(upgrade.offerRole,'performance');
   assert.ok(upgrade.parts.some(part=>part.skuOver===faster.skuOver));
   assert.ok(upgrade.parts.some(part=>part.skuOver===psu.skuOver));
   assert.ok(upgrade.readyDate>main.readyDate);
   assert.ok(upgrade.total>main.total&&upgrade.total<=body.budget);
   assert.equal(upgrade.deliveryPriority,undefined);
 }
 const delayed=structuredClone(faster);
 delayed.skuOver=delayed.product.skuOver='92';
 delayed.offer={...faster.offer,days:7,price:1000000,supplier:'SLOW'};
 const operations=f.data.getOperations();
 operations.branches.push({code:'SLOW',city:'Алматы',active:true});
 operations.routes.push({from_branch:'SLOW',to_branch:target.code,workdays:7});
 f.data.getOperations=()=>operations;
 f.rows.push(delayed);
 const upgradeFor=budget=>calculateBuildResponse({...body,buildEngine:'local',budget},f.data).payload.build.variants[0];
 const preferred=upgradeFor(body.budget);
 assert.ok(preferred.parts.some(p=>p.skuOver==='90'));
 const fallback=upgradeFor(preferred.total-1);
 assert.ok(fallback.parts.some(p=>p.skuOver==='92'));
 const tight=calculateBuildResponse({...body,buildEngine:'local',budget:650000},f.data);
 assert.equal(tight.status,200);
 assert.ok(!(tight.payload.build.variants||[]).some(variant=>variant.offerRole==='performance'));
});

test('gaming shortlist uses the reserved audit call and never publishes an unverified wish',async()=>{
 const {data}=fixture();
 data.getBuildCandidates=createBuildFixture().getBuildCandidates;
 const body={city:'Алматы',budget:800000,cpu:'AMD',purpose:'Для игр',tasks:'Dota 2 и CS2',
  queuePolicy:'ai_required',conversation:[{role:'user',text:'Для Dota 2 и CS2'}]};
 for(const status of ['met','unmet','unknown']){
  const stages={};
  let calls=0;
  const result=await productionCalculate(body,{organizationId:1,loadData:async()=>data,hybrid:true,callsUsed:2,stages,
   providerFactory:()=>async input=>{
    assert.equal(input.wishAudit,true);
    calls++;
    const {options}=JSON.parse(input.input[0].content);
    assert.ok(options.length>0&&options.length<=3);
    assert.ok(options.every(o=>o.total<=body.budget&&o.parts.length>6&&!o.warnings.length));
    return {choice:0,reason:'Проверено',findings:[{wish:body.tasks,priority:'required',interpretation:body.tasks,
     checks:Object.fromEntries(options.map((_,i)=>['v'+i,{status,evidence:'Проверка пригодности'}]))}]};
   }});
  assert.equal(calls,1,JSON.stringify(result.payload));
  assert.ok(stages.shortlistRecoveryCount>0);
  assert.equal(result.status,status==='unmet'?422:200);
  if(status==='met')assert.equal(result.payload.build.wishesChecked,true);
  else if(status==='unmet')assert.equal(result.payload.error,'requirements_unmet');
  else{
   assert.deepEqual(result.payload.calculationIssue,{reason:'requirements_unmet',phase:'wish_audit'});
   assert.match(result.payload.build.preferenceNotes[0],/требует уточнения/);
   assert.equal(result.payload.wishAudit.state,'unresolved');
  }
 }
});


test('a 2K calculation returns the cheapest valid catalogue quote after the AI call cap',async()=>{
 const f=fixture();
 const enclosure=f.rows.find(row=>row.category==='Корпуса');
 enclosure.component.facts.caseSpecifications.value.color='Белый';
 f.rows.push(...createBuildFixture().getBuildCandidates().filter(row=>row.category==='Видеокарты'));
 const body={...f.body,budget:400000,purpose:'Для игр',tasks:'Fortnite, Minecraft и другие игры в 2K',
  queuePolicy:'ai_required',conversation:[{role:'user',text:'На игры по типу фортнайт, майнкрафт и тд в 2к'}]};
 const run=input=>productionCalculate(input,{organizationId:1,hybrid:true,callsUsed:12,loadData:async()=>f.data,
  providerFactory:()=>async()=>assert.fail('call cap must not be exceeded')});
 const result=await run(body);
 assert.equal(result.status,200,JSON.stringify(result.payload));
 assert.equal(result.payload.build.parts.find(part=>part.category==='Видеокарты').name,'GeForce RTX 5070');
 assert.equal(result.payload.build.total,490000);
 assert.equal(result.payload.build.budget,400000);
 assert.equal(result.payload.build.budgetDeficit,90000);
 assert.equal(result.payload.build.minimumEstimate,true);
 assert.equal(result.payload.build.catalogFallback,true);
 assert.equal(result.payload.partPreferences.minimumCost,true);
 const accepted=await productionCalculate({...body,budget:result.payload.build.total,
  partPreferences:result.payload.partPreferences,proposalParts:result.payload.build.parts.map(({skuOver,quantity})=>({skuOver,quantity}))},
  {organizationId:1,initialData:f.data,loadData:async()=>f.data});
 assert.equal(accepted.status,200,JSON.stringify(accepted.payload));
 assert.equal(accepted.payload.build.total,result.payload.build.total);
 for(const budget of [490000,1500000]){
  const recovered=await run({...body,budget});
  assert.equal(recovered.status,200,JSON.stringify(recovered.payload));
  assert.equal(recovered.payload.build.catalogFallback,true);
  assert.equal(recovered.payload.build.total,490000);
  assert.equal(recovered.payload.build.budget,budget);
  assert.ok(!recovered.payload.build.minimumEstimate&&!recovered.payload.build.overBudget);
  assert.ok(!recovered.payload.build.budgetDeficit);
  const strict=await run({...body,budget,conversation:[{role:'user',text:'Fortnite в 2K строго 240 FPS'}]});
  assert.equal(strict.payload.build,undefined);
 }
 const defaultFhd=await run({...body,budget:1500000,tasks:'Dota 2, CS2',conversation:[{role:'user',text:'Дота кс2'}]});
 assert.equal(defaultFhd.status,200,JSON.stringify(defaultFhd.payload));
 assert.equal(defaultFhd.payload.partPreferences.gamingResolution,'1080p');
 assert.equal(defaultFhd.payload.build.catalogFallback,true);
 const conflicting=await run({...body,budget:1500000,conversation:[{role:'user',text:'Fortnite в 4K'}]});
 assert.equal(conflicting.payload.build,undefined);
 const unmet=await run({...body,tasks:'Fortnite в 4K',conversation:[{role:'user',text:'Fortnite в 4K'}]});
 assert.equal(unmet.payload.build,undefined);
 const extra=await run({...body,conversation:[{role:'user',text:'Fortnite в 2K строго 240 FPS'}]});
 assert.equal(extra.payload.build,undefined);
});


test('the verified minimum survives combined budget, city, payment and resolution wording',async()=>{
 const f=fixture();
 f.data.getPaymentPricing=()=> 'p1';
 f.rows.push(...createBuildFixture().getBuildCandidates().filter(row=>row.category==='Видеокарты'));
 const body={...f.body,budget:450000,purpose:'Для игр',tasks:'Fortnite и Minecraft в 2K',queuePolicy:'ai_required',
  partPreferences:{skus:{},gamingResolution:'1440p'},budgetPayment:'full'};
 let calls=0;
 const run=(texts,extra={},callsUsed=12)=>productionCalculate({...body,...extra,conversation:texts.map(text=>({role:'user',text}))},
  {organizationId:1,hybrid:true,callsUsed,initialData:f.data,loadData:async()=>f.data,
   providerFactory:()=>async()=>{calls++;throw Error('unexpected AI call');}});
 const messages=[
  'нужен пк для игры фортнайт, майнкрафт в 2k бюджет 400–450к',
  'нужен пк для игры фортнайт, майнкрафт в 2k бюджет 450к',
  'Подберите сборку для Fortnite и Minecraft в WQHD, бюджет до 450 тыс. тг',
  'ПК для Fortnite и Minecraft в 2560×1440, в Алматы, процессор AMD, оплата сразу, лимит 450 000 ₸',
  'Fortnite и Minecraft в 2К, не более 450.000 KZT',
  'Fortnite и Minecraft в 2К, около 0,45 млн тенге',
 ];
 for(const text of messages){
  const result=await run([text],{tasks:text},0);
  assert.equal(result.status,200,JSON.stringify({text,payload:result.payload}));
  assert.equal(result.payload.build.minimumEstimate,true,text);
  assert.equal(result.payload.build.total,490000,text);
  assert.equal(result.payload.build.budgetDeficit,40000,text);
  assert.equal(result.payload.build.budgetPayment,'full',text);
 }
 assert.equal(calls,0);
 for(const amount of ['450к','450 тыс.','450 000 тг','0.45 млн','450.000']){
  const result=await run(['Fortnite и Minecraft в 2К',amount]);
  assert.equal(result.status,200,JSON.stringify({amount,payload:result.payload}));
  assert.equal(result.payload.build.budgetDeficit,40000);
 }
 for(const requirement of ['строго 240 FPS','RTX 5070','32 ГБ ОЗУ','SSD до 450к','без шейдеров',
  'в 4K','бюджет 400к','до 500к','в рассрочку','город Астана','процессор Intel']){
  const result=await run([`Fortnite и Minecraft в 2К, бюджет 450к, ${requirement}`]);
  assert.equal(result.payload.build,undefined,requirement);
 }
});

function midrangeGaming(){
 const {data}=fixture();
 const rows=createBuildFixture().getBuildCandidates().filter(r=>r.product.name!=='GeForce RTX 5070');
 const cpu=rows.find(r=>r.category==='Процессоры'), memory=rows.find(r=>r.category==='Оперативная память');
 const row=category=>rows.find(r=>r.category===category);
 cpu.product.name=cpu.component.officialModel='AMD Ryzen 5 5500';
 Object.assign(cpu.component.facts.processorSpecifications.value,{socket:'AM4',memoryTypes:['DDR4'],integratedGraphics:false});
 Object.assign(row('Материнские платы').component.facts.motherboardSpecifications.value,{socket:'AM4',chipset:'B550',memoryType:'DDR4'});
 row('Кулеры для процессоров').component.facts.cpuCoolerSpecifications.value.mountingSockets=['AM4'];
 Object.assign(memory.component.facts.memorySpecifications.value,{memoryType:'DDR4',speedMTs:2666});
 memory.product.name='DDR4 2666 16GB';
 const add=(source,sku,price,name)=>{
   const next=structuredClone(source);next.product.skuOver=next.skuOver=sku;
   next.product.name=next.component.officialModel=name;next.offer.price=price;
   rows.push(next);return next;
 };
 const fast=add(cpu,'600',68000,'AMD Ryzen 5 5600');
 const twin=add(memory,'321',24000,'DDR4 3200 8GB');
 Object.assign(twin.component.facts.memorySpecifications.value,{speedMTs:3200,capacityGB:8});
 const card=add(row('Видеокарты'),'505',161100,'GeForce RTX 5060 Ti');
 card.component.facts.graphicsCardSpecifications.value.gpu='GeForce RTX 5060 Ti';
 data.getBuildCandidates=()=>rows;
 data.getPaymentPricing=()=> 'p1';
 const text='Салем, я из Алматы. Посоветуйте системник тысяч до 700 в рассрочку. Вечером в кс2 с друзьями гоняю, ещё хочу пройти Киберпанк 2077 и в Форзу Хорайзон 5 поиграть. Моник фулл хд уже есть, на ультрах не обязательно. Только ссд хотя бы на терабайт, а то вечно места нет. Интел или амд без разницы.';
 const body={city:'Алматы',budget:440000,cpu:'На усмотрение специалиста',purpose:'Для игр',
  tasks:text.replace('700','440'),queuePolicy:'ai_required',buildEngine:'ai',budgetPayment:'installment',
  partPreferences:{skus:{},gamingResolution:'1080p'},conversation:[{role:'user',text:text.replace('700','440')}]};
 return {data,rows,body,cpu,memory,twin,fast,card};
}

test('transport failure in selection or audit keeps an exact budget-checked estimate, never a false audit',async()=>{
 const {body,data}=midrangeGaming();
 const message='Сын скинул игровой ПК за 850 тысяч. Он в раст играет, кс, с друзьями. Тысяч за 500 реально что-то хорошее взять?';
 const run=async(phase,extra='',failure=null)=>{
   const calls=[],text=message+extra;
   const output=await productionCalculate({...body,budget:500000,tasks:text,conversation:[{role:'user',text}]},
    {organizationId:1,loadData:async()=>data,hybrid:true,providerFactory:()=>async input=>{
     const stage=input.wishAudit?'wish_audit':'selection';
     calls.push(stage);
     if(stage===phase)throw Object.assign(Error(failure||(input.wishAudit?'ai_http_502':'ai_response_lost')),
       {diagnostic:input.wishAudit?'sensitive upstream error text':undefined});
     return {order:[0],upgrades:[]};
    }});
   return {...output,calls};
 };
 for(const phase of ['selection','wish_audit']){
   const {status,payload,calls}=await run(phase);
   assert.equal(status,200,JSON.stringify([phase,calls,payload.error]));
   assert.deepEqual(calls,phase==='selection'?[phase]:['selection',phase]);
   assert.deepEqual(payload.calculationIssue,{reason:'ai_provider_retry',phase});
   assert.equal(payload.aiIssue,phase==='selection'?'ai_response_lost':'ai_service_failed');
   assert.ok(payload.build.total<=500000);
   assert.equal(payload.build.catalogFallback,true);
   assert.equal(payload.build.buildEngine,'validated');
   assert.ok(!payload.build.wishesChecked);
   assert.equal(payload.wishAudit.state,'unavailable');
   assert.match(payload.build.preferenceNotes.join(' '),/ИИ не смог/);
 }
 const quota=await run('wish_audit','','ai_http_402');
 assert.equal(quota.status,200);
 assert.deepEqual(quota.payload.calculationIssue,{reason:'ai_funds_exhausted',phase:'wish_audit'});
 assert.equal(quota.payload.aiIssue,'ai_funds_exhausted');
 assert.equal(quota.payload.build.catalogFallback,true);
 for(const constraint of [' Строго 240 FPS',' Только RTX 5090',' В 4K',' Хочу 64 ГБ памяти']){
   assert.equal((await run('wish_audit',constraint)).payload.build,undefined,constraint);
 }
});

test('gaming CPU gain compares only relative benchmarks from the same source and system',()=>{
 const {cpuEvidence,cpuUpgradeEvidence}=require('../tools/performance-evidence.cjs');
 const from=name=>cpuEvidence({manufacturer:'AMD',name:'AMD Ryzen 5 '+name},{socket:'AM4',cores:6});
 const a=from('5500'),b=from('5600');
 const gain=c=>cpuUpgradeEvidence({gaming:a},{gaming:c},{gaming:true});
 assert.ok(gain(b).gain>0.15);
 for(const patch of [{testGpu:'different'},{metric:'different'},{url:'other'},{referenceModel:null},{relativePerformancePct:0}])
   assert.equal(gain({...b,...patch}),null);
 assert.equal(cpuUpgradeEvidence({gaming:a},{gaming:b}),null);
});

test('gaming queue chooses combinations and replacements before a separate audit with a same-platform CPU upgrade',async()=>{
 const {body,data,cpu,twin,fast,card}=midrangeGaming();
 const calls=[],stages={};
 const result=await productionCalculate(body,{organizationId:1,loadData:async()=>data,hybrid:true,stages,
   providerFactory:()=>async input=>{
     calls.push(input.wishAudit?'audit':'selection');
     const ctx=JSON.parse(input.input[0].content);
     assert.equal(ctx.requestedPriceBasis,'installment');
     if(!input.wishAudit){
       assert.ok(ctx.options.some(o=>o.role==='performance'));
       assert.ok(ctx.options.every(o=>o.total<=body.budget));
       assert.ok(ctx.options.every(o=>o.parts.some(([id,qty])=>id===twin.skuOver&&qty===2)));
       return {order:ctx.options.filter(o=>o.role).map(o=>o.id),upgrades:[]};
     }
     assert.equal(input.wishAudit,true);
     return {choice:0,reason:'Условия проверены',findings:[{wish:'CS2 и Cyberpunk',priority:'required',interpretation:'Игры',
      checks:Object.fromEntries(ctx.options.map((_,i)=>['v'+i,{status:'fps_unmeasured',evidence:'Нет замеров в играх'}]))}]};
   }});
 assert.equal(result.status,200,JSON.stringify([result.payload.error,calls,stages]));
 const main=result.payload.build,upgrade=main.variants?.[0];
 const summary=offers=>offers.filter(Boolean).map(b=>[b.total,b.offerRole,b.parts.map(p=>p.skuOver)]);
 assert.ok(upgrade,JSON.stringify([stages,summary([main])]));
 assert.equal(upgrade.offerRole,'performance',JSON.stringify(summary([main,upgrade])));
 assert.ok(main.parts.some(p=>p.skuOver===cpu.skuOver));
 assert.ok(upgrade.parts.some(p=>p.skuOver===fast.skuOver));
 for(const b of [main,upgrade]){
   assert.ok(b.parts.some(p=>p.skuOver===card.skuOver),JSON.stringify(summary([main,upgrade])));
   assert.ok(b.parts.some(p=>p.skuOver===twin.skuOver&&p.quantity===2));
   assert.ok(b.total<=body.budget&&b.wishesChecked);
 }
 assert.equal(result.payload.wishAudit.state,'reviewed');
 assert.deepEqual(calls,['selection','audit']);
});

test('creative and office queues retry only an invalid selection, reserve the audit and replay without calls',async()=>{
 for(const [purpose,tasks] of [['Для работы и творчества','Обработка фотографий в Photoshop'],['Для офиса','Excel и документы']]){
  const {data,body}=fixture(),calls=[],stages={};
  const request={...body,purpose,tasks,budget:700000,queuePolicy:'ai_required',buildEngine:'ai'};
  let checkpoint;
  const options={organizationId:1,loadData:async()=>data,hybrid:true,stages,onCheckpoint:steps=>{checkpoint=structuredClone(steps);},
   providerFactory:()=>async input=>{
    calls.push(input.wishAudit?'audit':'selection');
    const ctx=JSON.parse(input.input[0].content);
    assert.equal(ctx.purpose,purpose);
    if(!input.wishAudit)return {order:[calls.length===1?999:0],upgrades:[]};
    return {choice:0,reason:'Подходит',findings:[{wish:tasks,priority:'required',interpretation:tasks,
     checks:Object.fromEntries(ctx.options.map((_,i)=>['v'+i,{status:'met',evidence:'Проверено'}]))}]};
   }};
  const result=await productionCalculate(request,options);
  assert.equal(result.status,200,JSON.stringify([purpose,result.payload.error,calls]));
  assert.deepEqual(calls,['selection','selection','audit']);
  assert.ok(result.payload.build.wishesChecked);
  assert.equal(checkpoint.length,2);
  const replay=await productionCalculate(request,{...options,callsUsed:3,checkpoint});
  assert.equal(replay.payload.build?.total,result.payload.build.total);
  assert.equal(calls.length,3);
  assert.equal(stages.replayedSteps,2);
 }
});

test('a proposed gaming swap is audited on the exact offer, suppressed on rejection and never revived on reconnect',async()=>{
 for(const verdict of ['met','unmet']){
  const {body,data,rows}=midrangeGaming();
  const ssd=structuredClone(rows.find(r=>r.category.startsWith('Твердотельные')));
  ssd.skuOver=ssd.product.skuOver='1022';ssd.product.name='NVMe 2 TB';
  ssd.component.facts.solidStateDriveSpecifications.value.capacityGB=2000;
  ssd.offer.price+=1500;rows.push(ssd);
  let calls=0,checked=false;
  const ctx={organizationId:1,loadData:async()=>data,hybrid:true,providerFactory:()=>async input=>{
    calls++;
    const wire=JSON.parse(input.input[0].content);
    if(!input.wishAudit){
      const pair=wire.options.filter(o=>o.role);
      const swap=wire.swaps.find(s=>s.option===pair[0].id&&s.to[0]==='1022');
      assert.ok(swap,JSON.stringify(wire.swaps));
      return {order:pair.map(o=>o.id),upgrades:[swap.id]};
    }
    const next=wire.options.find(o=>o.replacementFor===0);
    assert.ok(next.parts.some(p=>p.sku==='1022'));
    assert.equal(next.total,wire.options[0].total+1500);
    checked=true;
    return {choice:0,reason:'Подходит',findings:[{wish:'Накопитель',priority:'required',interpretation:'SSD',
      checks:Object.fromEntries(wire.options.map((o,i)=>['v'+i,{status:o===next?verdict:'met',evidence:'Сверен объём накопителя'}]))}]};
  }};
  const result=await productionCalculate(body,ctx);
  assert.ok(checked,JSON.stringify([calls,result.payload.error,result.payload.calculationIssue]));
  const main=result.payload.build,offers=[main,...main.variants];
  assert.ok(main.wishesChecked&&main.parts.every(p=>p.skuOver!=='1022'));
  assert.equal(main.suggestedUpgrade?.skuOver,verdict==='met'?'1022':undefined);
  assert.equal(main.variants[0].suggestedUpgrade,undefined);
  const restored=await productionCalculate(body,{...ctx,restoreOffers:offers});
  assert.equal(restored.status,200);
  assert.deepEqual(restored.payload.build.suggestedUpgrade,main.suggestedUpgrade);
  assert.equal(restored.payload.build.variants[0].suggestedUpgrade,undefined);
  assert.equal(calls,2);
 }
});

test('gaming memory optimization respects pinned memory, stock, deadline and compatible kits',()=>{
 const {rows,body,memory,twin}=midrangeGaming();
 const {gamingShortlist}=require('../tools/catalog-build-options.cjs');
 const parts=rows.filter(row=>['1','3','4'].includes(row.skuOver)).map(r=>({skuOver:r.skuOver,category:r.category,price:r.offer.price,quantity:1}));
 const base={parts,total:400000,warnings:[],schedule:{readyDate:'2026-12-30'}};
 const select=(prefs={},other={},budget=440000)=>gamingShortlist([base],{rows,request:{...body,partPreferences:prefs},budget,
   verify:proposal=>({...base,ok:true,parts:proposal.map(p=>({...p,category:rows.find(r=>r.skuOver===p.skuOver).category})),total:408000,...other})})[0];
 assert.equal(select({memoryLayout:{modules:1,eachGB:16}}),base);
 assert.equal(select({skus:{[memory.category]:memory.skuOver}}),base);
 assert.equal(select({}, {schedule:{readyDate:'2027-01-05'}}),base);
 assert.equal(select({}, {ok:false}),base);
 assert.equal(select({}, {},407999),base);
 twin.offer.quantity=1;
 assert.ok(select().parts.some(p=>p.skuOver===memory.skuOver&&p.quantity===2));
 memory.offer.quantity=1;assert.equal(select(),base);
 Object.assign(twin.component.facts.memorySpecifications.value,{capacityGB:16,moduleCount:2});
 const improved=select();
 assert.ok(improved.parts.some(p=>p.skuOver===twin.skuOver&&p.quantity===1));
});

test('gaming shortlist can add a real 32 GB alternative without changing the CPU, GPU or dispatch date',()=>{
 const {rows,body,cpu,memory,twin,card}=midrangeGaming();
 const {gamingShortlist}=require('../tools/catalog-build-options.cjs');
 memory.component.facts.memorySpecifications.value.speedMTs=3200;
 const parts=[cpu,twin,card].map(row=>({skuOver:row.skuOver,category:row.category,
   quantity:row===twin?2:1,price:row.offer.price*(row===twin?2:1)}));
 const base={parts,total:409100,warnings:[],schedule:{readyDate:'2026-12-30'}};
 const select=(budget,prefs={})=>gamingShortlist([base],{rows,request:{...body,variantCount:2,partPreferences:prefs},budget,
   verify:proposal=>({...base,ok:true,parts:proposal,total:441100})});
 const [a,b]=select(441100);
 assert.equal(a,base);
 assert.equal(b.total,441100);
 assert.deepEqual(b.parts.map(p=>[p.skuOver,p.quantity]),[[cpu.skuOver,1],[memory.skuOver,2],[card.skuOver,1]]);
 assert.deepEqual(select(441099),[base]);
 assert.deepEqual(select(460000,{skus:{[memory.category]:twin.skuOver}}),[base]);
});

test('CS2 performance option considers a stronger CPU and GPU without exceeding the budget',async()=>{
 const {calculateBuildResponse}=require('../tools/preview-app.cjs');
 const f=fixture(),target=f.data.getBranches()[0];
 target.city='Павлодар';
 const cpu=structuredClone(f.rows.find(row=>row.category==='Процессоры'));
 Object.assign(f.rows.find(row=>row.category==='Процессоры').component.facts.processorSpecifications.value,{totalCacheMB:38});
 cpu.skuOver=cpu.product.skuOver='101';
 cpu.product.name=cpu.component.officialModel='AMD Ryzen 7 7800X3D';
 Object.assign(cpu.component.facts.processorSpecifications.value,{cores:8,threads:16,totalCacheMB:104});
 cpu.offer={...cpu.offer,price:150000,supplier:'REMOTE',local:false,days:2};
 const baselineGpu=structuredClone(createBuildFixture().getBuildCandidates().find(row=>row.product.name==='GeForce RTX 5070'));
 baselineGpu.offer.price=250000;
 const gpu=structuredClone(baselineGpu), psu=structuredClone(f.rows.find(row=>row.category==='Блоки питания'));
 gpu.skuOver=gpu.product.skuOver='102';
 gpu.product.name='GeForce RTX 5080';
 Object.assign(gpu.component.facts.graphicsCardSpecifications.value,{gpu:'GeForce RTX 5080',memoryGB:16,recommendedPsuW:850});
 gpu.offer={...gpu.offer,price:350000,supplier:'REMOTE',local:false,days:2};
 psu.skuOver=psu.product.skuOver='103';
 psu.component.facts.powerSupplySpecifications.value.ratedPowerW=850;
 psu.offer={...psu.offer,price:85000,supplier:'REMOTE',local:false,days:2};
 f.rows.push(baselineGpu,cpu,gpu,psu);
 f.parts.push({skuOver:baselineGpu.skuOver,quantity:1});
 f.data.getOperations=()=>({assembly_workdays:1,branches:[target,{code:'REMOTE',city:'Алматы',active:true}],
   routes:[{from_branch:'REMOTE',to_branch:target.code,workdays:2}]});
 const request={...f.body,city:'Павлодар',purpose:'Для игр',tasks:'CS2 в Full HD',budget:1000000,buildEngine:'local'};
 const {buildEngine,...aiRequest}=request;
 const local=calculateBuildResponse(request,f.data);
 const ai=await calculateAiBuildResponse(aiRequest,{organizationId:1,loadData:async()=>f.data,
   providerFactory:o=>o.decisionAuditMode?async()=>({accepted:true,findings:[]}):reviewedProvider(f)});
 for(const result of [local,ai]){
   assert.equal(result.status,200,JSON.stringify(result.payload));
   const main=result.payload.build;
   const alternative=main.variants?.find(offer=>offer.offerRole==='performance');
   assert.ok(alternative,JSON.stringify(main));
   assert.ok(alternative.parts.some(part=>part.skuOver===cpu.skuOver),JSON.stringify(alternative.parts));
   assert.ok(alternative.parts.some(part=>part.skuOver===gpu.skuOver),JSON.stringify(alternative.parts));
   assert.ok(alternative.total<=request.budget);
   assert.match(alternative.catalogTradeoff,/FPS этой конфигурации в CS2 не измерялся/);
 }
 const pinned=calculateBuildResponse({...request,partPreferences:{skus:{Процессоры:f.rows[0].skuOver}}},f.data);
 assert.ok((pinned.payload.build.variants||[]).every(offer=>offer.parts.every(part=>part.skuOver!==cpu.skuOver)));
});

test('demanding games get a second build when the faster GPU needs a different case',async()=>{
 const {calculateBuildResponse}=require('../tools/preview-app.cjs');
 const f=fixture(),target=f.data.getBranches()[0];
 target.city='Павлодар';
 const fast=createBuildFixture().getBuildCandidates().find(row=>row.product.name==='GeForce RTX 5070');
 const gpu=structuredClone(fast),psu=structuredClone(f.rows.find(row=>row.category==='Блоки питания'));
 const compact=f.rows.find(row=>row.category==='Корпуса'),large=structuredClone(compact);
 compact.component.facts.caseSpecifications.value.maxGpuLengthMm=270;
 large.skuOver=large.product.skuOver='106';
 large.component.facts.caseSpecifications.value.maxGpuLengthMm=350;
 large.offer={...large.offer,price:48000,days:2,supplier:'REMOTE',local:false};
 gpu.skuOver=gpu.product.skuOver='105';
 gpu.product.name='GeForce RTX 5080';
 Object.assign(gpu.component.facts.graphicsCardSpecifications.value,
   {gpu:'GeForce RTX 5080',memoryGB:16,dimensions:{lengthMm:315},recommendedPsuW:850});
 gpu.offer={...gpu.offer,price:1100000,days:2,supplier:'REMOTE',local:false};
 psu.skuOver=psu.product.skuOver='107';
 psu.component.facts.powerSupplySpecifications.value.ratedPowerW=850;
 psu.offer={...psu.offer,price:85000,days:2,supplier:'REMOTE',local:false};
 f.rows.push(fast,gpu,large,psu);
 f.parts.push({skuOver:fast.skuOver,quantity:1});
 f.data.getOperations=()=>({assembly_workdays:1,branches:[target,{code:'REMOTE',city:'Алматы',active:true}],
   routes:[{from_branch:'REMOTE',to_branch:target.code,workdays:2}]});
 const request={...f.body,city:'Павлодар',purpose:'Для игр',tasks:'Cyberpunk 2077 и S.T.A.L.K.E.R. 2',budget:1700000};
 const local=calculateBuildResponse({...request,buildEngine:'local'},f.data);
 const ai=await calculateAiBuildResponse(request,{organizationId:1,loadData:async()=>f.data,
   providerFactory:o=>o.decisionAuditMode?async()=>({accepted:true,findings:[]}):reviewedProvider(f)});
 for(const result of [local,ai]){
  assert.equal(result.status,200,JSON.stringify(result.payload));
  const main=result.payload.build;
  const upgrade=main.variants?.find(offer=>offer.offerRole==='performance');
  assert.ok(upgrade,JSON.stringify(main));
  assert.ok([gpu,large,psu].every(row=>upgrade.parts.some(part=>part.skuOver===row.skuOver)));
  assert.equal(upgrade.parts.find(part=>part.category==='Процессоры').skuOver,main.parts.find(part=>part.category==='Процессоры').skuOver);
  assert.ok(upgrade.total<=request.budget&&upgrade.readyDate>main.readyDate);
 }
});

test('the graphics-first upgrade finds a cheaper card of the same class and fits an affordable X3D',()=>{
 const {calculateBuildResponse}=require('../tools/preview-app.cjs');
 const f=fixture(),target=f.data.getBranches()[0];
 target.city='Павлодар';
 const remote=(row,price,days=2)=>({...row.offer,price,days,supplier:'REMOTE',local:false});
 const baseline=f.rows.find(row=>row.category==='Процессоры');
 baseline.component.facts.processorSpecifications.value.totalCacheMB=38;
 f.rows.find(row=>row.category==='Оперативная память').offer.quantity=2;
 const fast=createBuildFixture().getBuildCandidates().find(row=>row.product.name==='GeForce RTX 5070');
 const cpu=structuredClone(baseline), premiumCpu=structuredClone(baseline);
 for(const [row,id,model,cores,price] of [[cpu,'221','AMD Ryzen 5 7500X3D',6,110000],
   [premiumCpu,'222','AMD Ryzen 7 9800X3D',8,500000]]){
   row.skuOver=row.product.skuOver=id;
   row.product.name=row.component.officialModel=model;
   Object.assign(row.component.facts.processorSpecifications.value,{cores,threads:cores*2,totalCacheMB:104});
   row.offer=remote(row,price);
 }
 const gpu=structuredClone(fast), premiumGpu=structuredClone(fast);
 for(const [row,id,price,days] of [[gpu,'223',800000,3],[premiumGpu,'224',1050000,2]]){
   row.skuOver=row.product.skuOver=id;
   row.product.name='GeForce RTX 5080';
   Object.assign(row.component.facts.graphicsCardSpecifications.value,{gpu:'GeForce RTX 5080',memoryGB:16,recommendedPsuW:850});
   row.offer=remote(row,price,days);
 }
 const psu=structuredClone(f.rows.find(row=>row.category==='Блоки питания'));
 psu.skuOver=psu.product.skuOver='225';
 psu.component.facts.powerSupplySpecifications.value.ratedPowerW=850;
 psu.offer=remote(psu,85000);
 f.rows.push(fast,cpu,premiumCpu,gpu,premiumGpu,psu);
 f.data.getOperations=()=>({assembly_workdays:1,branches:[target,{code:'REMOTE',city:'Алматы',active:true}],
   routes:[{from_branch:'REMOTE',to_branch:target.code,workdays:2}]});
 const request={...f.body,city:'Павлодар',purpose:'Для игр',tasks:'Cyberpunk 2077 и S.T.A.L.K.E.R. 2',budget:1250000,buildEngine:'local'};
 const result=calculateBuildResponse(request,f.data);
 assert.equal(result.status,200,JSON.stringify(result.payload));
 const alternative=result.payload.build.variants?.find(offer=>offer.offerRole==='performance');
 assert.ok(alternative,JSON.stringify(result.payload.build));
 assert.ok([cpu,gpu].every(row=>alternative.parts.some(part=>part.skuOver===row.skuOver)),JSON.stringify(alternative.parts));
 assert.ok(alternative.total<=request.budget);
});

test('mixed office and games use the same storage and GPU policy throughout catalogue recovery and audit',async()=>{
 for(const [tasks,purpose,gpu] of [['для 1с и игр, типа fm2016','Для офиса',false],['CS2, Dota 2, Word, Excel','Для игр',true]]){
  const f=fixture();
  if(gpu)f.rows.push(...createBuildFixture().getBuildCandidates().filter(r=>r.category==='Видеокарты'));
  const disk=f.rows.find(r=>r.category.startsWith('Твердотельные'));
  disk.component.facts.solidStateDriveSpecifications.value.capacityGB=512;
  const body={...f.body,tasks,purpose,queuePolicy:'ai_required',budget:gpu?240000:300000,conversation:[{role:'user',text:tasks}]};
  const calls=[],logs=[];
  const result=await productionCalculate(body,{organizationId:1,loadData:async()=>f.data,callsUsed:2,onDiagnostic:d=>logs.push(d),
   providerFactory:()=>async input=>{
    calls.push(input.wishAudit);
    const {options}=JSON.parse(input.input[0].content);
    assert.ok(options.length>=1&&options.length<=2);
    return {choice:0,reason:'Подходит',findings:[{wish:tasks,priority:'required',interpretation:tasks,
     checks:Object.fromEntries(options.map((_,i)=>['v'+i,{status:'met',evidence:'Состав проверен'}]))}]};
   }});
  assert.equal(result.status,200,JSON.stringify([result.payload.error,logs.map(l=>[l.code,l.reason,l.reasons])]));
  assert.equal(result.payload.build.parts.some(p=>p.category==='Видеокарты'),gpu);
  assert.equal(result.payload.build.parts.some(p=>p.skuOver===disk.skuOver),true);
  assert.deepEqual(calls,[true]);
  assert.equal(result.payload.wishAudit.state,'reviewed');
  assert.equal(!!result.payload.build.minimumEstimate,gpu);
 }
});
test('mixed workload conserves named GPU requirements and unknown game storage',()=>{
 const {resolveRequirements}=require('../tools/requirement-profile.cjs');
 const policy=(text,prefs)=>resolveRequirements({purpose:'Для офиса',partPreferences:prefs,tasks:text});
 assert.ok(policy('Для 1С и игр, например Football Manager 2016.').integrated);
 assert.equal(policy('1С и FM2016',{workloadGpu:{mode:'required'}}).integrated,false);
 assert.equal(policy('1С и FM2016, Rust').minSsdGB,1000);
 assert.equal(policy('1С и FM2016, Rust').integrated,false);
 assert.equal(policy('1С и CS2').integrated,false);
 assert.equal(policy('1С без игр').gaming,false);
});

test('last model call can still size both platforms without another audit',async()=>{
 const {data,body}=fixture();
 const rows=createBuildFixture().getBuildCandidates();
 const disk=structuredClone(rows.find(r=>r.category.includes('SSD')));
 disk.skuOver=disk.product.skuOver='997';
 disk.component.facts.solidStateDriveSpecifications.value.capacityGB=2000;
 disk.offer.price+=35000;
 disk.product.name='NVMe 2 TB';
 rows.push(disk);
 data.getBuildCandidates=()=>rows;
 const tasks='Хочу играть и стримить игровой процесс на YouTube';
 const request={...body,tasks,purpose:'Для игр',budget:null,partPreferences:{skus:{},minimumCost:true,
   gamingResolution:'1080p'},queuePolicy:'ai_required',conversation:[{role:'user',text:tasks}]};
 let calls=0;
 const out=await productionCalculate(request,{organizationId:1,callsUsed:2,loadData:async()=>data,
   providerFactory:()=>async input=>{
     calls++;
     const {options}=JSON.parse(input.input[0].content);
     return {choice:0,reason:'ok',resourceUpgrade:{memoryGB:32,ssdGB:2000,vramGB:0,cores:0},
       findings:[{wish:tasks,priority:'required',interpretation:tasks,
         checks:Object.fromEntries(options.map((_,i)=>['v'+i,{status:'met',evidence:'ok'}]))}]};
   }});
 assert.equal(calls,1);
 assert.equal(out.status,200);
 const offers=[out.payload.build,...(out.payload.build.variants||[])];
 assert.equal(offers.length,2);
 for(const offer of offers){
   assert.ok(offer.parts.some(p=>p.skuOver==='997'),JSON.stringify(offer.parts.map(p=>p.name)));
   assert.equal(offer.total,offer.parts.reduce((s,p)=>s+p.price,0));
   assert.equal(offer.pickupOptions[0].total,offer.total);
 }
});
test('4K editing has a soft 2 TB goal unless customer selected storage',()=>{
 const {resolveRequirements}=require('../tools/requirement-profile.cjs');
 const req={purpose:'Для работы и творчества',tasks:'монтирую в да винчи с трех камер в 4к'};
 assert.equal(resolveRequirements(req).resourceTargets.ssdGB,2000);
 assert.ok(resolveRequirements(req).minSsdGB<2000);
 assert.equal(resolveRequirements({...req,partPreferences:{ssdCapacityGB:1000}}).resourceTargets.ssdGB,0);
});
test('resource advice never overrides price, stock or an explicit part selection',async()=>{
 const {fitResources}=require('../tools/resource-fit.cjs');
 const {rows,body}=fixture();
 const disk=rows.find(r=>r.category.includes('SSD'));
 const bigger=structuredClone(disk);
 bigger.skuOver='998';
 bigger.component.facts.solidStateDriveSpecifications.value.capacityGB=2000;
 rows.push(bigger);
 const base={total:490000,warnings:[],parts:[{category:disk.category,quantity:1,skuOver:disk.skuOver}]};
 let calls=0;
 const fit=request=>fitResources(base,{rows,targets:{ssdGB:2000},request,quote:async parts=>{
   calls++;return {...base,parts,total:500001};
 }});
 assert.equal(await fit(body),base);
 assert.equal(calls,1);
 assert.equal(await fit({...body,partPreferences:{skus:{[disk.category]:disk.skuOver}}}),base);
 bigger.offer.quantity=0;
 assert.equal(await fit(body),base);
 assert.equal(calls,1);
});
test('automatic earliest slot yields to resource fit, explicit urgency does not',async()=>{
 const {fitResources}=require('../tools/resource-fit.cjs');
 const {rows,body}=fixture();
 const disk=rows.find(r=>r.category.includes('SSD'));
 const bigger=structuredClone(disk);
 bigger.skuOver='998';
 bigger.component.facts.solidStateDriveSpecifications.value.capacityGB=2000;
 rows.push(bigger);
 const base={total:400000,warnings:[],readyDate:'2027-01-01',offerRole:'earliest',
   deliveryPriority:{readyBy:'2027-01-01',branchCode:'PAV'},
   parts:[{category:disk.category,quantity:1,skuOver:disk.skuOver}]};
 const fit=request=>fitResources(base,{rows,targets:{ssdGB:2000},request,
   quote:async parts=>({...base,parts,total:450000,readyDate:'2027-01-02'})});
 const next=await fit(body);
 assert.equal(next.parts[0].skuOver,'998');
 assert.equal(next.deliveryPriority.readyBy,next.readyDate);
 assert.equal(await fit({...body,partPreferences:{urgent:true}}),base);
 assert.equal(await fit({...body,deliveryDeadline:'2027-01-01'}),base);
});

for(const status of ['met','unknown'])test('conditional budget keeps both audited prices for '+status,async()=>{
 const {data,body}=fixture();
 const rows=createBuildFixture().getBuildCandidates();
 data.getBuildCandidates=()=>rows;
 const tasks='Игры Fortnite';
 const request={...body,tasks,purpose:'Для игр',budget:450000,partPreferences:{skus:{},gamingResolution:'1080p'},
  queuePolicy:'ai_required',buildEngine:'ai',conversation:[{role:'user',text:'Игры Fortnite, бюджет 450 тысяч, если есть за что доплатить, то до 550 потяну'}]};
 const events=[];
 const out=await productionCalculate(request,{organizationId:1,loadData:async()=>data,onDiagnostic:e=>events.push(e),
  providerFactory:()=>async input=>{
    if(!input.wishAudit)return {order:[0],upgrades:[]};
    const {options}=JSON.parse(input.input[0].content);
    return {choice:0,reason:'Проверено',findings:[{wish:tasks,priority:'required',interpretation:tasks,
      checks:Object.fromEntries(options.map((_,i)=>['v'+i,{status,evidence:'Нет данных о мониторе'}]))}]};
  }});
 const main=out.payload.build,alt=main?.variants?.[0];
 assert.ok(main?.total<=450000&&alt?.optionalBudget===550000&&alt.total>450000&&alt.total<=550000,
  JSON.stringify([main?.total,alt?.total,out.payload.error,events]));
 assert.ok(alt.wishesChecked);
});

for(const purpose of ['Для работы и творчества','Для игр','Для офиса'])test('provider failure preserves catalogue quote and issue for '+purpose,async()=>{
 const {body,data}=fixture();
 data.getBuildCandidates=()=>createBuildFixture().getBuildCandidates();
 const tasks='Монтаж видео в 4К и игры Fortnite';
 const out=await productionCalculate({...body,purpose,tasks,queuePolicy:'ai_required',buildEngine:'ai',
  conversation:[{role:'user',text:tasks}]},{organizationId:1,hybrid:true,initialData:data,
  catalogRecoveryIssue:{reason:'ai_provider_unavailable',phase:'selection'},providerFactory:()=>assert.fail('no paid retry')});
 assert.equal(out.status,200,JSON.stringify(out.payload).slice(0,200));
 assert.ok(out.payload.build.catalogFallback);
 assert.equal(out.payload.calculationIssue.reason,'ai_provider_unavailable');
});

test('a recommended SSD does not create a false shortfall during catalog recovery',async()=>{
 const {body,data,rows}=fixture();
 const disk=structuredClone(rows.find(r=>r.category.includes('SSD')));
 disk.product.skuOver=disk.skuOver='850';
 disk.component.facts.solidStateDriveSpecifications.value.capacityGB=2000;
 disk.offer.price=350000;
 rows.push(disk);
 const req={...body,budget:300000,queuePolicy:'ai_required',buildEngine:'ai',tasks:'Монтаж видео в 4К',partPreferences:{skus:{}}};
 const run=budget=>productionCalculate({...req,budget},{organizationId:1,initialData:data,
   catalogRecoveryIssue:{reason:'ai_provider_unavailable',phase:'selection'}});
 const first=(await run(300000)).payload.build;
 assert.ok(first?.total<=300000);
 const low=(await run(100000)).payload.build;
 assert.equal(low.budgetDeficit,first.total-100000);
});

test('primary editing and secondary gaming combine CPU and storage without changing GPU or pinned parts',()=>{
 const {data,body}=fixture();
 const rows=createBuildFixture().getBuildCandidates();
 data.getBuildCandidates=()=>rows;
 const branch=data.getBranches()[0];
 const parts=rows.filter(r=>r.skuOver!=='5').map(r=>({skuOver:r.skuOver,category:r.category,quantity:1,price:r.offer.price}));
 function add(i,sku,name,price,values){
   const r=structuredClone(rows[i]);
   r.product.skuOver=r.skuOver=sku;r.product.name=r.component.officialModel=name;
   r.offer.price=price;Object.assign(Object.values(r.component.facts)[0].value,values);
   rows.push(r);
 }
 add(0,'20','AMD Ryzen 7 7700',80000,{cores:8,threads:16});
 add(5,'21','NVMe 2 TB',65000,{capacityGB:2000});
 add(7,'22','Case B',29000,{});
 const tasks='Монтаж видео 4К, иногда игры';
 const profile={version:1,tasks:[{application:'premiere',priority:'primary',operation:'interactive',complexity:'heavy'},
   {application:'gaming',priority:'secondary',operation:'interactive',complexity:'basic'}]};
 const total=parts.reduce((s,p)=>s+p.price,0);
 const primary={...body,tasks,purpose:'Для работы и творчества',parts,total,budget:total+5000,optionalBudget:total+100000};
 const run=skus=>{
   const request={...primary,partPreferences:{workloadProfile:profile,skus}};
   return require('../tools/optional-budget.cjs').upgrade(primary,request,{data,branch,request,organizationId:1});
 };
 const alt=run({});
 assert.equal(alt?.total,total+65000);
 for(const sku of ['20','21','4'])assert.ok(alt.parts.some(p=>p.skuOver===sku));
 assert.equal(run({'Процессоры':'1'}).total,total+35000);
 require('../tools/case-quote-options.cjs').restoreCaseChoices(alt,{organizationId:1,branch,data,request:primary});
 assert.equal(alt.caseOptions?.[0].total,alt.total-1000);
 assert.equal(alt.caseOptions[0].caseAppearance.sku,'22');
 assert.equal(alt.caseOptions[0].optionalBudget,alt.optionalBudget);
 rows[1].component.facts.motherboardSpecifications.value.chipset='A620A';
 add(1,'23','Board B',55000,{chipset:'B650'});
 const paired=run({});
 assert.equal(paired.total,total+70000);
 for(const sku of ['20','21','23','4'])assert.ok(paired.parts.some(p=>p.skuOver===sku));
});

test('skipping task questions is not a hardware restriction when only a minimum fits',async()=>{
 const {data,body}=fixture();
 const rows=createBuildFixture().getBuildCandidates();
 const cheap=structuredClone(rows[3]);
 cheap.skuOver=cheap.product.skuOver='222';
 cheap.offer.price=50000;
 cheap.component.facts.graphicsCardSpecifications.value.dimensions.lengthMm=590;
 data.getBuildCandidates=()=>[...rows,cheap];
 for(const text of ['Без уточнений','Сразу к расчёту','Не знаю, подберите сами','На усмотрение специалиста']){
   const conversation=[{role:'user',text},{role:'assistant',text:'Учёл Ваши ответы.'}];
   const out=await productionCalculate({...body,tasks:text,purpose:'Для игр',budget:300000,
     cpu:'На усмотрение специалиста',buildEngine:'ai',queuePolicy:'ai_required',conversation},
     {organizationId:1,loadData:async()=>data,providerFactory:()=>assert.fail('no selection for shortfall')});
   assert.equal(out.status,200,JSON.stringify(out.payload.reasons));
   const b=out.payload.build;
   assert.ok(b.overBudget&&b.minimumEstimate&&b.parts.length);
   assert.equal(b.total,390000);
   assert.equal(b.budgetDeficit,b.total-300000);
   assert.equal(conversation[0].text,text);
 }
});
for(const purpose of ['Для игр','Для офиса','Для работы и творчества']){
 test('skip preserves earlier constraints and mixed replies for '+purpose,async()=>{
   const {data,body}=fixture();
   for(const replies of [['Нужно минимум 256 ГБ оперативной памяти','Без уточнений'],
     ['Без уточнений, нужно минимум 256 ГБ оперативной памяти']]){
     const out=await productionCalculate({...body,purpose,tasks:'',budget:300000,
       constraints:[{part:'ram',model:'',minimum:256}],
       buildEngine:'ai',queuePolicy:'ai_required',conversation:replies.map(text=>({role:'user',text}))},
       {organizationId:1,loadData:async()=>data,providerFactory:()=>assert.fail('no suitable RAM')});
     assert.equal(out.payload.error,'requirements_unmet');
     assert.match(out.payload.reasons.join(' '),/256/);
   }
 });
}
