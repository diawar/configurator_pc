'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {jointInvestigation,jointCoverage}=require('../tools/ai-joint-investigation.cjs');
const {checkReviewInvestigation}=require('../tools/ai-review-investigation.cjs');
const {auditBuildDecision}=require('../tools/ai-decision-audit.cjs');
function fixture(extra=[]){
 const rows=[];const add=(skuOver,category,price,specifications)=>rows.push({skuOver,category,price,name:skuOver,stock:10,specifications});
 add('cpu','Процессоры',60,{socket:'S',cores:6,threads:12});add('cpu-saving','Процессоры',40,{socket:'S',cores:6,threads:12});
 add('ram','Оперативная память',30,{memoryType:'DDR4',capacityGB:16,moduleCount:2,speedMTs:2400});
 add('faster-kit','Оперативная память',70,{memoryType:'DDR4',capacityGB:16,moduleCount:2,speedMTs:3200,timings:'16-18-18'});
 add('gpu','Видеокарты',200,{gpu:'Example X',memoryGB:8});add('cheaper-same-chip','Видеокарты',190,{gpu:'Example X',memoryGB:8});
 add('different-gpu','Видеокарты',150,{gpu:'Example W',memoryGB:6});
 add('case','Корпуса',30,{preinstalledFans:'4'});add('case-saving','Корпуса',15,{preinstalledFans:'1'});
 add('board','Материнские платы',30,{});add('ssd','Твердотельные диски (SSD)',40,{capacityGB:1000});
 add('psu','Блоки питания',20,{});add('cooler','Кулеры для процессоров',10,{});
 rows.push(...extra);
 const bySku=new Map(rows.map(c=>[c.skuOver,c])),base=['cpu','ram','gpu','case','board','ssd','psu','cooler'].map(skuOver=>({skuOver,quantity:1}));
 const catalog={snapshotId:'test',customerRequest:()=>({budget:420,purpose:'Для игр'}),
  details:({skus})=>({items:skus.map(s=>bySku.get(s)).filter(Boolean)}),
  search:({category,maxPrice=Infinity,offset=0,limit=40,filters=[]})=>{
   const matched=rows.filter(c=>c.category===category&&c.price<=maxPrice&&filters.every(f=>f.op==='gte'?c.specifications[f.field]>=f.value:f.op==='lte'?c.specifications[f.field]<=f.value:c.specifications[f.field]===f.value)).sort((a,b)=>a.price-b.price);
   return {total:matched.length,items:matched.slice(offset,offset+limit),nextOffset:offset+limit<matched.length?offset+limit:null};
  },validate:({parts})=>{const total=parts.reduce((n,p)=>n+bySku.get(p.skuOver).price*p.quantity,0);return {ok:total<=420,total,warnings:[],
   parts:parts.map(p=>({...p,category:bySku.get(p.skuOver).category,price:bySku.get(p.skuOver).price*p.quantity}))};}};
 return {catalog,cards:rows,base,baseline:catalog.validate({parts:base})};
}
test('near-budget whole builds include useful platform, case, PSU and measured GPU changes without losing current RAM or SSD',()=>{
 const {allocationGroup}=require('../tools/ai-allocation-comparison.cjs'),f=fixture();
 f.cards.find(c=>c.skuOver==='board').specifications={memorySlots:2,wifiBuiltIn:false,m2Slots:1};
 f.cards.find(c=>c.skuOver==='psu').specifications={ratedPowerW:650,efficiencyCertification:'Bronze'};
 f.cards.push({skuOver:'functional-board',category:'Материнские платы',specifications:{memorySlots:4,wifiBuiltIn:true,m2Slots:3}},
  {skuOver:'functional-psu',category:'Блоки питания',specifications:{ratedPowerW:850,efficiencyCertification:'Gold'}},
  {skuOver:'functional-case',category:'Корпуса',specifications:{preinstalledFans:'6'}},
  {skuOver:'cosmetic-case',category:'Корпуса',specifications:{preinstalledFans:'4'}});
 const gaming={source:'test',url:'https://example.test/test',metric:'one cohort',reviewedAt:'2026-11-17',rankingFps:100};
 f.cards.find(c=>c.skuOver==='gpu').performance={gaming};
 f.cards.push({skuOver:'measured-gpu',category:'Видеокарты',specifications:{gpu:'Example Y',memoryGB:12},performance:{gaming:{...gaming,rankingFps:150}}});
 const change=replacements=>f.base.map(p=>({...p,skuOver:replacements[p.skuOver]||p.skuOver}));
 const pool=[{id:'frame',total:490,parts:change({board:'functional-board',case:'functional-case'})},
  {id:'power',total:480,parts:change({psu:'functional-psu'})},
  {id:'cosmetic',total:499,parts:change({case:'cosmetic-case'})},
  {id:'graphics',total:500,parts:change({gpu:'measured-gpu'})}];
 const g=allocationGroup(pool,f.base,f.cards,{ceiling:500});assert.equal(g.budgetTarget,true);
 assert.deepEqual(g.candidates.map(c=>c.optionId),['graphics','frame','power']);
 assert.ok(g.candidates.find(c=>c.optionId==='frame').changedCategories.includes('Корпуса'));
 assert.ok(g.candidates.find(c=>c.optionId==='power').changedCategories.includes('Блоки питания'));
 assert.equal(g.selected,undefined);
});
test('three separate concessions fund faster dual-module RAM while preserving GPU and CPU capacities',()=>{
 const f=fixture(),research=jointInvestigation(f.catalog,f.baseline),group=research.groups.find(g=>g.category==='Оперативная память'&&g.resource==='speedMTs');
 assert.ok(group);const c=group.candidates[0];assert.equal(c.total,415);assert.equal(c.funding.length,3);
 assert.ok(c.parts.some(p=>p.skuOver==='cheaper-same-chip'));assert.ok(c.parts.some(p=>p.skuOver==='cpu-saving'));assert.ok(c.parts.some(p=>p.skuOver==='case-saving'));
 assert.ok(!c.parts.some(p=>p.skuOver==='different-gpu'));assert.equal(c.recordedResources.ram.moduleCount,2);assert.equal(c.recordedResources.cpu.threads,12);
 assert.equal(research.truncated,false);
});
test('a RAM speed upgrade preserves the SSD capacity tier during search and audit coverage',()=>{
 const ssd='Твердотельные диски (SSD)';
 const f=fixture([
   {skuOver:'smaller-ssd',category:ssd,price:1,name:'128 GB',stock:1,specifications:{capacityGB:128}},
   {skuOver:'same-tier-ssd',category:ssd,price:30,name:'1000 GB',stock:1,specifications:{capacityGB:1000}}
 ]);
 f.cards.find(c=>c.skuOver==='ssd').specifications.capacityGB=1024;
 const research=jointInvestigation(f.catalog,f.baseline);
 const group=research.groups.find(g=>g.resource==='speedMTs');
 assert.equal(group.preserve.ssd.capacityGB,1000);
 assert.ok(group.candidates.every(c=>c.recordedResources.ssd.capacityGB>=1000));
 const parts=f.base.map(p=>({...p,skuOver:({
   ram:'faster-kit',ssd:'smaller-ssd',case:'case-saving'
 })[p.skuOver]||p.skuOver}));
 const validation=f.catalog.validate({parts});
 assert.ok(validation.ok);
 const decision={selectedParts:f.base,selectedTotal:f.baseline.total,selectedWarnings:[],comparisons:[{parts,validation}]};
 assert.equal(jointCoverage({groups:[group]},decision,f.cards)[0].covered,false);
 const {screenChoice}=require('../tools/ai-choice-disputes.cjs');
 const issue=screenChoice(f.catalog.customerRequest(),decision,f.cards)[0];
 assert.deepEqual(issue.ramStorageTradeoff,{selectedSsdGB:1024,alternativeSsdGB:128});
 assert.ok(issue.flags.includes('ram_storage_tradeoff')&&!issue.flags.includes('faster_memory'));
 const {offerFacts}=require('../tools/customer-offer-comparison.cjs');
 const facts=offerFacts(decision,{validation,changes:[
  {category:ssd,selectedQuantity:1,alternativeQuantity:1,
   selectedResources:{capacityGB:1024},alternativeResources:{capacityGB:128}},
  {category:'Оперативная память',selectedQuantity:1,alternativeQuantity:1,
   selectedResources:{capacityGB:16,speedMTs:2400},alternativeResources:{capacityGB:16,speedMTs:3200}}
 ]});
 assert.equal(facts.storage.other,'128 ГБ');
 assert.equal(facts.ram_speed,undefined);
});
test('reading every card or comparing faster RAM with a different GPU cannot satisfy preserved-resource comparison',()=>{
 const f=fixture(),r=jointInvestigation(f.catalog,f.baseline),group=r.groups.find(g=>g.resource==='speedMTs');
 const other=f.base.map(p=>({...p,skuOver:p.skuOver==='ram'?'faster-kit':p.skuOver==='gpu'?'different-gpu':p.skuOver}));
 const decision={selectedParts:f.base,selectedWarnings:[],comparisons:[{parts:other,validation:f.catalog.validate({parts:other}),evidence:[]}]};
 assert.equal(checkReviewInvestigation({groups:[group]},decision,f.cards).ok,false);
 const full=group.candidates[0].parts;decision.comparisons.push({parts:full,validation:f.catalog.validate({parts:full}),evidence:[]});
 assert.equal(checkReviewInvestigation({groups:[group]},decision,f.cards).ok,true);
 assert.deepEqual(jointCoverage({groups:[group]},decision,f.cards)[0].comparedIn,[1]);
});
test('independent audit cannot accept a complete flag when actual joint comparisons are absent',async()=>{
 const f=fixture(),r=jointInvestigation(f.catalog,f.baseline),g=r.groups.find(g=>g.resource==='speedMTs');
 const other=f.base.map(p=>({...p,skuOver:p.skuOver==='gpu'?'cheaper-same-chip':p.skuOver}));
 const decision={selectedParts:f.base,comparisons:[{parts:other,validation:f.catalog.validate({parts:other}),reason:'Cosmetic comparison',evidence:[]}],
  investigation:{groups:[g],complete:true}};
 const audit=await auditBuildDecision({...f,decision,provider:async({input})=>{
  const data=JSON.parse(input[0].content);assert.equal(data.decision.comparisonCoverage[0].covered,false);
  assert.ok(data.cards['faster-kit']);assert.ok(data.decision.investigation.groups[0].candidates[0].parts);
  return {findings:[]};
 }});
 assert.equal(audit.accepted,false);assert.equal(audit.findings[0].code,'insufficient_comparison');
});
test('an intermediate clock does not hide a feasible higher resource frontier or satisfy its comparison',()=>{
 const f=fixture();
 // Add a cheaper intermediate rate through the catalogue interface without any
 // real product IDs or prescribed final composition.
 const intermediate={skuOver:'intermediate',category:'Оперативная память',name:'intermediate',price:65,stock:10,
  specifications:{memoryType:'DDR4',capacityGB:16,moduleCount:2,speedMTs:2666}};
 const search=f.catalog.search,details=f.catalog.details,validate=f.catalog.validate;
 f.catalog.search=q=>{const r=search(q);if(q.category!==intermediate.category||q.maxPrice<65)return r;const items=[...r.items,intermediate].sort((a,b)=>a.price-b.price);return {...r,items,total:r.total+1};};
 f.catalog.details=q=>({items:[...details(q).items,...(q.skus.includes('intermediate')?[intermediate]:[])]});
 f.catalog.validate=({parts,...rest})=>{
  const expanded=parts.map(p=>p.skuOver==='intermediate'?{...p,skuOver:'faster-kit'}:p),r=validate({parts:expanded,...rest});
  const total=r.total-(parts.some(p=>p.skuOver==='intermediate')?5:0);return {...r,ok:total<=420,total};
 };
 const research=jointInvestigation(f.catalog,f.baseline),g=research.groups.find(g=>g.resource==='speedMTs');
 assert.equal(g.minimumResource,3200);assert.ok(g.candidates.some(c=>c.recordedResources.ram.speedMTs===3200));
 const intermediateBuild=f.base.map(p=>({...p,skuOver:p.skuOver==='ram'?'intermediate':p.skuOver==='cpu'?'cpu-saving':p.skuOver==='case'?'case-saving':p.skuOver}));
 const decision={selectedParts:f.base,comparisons:[{parts:intermediateBuild,validation:f.catalog.validate({parts:intermediateBuild})}]};
 assert.equal(jointCoverage({groups:[g]},decision,[...f.cards,intermediate])[0].covered,false);
});
test('joint funding may combine two replacements that are not compatible individually',()=>{
 const f=fixture();f.cards.find(c=>c.skuOver==='gpu').specifications.lengthMm=240;
 f.cards.find(c=>c.skuOver==='cheaper-same-chip').specifications.lengthMm=170;
 f.cards.find(c=>c.skuOver==='case').specifications.maxGpuLengthMm=300;
 f.cards.find(c=>c.skuOver==='case-saving').specifications.maxGpuLengthMm=180;
 const validate=f.catalog.validate;
 f.catalog.validate=args=>{const r=validate(args),spec=cat=>f.cards.find(c=>args.parts.some(p=>p.skuOver===c.skuOver)&&c.category===cat)?.specifications||{};
  return {...r,ok:r.ok&&!(spec('Видеокарты').lengthMm>spec('Корпуса').maxGpuLengthMm)};};
 const one=f.base.map(p=>({...p,skuOver:p.skuOver==='case'?'case-saving':p.skuOver}));
 assert.equal(f.catalog.validate({parts:one}).ok,false);
 const g=jointInvestigation(f.catalog,f.baseline).groups.find(g=>g.resource==='speedMTs');
 assert.ok(g.candidates.some(c=>c.parts.some(p=>p.skuOver==='case-saving')&&c.parts.some(p=>p.skuOver==='cheaper-same-chip')));
});
test('same-GPU allocation research rejects cheaper different-GPU comparisons but accepts a real memory tradeoff',()=>{
 const {allocationGroup,allocationCovered,optionProfile}=require('../tools/ai-allocation-comparison.cjs');
 const f=fixture(),joint=jointInvestigation(f.catalog,f.baseline).groups.find(g=>g.resource==='speedMTs').candidates[0];
 const options=[{id:'strong',parts:joint.parts,total:joint.total,profile:optionProfile(joint.parts,f.cards)}];
 const group=allocationGroup(options,f.base,f.cards);assert.ok(group);assert.match(options[0].profile,/3200/);assert.match(options[0].profile,/Example X/i);
 const cheap=f.base.map(p=>({...p,skuOver:p.skuOver==='gpu'?'different-gpu':p.skuOver}));
 const d={selectedParts:f.base,comparisons:[{parts:cheap,validation:f.catalog.validate({parts:cheap})}]};
 assert.equal(allocationCovered(group,d,f.cards),false);
 d.comparisons.push({parts:joint.parts,validation:f.catalog.validate({parts:joint.parts})});
 assert.equal(allocationCovered(group,d,f.cards),true);
});
test('funding research follows additional catalogue pages before starting resource search',()=>{
 const f=fixture(),search=f.catalog.search;let secondPage=false;
 f.catalog.search=q=>{
  if(q.category==='Материнские платы'&&q.offset===40){secondPage=true;return {items:[],total:41,nextOffset:null};}
  const r=search(q);return q.category==='Материнские платы'&&q.offset===0?{...r,total:41,nextOffset:40}:r;
 };
 const r=jointInvestigation(f.catalog,f.baseline);assert.equal(secondPage,true);assert.ok(r.groups.some(g=>g.resource==='speedMTs'));
});
test('adding an unnecessary motherboard downgrade cannot stand in for a known less disruptive joint build',()=>{
 const f=fixture(),r=jointInvestigation(f.catalog,f.baseline),g=r.groups.find(g=>g.resource==='speedMTs'),candidate=g.candidates[0];
 const otherBoard={skuOver:'unnecessary-board',category:'Материнские платы',name:'other board',price:30,specifications:{}};
 const strawman=candidate.parts.map(p=>({...p,skuOver:p.skuOver==='board'?otherBoard.skuOver:p.skuOver}));
 const d={selectedParts:f.base,selectedWarnings:[],comparisons:[{parts:strawman,validation:{ok:true,total:415,warnings:[]}}]};
 assert.equal(jointCoverage({groups:[g]},d,[...f.cards,otherBoard])[0].covered,false);
 d.comparisons.push({parts:candidate.parts,validation:f.catalog.validate({parts:candidate.parts})});
 assert.equal(jointCoverage({groups:[g]},d,[...f.cards,otherBoard])[0].covered,true);
});
test('all finite allocation representatives must be compared or selected, not only one convenient example',()=>{
 const {allocationGroup,allocationCovered}=require('../tools/ai-allocation-comparison.cjs');const f=fixture();
 const fast=jointInvestigation(f.catalog,f.baseline).groups.find(g=>g.resource==='speedMTs').candidates[0].parts;
 const cheaperCPU=f.base.map(p=>({...p,skuOver:p.skuOver==='cpu'?'cpu-saving':p.skuOver==='gpu'?'cheaper-same-chip':p.skuOver,quantity:p.skuOver==='ram'?2:p.quantity}));
 const g=allocationGroup([{id:'a',parts:fast},{id:'b',parts:cheaperCPU}],f.base,f.cards);assert.equal(g.candidates.length,2);
 const d={selectedParts:f.base,comparisons:[{parts:fast,validation:f.catalog.validate({parts:fast})}]};
 assert.equal(allocationCovered(g,d,f.cards),false);
 d.comparisons.push({parts:cheaperCPU,validation:f.catalog.validate({parts:cheaperCPU})});assert.equal(allocationCovered(g,d,f.cards),true);
});
test('finite research coverage includes every displayed complete candidate, including intermediate tradeoffs',()=>{
 const {finiteCoverage}=require('../tools/ai-joint-investigation.cjs');
 const a=[{skuOver:'faster-memory-balance',quantity:1}],b=[{skuOver:'intermediate-memory-stronger-cpu-balance',quantity:1}];
 const study={groups:[{kind:'joint_resources',candidates:[{parts:a,total:410},{parts:b,total:418}]}]};
 const decision={selectedParts:a,comparisons:[]};
 assert.deepEqual(finiteCoverage(study,decision).map(r=>r.covered),[true,false]);
 decision.comparisons.push({parts:b,validation:{ok:true}});
 assert.ok(finiteCoverage(study,decision).every(r=>r.covered));
});

