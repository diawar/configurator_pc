'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {timingPool,timingStarts,ratedComparison,ramCategory}=require('../tools/ram-timing-options.cjs');
const {screenChoice}=require('../tools/ai-choice-disputes.cjs');
const kit=(id,price,timing,speedMTs=6000)=>({category:ramCategory,skuOver:id,price,
  specifications:{memoryType:'DDR5',capacityGB:32,moduleCount:2,speedMTs,timings:timing,profiles:['EXPO']}});
const basic=kit('basic',100,'36-44-44'),quick=kit('quick',108,'30-36-36');
test('retain original group and a later faster kit, treat missing secondary timings as unknown',()=>{
 const other=kit('other',105,'CL32',5200);
 assert.deepEqual(timingPool([basic,other,quick],1),[basic,quick]);
 assert.deepEqual(ratedComparison(basic.specifications,quick.specifications).alternativeNs,[10,12,12,null]);
 assert.equal(ratedComparison({...basic.specifications,timings:null},quick.specifications),null);
 assert.equal(ratedComparison({...basic.specifications,timings:'CL36'},{...basic.specifications,timings:'36-44-44'}),null);
 assert.ok(ratedComparison(kit('',1,'CL15',2400).specifications,kit('',1,'CL16',3200).specifications).selectedNs[0]>10);
 assert.ok(ratedComparison(basic.specifications,{...basic.specifications,timings:'36-38-38'}));
});
test('validate same-platform alternatives at full quantity and send timing-only tradeoff in either direction',()=>{
 const cpu={category:'Процессоры',skuOver:'cpu',name:'Ryzen',specifications:{}},board={category:'Материнские платы',skuOver:'board',specifications:{memoryProfiles:['EXPO']}};
 const bad=kit('bad',102,'CL26');
 const quickerAtDifferentSpeed=kit('quick',108,'30-36-36',6400);
 const cards=[cpu,board,basic,bad,quickerAtDifferentSpeed],index=new Map(cards.map(c=>[c.skuOver,c]));
 const parts=[{skuOver:'cpu',quantity:1},{skuOver:'board',quantity:1},{skuOver:'basic',quantity:2}];
 const base={parts,total:300,warnings:[]};
 const cat={validate:({parts})=>({ok:!parts.some(p=>p.skuOver==='bad'),warnings:[],total:100+index.get(parts[2].skuOver).price*2})};
 const args={cards,index,request:{},budget:316,cat};
 const result=timingStarts([base],args);
 const alternative=result.find(o=>o.parts[2].skuOver==='quick');
 assert.equal(alternative.total,316);
 for(const [a,b] of [[base,alternative],[alternative,base]]){
   const issue=screenChoice({},{selectedParts:a.parts,selectedTotal:a.total,comparisons:[{parts:b.parts,validation:b}]},cards)[0];
   assert.ok(issue.flags.includes('ram_timing_tradeoff'));
   assert.equal(issue.ratedRamTimings.selectedProfileConfirmed,true);
   assert.equal(issue.delta,b.total-a.total);
 }
 assert.deepEqual(timingStarts([base],{...args,budget:315}),[base]);
 assert.deepEqual(timingStarts([base],{...args,request:{partPreferences:{skus:{[ramCategory]:'basic'}}}}),[base]);
});
test('final catalogue research retains a CAS improvement at different MT/s alongside cheaper secondary timings',()=>{
 const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
 const {createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
 const {reviewInvestigation}=require('../tools/ai-review-investigation.cjs');
 const rows=createBuildFixture().getBuildCandidates().filter(r=>r.category!=='Видеокарты');
 const ram=rows.find(r=>r.category===ramCategory);
 Object.assign(ram.component.facts.memorySpecifications.value,{timings:'36-44-44',speedMTs:6000,moduleCount:1});
 function change(id,timing,delta,speedMTs=6000){
   const r=structuredClone(ram);r.skuOver=id;r.offer.price+=delta;
   Object.assign(r.component.facts.memorySpecifications.value,{timings:timing,speedMTs});
   return r;
 }
 const extra=[change('cheap-secondary','36-36-36',-100),change('faster-cas','30-36-36',500,6400)];
 const request={city:'Алматы',purpose:'Для офиса',budget:900000,cpu:'AMD'};
 const cat=createAiCatalogSession({organizationId:1,city:request.city,request,localData:{getBuildCandidates:()=>[...rows,...extra]}});
 const base=cat.validate({snapshotId:cat.snapshotId,parts:rows.map(r=>({skuOver:r.skuOver,quantity:1}))});
 assert.ok(base.ok);
 const research=reviewInvestigation(cat,base,{joint:true});
 const match=research.groups.find(g=>g.kind==='single_part'&&g.category===ramCategory);
 const quicker=match.candidates.find(c=>c.skuOver==='faster-cas');
 assert.equal(quicker.priceDifference,500);
 assert.equal(quicker.ratedRamTimings.alternativeNs[0],9.375);
});
test('preferred workload start skips slower, later and unconfirmed memory substitutions',()=>{
 const board={skuOver:'board',category:'Материнские платы',specifications:{memoryProfiles:['EXPO']}};
 const slower=kit('slower',94,'30-52-52',6400);
 const later=kit('later',95,'30-36-36',6400);
 const unknown=kit('unknown',96,'30-36-36',6400);
 unknown.specifications.profiles=['XMP 3.0'];
 const better=kit('better',97,'30-36-36',6400);
 const cards=[board,slower,later,unknown,better,basic],index=new Map(cards.map(c=>[c.skuOver,c]));
 const parts=[{skuOver:'board',quantity:1},{skuOver:'basic',quantity:1}];
 const start={parts,total:200,warnings:[]};
 const cat={validate:({parts})=>({ok:true,total:100+index.get(parts[1].skuOver).price,warnings:[],
   schedule:{readyDate:parts[1].skuOver==='later'?'2026-12-02':'2026-12-01'}})};
 const options=timingStarts([start],{cards,index,request:{},budget:200,cat,preferBetterValue:true});
 assert.equal(options[0].parts[1].skuOver,'better');
 assert.equal(options[0].total,197);
});
test('faster smaller memory stays a price tradeoff and cannot satisfy the RAM upgrade comparison',()=>{
 const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
 const {createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
 const {reviewInvestigation}=require('../tools/ai-review-investigation.cjs');
 const {offerFacts}=require('../tools/customer-offer-comparison.cjs');
 const base=createBuildFixture().getBuildCandidates().filter(r=>r.category!=='Видеокарты');
 const ram=base.find(r=>r.category===ramCategory);
 Object.assign(ram.component.facts.memorySpecifications.value,{speedMTs:5200,timings:'CL42'});
 function variant(sku,capacityGB,price,speedMTs,timings){
   const row=structuredClone(ram);
   row.skuOver=sku;
   row.offer.price=price;
   Object.assign(row.component.facts.memorySpecifications.value,{capacityGB,speedMTs,timings});
   return row;
 }
 const small=variant('small-fast',4,10000,6000,'CL30');
 const faster=variant('same-size-fast',16,43000,6400,'CL32');
 const request={city:'Алматы',purpose:'Для офиса',budget:400000,cpu:'AMD'};
 const cat=createAiCatalogSession({organizationId:1,city:request.city,request,
   localData:{getBuildCandidates:()=>[...base,small,faster]}});
 const parts=base.map(r=>({skuOver:r.skuOver,quantity:r===ram?2:1}));
 const selected=cat.validate({snapshotId:cat.snapshotId,parts});
 assert.ok(selected.ok);
 const research=reviewInvestigation(cat,selected,{joint:true});
 const peers=research.groups.find(g=>g.kind==='single_part'&&g.category===ramCategory).candidates;
 assert.ok(peers.some(p=>p.skuOver===faster.skuOver&&p.timingGain));
 assert.ok(peers.every(p=>p.skuOver!==small.skuOver));
 const discount=research.lowerCostChoices.find(p=>p.skuOver===small.skuOver);
 assert.deepEqual(discount.ramCapacityTradeoff,{beforeGB:32,afterGB:8});
 assert.deepEqual(discount.resourceChanges,[]);
 assert.equal(discount.ratedRamTimings,undefined);
 const cards=cat.details({skus:[...parts.map(p=>p.skuOver),small.skuOver]}).items;
 const alternative=cat.validate({snapshotId:cat.snapshotId,parts:discount.parts});
 const issues=screenChoice(request,{selectedParts:parts,selectedTotal:selected.total,selectedWarnings:[],
   comparisons:[{parts:discount.parts,validation:alternative}]},cards);
 const flags=issues.flatMap(i=>i.flags);
 assert.ok(!flags.includes('faster_memory')&&!flags.includes('ram_timing_tradeoff'));
 assert.deepEqual(issues.find(i=>i.flags.includes('ram_capacity_tradeoff')).ramCapacityTradeoff,{selectedGB:32,alternativeGB:8});
 const facts=offerFacts({selectedTotal:selected.total},{validation:alternative,changes:[{
   category:ramCategory,selectedQuantity:2,alternativeQuantity:2,
   selectedResources:{capacityGB:16,speedMTs:5200},alternativeResources:{capacityGB:4,speedMTs:6000}
 }]});
 assert.equal(facts.ram.other,'8 ГБ');
 assert.equal(facts.ram_speed,undefined);
});

test('cheaper faster equal-capacity memory reaches both the shortlist and final review when kit quantity changes',()=>{
 const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
 const {createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
 const {reviewInvestigation}=require('../tools/ai-review-investigation.cjs');
 const rows=createBuildFixture().getBuildCandidates().filter(r=>r.category!=='Видеокарты');
 const ram=rows.find(r=>r.category===ramCategory);
 const memory=row=>row.component.facts.memorySpecifications.value;
 Object.assign(memory(ram),{capacityGB:16,moduleCount:1,speedMTs:3200,timings:'18-22-22-42',profiles:[]});
 const faster=structuredClone(ram);
 faster.skuOver='faster-kit';
 faster.offer.price=Math.round(ram.offer.price*1.5);
 Object.assign(memory(faster),{capacityGB:32,moduleCount:2,timings:'CL16'});
 rows.push(faster);
 const request={city:'Алматы',purpose:'Для офиса',budget:400000,cpu:'AMD'};
 const cat=createAiCatalogSession({organizationId:1,city:request.city,request,localData:{getBuildCandidates:()=>rows}});
 const parts=rows.filter(r=>r!==faster).map(r=>({skuOver:r.skuOver,quantity:r===ram?2:1}));
 const validate=parts=>cat.validate({snapshotId:cat.snapshotId,parts});
 const base=validate(parts);
 assert.ok(base.ok);
 const cards=cat.details({skus:rows.map(r=>r.skuOver)}).items;
 const index=new Map(cards.map(c=>[c.skuOver,c]));
 // The alternative kit costs more per SKU but less for the installed capacity.
 const [first,alternative]=timingStarts([base],{cards,index,request,budget:base.total,cat});
 assert.equal(first,base);
 const row=alternative.parts.find(p=>p.skuOver===faster.skuOver);
 assert.equal(row.quantity,1);
 assert.ok(alternative.total<base.total);
 const research=reviewInvestigation(cat,base,{joint:true});
 const other=research.groups.find(g=>g.kind==='single_part'&&g.category===ramCategory).candidates[0];
 assert.equal(other.skuOver,faster.skuOver);
 assert.equal(other.memorySaving,true);
 assert.ok(!other.resourceChanges.some(c=>c.field==='specifications.capacityGB'));
 const issue=screenChoice(request,{selectedParts:parts,selectedTotal:base.total,comparisons:[
   {parts:alternative.parts,validation:validate(alternative.parts)}
 ]},cards)[0];
 assert.ok(issue.flags.includes('ram_timing_tradeoff'));
 assert.equal(issue.ratedRamTimings.alternativeModules,2);
});
