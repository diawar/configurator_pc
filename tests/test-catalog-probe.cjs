'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const pc=require('../tools/pc-builder.cjs');
const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
const {calculateAiBuildResponse}=require('../tools/ai-build-service.cjs');

test('editing video and gaming on a different monitor do not conflict, case color stays scoped',()=>{
  const {parseBuildIntake,buildResolutionMentions}=require('../app/build-intake.js');
  const {requestedColorScope}=require('../tools/build-color.cjs');
  const text='Играю в CS2. Занимаюсь монтажом видео в Premiere Pro, иногда приходится работать с 4К. Монитор уже есть, 2К 165 герц. Корпус хочу белый, со стеклом. Могу подождать ради более мощной сборки.';
  const profile=parseBuildIntake(text);
  assert.equal(profile.gamingResolution,'1440p');
  assert.ok(profile.tasks.includes('4К'));
  assert.equal(requestedColorScope(text),'case');
  assert.equal(requestedColorScope('Хочу полностью белую сборку, корпус хочу белый'),'strict');
  assert.equal(buildResolutionMentions('Играю в 4K. Монитор 2К.').length,2);
  assert.equal(buildResolutionMentions('Играю и монтирую в 4K. Монитор 2К.').length,2);
});

function setup(){
  const tasks='Игры CS2, Cyberpunk 2077, Stalker 2. Ещё монтирую в Premiere Pro. 32 ГБ оперативной памяти, SSD 1 ТБ. Белый корпус.';
  const branch={code:'PAV',source_label:'OVER PAV',city:'Павлодар',name:'Shop',kind:'branch',active:true};
  const rows=createBuildFixture().getBuildCandidates();
  const box=rows.find(r=>r.category==='Корпуса');
  box.product.name='White ARGB';
  Object.assign(box.component.facts.caseSpecifications.value,{color:'white',preinstalledFans:'front 3 x 120 mm and rear 1 x 120 mm'});
  const localData={getBuildCandidates:()=>rows,getBranches:()=>[branch],getRules:()=>[],getRulesVersion:()=> 'v1',
    getPaymentPricing:()=> 'p1',getOperations:()=>({branches:[branch],routes:[],version:1})};
  const body={tasks,city:branch.city,purpose:'Для игр',cpu:'На усмотрение специалиста',budget:900000,
    budgetPayment:'installment',queuePolicy:'ai_required',buildEngine:'ai',conversation:[{role:'user',text:tasks}],
    partPreferences:{skus:{},gamingResolution:'1440p',minMemoryGB:32,ssdCapacityGB:1000,colorPreference:'white',colorScope:'case'}};
  return {body,localData,rows,box};
}

test('only complete in-budget candidates can survive an interrupted delivery probe',()=>{
  const {body,localData,rows,box}=setup();
  for(let i=0;i<180;i++){
    const other=structuredClone(box);
    other.product.skuOver=other.skuOver=String(100+i);
    other.offer.price+=i+1;
    rows.push(other);
  }
  let checks=0;
  const result=pc.buildPc({...body,localData,seedProbe:{ceiling:body.budget,expired:()=>++checks>1}});
  assert.equal(checks,2);
  assert.ok(result.ok);
  assert.ok(result.build.total<=body.budget);
  assert.equal(result.build.parts.find(p=>p.category==='Корпуса').skuOver,box.skuOver);
  assert.ok(result.build.parts.find(p=>p.category==='Оперативная память').quantity>=2);
  for(const minimumCost of [false,true]){
    const stopped=pc.buildPc({...body,localData,partPreferences:{...body.partPreferences,minimumCost},
      seedProbe:{ceiling:body.budget,expired:()=>true}});
    assert.equal(stopped.code,'catalog_probe_limit');
    assert.equal(stopped.build,undefined);
  }
});

test('expired delivery and price probes still lead to selection and wish audit with the actual constraints',async t=>{
  const {body,localData,box}=setup();
  const phases=[],calls=[],stages=[];
  const real=pc.buildPc;
  t.mock.method(pc,'buildPc',opts=>real(opts.seedProbe?{...opts,seedProbe:{...opts.seedProbe,expired:()=>true}}:opts));
  const response=await calculateAiBuildResponse(body,{organizationId:1,hybrid:true,loadData:async()=>localData,
    onSearchStage:stage=>stages.push(stage),onDiagnostic:d=>phases.push(d.code),providerFactory:()=>async input=>{
      calls.push(input.wishAudit?'audit':'selection');
      if(!input.wishAudit)return {order:[0],upgrades:[]};
      const ctx=JSON.parse(input.input[0].content);
      return {choice:0,reason:'Проверено',findings:[{wish:'Белый корпус',priority:'required',interpretation:'Цвет корпуса',
        checks:Object.fromEntries(ctx.options.map((_,i)=>['v'+i,{status:'met',evidence:'Белый корпус'}]))}]};
    }});
  assert.equal(response.status,200,JSON.stringify([response.payload.error,phases]));
  assert.ok(pc.buildPc.mock.calls.some(call=>call.arguments[0].seedProbe));
  assert.deepEqual(calls,['selection','audit']);
  assert.ok(stages.includes('earliest_delivery')&&stages.includes('hybrid_candidates'));
  assert.deepEqual(stages.slice(-3),['selection','wish_audit','finalization']);
  const {build,wishAudit}=response.payload;
  assert.equal(wishAudit.state,'reviewed');
  assert.equal(build.parts.find(p=>p.category==='Корпуса').skuOver,box.skuOver);
  assert.ok(build.parts.find(p=>p.category==='Оперативная память').quantity>=2);
  assert.ok(build.total<=body.budget);
  assert.ok(!build.minimumEstimate);
});