test('SSD capacity filtering reaches a larger drive beyond eighty cheaper small drives',()=>{
 const f=fixture(),small=Array.from({length:85},(_,i)=>({skuOver:'small'+i,category:'Твердотельные диски (SSD)',price:1,name:'Small SSD',stock:10,specifications:{capacityGB:240}}));
 const large={skuOver:'large-drive',category:'Твердотельные диски (SSD)',price:40,name:'4 TB',stock:10,specifications:{capacityGB:4000}};
 f.cards.push(...small,large);
 f.catalog.details=({skus})=>({items:skus.map(s=>f.cards.find(c=>c.skuOver===s)).filter(Boolean)});
 f.catalog.search=q=>{const match=f.cards.filter(c=>c.category===q.category&&c.price<=(q.maxPrice??Infinity)&&(q.filters||[]).every(v=>v.op==='gte'?c.specifications[v.field]>=v.value:c.specifications[v.field]===v.value)).sort((a,b)=>a.price-b.price);return {items:match.slice(q.offset||0,(q.offset||0)+(q.limit||40)),total:match.length,nextOffset:(q.offset||0)+(q.limit||40)<match.length?(q.offset||0)+(q.limit||40):null};};
 f.catalog.validate=({parts})=>{const total=parts.reduce((n,p)=>n+f.cards.find(c=>c.skuOver===p.skuOver).price*p.quantity,0);return {ok:total<=420,total,warnings:[]};};
 const g=jointInvestigation(f.catalog,f.baseline).groups.find(g=>g.category==='Твердотельные диски (SSD)');
 assert.ok(g?.candidates.some(c=>c.skuOver===large.skuOver));
});

