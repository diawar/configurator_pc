'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {resolveRequirements}=require('../tools/requirement-profile.cjs');
const {validateWorkload}=require('../tools/workload-profile.cjs');
const {calculateAiBuildResponse}=require('../tools/ai-build-service.cjs');
const {buildPc}=require('../tools/pc-builder.cjs');
const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
const need=(name,application='gaming',graphics='integrated',spaceGB=10,memoryGB=16,cpu='basic')=>
 ({name,application,graphics,spaceGB,memoryGB,cpu});
const profile=needs=>({version:1,needs,tasks:[...new Set(needs.map(n=>n.application))].map(application=>
 ({application,operation:'interactive',priority:'primary',complexity:'basic'}))});
const office=need('1С','office'),game=need('Football Manager 2016');
const uses163=[need('Word','office'),need('Excel','office'),need('CS2','gaming','dedicated',100),need('Dota 2','gaming','dedicated',80)];
const text163='Компьютер для офиса и игр. Днём работаю в Word, Excel и браузере, вечером играю в CS2 и Dota 2 в Full HD. Бюджет 240 000 ₸ в рассрочку. Процессор на усмотрение специалиста.';
const text164='для 1с и игр, типа fm2016';
const prefs=needs=>({skus:{},workloadProfile:profile(needs)});
const req=(tasks,needs,purpose='Для офиса')=>({tasks,purpose,partPreferences:needs?prefs(needs):{skus:{}}});
test('capture tiers survive varying AI estimates, paraphrases and local selection',()=>{
 const expected={memoryGB:32,cores:6,vramGB:8,ssdGB:1000};
 for(const memoryGB of [0,16,32]){
   const input=req('Играю в новую игру и стримлю на YouTube',[need('New title','gaming','dedicated',60,memoryGB)],'Для игр');
   const p=input.partPreferences.workloadProfile;
   p.resources={memoryGB,cores:4,vramGB:4,ssdGB:480};
   assert.deepEqual(resolveRequirements(input).resourceTargets,expected);
   p.liveEncoding=true;
   input.tasks='Игра и собственная трансляция';
   assert.deepEqual(resolveRequirements(input).resourceTargets,expected);
   p.resources.memoryGB=64;
   assert.equal(resolveRequirements(input).resourceTargets.memoryGB,64);
 }
 assert.deepEqual(resolveRequirements(req('Игры и стриминг',null,'Для игр')).resourceTargets,expected);
 for(const text of ['Играю и смотрю стримы','Играю без стриминга','Не буду стримить','Две игры по очереди']){
   assert.ok(resolveRequirements(req(text,null,'Для игр')).resourceTargets.memoryGB<32,text);
 }
});
test('concurrent rendering, office multitasking and sequential use have distinct resource tiers',()=>{
 const project=req('Одновременно работаю с проектом и рендерю',[need('App','other','dedicated',10,8,'heavy')],'Для работы и творчества');
 project.partPreferences.workloadProfile.tasks[0].operation='gpu_render';
 assert.equal(resolveRequirements(project).resourceTargets.memoryGB,32);
 assert.equal(resolveRequirements(req('Одновременно почта и много вкладок',[office])).resourceTargets.memoryGB,16);
 assert.equal(resolveRequirements(req('Днём офис, вечером игры',[office,game])).resourceTargets.memoryGB,16);
});
test('resource sizing works across purposes without requiring a particular application name',()=>{
 const data=createBuildFixture();
 const rows=data.getBuildCandidates();
 data.getBuildCandidates=()=>structuredClone(rows);
 const spec=rows.find(r=>r.category==='Оперативная память').component.facts.memorySpecifications.value;
 spec.capacityGB=8;
 for(const purpose of ['Для игр','Для работы и творчества','Для офиса']){
   const request=req('New app',[need('New app',purpose==='Для игр'?'gaming':purpose==='Для офиса'?'office':'other',
     purpose==='Для игр'?'dedicated':'integrated',10,8)],purpose);
   request.partPreferences.minimumCost=true;
   request.partPreferences.workloadProfile.resources={cores:6,memoryGB:32,ssdGB:1000,vramGB:purpose==='Для игр'?12:0};
   const result=buildPc({...request,city:'Алматы',cpu:'AMD',budget:1500000,localData:data});
   assert.ok(result.ok,JSON.stringify(result));
   const parts=result.build.parts;
   assert.equal(parts.find(p=>p.category==='Оперативная память').quantity,4);
   if(purpose==='Для игр')assert.match(parts.find(p=>p.category==='Видеокарты').name,/5070/);
   request.partPreferences.workloadProfile.resources.cores=16;
   const limited=buildPc({...request,city:'Алматы',cpu:'AMD',budget:1500000,localData:data});
   assert.equal(limited.build.parts.find(p=>p.category==='Оперативная память').quantity,4);
 }
});
test('identical workload, arbitrary wording, new titles and categories',()=>{
 for(const tasks of [text164,'Веду бухгалтерию в 1С, вечером запускаю FM2016','1С и Football Manager 2016 после работы']){
  for(const needs of [null,[office,game]]){
   const r=resolveRequirements(req(tasks,needs));
   assert.equal(r.requiresGpu,false,tasks);
   assert.equal(r.minSsdGB,480);
   assert.equal(r.minMemoryGB,16);
   assert.equal(r.useOfficePool,true);
  }
 }
 const variants=['1С, Arcade Run','I do accounting then play Arcade Run','Аркада и бухгалтерия'];
 for(const tasks of variants)for(const purpose of ['Для офиса','Для игр']){
  const r=resolveRequirements(req(tasks,[office,need('Arcade Run')],purpose));
  assert.equal(r.requiresGpu,false);
  assert.equal(r.minSsdGB,480);
  assert.equal(r.mixed,true);
 }
 for(const tasks of [text163,'Таблицы Excel, CS2 и Dota 2 после работы','После работы играю']){
  const r=resolveRequirements(req(tasks,uses163,'Для игр'));
  assert.equal(r.requiresGpu,true);
  assert.equal(r.minSsdGB,480);
 }
});
test('unknown and competing workloads, explicit wishes, hardware floors and duplicate names',()=>{
 const needs=[office,need('New game','gaming','unknown',0)];
 const r=resolveRequirements(req('1С и New game',needs));
 assert.equal(r.requiresGpu,true);
 assert.equal(r.minSsdGB,1000);
 const q=req('1С и FM2016',[office,game]);
 for(const rule of [{includeGpu:true},{workloadGpu:{mode:'required'}},{skus:{'Видеокарты':'78'}},{gamingResolution:'1440p'}])
  assert.ok(resolveRequirements({...q,partPreferences:{...q.partPreferences,...rule}}).requiresGpu);
 const high=resolveRequirements({...q,constraints:[{part:'ram',minimum:64},{part:'ssd',minimum:2000},{part:'gpu',minimum:8}]});
 assert.equal(high.minMemoryGB,64);
 assert.equal(high.minSsdGB,2000);
 assert.equal(high.requiresGpu,true);
 const unknown=resolveRequirements(req('1С и FM2016 + Cyberpunk 2077',[office,game]));
 assert.ok(unknown.requiresGpu);
 const many=resolveRequirements(req('Projects',[office,need('A','gaming','dedicated',150,32),need('B','gaming','dedicated',150),need('b','gaming','dedicated',150)]));
 assert.equal(many.estimatedSpaceGB,310);
 assert.equal(many.targetMemoryGB,32);
 assert.equal(many.minSsdGB,1000);
 const a=req('3D и игры',[need('Modeller','other'),game]);
 a.partPreferences.workloadProfile.tasks[0].operation='gpu_render';
 assert.ok(resolveRequirements(a).requiresGpu);
 assert.throws(()=>validateWorkload(profile([need('bad','gaming','integrated',-5)])));
 assert.throws(()=>validateWorkload(profile([need('bad','gaming','integrated',100,999)])));
 assert.throws(()=>validateWorkload(profile([need('bad','gaming','unsupported')])));
});
function buildFixture(isOffice){
 const city=isOffice?'Астана':'Павлодар',code=isOffice?'AS':'PAV';
 const branch={code,source_label:'OVER '+code,city,name:'Shop',kind:'branch',active:true};
 const rows=createBuildFixture().getBuildCandidates();
 const drive=rows.find(r=>r.category.startsWith('Твердотельные'));
 const small=structuredClone(drive);
 small.skuOver=small.product.skuOver='999';
 small.component.facts.solidStateDriveSpecifications.value.capacityGB=512;
 small.product.name='SSD 512GB';
 small.offer.price-=10000;
 rows.push(small);
 for(const row of rows)row.offer.supplier=branch.source_label;
 const data={getBuildCandidates:()=>rows,getBranches:()=>[branch],getRules:()=>[],getRulesVersion:()=> 'v1',
   getPaymentPricing:()=> 'p1',getOperations:()=>({branches:[branch],routes:[],version:1})};
 const body={city,cpu:isOffice?'AMD':'На усмотрение специалиста',budget:isOffice?250000:240000,
  budgetPayment:isOffice?'full':'installment',queuePolicy:'ai_required',buildEngine:'ai',
  ...req(isOffice?text164:text163,isOffice?[office,game]:uses163,isOffice?'Для офиса':'Для игр')};
 body.conversation=[{role:'user',text:body.tasks}];
 return {body,data,rows};
}
for(const isOffice of [false,true])test('queue, local engine, audit and exact recheck agree on profile '+(isOffice?'164':'163'),async()=>{
 const {body,data}=buildFixture(isOffice);
 const calls=[],seen=[],logs=[],stages={};
 const local=buildPc({...body,localData:data,partPreferences:{...body.partPreferences,minimumCost:true}});
 assert.ok(local.ok,JSON.stringify(local.reasons));
 const out=await calculateAiBuildResponse(body,{organizationId:1,hybrid:true,loadData:async()=>data,stages,
  onDiagnostic:d=>logs.push(d.code),providerFactory:()=>async input=>{
   calls.push(input.wishAudit?'audit':'selection');
   const ctx=JSON.parse(input.input[0].content);
   seen.push(ctx);
   if(!input.wishAudit)return {order:[0],upgrades:[]};
   return {choice:0,reason:'Проверено',findings:[{wish:body.tasks,priority:'required',interpretation:'Проверить задачи',
    checks:Object.fromEntries(ctx.options.map((_,i)=>['v'+i,{status:'met',evidence:'Подходит'}]))}]};
  }});
 assert.equal(out.status,200,JSON.stringify([out.payload.error,logs]));
 assert.deepEqual(calls,isOffice?['selection','audit']:['audit'],JSON.stringify({logs,stages}));
 assert.equal(seen[0].requirements.requiresGpu,!isOffice);
 assert.equal(seen[0].requirements.minSsdGB,480);
 assert.equal(seen[0].requestedPriceBasis,body.budgetPayment);
 assert.equal(out.payload.wishAudit.state,'reviewed');
 const build=out.payload.build;
 assert.equal(build.parts.some(p=>p.category==='Видеокарты'),!isOffice);
 assert.equal(build.parts.some(p=>p.skuOver==='999'),true);
 assert.equal(build.total,local.build.total);
 if(isOffice)assert.ok(build.total<=body.budget);
 else assert.equal(build.budgetDeficit,build.total-body.budget);
 const checked=await calculateAiBuildResponse({...body,partPreferences:out.payload.partPreferences,budget:build.total,
  proposalParts:build.parts.map(({skuOver,quantity})=>({skuOver,quantity}))},{organizationId:1,initialData:data,loadData:async()=>data});
 assert.equal(checked.status,200);
 assert.equal(checked.payload.build.total,build.total);
});

