'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
const {createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
const {minimumInvestigation}=require('../tools/ai-minimum-investigation.cjs');
test('minimum research discovers whole cheaper platforms but never assigns the final choice',()=>{
 const rows=createBuildFixture().getBuildCandidates().filter(r=>r.category!=='Видеокарты');
 const clone=structuredClone(rows.find(r=>r.category==='Процессоры'));clone.skuOver='alternative-platform-cpu';clone.product.name='AMD Ryzen 5 8600G';clone.component.officialModel=clone.product.name;clone.offer.price=40000;rows.push(clone);
 const c=createAiCatalogSession({organizationId:1,city:'Алматы',request:{budget:100000,purpose:'Для офиса',cpu:'AMD'},localData:{getBuildCandidates:()=>rows}}).forMinimumEstimate();
 const r=minimumInvestigation(c);assert.equal(r.candidates.length,2);assert.equal(r.candidates[0].total,230000);assert.equal(r.candidates[1].total,240000);assert.equal(r.selected,undefined);
 for(const candidate of r.candidates)assert.ok(c.validate({snapshotId:c.snapshotId,parts:candidate.parts}).ok);
 const limited=minimumInvestigation(c,{maxChecks:0});assert.equal(limited.scope.truncated,true);assert.equal(limited.candidates.length,0);
});

test('minimum search excludes unwired coolers and cases that cannot fit the board before full validation',()=>{
 const rows=createBuildFixture().getBuildCandidates().filter(r=>r.category!=='Видеокарты');
 const cooler=structuredClone(rows.find(r=>r.category==='Кулеры для процессоров'));
 cooler.skuOver='unwired';cooler.offer.price=1;
 const caseRow=structuredClone(rows.find(r=>r.category==='Корпуса'));
 caseRow.skuOver='wrong-format';caseRow.offer.price=1;
 const {CATEGORY_FACT}=require('../tools/pc-builder.cjs');
 cooler.component.facts[CATEGORY_FACT[cooler.category]].value.fanConnectors=[];
 caseRow.component.facts[CATEGORY_FACT[caseRow.category]].value.motherboardFormFactors=['unmatched'];
 const request={budget:130000,purpose:'Для офиса',cpu:'AMD'};
 const cat=createAiCatalogSession({organizationId:1,city:'Алматы',request,localData:{getBuildCandidates:()=>[...rows,cooler,caseRow]}}).forMinimumEstimate();
 const search=minimumInvestigation({...cat,validate(proposal){
  assert.ok(proposal.parts.every(p=>!['wrong-format','unwired'].includes(p.skuOver)));
  return cat.validate(proposal);
 }});
 assert.equal(search.candidates[0].total,240000);
});