test('GPU investigation includes a same-VRAM improvement measured in the same test',()=>{
 const f=fixture();const original=f.cards.find(c=>c.skuOver==='gpu');
 const evidence={source:'lab',url:'https://example.test/gpu',metric:'one fixed test',reviewedAt:'2026-11-17',rankingFps:50};
 original.performance={gaming:evidence};
 const better={skuOver:'stronger-same-vram',category:'Видеокарты',price:200,name:'Another GPU',stock:10,specifications:{gpu:'Example Z',memoryGB:8},performance:{gaming:{...evidence,rankingFps:70}}};f.cards.push(better);
 const details=f.catalog.details,validate=f.catalog.validate;
 f.catalog.details=({skus})=>({items:skus.map(s=>f.cards.find(c=>c.skuOver===s)).filter(Boolean)});
 f.catalog.validate=({parts})=>validate({parts:parts.map(p=>({...p,skuOver:p.skuOver===better.skuOver?'gpu':p.skuOver}))});
 const g=jointInvestigation(f.catalog,f.baseline).groups.find(g=>g.resource==='gpuAlternative');
 assert.ok(g?.candidates.some(c=>c.skuOver===better.skuOver));
});

test('a GPU upgrade can require a more expensive native-power PSU funded by other savings',()=>{
 const f=fixture(),e={source:'lab',url:'https://example.test/gpu',metric:'one fixed test',reviewedAt:'2026-11-17',rankingFps:50};
 f.cards.find(c=>c.skuOver==='gpu').performance={gaming:e};
 f.cards.find(c=>c.skuOver==='psu').specifications={ratedPowerW:750,pcieConnectors:[{kind:'pcie_8',count:2,cables:2}]};
 const g={skuOver:'upgrade-gpu',category:'Видеокарты',name:'Upgrade',price:210,stock:10,specifications:{gpu:'New chip',memoryGB:8,powerConnectors:[{kind:'pcie_16',count:1}]},performance:{gaming:{...e,rankingFps:70}}};
 const p={skuOver:'native-psu',category:'Блоки питания',name:'Native power',price:30,stock:10,specifications:{ratedPowerW:750,pcieConnectors:[{kind:'pcie_8',count:2,cables:2},{kind:'pcie_16',count:1,cables:1}]}};
 f.cards.push(g,p);f.catalog.details=({skus})=>({items:skus.map(s=>f.cards.find(c=>c.skuOver===s)).filter(Boolean)});
 f.catalog.validate=({parts})=>{const total=parts.reduce((n,p)=>n+f.cards.find(c=>c.skuOver===p.skuOver).price*p.quantity,0);const ok=total<=420&&(!parts.some(p=>p.skuOver===g.skuOver)||parts.some(v=>v.skuOver===p.skuOver));return {ok,total,warnings:[]};};
 const group=jointInvestigation(f.catalog,f.baseline).groups.find(g=>g.resource==='gpuAlternative');
 assert.ok(group?.candidates.some(c=>c.parts.some(v=>v.skuOver===p.skuOver)&&c.total<=420));
});

