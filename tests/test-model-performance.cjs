'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {cpuModel}=require('../tools/model-identity.cjs');
const {gpuAssessment,gpuEvidence,gpuReferenceEvidence,gpuRankingValue,gpuResolutionReferenceFps,cpuEvidence,buildGameBenchmark}=require('../tools/performance-evidence.cjs');

test('CS2 results stay visible without overriding the multi-game GPU ranking',()=>{
  const rx={gpu:'Radeon RX 9070 XT',memoryGB:16};
  const rtx={gpu:'GeForce RTX 5070 Ti',memoryGB:16};
  const a=gpuEvidence(rx,'кс2','1440p'),b=gpuEvidence(rtx,'CS2','1440p');
  assert.equal(a.gameBenchmark.averageFps,434.4);
  assert.equal(a.gameBenchmark.onePercentLow,247);
  assert.equal(a.gameBenchmark.testCpu,'Ryzen 7 9800X3D');
  assert.ok(a.rankingFps<b.rankingFps);
  assert.ok(gpuRankingValue(a)<gpuRankingValue(b));
  assert.equal(gpuRankingValue(a),gpuRankingValue(gpuEvidence(rx,'','1440p')));
  assert.equal(gpuEvidence(rx,'CS2').gameBenchmark.averageFps,619.9);
  assert.ok(gpuRankingValue(gpuEvidence(rx,'CS2','4K'))<gpuRankingValue(gpuEvidence(rtx,'CS2','4K')));
  assert.equal(gpuEvidence(rx,'CS2 и Cyberpunk 2077','1440p').gameBenchmark,undefined);
  assert.equal(gpuEvidence(rx,'CS2, другая игра','1440p').gameBenchmark,undefined);
  const rx8={gpu:'Radeon RX 9060 XT',memoryGB:8};
  assert.equal(gpuEvidence(rx8,'CS2','1080p').rankingFps,93.2);
  const measured=buildGameBenchmark([{category:'Видеокарты',skuOver:'rx8'}],
    [{skuOver:'rx8',component:{facts:{graphicsCardSpecifications:{value:rx8}}}}],
    {purpose:'Для игр',tasks:'CS2',partPreferences:{gamingResolution:'1080p'}});
  assert.equal(measured.averageFps,371.8);
  assert.equal(gpuEvidence({gpu:'Radeon RX 9060 XT',memoryGB:16},'CS2','1080p').gameBenchmark.averageFps,374.2);
  assert.equal(gpuEvidence({gpu:'Radeon RX 6700 XT',memoryGB:12},'CS2','1440p').gameBenchmark,undefined);
  const {comparableFactFields}=require('../tools/ai-build-decision.cjs');
  const card=gaming=>({category:'Видеокарты',performance:{gaming}});
  assert.ok(comparableFactFields(card(a),card(b)).includes('performance.gaming.gameBenchmark.averageFps'));
  assert.ok(!comparableFactFields(card(a),card(gpuEvidence(rtx,'CS2','1080p'))).includes('performance.gaming.gameBenchmark.averageFps'));
});
const {buildPc}=require('../tools/pc-builder.cjs');
const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');


test('the expanded GPU rating matches exact desktop models and VRAM at each resolution',()=>{
  const card=(gpu,memoryGB)=>({gpu,memoryGB});
  const rtx3050=card('GeForce RTX 3050',8);
  const rtx5060=card('GeForce RTX 5060',8);
  const rx6600=card('Radeon RX 6600',8);
  const entry=gpuEvidence(rtx3050,'Fallout 4','1080p');
  assert.equal(entry.source,'Tom’s Hardware');
  assert.equal(entry.rankingFps,44.6);
  assert.equal(gpuEvidence(card(rtx3050.gpu,6),'','1080p').rankingFps,82);
  assert.equal(gpuEvidence(card(rtx3050.gpu,4),'','1080p'),null);
  assert.equal(gpuEvidence(rx6600,'','1440p').rankingFps,24.8);
  assert.equal(gpuEvidence(card('GeForce RTX 3060',12),'','4K').rankingFps,22.2);
  assert.equal(gpuEvidence(card('GeForce RTX 3060',8),'','1080p'),null);
  assert.ok(gpuRankingValue(gpuEvidence(rx6600))>gpuRankingValue(entry));
  assert.equal(gpuRankingValue(gpuReferenceEvidence('RTX 5060')),gpuRankingValue(gpuEvidence(rtx5060)));
  const fallback=gpuEvidence(card('Radeon RX 7900 GRE',16),'','1080p');
  assert.equal(fallback.source,'ComputerBase');
  assert.match(fallback.metric,/^1440p /);
  assert.ok(gpuRankingValue(fallback)>gpuRankingValue(gpuEvidence(rtx5060)));
  assert.equal(gpuResolutionReferenceFps(gpuEvidence(rtx5060,'','1440p'),'1440p'),43.5);
  const qhd=gpuEvidence(card('GeForce RTX 4070 Ti',12),'','1440p');
  assert.ok(Math.abs(gpuResolutionReferenceFps(qhd,'1440p')-97.9*43.5/59.8)<1e-9);
  assert.equal(gpuResolutionReferenceFps(fallback,'1080p'),null);
});


