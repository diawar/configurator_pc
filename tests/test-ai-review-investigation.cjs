'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {reviewInvestigation,checkReviewInvestigation}=require('../tools/ai-review-investigation.cjs');
function fixture(){
 const cards=[{skuOver:'ram',category:'Оперативная память',name:'RAM',price:30,specifications:{memoryType:'DDR4',capacityGB:16,speedMTs:2400}},
  {skuOver:'faster',category:'Оперативная память',name:'RAM alternative',price:65,specifications:{memoryType:'DDR4',capacityGB:16,speedMTs:3200}},
  {skuOver:'cooler',category:'Кулеры для процессоров',name:'ARGB',price:10,specifications:{}},
  {skuOver:'plain',category:'Кулеры для процессоров',name:'No lighting',price:8,specifications:{}}];
 const parts=[{skuOver:'ram',quantity:1},{skuOver:'cooler',quantity:1}];
 const catalog={customerRequest:()=>({budget:100}),summary:()=>({categories:[{category:'Оперативная память'},{category:'Кулеры для процессоров'}]}),
  details:({skus})=>({items:cards.filter(c=>skus.includes(c.skuOver))}),
  search:({category,maxPrice})=>{const items=cards.filter(c=>c.category===category&&c.price<=maxPrice);return {items,total:items.length,nextOffset:null};},
  validate:({parts})=>({ok:true,total:parts.reduce((sum,p)=>sum+cards.find(c=>c.skuOver===p.skuOver).price*p.quantity,0),
   warnings:parts.some(p=>p.skuOver==='cooler')?['ARGB connection unavailable']:[],
   parts:parts.map(p=>({...p,category:cards.find(c=>c.skuOver===p.skuOver).category,price:cards.find(c=>c.skuOver===p.skuOver).price*p.quantity}))})};
 const baseline={...catalog.validate({parts}),parts:parts.map(p=>({...p,category:cards.find(c=>c.skuOver===p.skuOver).category,price:cards.find(c=>c.skuOver===p.skuOver).price}))};
 return {catalog,baseline,parts,cards};
}
test('a cosmetic comparison cannot skip affordable memory resources and a warning-free cooler',()=>{
 const f=fixture(),research=reviewInvestigation(f.catalog,f.baseline);
 assert.equal(research.groups.length,2);
 const decision={selectedParts:f.parts,selectedWarnings:f.baseline.warnings,comparisons:[{parts:f.parts,evidence:[]}]};
 const rejected=checkReviewInvestigation(research,decision);
 assert.equal(rejected.ok,false);assert.deepEqual(rejected.pending.map(g=>g.kind),['resources','warnings']);
 const revised=[{skuOver:'faster',quantity:1},{skuOver:'plain',quantity:1}];
 const accepted=checkReviewInvestigation(research,{selectedParts:revised,selectedWarnings:[],comparisons:[{parts:f.parts,
  evidence:[{selectedSku:'faster',alternativeSku:'ram',field:'specifications.speedMTs'}]}]});
 assert.equal(accepted.ok,true);assert.equal(f.parts[0].skuOver,'ram');
});
test('an unaffordable or incompatible resource change is not a mandatory lead',()=>{
 const f=fixture();f.catalog.customerRequest=()=>({budget:50});
 assert.equal(reviewInvestigation(f.catalog,f.baseline).groups.some(g=>g.kind==='resources'),false);
 f.catalog.customerRequest=()=>({budget:100,partPreferences:{maxTotal:50}});
 assert.equal(reviewInvestigation(f.catalog,f.baseline).groups.some(g=>g.kind==='resources'),false);
 const validate=f.catalog.validate;f.catalog.customerRequest=()=>({budget:100});
 f.catalog.validate=args=>({...validate(args),ok:!args.parts.some(p=>p.skuOver==='faster')});
 assert.equal(reviewInvestigation(f.catalog,f.baseline).groups.some(g=>g.kind==='resources'),false);
});
test('inspecting and comparing a resource lead permits retaining the baseline with an audited tradeoff',()=>{
 const f=fixture(),research=reviewInvestigation(f.catalog,f.baseline);
 const result=checkReviewInvestigation(research,{selectedParts:f.parts,selectedWarnings:f.baseline.warnings,
  comparisons:[{parts:[{skuOver:'faster',quantity:1},{skuOver:'plain',quantity:1}],evidence:[
   {selectedSku:'ram',alternativeSku:'faster',field:'specifications.speedMTs'},
   {selectedSku:'cooler',alternativeSku:'plain',field:'validation.warnings'}]}]});
 assert.equal(result.ok,true); // Semantic auditor still judges the claimed benefit.
});
test('planner sends incomplete warning investigation back before paying for an audit',async()=>{
 const f=fixture(),{createAiBuildPlanner:rawCreatePlanner}=require('../tools/ai-build-planner.cjs');
 const {reviewedAudit}=require('./fixtures/audit-response.cjs');
 const createAiBuildPlanner=args=>rawCreatePlanner({...args,decisionAuditor:args.decisionAuditor&&reviewedAudit(args.decisionAuditor)});
 f.cards.push({skuOver:'another-kit',category:'Оперативная память',name:'Other recorded kit',price:70,specifications:{memoryType:'DDR4',capacityGB:16,speedMTs:3200,moduleCount:2,timings:'16-18-18'}},
  {skuOver:'third-kit',category:'Оперативная память',name:'Another recorded kit',price:75,specifications:{memoryType:'DDR4',capacityGB:16,speedMTs:3600}});
 const improved=[{skuOver:'faster',quantity:1},{skuOver:'plain',quantity:1}];
 const command=(action,args)=>({action,arguments:JSON.stringify(args),explanation:''});
 const review=(selected,alternative)=>({parts:selected,review:{summary:'Ресурсы и подключения проверены в рамках бюджета.',limitations:[],
  comparisons:[{parts:alternative,reason:'Частота — ресурс, прирост FPS не измерен; подключение подсветки больше не требуется.',
   evidence:[{selectedSku:selected[0].skuOver,alternativeSku:alternative[0].skuOver,field:'specifications.speedMTs'}]}]}});
 const script=[command('details',{skus:['ram','faster','cooler','plain']}),command('propose',{parts:f.parts}),
  command('review',review(f.parts,[{skuOver:'faster',quantity:1},f.parts[1]])),command('review',review(improved,f.parts))];
 let audits=0,feedback=false;
 const result=await createAiBuildPlanner({catalog:f.catalog,reviewFirstBuild:true,requireQualityEvidence:true,
  decisionAuditor:async({input})=>{audits++;const data=JSON.parse(input[0].content);
   assert.equal(data.decision.investigation.groups.find(g=>g.kind==='resources').candidates.length,3);
   return {findings:[]};},provider:async({input})=>{
   if(script.length===1)feedback=input.some(t=>t.content.includes('quality_investigation_required'));
   return script.shift();
  }}).run({requestId:'budget-and-warning-regression'});
 assert.equal(result.ok,true);assert.equal(audits,1);assert.equal(feedback,true);
 assert.deepEqual(result.decisionReport.selectedWarnings,[]);assert.equal(result.decisionReport.investigation.complete,true);
});
test('resource leads preserve differences in module count and timings at the same data rate',()=>{
 const f=fixture();f.cards.push({skuOver:'faster-kit',category:'Оперативная память',name:'Two modules',price:70,
  specifications:{memoryType:'DDR4',capacityGB:16,speedMTs:3200,moduleCount:2,timings:'16-18-18'}});
 const group=reviewInvestigation(f.catalog,f.baseline).groups.find(g=>g.kind==='resources');
 assert.deepEqual(group.candidates.map(c=>c.skuOver),['faster','faster-kit']);
});
test('an independently found combined alternative can satisfy research without using a hinted SKU',()=>{
 const f=fixture(),research=reviewInvestigation(f.catalog,f.baseline);
 const other={skuOver:'independent-kit',category:'Оперативная память',specifications:{speedMTs:3200}};
 const checked=checkReviewInvestigation(research,{selectedParts:[{skuOver:other.skuOver,quantity:1},{skuOver:'plain',quantity:1}],
  selectedWarnings:[],comparisons:[{parts:f.parts,evidence:[{selectedSku:other.skuOver,alternativeSku:'ram',field:'specifications.speedMTs'}]}]},[...f.cards,other]);
 assert.equal(checked.ok,true);
});
test('a full budget still exposes faster memory funded by an observed cheaper GPU',()=>{
 const f=fixture();f.cards.push({skuOver:'gpu',category:'Видеокарты',name:'GPU 8GB',price:200,specifications:{memoryGB:8}},
  {skuOver:'funding-gpu',category:'Видеокарты',name:'GPU 6GB',price:130,specifications:{memoryGB:6}});
 const summary=f.catalog.summary;f.catalog.summary=()=>({categories:[...summary().categories,{category:'Видеокарты'}]});
 f.catalog.customerRequest=()=>({budget:240});
 const validate=f.catalog.validate;f.catalog.validate=args=>{const result=validate(args);return {...result,ok:result.ok&&result.total<=240};};
 const baseline={...f.baseline,total:240,parts:[...f.baseline.parts,{skuOver:'gpu',quantity:1,category:'Видеокарты',price:200}]};
 const group=reviewInvestigation(f.catalog,baseline).groups.find(g=>g.category==='Оперативная память'&&g.kind==='resources');
 assert.ok(group);const candidate=group.candidates.find(c=>c.skuOver==='faster');
 assert.equal(candidate.fundedBy.skuOver,'funding-gpu');assert.equal(candidate.total,205);
 assert.ok(candidate.parts.some(p=>p.skuOver==='funding-gpu'));assert.ok(candidate.parts.some(p=>p.skuOver==='faster'));
});

