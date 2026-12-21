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