test('older GPU measurements preserve their source and separate exact hardware variants',()=>{
  const gtx={gpu:'GeForce GTX 1650',memoryGB:4};
  const gddr5=gpuEvidence({...gtx,memoryType:'GDDR5'});
  const gddr6=gpuEvidence({...gtx,memoryType:'GDDR6'});
  assert.equal(gpuEvidence(gtx),null);
  assert.equal(gddr5.rankingFps,27);
  assert.equal(gddr6.rankingFps,28.8);
  assert.ok(gpuRankingValue(gddr5)<gpuRankingValue(gddr6));

  const rtx3050={gpu:'GeForce RTX 3050'};
  const six=gpuEvidence({...rtx3050,memoryGB:6});
  assert.equal(six.source,'ComputerBase');
  assert.ok(gpuRankingValue(six)<gpuRankingValue(gpuEvidence({...rtx3050,memoryGB:8})));
  assert.equal(gpuEvidence({...rtx3050,memoryGB:6},'','1440p'),null);

  const polaris={gpu:'Radeon RX 580',memoryGB:8};
  const standard=gpuEvidence(polaris);
  const cut=gpuEvidence({...polaris,gpu:'Radeon RX 580 2048SP'});
  assert.equal(standard.rankingFps,35.3);
  assert.equal(cut.source,'TechPowerNext');
  assert.equal(cut.rankingFps,58);
  assert.ok(Math.abs(gpuRankingValue(cut)-gpuRankingValue(gddr6)*58/64)<1e-9);
  assert.ok(gpuRankingValue(cut)<gpuRankingValue(standard));
  assert.equal(gpuEvidence(polaris,'','1440p').rankingFps,26);
  assert.equal(gpuEvidence({...polaris,memoryGB:4}),null);
});

test('skipping game details or leaving resolution unknown uses the same ranking as Full HD',()=>{
  const cheap={gpu:'GeForce RTX 5050',memoryGB:8};
  for(const resolution of [undefined,'unknown','1080p'])
    assert.equal(gpuEvidence(cheap,'',resolution).rankingFps,69.3);
  assert.equal(gpuEvidence(cheap,'','1440p').rankingFps,45.2);
  assert.equal(gpuEvidence(cheap,'Игры в QHD').rankingFps,45.2);
  assert.equal(gpuReferenceEvidence('RTX 5060').rankingFps,88.5);
  assert.equal(gpuReferenceEvidence('RTX 5060','unknown','Игры в QHD').rankingFps,59.8);
  const high={gpu:'GeForce RTX 5090',memoryGB:32};
  assert.match(gpuEvidence(high,'','4K').metric,/^4K /);
  assert.match(gpuEvidence(high,'Игры в 4K').metric,/^4K /);
});