test('cheap single modules cannot hide a suitable two-module memory funding alternative',()=>{
 const f=fixture(),e={source:'lab',url:'https://example.test/gpu',metric:'same test',reviewedAt:'2026-11-17',rankingFps:50};
 f.cards.find(c=>c.skuOver==='gpu').performance={gaming:e};
 const singles=Array.from({length:5},(_,i)=>({skuOver:'single'+i,category:'Оперативная память',name:'Single RAM',price:i+1,stock:10,specifications:{memoryType:'DDR4',capacityGB:16,moduleCount:1,speedMTs:2400+i}}));
 const kit={skuOver:'funding-kit',category:'Оперативная память',name:'Kit',price:20,stock:10,specifications:{memoryType:'DDR4',capacityGB:16,moduleCount:2,speedMTs:2666}};
 const gpu={skuOver:'measured-upgrade',category:'Видеокарты',name:'GPU new',price:210,stock:10,specifications:{gpu:'New model',memoryGB:8},performance:{gaming:{...e,rankingFps:70}}};
 f.cards.push(...singles,kit,gpu);f.catalog.details=({skus})=>({items:skus.map(s=>f.cards.find(c=>c.skuOver===s)).filter(Boolean)});
 f.catalog.validate=({parts})=>{const total=parts.reduce((n,p)=>n+f.cards.find(c=>c.skuOver===p.skuOver).price*p.quantity,0);return {ok:total<=420,total,warnings:[]};};
 const group=jointInvestigation(f.catalog,f.baseline).groups.find(g=>g.resource==='gpuAlternative');
 assert.ok(group?.candidates.some(c=>c.parts.some(p=>p.skuOver===kit.skuOver)));
});