test('changing the anchor requires the exact one-drive comparison on the new platform',()=>{
 const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
 const {createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
 const rows=createBuildFixture().getBuildCandidates().filter(r=>r.category!=='Видеокарты');
 const drive=rows.find(r=>r.category==='Твердотельные диски (SSD)');
 const sata=structuredClone(drive);sata.skuOver='sata-2tb';
 const specKey='solidStateDriveSpecifications';
 Object.assign(drive.component.facts[specKey].value,{capacityGB:2048});
 Object.assign(sata.component.facts[specKey].value,{capacityGB:2048,formFactor:'2.5 inch',interface:'SATA',connection:'SATA'});
 const request={budget:500000,cpu:'AMD',purpose:'Для офиса'};
 const defaultCatalog=createAiCatalogSession({organizationId:1,city:'Алматы',request,localData:{getBuildCandidates:()=>[...rows,sata]}});
 assert.deepEqual(defaultCatalog.details({skus:[sata.skuOver]}).missing,[sata.skuOver]);
 const forbidden=defaultCatalog.validate({snapshotId:defaultCatalog.snapshotId,parts:rows.map(r=>({skuOver:r===drive?sata.skuOver:r.skuOver,quantity:1}))});
 assert.ok(forbidden.violations.some(v=>v.code==='sata_ssd_not_requested'));
 request.partPreferences={skus:{},allowSataSsd:true};
 const catalog=createAiCatalogSession({organizationId:1,city:'Алматы',request,localData:{getBuildCandidates:()=>[...rows,sata]}});
 const parts=rows.map(r=>({skuOver:r.skuOver,quantity:1}));
 const base=catalog.validate({snapshotId:catalog.snapshotId,parts});
 assert.ok(base.ok);
 const group=reviewInvestigation(catalog,base,{joint:true}).groups.find(g=>g.kind==='single_part');
 assert.equal(group.candidates[0].skuOver,sata.skuOver);
 const updated=catalog.validate({snapshotId:catalog.snapshotId,parts:group.candidates[0].parts});
 const refreshed=reviewInvestigation(catalog,updated,{joint:true}).groups.find(g=>g.kind==='single_part');
 assert.deepEqual(refreshed.candidates[0].interfaceChange,{before:'SATA',after:'NVMe'});
 const decision={selectedParts:updated.parts,comparisons:[]};
 assert.equal(checkReviewInvestigation({groups:[refreshed]},decision).ok,false);
 decision.comparisons.push({parts,evidence:[],validation:base});
 assert.equal(checkReviewInvestigation({groups:[refreshed]},decision).ok,true);
});

test('each installed category keeps its own validated savings witness, including enclosures and PSUs',()=>{
 const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
 const {createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
 const selected=createBuildFixture().getBuildCandidates().filter(r=>r.category!=='Видеокарты');
 const cheaper=selected.map(row=>{
  const copy=structuredClone(row);copy.skuOver='peer-'+row.skuOver;copy.offer.price-=300;return copy;
 });
 const catalog=createAiCatalogSession({organizationId:1,city:'Алматы',request:{budget:500000,cpu:'AMD',purpose:'Для офиса'},
  localData:{getBuildCandidates:()=>[...selected,...cheaper]}});
 const parts=selected.map(p=>({skuOver:p.skuOver,quantity:1}));
 const baseline=catalog.validate({snapshotId:catalog.snapshotId,parts});
 const research=reviewInvestigation(catalog,baseline,{joint:true});
 assert.deepEqual(new Set(research.categoryChecks.map(c=>c.category)),new Set(selected.map(p=>p.category)));
 const groups=research.groups.filter(g=>g.kind==='single_part');
 assert.equal(groups.length,selected.length);
 const comparisons=groups.map(g=>({parts:g.candidates[0].parts,validation:{ok:true},evidence:[]}));
 const decision={selectedParts:parts,comparisons};
 assert.equal(checkReviewInvestigation({groups},decision).ok,true);
 decision.comparisons=comparisons.slice(1);
 assert.equal(checkReviewInvestigation({groups},decision).ok,false);
});

test('late CPU, GPU and PSU offers are checked after two full pages of cheaper incompatible parts',()=>{
 const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
 const {createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
 const rows=createBuildFixture().getBuildCandidates();
 const parts=rows.filter(r=>r.product.name!=='GeForce RTX 5070').map(p=>({skuOver:p.skuOver,quantity:1}));
 const cpu=rows.find(p=>p.category==='Процессоры'),gpu=rows.find(p=>p.category==='Видеокарты'),psu=rows.find(p=>p.category==='Блоки питания');
 function clone(source,id,price){
  const row=structuredClone(source);row.skuOver=id;row.offer.price=price;rows.push(row);return row;
 }
 for(let i=0;i<82;i++){
  clone(cpu,'bad-cpu-'+i,500+i).component.facts.processorSpecifications.value.socket='LGA1700';
  clone(gpu,'bad-gpu-'+i,600+i).component.facts.graphicsCardSpecifications.value.dimensions.lengthMm=900;
  clone(psu,'bad-psu-'+i,700+i).component.facts.powerSupplySpecifications.value.ratedPowerW=150;
 }
 const better=clone(cpu,'peer-cpu',60000);better.product.name=better.component.officialModel='AMD Ryzen 7 7700';
 Object.assign(better.component.facts.processorSpecifications.value,{cores:8,threads:16});
 clone(psu,'peer-psu',25000).component.facts.powerSupplySpecifications.value.ratedPowerW=850;
 const catalog=createAiCatalogSession({localData:{getBuildCandidates:()=>rows},organizationId:1,city:'Павлодар',
  request:{budget:650000,purpose:'Для игр',tasks:'Cyberpunk 2077, 1440p',cpu:'AMD'}});
 const v=catalog.validate({snapshotId:catalog.snapshotId,parts});assert.ok(v.ok,JSON.stringify(v));
 const r=reviewInvestigation(catalog,v,{joint:true});
 for(const category of [cpu.category,gpu.category,psu.category]){
  const check=r.categoryChecks.find(c=>c.category===category);
  assert.ok(check.scanned>80);assert.equal(check.scanned,check.matching);assert.equal(check.truncated,false);
  assert.equal(check.status,'comparison_required');
 }
 assert.equal(r.categoryChecks.find(c=>c.category===cpu.category).alternativeSku,'peer-cpu');
});

test('SATA permission comes from a drive request, including a subsequent withdrawal',()=>{
 const {requestedSataSsd}=require('../tools/ssd-preference.cjs');
 for(const text of ['SSD SATA','Нужен SATA SSD','Можно поставить SATA SSD?','поставь САТА ССД'])
   assert.equal(requestedSataSsd(text),true,text);
 for(const text of ['без SATA SSD','не хочу SSD SATA','только NVMe'])
   assert.equal(requestedSataSsd(text),false,text);
 for(const text of ['Почему SATA SSD?','Нужна плата с SATA портами','раньше стоял SATA SSD'])
   assert.equal(requestedSataSsd(text),undefined,text);
});
