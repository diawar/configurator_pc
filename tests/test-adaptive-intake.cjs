'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createChatService}=require('../tools/corelab-ai.cjs');
const {nextBuildQuestion,intakeChoices}=require('../app/build-intake.js');
const {calculateAiBuildResponse}=require('../tools/ai-build-service.cjs');
const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
const message='Здравствуйте! Хочу системник собрать братишке у вас, но нужно максимально бюджетно))\nЧтобы были эти комплектующие:\n5060 8гб\n7500f\nDDR 5 (1x16 gb)\nОстально на ваше усмотрение (бюджетно только)';
const profile={city:'Алматы',purpose:'Для игр',tasks:'',budget:null,cpu:null,graphicsPreference:null};
const constraints=[{part:'cpu',model:'Ryzen 5 7500F',minimum:0},{part:'gpu',model:'RTX 5060',minimum:8},{part:'ram',model:'DDR5',minimum:16}];
const memoryLayout={modules:1,eachGB:16,type:'DDR5'};
test('94: explicit models and cheapest mode leave only the payment basis before calculation',async()=>{
 let calls=0;
 const chat=createChatService({config:()=>({}),minInterval:0,provider:async()=>{
  calls++;
  return {profile:{...profile,tasks:'Игровой ПК Ryzen 5 7500F RTX 5060 8 ГБ DDR5 1×16 ГБ'},tasksClear:false,reply:'В какие игры будете играть?',
    action:{kind:'clarify',platformSocket:null,changeRequest:null,constraints}};
 }});
 const response=await chat.chat({stage:'tasks',message,profile,buildEngine:'ai'});
 assert.equal(response.tasksClear,true);assert.equal(response.profile.cpu,'AMD');
 assert.deepEqual(response.partPreferences.memoryLayout,memoryLayout);
 assert.equal(response.partPreferences.gamingResolution,'1080p');
 assert.equal(nextBuildQuestion({...response.profile,partPreferences:response.partPreferences}),'build');
 const {sessionId,partPreferences}=response;
 const ready=await chat.chat({stage:'initial_build',message,profile:response.profile,selection:{cpu:'AMD',budget:null},sessionId,partPreferences,buildEngine:'ai'});
 const req={...ready.profile,sessionId,partPreferences:ready.partPreferences};
 assert.equal(chat.prepareQueuedBuild(req),true);assert.equal(calls,1);
 assert.deepEqual(chat.constraintsForBuild(req),constraints);
 assert.equal(chat.dialogueForBuild(req).length,2);
});
test('explicit memory layout is enforced for a minimum with and without a numeric limit',async()=>{
 const rows=createBuildFixture().getBuildCandidates();
 rows[0].product.name=rows[0].component.officialModel='AMD Ryzen 5 7500F';
 const ice=structuredClone(rows[3]);ice.skuOver=ice.product.skuOver='91';
 ice.component.facts.graphicsCardSpecifications.value.color='Белый';ice.offer.price-=1500;rows.push(ice);
 const low=structuredClone(rows[2]);low.skuOver=low.product.skuOver='77';low.offer.price=1;
 low.component.facts.memorySpecifications.value.capacityGB=8;rows.push(low);
 const branch={code:'PAV',source_label:'OVER PAV',city:'Алматы',name:'Shop',kind:'branch',active:true};
 const data={getBuildCandidates:()=>rows,getBranches:()=>[branch],getRules:()=>[],getRulesVersion:()=> 'v1',
   getOperations:()=>({branches:[branch],routes:[],version:1})};
 for(const budget of [null,200000]){
  let audited=0;
  const r=await calculateAiBuildResponse({...profile,cpu:'AMD',tasks:message,budget,buildEngine:'ai',queuePolicy:'ai_required',
    partPreferences:{skus:{},minimumCost:true,memoryLayout,gamingResolution:'1080p'},constraints,conversation:[{role:'user',text:message}]},
    {organizationId:1,initialData:data,loadData:async()=>data,providerFactory:()=>async input=>{
      assert.ok(input.wishAudit);audited++;
      const proof=JSON.parse(input.input[0].content);
      assert.equal(proof.budget,budget);
      assert.ok(proof.priceSearch.evaluated>=1);
      assert.equal(proof.priceSearch.lowestTotal,proof.options[0].total);
      return {choice:0,reason:'Подходит',findings:[{wish:'Одна планка',priority:'required',interpretation:'1×16',checks:{v0:{status:'met',evidence:'DDR5 16 ГБ × 1'}}}]};
    }});
  assert.equal(r.status,200,JSON.stringify(r.payload).slice(0,290));assert.equal(audited,1);
  const build=r.payload.build;
  assert.equal(build.parts.find(p=>p.category==='Видеокарты').skuOver,'91');
  const stats=r.payload.wishAudit.priceSearch;
  assert.equal(stats.considered,stats.evaluated+stats.pruned);
  assert.ok(stats.earlyCuts>=0&&stats.evaluated>=1);
  assert.equal(build.parts.find(p=>p.skuOver==='3')?.quantity,1);
  assert.equal(build.overBudget,!!budget);assert.equal(build.budget,budget||build.total);
 }
});
test('minimum cost compares a bare case plus both fans against factory cooling',()=>{
 const {buildPc}=require('../tools/pc-builder.cjs');
 const rows=createBuildFixture().getBuildCandidates();
 rows[1].component.facts.motherboardSpecifications.value.fanHeaders=2;
 const bare=structuredClone(rows[7]);bare.skuOver=bare.product.skuOver='18';
 Object.assign(bare.component.facts.caseSpecifications.value,{preinstalledFans:'0',fanMounts:['front 120 mm','rear 120 mm']});
 bare.offer.price=27000;rows.push(bare);
 for(const [skuOver,price] of [['19',1697],['20',1460]])rows.push({skuOver,category:'Охлаждение для корпусов ПК',
    product:{skuOver,name:'120 mm fan'},offer:{price,quantity:2,days:0,supplier:'OVER PAV',local:true},
    component:{facts:{caseFanSpecifications:{value:{size:'120 x 120 mm',connector:[{kind:'fan_pwm_4pin',count:1,current_a:0.2}]}}}}});
 const run=()=>buildPc({localData:{getBuildCandidates:()=>rows},city:'Алматы',cpu:'AMD',purpose:'Для игр',
    budget:700000,partPreferences:{skus:{},minimumCost:true}}).build;
 const first=run();
 assert.equal(first.parts.find(p=>p.skuOver==='20')?.quantity,2);
 assert.ok(first.parts.some(p=>p.skuOver==='18'));
 bare.offer.price=28000;
 const second=run();
 assert.ok(second.parts.some(p=>p.skuOver==='8'));
 assert.equal(second.total-first.total,80);
 assert.ok(second.searchStats.checked>=2);
});
test('explicit colour requirements still apply to minimum builds',()=>{
 const {colorIssue}=require('../tools/build-color.cjs');
 const gpu={category:'Видеокарты',product:{name:'RTX 5060 Ice'}};
 const pref={minimumCost:true};
 assert.equal(colorIssue(gpu,{color:'Белый'},[],pref,'бюджетно'),null);
 assert.equal(colorIssue(gpu,{color:'Белый'},[],pref,'без белого'),'white_not_requested');
 assert.equal(colorIssue(gpu,{color:'Чёрный'},[gpu.category],pref),'color_mismatch');
 assert.equal(colorIssue(gpu,{color:'Белый'},[],{}),'white_not_requested');
});
test('optional or ambiguous inputs do not force a layout or payment',()=>{
 assert.equal(intakeChoices('DDR5 1x16 или 2x8 GB').memory,null);
 assert.equal(intakeChoices('наличными или в рассрочку').budgetPayment,null);
 assert.equal(intakeChoices('в рассрочку').budgetPayment,'installment');
 assert.equal(intakeChoices('не самый дешевый').minimumCost,false);
});
test('108: a short AutoCAD 3D answer resolves the task without dropping other questions',async()=>{
 const tasks='CS2, Dota 2, Rust; AutoCAD';
 const repeat='В AutoCAD Вы моделируете в 3D или делаете тяжёлый рендеринг?';
 for(const extra of ['', ' Какой монитор будете подключать?']){
  const chat=createChatService({config:()=>({}),minInterval:0,provider:async()=>{
   return {profile:{...profile,city:'Павлодар',tasks},
    tasksClear:false,reply:repeat+extra,action:{kind:'clarify',platformSocket:null,changeRequest:null}};
  }});
  const first=await chat.chat({stage:'tasks',message:'Для кс2, дота,Раст Autocad',profile,buildEngine:'ai'});
  assert.equal(first.tasksClear,false);
  const answer=await chat.chat({stage:'tasks',message:'3д',profile:first.profile,sessionId:first.sessionId,
   partPreferences:first.partPreferences,buildEngine:'ai'});
  assert.equal(answer.tasksClear,!extra);
  if(extra)assert.ok(answer.reply.endsWith(extra.trim())&&!answer.reply.includes(repeat));
  assert.equal(answer.profile.tasks,tasks+'. 3D-моделирование в AutoCAD');
  if(!extra){
   const ready=await chat.chat({stage:'initial_build',message:'На усмотрение специалиста',
    profile:answer.profile,sessionId:answer.sessionId,partPreferences:answer.partPreferences,
    selection:{budget:300000,cpu:'На усмотрение специалиста'},buildEngine:'ai',queuePolicy:'ai_required'});
   assert.equal(ready.action.kind,'rebuild');
   assert.equal(ready.profile.tasks,answer.profile.tasks);
  }
 }
});