test('two installed kits can be replaced by one same-capacity kit to fund a GPU without preserving four occupied slots',()=>{
 const f=fixture(),e={source:'lab',url:'https://example.test/gpu',metric:'same test',reviewedAt:'2026-11-17',rankingFps:50};
 f.cards.find(c=>c.skuOver==='cpu-saving').price=60;f.cards.find(c=>c.skuOver==='case-saving').price=30;
 f.cards.find(c=>c.skuOver==='gpu').performance={gaming:e};
 const kit={skuOver:'single-larger-kit',category:'Оперативная память',name:'One kit',price:40,stock:10,specifications:{memoryType:'DDR4',capacityGB:32,moduleCount:2,speedMTs:2400}};
 const gpu={skuOver:'faster-new-gpu',category:'Видеокарты',name:'GPU new',price:210,stock:10,specifications:{gpu:'New model',memoryGB:8},performance:{gaming:{...e,rankingFps:70}}};f.cards.push(kit,gpu);
 f.catalog.customerRequest=()=>({budget:450,purpose:'Для игр'});
 f.catalog.details=({skus})=>({items:skus.map(s=>f.cards.find(c=>c.skuOver===s)).filter(Boolean)});
 f.catalog.validate=({parts})=>{const total=parts.reduce((n,p)=>n+f.cards.find(c=>c.skuOver===p.skuOver).price*p.quantity,0);return {ok:total<=450,total,warnings:[],parts:parts.map(p=>({...p,category:f.cards.find(c=>c.skuOver===p.skuOver).category,price:f.cards.find(c=>c.skuOver===p.skuOver).price*p.quantity}))};};
 f.base.find(p=>p.skuOver==='ram').quantity=2;f.baseline=f.catalog.validate({parts:f.base});
 const group=jointInvestigation(f.catalog,f.baseline).groups.find(g=>g.resource==='gpuAlternative');
 assert.ok(group?.candidates.some(c=>c.parts.some(p=>p.skuOver===kit.skuOver&&p.quantity===1)&&c.recordedResources.ram.capacityGB===32&&c.recordedResources.ram.moduleCount===2));
});