test('a newly rated budget GPU can be picked in Full HD and exposed in the AI catalog',()=>{
  const data=createBuildFixture(),rows=data.getBuildCandidates('Алматы');
  const gpu=rows.find(row=>row.category==='Видеокарты');
  const affordable=structuredClone(gpu);
  affordable.skuOver=affordable.product.skuOver='6600';
  affordable.product.name=affordable.component.officialModel='Radeon RX 6600';
  affordable.component.facts.graphicsCardSpecifications.value.gpu='Radeon RX 6600';
  affordable.offer.price=90000;
  gpu.offer.price+=60000;
  rows.push(affordable);
  const localData={...data,getBuildCandidates:()=>structuredClone(rows)};
  for(const partPreferences of [{skus:{}},{skus:{},gamingResolution:'unknown'},{skus:{},gamingResolution:'1080p'}]){
    const result=buildPc({localData,city:'Алматы',purpose:'Для игр',budget:390000,cpu:'AMD',partPreferences});
    assert.equal(result.ok,true);
    assert.equal(result.build.overBudget,false);
    assert.equal(result.build.parts.find(p=>p.category==='Видеокарты').skuOver,'6600');
  }
  const {createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
  const session=createAiCatalogSession({localData:{getBuildCandidates:()=>rows},organizationId:1,city:'Алматы',
    request:{city:'Алматы',purpose:'Для игр',cpu:'AMD',budget:390000,partPreferences:{skus:{}}}});
  const card=session.details({skus:['6600']}).items[0];
  assert.equal(card.performance.gaming.source,'Tom’s Hardware');
  assert.equal(card.performance.gaming.rankingFps,51.9);
});


test('customer FPS comparisons use reported values and skip results from different test charts',()=>{
  const {verifiedGamingDetails}=require('../tools/catalog-build-options.cjs');
  const category='Видеокарты';
  const row=(skuOver,gpu,memoryGB)=>({skuOver,category,
    component:{facts:{graphicsCardSpecifications:{value:{gpu,memoryGB}}}}});
  const index=new Map([row('1','GeForce RTX 5060',8),row('2','GeForce RTX 5050',8),row('3','Radeon RX 7900 GRE',16)]
    .map(entry=>[entry.skuOver,entry]));
  const main={parts:[{category,skuOver:'1'}]};
  const request={purpose:'Для игр',partPreferences:{gamingResolution:'1080p'}};
  const result=verifiedGamingDetails(main,[{category,skuOver:'2'}],index,request);
  assert.match(result.join(' '),/Tom’s Hardware \(1080p\).*видеокарты — 69,3 FPS против 88,5 FPS/);
  assert.deepEqual(verifiedGamingDetails(main,[{category,skuOver:'3'}],index,request),[]);
});

test('exact chip identity ignores packaging but preserves CPU suffix and GPU VRAM',()=>{
  assert.equal(cpuModel('Процессор Intel Core i5-12600KF BOX','Intel'),'Intel Core i5 12600KF');
  assert.equal(cpuModel('AMD Ryzen 5 7600X OEM','Intel'),null);
  assert.equal(cpuModel('AMD Ryzen 5 7600 + AMD Ryzen 7 7700','AMD'),null);
  assert.equal(cpuModel('AMD Ryzen 7 PRO 4750G OEM','AMD'),'AMD Ryzen 7 PRO 4750G');
  assert.equal(cpuEvidence({name:'AMD Ryzen 5 7600XYZ',manufacturer:'AMD'},{socket:'AM5',cores:6}),null);
  const known=gpuEvidence({gpu:' NVIDIA GeForce RTX 5070 ',memoryGB:12},'', '1440p');
  assert.ok(known);
  assert.equal(gpuEvidence({gpu:'GeForce RTX 5070',memoryGB:24}),null);
  assert.deepEqual(gpuAssessment({gpu:'AMD Radeon AI PRO R9700',memoryGB:32}),{
    model:'Radeon AI PRO R9700',family:'radeon_ai_pro',memoryGB:32,status:'not_evaluated',label:'Производительность не оценена',score:null});
});

function fixture(){
  const data=createBuildFixture(), rows=data.getBuildCandidates('Алматы');
  const card=structuredClone(rows.find(r=>r.category==='Видеокарты'));
  card.skuOver=card.product.skuOver='9700';card.product.name='Radeon AI PRO R9700';
  card.component.facts.graphicsCardSpecifications.value.gpu='Radeon AI PRO R9700';
  card.component.facts.graphicsCardSpecifications.value.memoryGB=32;card.offer.price=1311304;
  rows.push(card);
  return {...data,getBuildCandidates:()=>structuredClone(rows)};
}
const options={city:'Алматы',cpu:'AMD',purpose:'Для работы и творчества',budget:1250000,
  partPreferences:{skus:{},workloadGpu:{mode:'required',minVramGB:8,technology:null}}};
test('unrated R9700 no longer excludes compatible in-budget RTX cards for creative work',()=>{
  const result=buildPc({...options,localData:fixture()});
  assert.equal(result.ok,true);assert.equal(result.build.overBudget,false);
  assert.notEqual(result.build.parts.find(p=>p.category==='Видеокарты').skuOver,'9700');
  assert.equal(result.build.gpuAssessment.status,'not_evaluated');
  assert.equal(result.build.gpuAssessment.score,null);
  assert.ok(result.build.warnings.some(w=>w.includes('оптимальность')));
});
test('explicit unrated GPU is allowed with warning without inventing test scores',()=>{
  const result=buildPc({...options,localData:fixture(),purpose:'Для игр',budget:2000000,
    partPreferences:{skus:{'Видеокарты':'9700'}}});
  assert.equal(result.ok,true);
  assert.equal(result.build.gpuAssessment.status,'not_evaluated');
  assert.equal(result.build.performanceEvidence,undefined);
});
test('unrated CPU cannot win automatic game selection by core count; explicit choice can be checked',()=>{
  const data=fixture(),rows=data.getBuildCandidates('Алматы');
  const cpu=rows.find(r=>r.category==='Процессоры');
  cpu.product.name=cpu.component.officialModel='AMD Ryzen 9 9999X';cpu.component.facts.processorSpecifications.value.cores=16;
  for(const row of rows.filter(r=>r.category==='Материнские платы'))row.component.facts.motherboardSpecifications.value.chipset='AMD X670';
  const localData={...data,getBuildCandidates:()=>structuredClone(rows)};
  // Remove other processors so there is no measured alternative.
  const onlyUnknown={...localData,getBuildCandidates:()=>structuredClone(rows.filter(r=>r.category!=='Процессоры'||r===cpu))};
  const automatic=buildPc({...options,localData:onlyUnknown,purpose:'Для игр'});
  assert.equal(automatic.code,'needs_review');
  const explicit=buildPc({...options,localData:onlyUnknown,purpose:'Для игр',partPreferences:{skus:{'Процессоры':cpu.skuOver}}});
  assert.equal(explicit.ok,true);
  assert.equal(explicit.build.cpuAssessment.score,null);
});
