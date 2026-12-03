'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {resourceSummary,selectionComparisonFacts,warningRepairComparisons}=require('../tools/ai-comparison-facts.cjs');
function fixture(){
 const cards=[['cpu','Процессоры',{cores:6,threads:12}],['previous-cpu','Процессоры',{cores:8,threads:16}],
 ['gpu','Видеокарты',{gpu:'Example',memoryGB:16}],['ram','Оперативная память',{capacityGB:32,moduleCount:2,speedMTs:5600}],
 ['board','Материнские платы',{memorySlots:4}],['ssd','Твердотельные диски (SSD)',{capacityGB:1000,interface:'PCIe 4.0 NVMe'}],
 ['cooler','Кулеры для процессоров',{tdpW:220,noiseDba:29}],['repair','Кулеры для процессоров',{tdpW:160,noiseDba:24.59}],
 ['other','Кулеры для процессоров',{tdpW:160,noiseDba:24.59}]].map(([skuOver,category,specifications])=>({skuOver,category,name:skuOver,specifications}));
 const parts=['cpu','gpu','ram','board','ssd','cooler'].map(skuOver=>({skuOver,quantity:skuOver==='ram'?2:1}));
 const replace=(sku)=>parts.map(p=>({...p,skuOver:p.skuOver==='cooler'?sku:p.skuOver}));
 const options=[{id:'current',parts,total:883651,warnings:['Lighting connection unavailable']},
 {id:'repair',parts:replace('repair'),total:876755,warnings:[]},
 {id:'new-warning',parts:replace('other'),total:870000,warnings:['Different warning']}];
 return {cards,parts,options};
}
test('selection and audit share actual final resource arithmetic, never historical CPU or inferred GPU memory',()=>{
 const f=fixture(),before=JSON.stringify(f);
 const facts=selectionComparisonFacts(f.options,f.cards,{selectedParts:f.parts,requirements:[{optionIds:['repair']}]});
 assert.equal(facts.resources.cpuSku,'cpu');assert.equal(facts.resources.vramGB,16);assert.equal(facts.resources.ramTotalGB,64);
 assert.equal(facts.resources.ramModules,4);assert.equal(facts.resources.freeMemorySlots,0);
 const alt=facts.alternatives[0];assert.equal(alt.resources.vramGB,16);assert.equal(alt.alternativeMinusSelected,-6896);
 assert.deepEqual(alt.resources,resourceSummary(f.options[1].parts,new Map(f.cards.map(c=>[c.skuOver,c]))));
 assert.deepEqual(alt.changes[0].recordedDifferences.map(d=>[d.field,d.selected,d.alternative]),[
  ['specifications.noiseDba',29,24.59],['specifications.tdpW',220,160]]);
 assert.equal(JSON.stringify(f),before);
});
test('early warning comparisons expose a full cheaper repair without selecting it or accepting new warnings',()=>{
 const f=fixture(),screen=warningRepairComparisons(f.options,f.cards);
 assert.equal(screen.rows.length,2);const row=screen.rows.find(r=>r.optionId==='current');
 assert.ok(!screen.rows.some(r=>r.optionId==='current'&&r.alternativeId==='new-warning'));assert.equal(row.optionId,'current');assert.equal(row.alternativeId,'repair');
 assert.equal(row.alternativeMinusSelected,-6896);assert.deepEqual(row.removedWarnings,f.options[0].warnings);
 assert.equal(row.changes[0].category,'Кулеры для процессоров');assert.equal(screen.selected,undefined);
 assert.match(screen.scope,/not quality/);assert.match(screen.scope,/not a shared measurement/);
});
test('facts and warnings rebase after AI revision, and unknown values stay unknown',()=>{
 const f=fixture();let options=f.options;
 const final=selectionComparisonFacts(options,f.cards,{selectedParts:options[1].parts,requirements:[{optionIds:['current']}]});
 assert.equal(final.optionId,'repair');assert.equal(final.alternatives[0].alternativeMinusSelected,6896);
 assert.deepEqual(warningRepairComparisons(options,f.cards,{selectedParts:options[1].parts}).rows,[]);
 f.cards.find(c=>c.skuOver==='gpu').specifications={};
 assert.equal(selectionComparisonFacts(options,f.cards,{selectedParts:f.parts}).resources.vramGB,null);
 assert.equal(selectionComparisonFacts(options,f.cards),null);
});

test('resource allocation matrix exposes every offered full allocation before choice and preserves unknown VRAM',()=>{
 const {resourceAllocationMatrix}=require('../tools/ai-comparison-facts.cjs'),f=fixture();
 f.cards.find(c=>c.skuOver==='gpu').specifications={};
 const matrix=resourceAllocationMatrix(f.options,f.cards);
 assert.equal(matrix.rows.length,f.options.length);const row=Object.fromEntries(matrix.columns.map((c,i)=>[c,matrix.rows[0][i]]));
 assert.equal(row.ramGB,64);assert.equal(row.vramGB,null);assert.equal(row.ssdGB,1000);assert.equal(row.cpuSku,'cpu');
 assert.equal(matrix.selected,undefined);
});
test('one shared connection finding preserves distinct repairs and independent pair findings',async()=>{
 const {cards,parts,options}=fixture();
 cards.push({skuOver:'replacement-board',category:'Материнские платы',specifications:{}});
 options.push({id:'board',total:882000,warnings:[],parts:parts.map(p=>p.skuOver==='board'?{...p,skuOver:'replacement-board'}:p)});
 const repairs=warningRepairComparisons(options,cards,{selectedParts:parts}).rows;
 assert.deepEqual(repairs.map(r=>r.alternativeId),['repair','board']);
 const {screenChoice,auditDisputes}=require('../tools/ai-choice-disputes.cjs');
 const decision={selectedParts:parts,selectedWarnings:options[0].warnings,selectedTotal:options[0].total,
  comparisons:options.slice(1).map(o=>({parts:o.parts,validation:o,reason:'Сопоставлены цены.'}))};
 const request={budget:900000};
 const issues=screenChoice(request,decision,cards);
 const result=await auditDisputes({request,decision,cards,issues,provider:async({schema})=>
  Object.fromEntries(schema.required.map(id=>[id,{verdict:['selectedWarnings','c0'].includes(id)?'revise':'justified',reason:'Проверен отдельный вопрос.'}]))});
 assert.equal(result.accepted,false);
 assert.deepEqual(result.findings.map(f=>f.code),['unresolved_warning','unjustified_tradeoff']);
 assert.equal(result.findings[0].evidence[0].field,'selectedWarnings');
});