test('CPU funding exposes a moderate SSD concession before audit instead of only tiny cheapest drives',()=>{
 const f=fixture();
 // Existing catalog rows are mutable fixture facts, not production SKU rules.
 const cpu=f.cards.find(c=>c.skuOver==='cpu');cpu.specifications={socket:'S',cores:6,threads:12};
 const ssd=f.cards.find(c=>c.skuOver==='ssd');ssd.price=100;ssd.specifications={capacityGB:2000,interface:'PCIe 4.0 NVMe'};
 f.cards.push({skuOver:'cpu-more',name:'CPU more',category:'Процессоры',price:90,stock:10,specifications:{socket:'S',cores:10,threads:16}});
 for(const [i,capacity]of [120,128,240,256,512,1000].entries())f.cards.push({skuOver:'ssd-'+capacity,name:'SSD '+capacity,category:'Твердотельные диски (SSD)',price:[1,2,3,4,5,65][i],stock:10,specifications:{capacityGB:capacity,interface:'PCIe 4.0 NVMe'}});
 const bySku=new Map(f.cards.map(c=>[c.skuOver,c]));
 const budget=480;
 f.catalog.details=({skus})=>({items:skus.map(s=>bySku.get(s)).filter(Boolean)});
 f.catalog.customerRequest=()=>({budget,purpose:'Для работы и творчества'});
 f.catalog.validate=({parts})=>{const total=parts.reduce((n,p)=>n+bySku.get(p.skuOver).price*(p.quantity||1),0);return {ok:total<=budget,total,warnings:[],parts:parts.map(p=>({...p,category:bySku.get(p.skuOver).category,price:bySku.get(p.skuOver).price*(p.quantity||1)}))};};
 f.catalog.summary=()=>({categories:[...new Set(f.cards.map(c=>c.category))].map(category=>({category}))});
 const baseline=f.catalog.validate({parts:f.base});assert.equal(baseline.total,480);
 const result=require('../tools/ai-review-investigation.cjs').reviewInvestigation(f.catalog,baseline,{joint:true});
 const candidates=result.groups.filter(g=>g.kind==='joint_resources'&&g.category==='Процессоры').flatMap(g=>g.candidates);
 assert.ok(candidates.some(c=>c.parts.some(p=>p.skuOver==='cpu-more')&&c.parts.some(p=>p.skuOver==='ssd-1000')),JSON.stringify(candidates));
 assert.ok(result.jointSearch.checks<=1200);
 for(const c of candidates)assert.equal(f.catalog.validate({parts:c.parts}).ok,true);
});