test('a verified minimum survives the original mixed game audit when only FPS evidence and funds are missing',async()=>{
 const {body,data}=buildFixture(false);
 const controls=[
  ['вечером играю в CS2 и Dota 2 в Full HD','Игры в Full HD, конкретный FPS и пресет не заданы.','unknown',
   'Есть дискретная видеокарта и 8 ГБ видеопамяти, но замеры в названных играх не предоставлены.'],
  ['Бюджет 240 000 ₸ в рассрочку.','Предельный бюджет','unmet','Сумма выше лимита.'],
  ['Компьютер для офиса и игр.','Общее назначение','unknown',
   'Офисная пригодность подтверждена. Пригодность для названных игр по имеющимся данным установить нельзя.']
 ];
 for(const extra of [null,['Только карта RTX 5090','Модель карты','unmet','Нет нужной модели.'],
    ['Тихий ПК','Акустика','unknown','Нет замеров шума.'],
    ['CS2 с нужными функциями','Поддержка','unknown','Нет замеров, видеокарта не поддерживает нужные функции.']]){
  let calls=0;
  const r=await calculateAiBuildResponse(body,{organizationId:1,hybrid:true,loadData:async()=>data,
   providerFactory:()=>async payload=>{
    calls++;
    const ctx=JSON.parse(payload.input[0].content);
    assert.equal(ctx.requirements.frameRateRequired,false);
    assert.equal(ctx.minimumEstimate,true);
    assert.equal(ctx.priceSearch.customerLimit,240000);
    return {choice:0,reason:'Проверка',findings:[...controls,...(extra?[extra]:[])].map(([wish,interpretation,status,evidence])=>({
      wish,interpretation,priority:'required',checks:{v0:{status,evidence}}}))};
   }});
  if(extra){
   assert.equal(r.status,422);
   assert.equal(r.payload.build,undefined);
   continue;
  }
  assert.equal(r.status,200,JSON.stringify(r.payload.error));
  assert.equal(calls,1);
  const {build,wishAudit,calculationIssue}=r.payload;
  assert.equal(build.total,wishAudit.priceSearch.lowestTotal);
  assert.equal(build.budget,body.budget);
  assert.equal(build.budgetDeficit,build.total-body.budget);
  assert.ok(build.budgetDeficit>0&&build.minimumEstimate&&build.overBudget);
  assert.ok(build.parts.some(p=>p.skuOver==='999'));
  assert.deepEqual(calculationIssue,{reason:'budget_too_low',phase:'wish_audit'});
  assert.deepEqual(wishAudit.findings.map(f=>f.status),['met_with_limitations','unmet','met_with_limitations']);
  assert.equal(build.preferenceNotes.length,1);
  assert.match(build.preferenceNotes[0],/FPS/);
 }
});

