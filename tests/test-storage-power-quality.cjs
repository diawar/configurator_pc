'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
const {createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
const {reviewInvestigation}=require('../tools/ai-review-investigation.cjs');
const {screenChoice}=require('../tools/ai-choice-disputes.cjs');
const {qualityFields,ssdCategory,psuCategory}=require('../tools/storage-power-quality.cjs');

test('editing storage floor applies to search, minimum estimates and exact proposals',()=>{
 const rows=createBuildFixture().getBuildCandidates();
 const small=rows.find(r=>r.category===ssdCategory);
 small.component.facts.solidStateDriveSpecifications.value.capacityGB=128;
 const parts=rows.filter(r=>r.category!=='Видеокарты').map(r=>({skuOver:r.skuOver,quantity:1}));
 for(const tasks of ['монтаж видео','Word']){
   const request={purpose:'Для работы и творчества',budget:1490000,cpu:'AMD',tasks};
   const cat=createAiCatalogSession({request,city:'Павлодар',organizationId:1,localData:{getBuildCandidates:()=>rows}});
   for(const view of [cat,cat.forMinimumEstimate()]){
     const editing=tasks!=='Word';
     assert.equal(view.search({category:ssdCategory}).total,editing?0:1);
     const checked=view.validate({snapshotId:view.snapshotId,parts});
     assert.equal(checked.violations.some(v=>v.code==='editing_storage_insufficient'),editing);
   }
 }
});

test('editing seeds retain the price alternative and validate a comparable endurance upgrade within budget',()=>{
 const request={partPreferences:{workloadProfile:{tasks:[{application:'premiere'}]}}};
 const card=(skuOver,price,capacityGB,tbw)=>({skuOver,price,category:ssdCategory,specifications:{capacityGB,tbw,interface:'PCIe NVMe'}});
 const cards=[card('base',100,2048,100),card('unknown',99,2000,undefined),card('small',60,128,900),
   card('bad-fit',105,2000,800),card('upgrade',120,2000,600),card('over-budget',150,2000,1000)];
 const index=new Map(cards.map(c=>[c.skuOver,c]));
 const cat={validate:({parts})=>({ok:parts[0].skuOver!=='bad-fit',total:900+index.get(parts[0].skuOver).price,warnings:[]})};
 const starts=[{parts:[{skuOver:'base',quantity:1}],total:1000}];
 const {enduranceStarts}=require('../tools/hybrid/ssd-endurance.cjs');
 const args={request,cards,index,cat,budget:1020};
 const result=enduranceStarts(starts,args);
 assert.deepEqual(result.map(o=>[o.parts[0].skuOver,o.total]),[['upgrade',1020],['base',1000]]);
 assert.equal(enduranceStarts(starts,{...args,budget:1000}),starts);
 assert.equal(enduranceStarts(starts,{...args,request:{tasks:'Word'}}),starts);
 assert.equal(enduranceStarts(starts,{...args,request:{tasks:'Premiere',partPreferences:{skus:{[ssdCategory]:'base'}}}}),starts);
});

test('workload-specific endurance and comparable PSU evidence only',()=>{
 const before={capacityGB:1024,tbw:320},after={capacityGB:1000,tbw:800};
 assert.deepEqual(qualityFields(ssdCategory,before,after,{tasks:'Premiere'}),['tbw']);
 assert.deepEqual(qualityFields(ssdCategory,before,after,{tasks:'Word и 1С'}),[]);
 assert.deepEqual(qualityFields(ssdCategory,{capacityGB:1024},after,{tasks:'Premiere'}),[]);
 const psu={ratedPowerW:850,efficiencyCertification:'80 PLUS Gold',cybeneticsNoise230VDba:19.31};
 assert.deepEqual(qualityFields(psuCategory,psu,{...psu,cybeneticsNoise230VDba:10.96},{}),['cybeneticsNoise230VDba']);
 assert.deepEqual(qualityFields(psuCategory,psu,{ratedPowerW:1200,efficiencyCertification:'Cybenetics Platinum',cybeneticsNoise230VDba:10},{}),[]);
});

test('AI review includes a budget-feasible compatible Bronze PSU when the selected rating is unrecorded',()=>{
 const rows=createBuildFixture().getBuildCandidates().filter(r=>r.product.name!=='GeForce RTX 5070');
 const psu=rows.find(row=>row.category===psuCategory);
 delete psu.component.facts.powerSupplySpecifications.value.efficiencyCertification;
 const parts=rows.map(({skuOver})=>({skuOver,quantity:1}));
 for(const [skuOver,price,lengthMm] of [['bronze-too-long',31000,300],['bronze',32000,140],['bronze-over-budget',33000,140]]){
   const option=structuredClone(psu);
   option.product.skuOver=option.skuOver=skuOver;
   option.offer.price=price;
   Object.assign(option.component.facts.powerSupplySpecifications.value,{efficiencyCertification:'80 PLUS Bronze',lengthMm});
   rows.push(option);
 }
 const budget=rows.filter(row=>parts.some(p=>p.skuOver===row.skuOver)).reduce((sum,row)=>sum+row.offer.price,0)+2400;
 const request={budget,cpu:'AMD',purpose:'Для игр'};
 const cat=createAiCatalogSession({localData:{getBuildCandidates:()=>rows},organizationId:1,city:'Алматы',request});
 const base=cat.validate({snapshotId:cat.snapshotId,parts});
 assert.equal(base.ok,true,JSON.stringify(base));
 const report=reviewInvestigation(cat,base,{joint:true});
 const group=report.groups.find(g=>g.kind==='single_part'&&g.category===psuCategory);
 assert.deepEqual(group?.candidates.map(c=>[c.skuOver,c.total-base.total]),[['bronze',2000]]);
 assert.deepEqual(group.candidates[0].parts.filter(p=>p.skuOver!=='bronze'),parts.filter(p=>p.skuOver!==psu.skuOver));
});

test('full-build scan reaches a qualified PSU on page two and routes actual same-capacity endurance to audit',()=>{
 const request={budget:1000000,cpu:'AMD',purpose:'Для работы и творчества',tasks:'Premiere'};
 const rows=createBuildFixture().getBuildCandidates().filter(r=>r.product.name!=='GeForce RTX 5070');
 const ssd=rows.find(r=>r.category===ssdCategory),psu=rows.find(r=>r.category===psuCategory);
 const selected=rows.map(r=>({skuOver:r.skuOver,quantity:1}));
 ssd.component.facts.solidStateDriveSpecifications.value.tbw=320;
 psu.component.facts.powerSupplySpecifications.value.efficiencyCertification='80 PLUS Bronze';
 function copy(base,id,price,props){
   const row=structuredClone(base);
   row.product.skuOver=row.skuOver=id;row.offer.price=price;
   Object.assign(Object.values(row.component.facts)[0].value,props);
   rows.push(row);
 }
 for(let i=0;i<48;i++)copy(psu,'w'+i,30001+i,{ratedPowerW:1000});
 copy(psu,'outside-case',30070,{efficiencyCertification:'80 PLUS Gold',lengthMm:300});
 copy(psu,'efficient',31000,{efficiencyCertification:'80 PLUS Gold'});
 copy(ssd,'durable',31000,{tbw:800});
 const cat=createAiCatalogSession({localData:{getBuildCandidates:()=>rows},organizationId:1,city:'Алматы',request});
 const check=cat.validate({snapshotId:cat.snapshotId,parts:selected});
 assert.equal(check.ok,true,JSON.stringify(check));
 const report=reviewInvestigation(cat,check,{joint:true});
 const ids=report.groups.filter(g=>g.kind==='single_part').flatMap(g=>g.candidates.map(c=>c.skuOver));
 assert.ok(ids.includes('durable'));assert.ok(ids.includes('efficient'));
 assert.ok(!ids.some(id=>id==='outside-case'||/^w\d+$/.test(id)));
 assert.equal(report.categoryChecks.find(c=>c.category===psuCategory).scanned,51);
 const options=report.groups.filter(g=>g.kind==='single_part').flatMap(g=>g.candidates);
 const cards=[...new Set(options.flatMap(o=>o.parts.map(p=>p.skuOver)).concat(selected.map(p=>p.skuOver)))].flatMap(id=>cat.details({skus:[id]}).items);
 const flags=screenChoice(request,{selectedParts:selected,selectedTotal:check.total,comparisons:options.map(o=>({parts:o.parts,validation:o}))},cards).flatMap(i=>i.flags);
 assert.ok(flags.includes('ssd_endurance_tradeoff'));assert.ok(flags.includes('psu_quality_tradeoff'));
});