test('price/resource screen exposes cheaper larger RAM before choice while preserving all changed-category evidence',()=>{
 const {priceResourceComparisons}=require('../tools/ai-allocation-comparison.cjs'),f=fixture();
 f.cards.push({skuOver:'larger-ram',category:'Оперативная память',specifications:{capacityGB:32,moduleCount:2,speedMTs:2400}},
  {skuOver:'other-ssd',category:'Твердотельные диски (SSD)',specifications:{capacityGB:2000}},
  {skuOver:'other-cpu',category:'Процессоры',specifications:{cores:6,threads:12}},
  {skuOver:'lower-vram',category:'Видеокарты',specifications:{gpu:'Example X',memoryGB:4}});
 const change=replacements=>f.base.map(p=>({...p,skuOver:replacements[p.skuOver]||p.skuOver}));
 const options=[{id:'expensive',total:500,parts:f.base},{id:'cheapest',total:420,parts:change({case:'case-saving'})},
  {id:'capacity',total:450,parts:change({ram:'larger-ram',ssd:'other-ssd'})},
  {id:'different-cpu',total:350,parts:change({cpu:'other-cpu'})},{id:'less-vram',total:300,parts:change({gpu:'lower-vram'})}];
 const before=JSON.stringify(options),screen=priceResourceComparisons(options,f.cards);
 const examples=screen.rows.filter(r=>r[0]==='expensive');assert.equal(examples.length,2);
 assert.deepEqual(examples.find(r=>r[1]==='capacity').slice(2,9),[50,16,32,1000,2000,2,2]);
 assert.deepEqual(examples.find(r=>r[1]==='capacity')[9],['Оперативная память','Твердотельные диски (SSD)']);
 assert.ok(!screen.rows.some(r=>r[0]==='expensive'&&['different-cpu','less-vram'].includes(r[1])));
 assert.equal(JSON.stringify(options),before);assert.equal(screen.selected,undefined);
});

test('price/resource screen shows affordable gains and removes stale subjects after selection',()=>{
 const {priceResourceComparisons}=require('../tools/ai-allocation-comparison.cjs'),f=fixture();
 f.cards.push({skuOver:'larger-memory',category:'Оперативная память',specifications:{capacityGB:32,moduleCount:2,speedMTs:2400}},
  {skuOver:'larger-storage',category:'Твердотельные диски (SSD)',specifications:{capacityGB:4000}});
 const change=replacements=>f.base.map(p=>({...p,skuOver:replacements[p.skuOver]||p.skuOver}));
 const options=[{id:'current',parts:f.base,total:400},{id:'affordable',parts:change({ram:'larger-memory'}),total:450},
  {id:'above-budget',parts:change({ssd:'larger-storage'}),total:550}];
 const screen=priceResourceComparisons(options,f.cards,{ceiling:500,selectedParts:f.base});
 assert.equal(screen.basis,'current_final_choice');assert.equal(screen.rows.length,1);
 assert.equal(screen.rows[0][1],'affordable');assert.equal(screen.rows[0][2],0);assert.equal(screen.rows[0][10],50);assert.equal(screen.rows[0][11],'capacity_gain_within_budget');
 const minimum=priceResourceComparisons(options,f.cards,{ceiling:500,selectedParts:f.base,budgetTarget:false});assert.equal(minimum.rows.length,0);
 const revised=priceResourceComparisons(options,f.cards,{ceiling:500,selectedParts:options[1].parts});assert.ok(revised.rows.every(r=>r[0]==='affordable'));
});

test('early budget screen includes CPU resources without treating other CPUs as equivalent or losing preserved capacities',()=>{
 const {priceResourceComparisons}=require('../tools/ai-allocation-comparison.cjs'),f=fixture();
 const add=(sku,category,specifications)=>f.cards.push({skuOver:sku,category,specifications});
 add('eight','Процессоры',{cores:8,threads:16});add('fewer-threads','Процессоры',{cores:8,threads:8});
 add('unknown','Процессоры',{cores:8});add('small','Оперативная память',{capacityGB:8,moduleCount:1});
 const change=r=>f.base.map(p=>({...p,skuOver:r[p.skuOver]||p.skuOver}));
 const options=[{id:'current',total:808973,parts:f.base},{id:'cpu-upgrade',total:898125,parts:change({cpu:'eight'})},
  {id:'over',total:900001,parts:change({cpu:'eight',case:'case-saving'})},{id:'threads-loss',total:890000,parts:change({cpu:'fewer-threads'})},
  {id:'unknown',total:880000,parts:change({cpu:'unknown'})},{id:'ram-loss',total:899000,parts:change({cpu:'eight',ram:'small'})},
  {id:'equal-count',total:850000,parts:change({cpu:'cpu-saving'})}];
 const before=JSON.stringify(options),screen=priceResourceComparisons(options,f.cards,{ceiling:900000,selectedParts:f.base});
 assert.equal(screen.rows.length,1);const row=Object.fromEntries(screen.columns.map((c,i)=>[c,screen.rows[0][i]]));
 assert.equal(row.alternativeId,'cpu-upgrade');assert.equal(row.extraCostKzt,89152);assert.equal(row.relation,'cpu_resources_within_budget');
 assert.deepEqual([row.cpuCores,row.alternativeCpuCores,row.cpuThreads,row.alternativeCpuThreads],[6,8,12,16]);
 assert.equal(JSON.stringify(options),before);assert.equal(screen.selected,undefined);
 assert.equal(priceResourceComparisons(options,f.cards,{ceiling:900000,selectedParts:f.base,budgetTarget:false}).rows.length,0);
 const noGpu=options.map(o=>({...o,parts:o.parts.filter(p=>p.skuOver!=='gpu')}));
 assert.equal(priceResourceComparisons(noGpu,f.cards,{ceiling:900000,selectedParts:noGpu[0].parts}).rows.length,0);
 const final=priceResourceComparisons(options,f.cards,{ceiling:900000,selectedParts:options[1].parts});
 assert.ok(final.rows.every(r=>r[0]==='cpu-upgrade'));
});

