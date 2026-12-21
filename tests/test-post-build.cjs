'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {buildPost}=require('../tools/post-build.cjs');
const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
const request={city:'Алматы',purpose:'Для игр',budget:450000};

test('the worker does not require the Mini App directory',()=>{
  const {spawnSync}=require('node:child_process');
  const run=spawnSync(process.execPath,['--permission','--allow-fs-read='+require('node:path').resolve(__dirname,'../tools'),
    require.resolve('../tools/post-build.cjs')],{
    input:JSON.stringify({...request,feed:{items:[],operations:{branches:[],routes:[]}}}),encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  assert.ok(JSON.parse(run.stdout).code);
});

test('editorial build uses the PC builder and keeps quantities without customer fields',()=>{
  const result=buildPost(createBuildFixture(),request);
  assert.equal(result.purpose,request.purpose);
  assert.ok(result.parts.some(p=>p.category==='Видеокарты'));
  assert.equal(result.parts.find(p=>p.category==='Оперативная память').quantity,2);
  for(const part of result.parts)
    assert.deepEqual(Object.keys(part).sort(),['category','name','quantity','skuOver']);
});

test('a price above the slot limit or an incomplete build cannot become a post',()=>{
  assert.equal(buildPost(createBuildFixture(),{...request,budget:1000}).code,'over_budget');
  assert.ok(!buildPost({getBuildCandidates:()=>[]},request).parts);
});

test('PSU floors and stricter system estimates apply before price ranking',()=>{
  const {eligible,requirements}=require('../tools/psu-policy.cjs');
  const gpu={recommendedPsuW:300};
  const psu={ratedPowerW:500,efficiencyCertification:'80 PLUS Standard'};
  assert.ok(eligible(null,{ratedPowerW:400},88));
  assert.ok(eligible(gpu,psu,88));
  assert.ok(!eligible(gpu,{...psu,ratedPowerW:400},88));
  assert.ok(!eligible(gpu,{ratedPowerW:650},88));
  assert.ok(!eligible({...gpu,boardPowerW:160},{...psu,ratedPowerW:650}));
  assert.deepEqual(requirements({recommendedPsuW:550,boardPowerW:165},90),{watts:600,grade:2});
  assert.deepEqual(requirements({recommendedPsuW:700,boardPowerW:250},120),{watts:750,grade:3});
  assert.deepEqual(requirements({recommendedPsuW:850,boardPowerW:450},260),{watts:982,grade:3});
  assert.equal(requirements({recommendedPsuW:1000,boardPowerW:350},90).watts,1000);
});
test('saved post candidates are checked individually with current catalogue data',()=>{
  const {checkPower}=require('../tools/post-build.cjs');
  const items=[['Процессоры',{cpu_ppt_w:88}],['Видеокарты',{gpu_recommended_psu_w:300,gpu_power_connectors:'8-pin'}],
    ['Блоки питания',{psu_power_w:400}],['Блоки питания',{psu_power_w:500,psu_efficiency_rating:'80 PLUS Standard',psu_pcie_8pin_count:1}]]
    .map(([category,attributes],i)=>({category,attributes,skuOver:String(i)}));
  const sets=[2,3,4].map(k=>[0,1,k].map(sku=>({sku:String(sku),quantity:1})));
  assert.deepEqual(checkPower(items,sets),[false,true,false]);
});
test('editorial builder can reduce SSD size but never power quality to fit budget',()=>{
  const rows=createBuildFixture().getBuildCandidates();
  const ssd=rows.find(r=>r.category.includes('SSD'));
  ssd.component.facts.solidStateDriveSpecifications.value.capacityGB=512;
  const localData={getBuildCandidates:()=>rows};
  assert.ok(buildPost(localData,request).parts);
  const psu=rows.find(r=>r.category==='Блоки питания');
  psu.component.facts.powerSupplySpecifications.value.efficiencyCertification='80 PLUS Standard';
  assert.ok(!buildPost(localData,request).parts);
});