test('the same dialogue call produces the complete profile and the CPU button reuses it',async()=>{
 const {createChatService}=require('../tools/corelab-ai.cjs');
 for(const [text,needs,expected] of [[text164,[office,game],'not_required'],[text163,uses163,'required']]){
  const p={city:'Астана',purpose:'Для офиса',tasks:'',budget:null,cpu:null,graphicsPreference:null};
  let calls=0;
  const service=createChatService({config:()=>({}),minInterval:0,provider:async()=>{
   calls++;
   return {tasksClear:true,reply:'Учёл задачи.',profile:{...p,tasks:text},
    action:{kind:'answer',platformSocket:null,changeRequest:null,workloadProfile:profile(needs),
     workloadGpu:{mode:'required',minVramGB:0,technology:null}}};
  }});
  const response=await service.chat({profile:p,message:text,stage:'tasks'});
  assert.equal(response.partPreferences.workloadGpu.mode,expected);
  const second=await service.chat({stage:'initial_build',sessionId:response.sessionId,buildEngine:'ai',
   queuePolicy:'ai_required',message:'AMD',selection:{cpu:'AMD',budget:250000}});
  assert.equal(calls,1);
  assert.deepEqual(second.partPreferences.workloadProfile.needs,needs);
  assert.equal(second.partPreferences.workloadGpu.mode,expected);
  const stored=service.workloadForBuild({...second.profile,sessionId:response.sessionId});
  assert.deepEqual(stored.workloadProfile.needs,needs);
  assert.equal(stored.workloadGpu.mode,expected);
 }
});
test('mixed queue preserves mandatory hardware, never reports a false audit and limits calls',async()=>{
 const {body,data}=buildFixture(true);
 for(const fail of ['provider','audit-provider','rejection','incompatible']){
  const calls=[];
  const response=await calculateAiBuildResponse({...body,...(fail==='incompatible'?{constraints:[{part:'gpu',model:'RTX 5090',minimum:0}]}:{})},
   {organizationId:1,hybrid:true,loadData:async()=>data,providerFactory:()=>async input=>{
    calls.push(input.wishAudit);
    if(fail==='provider'||fail==='audit-provider'&&input.wishAudit)throw Error('ai_http_403');
    if(!input.wishAudit)return {order:[0],upgrades:[]};
    const {options}=JSON.parse(input.input[0].content);
    return {choice:0,reason:'Не подходит',findings:[{wish:'Требования к приложению',priority:'required',
     interpretation:'Проверить возможности',checks:Object.fromEntries(options.map((_,i)=>['v'+i,{status:'unmet',evidence:'Не подходит'}]))}]};
   }});
  assert.ok(calls.length<=3);
  if(fail==='provider'||fail==='audit-provider'){
   assert.ok(response.payload.build?.catalogFallback,JSON.stringify(response.payload.error));
   assert.ok(!response.payload.build.wishesChecked);
   assert.deepEqual(response.payload.calculationIssue,{reason:'ai_provider_unavailable',phase:fail==='provider'?'selection':'wish_audit'});
  }else{
   assert.equal(response.status,422);
   assert.equal(response.payload.build,undefined);
   if(fail==='incompatible')assert.equal(calls.length,0);
  }
 }
});