test('budget allocation compares RAM/VRAM funded by a smaller SSD across platforms in both directions',()=>{
 const {allocationGroup}=require('../tools/ai-allocation-comparison.cjs'),f=fixture();
 f.cards.push({skuOver:'ram64',category:'Оперативная память',specifications:{capacityGB:64,moduleCount:2}},
 {skuOver:'gpu16',category:'Видеокарты',specifications:{gpu:'Example X',memoryGB:16}},
 {skuOver:'ssd4tb',category:'Твердотельные диски (SSD)',specifications:{capacityGB:4000}});
 const replace=r=>f.base.map(p=>({...p,skuOver:r[p.skuOver]||p.skuOver}));
 const storage={id:'storage',total:894867,parts:replace({ssd:'ssd4tb'})},memory={id:'memory',total:876755,parts:replace({ram:'ram64',gpu:'gpu16',cpu:'cpu-saving'})};
 const options=[storage,memory],before=JSON.stringify(options);
 const towardMemory=allocationGroup(options,storage.parts,f.cards,{ceiling:900000});
 assert.equal(towardMemory.candidates[0].optionId,'memory');assert.equal(towardMemory.budgetTarget,true);
 assert.ok(towardMemory.candidates[0].changedCategories.includes('Процессоры'));
 const towardStorage=allocationGroup(options,memory.parts,f.cards,{ceiling:900000});
 assert.equal(towardStorage.candidates[0].optionId,'storage');
 assert.equal(towardMemory.preserve,undefined,'tradeoff board must not falsely require the old SSD or VRAM capacity');
 assert.equal(JSON.stringify(options),before);assert.equal(towardMemory.selected,undefined);
 assert.equal(allocationGroup(options,storage.parts,f.cards,{ceiling:800000}),null);
});
test('gaming audit sees a complete faster GPU option requiring both a costlier enclosure and PSU',()=>{
 const f=fixture(),card=sku=>f.cards.find(c=>c.skuOver===sku);
 const sample={source:'fixture',url:'https://example.test',metric:'common test',reviewedAt:'2026-11-18'};
 card('gpu').performance={gaming:{...sample,rankingFps:45}};
 Object.assign(card('different-gpu'),{price:210,specifications:{gpu:'Example Z',memoryGB:8,lengthMm:305,recommendedPsuW:750},performance:{gaming:{...sample,rankingFps:80}}});
 card('case').specifications.maxGpuLengthMm=280;
 Object.assign(card('case-saving'),{price:31,specifications:{maxGpuLengthMm:320}});
 card('psu').specifications.ratedPowerW=550;
 const extra={skuOver:'more-power',category:'Блоки питания',name:'PSU',price:21,stock:1,specifications:{ratedPowerW:750,efficiencyCertification:'80 PLUS Gold'}};
 const details=f.catalog.details,search=f.catalog.search,validate=f.catalog.validate;
 f.catalog.details=q=>({items:[...details(q).items,...(q.skus.includes(extra.skuOver)?[extra]:[])]});
 f.catalog.search=q=>{const r=search(q);if(q.category===extra.category&&q.maxPrice>=extra.price){r.items.push(extra);r.total++;}return r;};
 f.catalog.validate=q=>{
  const ids=q.parts.map(p=>p.skuOver),v=validate({...q,parts:q.parts.map(p=>p.skuOver===extra.skuOver?{...p,skuOver:'psu'}:p)});
  const total=v.total+Number(ids.includes(extra.skuOver));
  return {...v,total,ok:total<=420&&(!ids.includes('different-gpu')||ids.includes('case-saving')&&ids.includes(extra.skuOver))};
 };
 const group=jointInvestigation(f.catalog,f.baseline).groups.find(g=>g.resource==='gpuAlternative');
 const candidate=group.candidates.find(c=>c.skuOver==='different-gpu');
 assert.equal(candidate.total,412);assert.equal(candidate.funding.length,3);
});

test('price alone cannot qualify a same-VRAM graphics swap as a gaming upgrade in research or audit',()=>{
 const f=fixture(),alt=f.cards.find(c=>c.skuOver==='different-gpu');
 alt.price=210;alt.specifications.memoryGB=8;
 Object.assign(f.cards.find(c=>c.skuOver==='cpu-saving').specifications,{cores:2,threads:4});
 assert.ok(!jointInvestigation(f.catalog,f.baseline).groups.some(g=>g.resource==='gpuAlternative'));
 const baseline=f.cards.find(c=>c.skuOver==='gpu'),test={source:'lab',url:'test',metric:'same',reviewedAt:'today'};
 baseline.performance={gaming:{...test,rankingFps:40}};
 alt.performance={gaming:{...test,rankingFps:60}};
 const group=jointInvestigation(f.catalog,f.baseline).groups.find(g=>g.resource==='gpuAlternative');
 assert.ok(group?.candidates.length);
 delete alt.performance;
 const decision={selectedParts:f.base,comparisons:[{parts:group.candidates[0].parts,validation:{ok:true}}]};
 assert.equal(jointCoverage({groups:[group]},decision,f.cards)[0].covered,false);
});
