'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {validateBuildDecision}=require('../tools/ai-build-decision.cjs');
const {createAiBuildPlanner:rawCreatePlanner}=require('../tools/ai-build-planner.cjs');
const {reviewedAudit}=require('./fixtures/audit-response.cjs');
const createAiBuildPlanner=args=>rawCreatePlanner({...args,decisionAuditor:args.decisionAuditor&&reviewedAudit(args.decisionAuditor)});
const {comparableFactFields}=require('../tools/ai-build-decision.cjs');
function fixture(){
 const cards=[{skuOver:'old',category:'RAM',specifications:{capacityGB:16,speedMTs:2400},price:20},
  {skuOver:'new',category:'RAM',specifications:{capacityGB:16,speedMTs:3200},price:30}];
 const parts=sku=>[{skuOver:sku,quantity:1}];
 const catalog={snapshotId:'s',customerRequest:()=>({budget:100}),summary:()=>({total:2}),
  details:({skus})=>({items:cards.filter(c=>skus.includes(c.skuOver))}),search:()=>({total:1,items:[cards[1]]}),
  validate:({parts:p})=>({ok:true,parts:p.map(row=>({...row,category:'RAM'})),total:p[0].skuOver==='old'?20:30,warnings:[]})};
 const baseline=catalog.validate({parts:parts('old')});
 const review={summary:'Сравнены реальные варианты памяти в рамках бюджета.',comparisons:[{parts:parts('new'),reason:'Более высокая частота сама по себе не доказывает прирост FPS; учтена разница цены.',
  evidence:[{selectedSku:'old',alternativeSku:'new',field:'specifications.speedMTs'}]}],limitations:['Сравнение ограничено изученными товарами.']};
 return {cards,catalog,baseline,selectedParts:parts('old'),review};
}
test('server prices replace hallucinated premiums without losing technical numbers',()=>{
 const f=fixture();
 f.review.comparisons[0].reason='Вариант на 5 687 ₸ дороже. DDR4-3200 не гарантирует прирост FPS на RTX 5060.';
 const r=validateBuildDecision(f);
 assert.equal(r.ok,true);
 assert.equal(r.report.comparisons[0].priceDifference,10);
 assert.equal(r.report.comparisons[0].reason,'Вариант дороже. DDR4-3200 не гарантирует прирост FPS на RTX 5060.');
});
test('auditor sees authoritative amounts and can still reject unsupported benefits',async()=>{
 const {auditDisputes}=require('../tools/ai-choice-disputes.cjs');
 const parts=[{skuOver:'new',quantity:1,price:789154}];
 const result=await auditDisputes({request:{budget:790000},cards:[],
  decision:{selectedPrices:[{skuOver:'old',quantity:1,price:783413}],selectedTotal:783413,
    comparisons:[{parts,validation:{parts,total:789154,warnings:[]},reason:'Более быстрая память.'}]},
  issues:[{id:'c0',index:0,delta:5741,flags:['budget_target_value']}],
  provider:async({instructions,input})=>{
   assert.match(instructions,/Never sum lines/);
   const facts=JSON.parse(input[0].content);
   assert.equal(facts.selected.total,783413);
   assert.equal(facts.disputes[0].delta,5741);
   return {c0:{verdict:'revise',reason:'Цена — 800 000 ₸. Прирост FPS не подтверждён.'}};
  }});
 assert.equal(result.accepted,false);
 assert.equal(result.findings[0].detail,'c0: Прирост FPS не подтверждён.');
});
test('validator line totals already include the quantity',()=>{
 const {checkLineTotals}=require('../tools/build-price-narrative.cjs');
 const parts=[{quantity:2,price:229520},{quantity:1,price:123.45}];
 checkLineTotals(parts,229643.45);
 assert.throws(()=>checkLineTotals(parts,229643.46),/inconsistent_build_total/);
 assert.throws(()=>checkLineTotals(parts,459163.45),/inconsistent_build_total/);
});
test('server facts describe AI-chosen builds without manual references or a redundant original comparison',()=>{
 const f=fixture();f.cards.push({skuOver:'other',category:'RAM',specifications:{capacityGB:32,speedMTs:3600}});
 f.selectedParts=[{skuOver:'new',quantity:1}];
 f.review.comparisons=[{changes:[{skuOver:'other',quantity:1}],reason:'More capacity is a resource tradeoff, not a measured FPS gain.'}];
 const before=JSON.stringify(f),r=validateBuildDecision({...f,serverFacts:true});
 assert.equal(r.ok,true);assert.equal(r.report.evidenceSource,'server-recorded-differences');
 assert.equal(r.report.selectedParts[0].skuOver,'new');assert.equal(r.report.comparisons[0].parts[0].skuOver,'other');
 assert.equal(r.report.comparisons[0].changes[0].category,'RAM');
 assert.equal(r.report.comparisons[0].changes[0].selectedResources.capacityGB,16);
 assert.equal(r.report.comparisons[0].changes[0].alternativeResources.capacityGB,32);
 assert.ok(r.report.comparisons[0].evidence.some(e=>e.field==='specifications.capacityGB'&&e.selectedValue===16&&e.alternativeValue===32));
 assert.equal(JSON.stringify(f),before);
 assert.equal(validateBuildDecision(f).ok,false);
});
test('server normalizes an explicit remove/add replacement but never chooses between competing positive SKUs',()=>{
 const f=fixture();f.selectedParts=[{skuOver:'new',quantity:1}];
 f.review.comparisons=[{changes:[{skuOver:'new',quantity:0},{skuOver:'old',quantity:1}],reason:'Lower-cost resource tradeoff.'}];
 const r=validateBuildDecision({...f,serverFacts:true});assert.equal(r.ok,true);
 assert.deepEqual(r.report.comparisons[0].parts,[{skuOver:'old',quantity:1}]);
 assert.equal(r.report.selectedParts[0].skuOver,'new');
 const signature=require('../tools/ai-build-decision.cjs').decisionSignature;
 const changed=validateBuildDecision({...f,baseline:{...f.baseline,total:f.baseline.total+1},serverFacts:true});
 assert.notEqual(signature(r.report),signature(changed.report));
 f.cards.push({skuOver:'third',category:'RAM',specifications:{capacityGB:32}});
 f.review.comparisons[0].changes.push({skuOver:'third',quantity:1});
 assert.equal(validateBuildDecision({...f,serverFacts:true}).error,'duplicate_category_change');
});
test('enriched search removes a paid inspection step but cannot bypass a blocking independent audit',async()=>{
 const f=fixture();let commands=0,audits=0;
 const script=[{action:'batch',arguments:JSON.stringify({queries:[{category:'RAM',limit:2}]}),explanation:''},
  {action:'propose',arguments:JSON.stringify({parts:f.selectedParts}),explanation:''}];
 const c={...f.catalog,search:()=>({total:2,items:f.cards.map(c=>({...c,name:c.skuOver,stock:1}))})};
 const result=await createAiBuildPlanner({catalog:c,serverFacts:true,reviewFirstBuild:true,requireQualityEvidence:true,
  provider:async({input})=>{
   commands++;
   if(commands===2)assert.ok(input.some(t=>t.content.includes('"tool":"details"')));
   if(script.length)return script.shift();
   if(commands===4)assert.ok(input.some(t=>t.content.includes('decision_audit_rejected')));
   return {action:'review',arguments:JSON.stringify({parts:[{skuOver:'new',quantity:1}],review:{summary:commands===4?'The premium buys the recorded higher transfer rate. The cheaper kit remains viable at its lower price.':'AI selects the higher-cost RAM after considering the tradeoff.',
    comparisons:[{changes:[{skuOver:'old',quantity:1}],reason:'Recorded lower speed and lower cost; no guaranteed application speed gain.'}],limitations:['No application benchmark.']}}),explanation:''};
  },decisionAuditor:async({input})=>{
   const data=JSON.parse(input[0].content);assert.ok(data.cards.old);assert.ok(data.cards.new);
   if(++audits===1)return {findings:[{severity:'blocking',code:'unjustified_tradeoff',detail:'Explain the premium.',
    evidence:[{scope:'decision',skuOver:null,field:'summary'}]}]};
   return {findings:[]};
  }}).run({requestId:'simplified-quality'});
 assert.equal(result.ok,true);assert.equal(result.calls,6);assert.equal(commands,4);assert.equal(audits,2);
 assert.equal(result.validation.parts[0].skuOver,'new');assert.equal(result.decisionReport.audit.accepted,true);
 assert.ok(result.trace.some(t=>t.action==='decision_audit'&&t.ok===false));
});
test('exact AI-selected SKUs are loaded automatically while independent audit still controls publication',async()=>{
 for(const accepted of [false,true]){
  const f=fixture();let commands=0,audits=0;
  const result=await createAiBuildPlanner({catalog:f.catalog,serverFacts:true,maxCalls:3,reviewFirstBuild:true,requireQualityEvidence:true,
   provider:async()=>++commands===1?{action:'propose',arguments:JSON.stringify({parts:f.selectedParts}),explanation:''}:
    {action:'review',arguments:JSON.stringify({parts:[{skuOver:'new',quantity:1}],review:{summary:'AI selects RAM.',comparisons:[{changes:[{skuOver:'old',quantity:1}],reason:'Cost and resource tradeoff.'}],limitations:[]}}),explanation:''},
   decisionAuditor:async({input})=>{
    audits++;const data=JSON.parse(input[0].content);
    assert.equal(data.cards.new.specifications.speedMTs,3200);assert.equal(data.cards.old.specifications.speedMTs,2400);
    return {findings:accepted?[]:[{severity:'blocking',code:'unjustified_tradeoff',detail:'Justify the extra cost.',evidence:[{scope:'decision',skuOver:null,field:'summary'}]}]};
   }}).run({requestId:'automatic-cards-'+accepted});
  assert.equal(result.ok,accepted);assert.equal(audits,1);assert.equal(commands,2);
  if(accepted)assert.equal(result.validation.parts[0].skuOver,'new');
 }
});
test('all invalid references are returned together with valid fields for the actual comparison',()=>{
 const f=fixture();f.review.comparisons[0].evidence=['specifications.gpu','performance.gaming.referenceFps','specifications.memoryProfiles','specifications.absent'].map(field=>({selectedSku:'old',alternativeSku:'new',field}));
 const result=validateBuildDecision(f);
 assert.equal(result.ok,false);assert.equal(result.invalidReferences.length,4);
 assert.ok(result.invalidReferences.every(r=>r.comparisonIndex===0));
 const options=result.evidenceOptions[0].pairs.find(p=>p.selectedSku==='old'&&p.alternativeSku==='new');
 assert.ok(options.fields.includes('specifications.speedMTs'));assert.ok(!options.fields.includes('specifications.gpu'));
 f.review.comparisons[0].evidence=[{selectedSku:'old',alternativeSku:'new',field:'specifications.speedMTs'}];
 assert.equal(validateBuildDecision(f).ok,true);
});
test('missing original comparison returns exact deltas and evidence, including optional removals',()=>{
 const f=fixture();
 f.cards.push({skuOver:'other',category:'RAM',specifications:{speedMTs:3600,capacityGB:16}},
  {skuOver:'extra',category:'extra',specifications:{capacityGB:100}});
 f.selectedParts=[{skuOver:'new',quantity:1},{skuOver:'extra',quantity:1}];
 f.review.comparisons=[{changes:[{skuOver:'other',quantity:1}],reason:'Recorded speed difference, without guaranteed FPS gain.',
  evidence:[{selectedSku:'new',alternativeSku:'other',field:'specifications.speedMTs'}]}];
 const rejected=validateBuildDecision(f);assert.equal(rejected.error,'compare_original_build');
 const original=rejected.requiredOriginalComparison;
 assert.deepEqual(original.changes,[{skuOver:'old',quantity:1},{skuOver:'extra',quantity:0}]);
 assert.ok(original.evidenceOptions.some(p=>p.selectedSku==='new'&&p.alternativeSku==='old'&&p.fields.includes('specifications.speedMTs')));
 f.review.comparisons.push({changes:original.changes,reason:'Original baseline retains less expensive RAM with lower recorded speed and removes optional storage.',
  evidence:[{selectedSku:'new',alternativeSku:'old',field:'specifications.speedMTs'}]});
 const accepted=validateBuildDecision(f);assert.equal(accepted.ok,true);
 assert.deepEqual(accepted.report.comparisons[1].parts,original.parts);
});
test('decision records actual facts and full validated alternatives without choosing by price',()=>{
 const f=fixture(),r=validateBuildDecision(f);
 assert.equal(r.ok,true);assert.equal(r.report.decision,'kept');assert.equal(r.report.selectedTotal,20);
 assert.equal(r.report.comparisons[0].priceDifference,10);
 assert.equal(r.report.comparisons[0].evidence[0].selectedValue,2400);
 assert.equal(r.report.comparisons[0].evidence[0].alternativeValue,3200);
 assert.equal(r.report.narrativeVerified,false);
});
test('interrupted audit retries the same decision once without regenerating the comparison',async()=>{
 const f=fixture();let commands=0,audits=0;
 const script=[{action:'details',arguments:JSON.stringify({skus:['old','new']}),explanation:''},
  {action:'propose',arguments:JSON.stringify({parts:f.selectedParts}),explanation:''},
  {action:'review',arguments:JSON.stringify({parts:f.selectedParts,review:f.review}),explanation:''}];
 const result=await createAiBuildPlanner({catalog:f.catalog,provider:async()=>{commands++;return script.shift();},
  reviewFirstBuild:true,requireQualityEvidence:true,decisionAuditor:async()=>{
   if(++audits===1)throw Error('ai_transport_interrupted');return {accepted:true,findings:[]};
  }}).run({requestId:'audit-transport-recovery'});
 assert.equal(result.ok,true);assert.equal(result.calls,5);assert.equal(commands,3);assert.equal(audits,2);
 assert.equal(result.decisionReport.audit.accepted,true);
});
test('declared changes reconstruct the whole alternative without choosing any replacement',()=>{
 const f=fixture();delete f.review.comparisons[0].parts;f.review.comparisons[0].changes=[{skuOver:'new',quantity:1}];
 const before=JSON.stringify(f.selectedParts),r=validateBuildDecision(f);
 assert.equal(r.ok,true);assert.deepEqual(r.report.comparisons[0].parts,[{skuOver:'new',quantity:1}]);
 assert.equal(JSON.stringify(f.selectedParts),before);
});
test('full alternative includes unchanged parts and removes optional items by omission',()=>{
 const f=fixture();f.cards.push({skuOver:'case',category:'case',specifications:{fans:2}},
  {skuOver:'extra',category:'HDD',specifications:{capacityGB:1000}});
 f.selectedParts.push({skuOver:'case',quantity:1},{skuOver:'extra',quantity:1});
 f.baseline.parts=f.selectedParts.map(p=>({...p}));
 f.review.comparisons[0]={parts:[{skuOver:'old',quantity:1},{skuOver:'case',quantity:1}],
  reason:'Без дополнительного диска дешевле, но меньше места; основной SSD сохранён.',
  evidence:[{selectedSku:'extra',alternativeSku:'extra',field:'quantity'}]};
 const result=validateBuildDecision(f);assert.equal(result.ok,true);
 assert.deepEqual(result.report.comparisons[0].parts,f.review.comparisons[0].parts);
 assert.deepEqual(result.report.comparisons[0].evidence[0],{selectedSku:'extra',alternativeSku:'extra',field:'quantity',selectedValue:1,alternativeValue:0,different:true});
 assert.equal(f.selectedParts.length,3);
});
test('invalid chosen composition returns exact violations and repair instructions',()=>{
 const f=fixture();f.catalog.validate=({parts})=>({ok:false,parts,total:20,violations:[{code:'duplicate_category',detail:'Two RAM candidates in one composition'}]});
 const result=validateBuildDecision(f);assert.equal(result.error,'invalid_review_selection');
 assert.equal(result.validation.violations[0].code,'duplicate_category');assert.match(result.hint,/ONE COMPLETE/);
 assert.deepEqual(result.selectedParts,f.selectedParts);
});
test('invalid reference returns actual differing fields rather than requiring another paid inspection',()=>{
 const f=fixture();f.review.comparisons[0].evidence[0].field='specifications.fakeSpeed';
 const result=validateBuildDecision(f);assert.equal(result.error,'missing_fact');
 assert.deepEqual(result.failedReference,f.review.comparisons[0].evidence[0]);
 assert.deepEqual(result.allowedEvidenceFields,['specifications.speedMTs']);
 assert.deepEqual(comparableFactFields(f.cards[0],f.cards[1]),['specifications.speedMTs']);
 f.cards[1].specifications.speedMTs=2400;assert.deepEqual(comparableFactFields(...f.cards),[]);
});
test('the final allowed valid proposal still gets its required review and audit',async()=>{
 const phases=[];
 const f=fixture();const commands=[{action:'details',arguments:JSON.stringify({skus:['old','new']}),explanation:''},
  {action:'propose',arguments:JSON.stringify({parts:f.selectedParts}),explanation:''},
  {action:'review',arguments:JSON.stringify({parts:f.selectedParts,review:f.review}),explanation:''}];
 const planner=createAiBuildPlanner({catalog:f.catalog,provider:async()=>commands.shift(),maxProposals:1,
  reviewFirstBuild:true,requireQualityEvidence:true,decisionAuditor:async()=>({accepted:true,findings:[]}),onProgress:event=>phases.push(event.phase)});
 const result=await planner.run({requestId:'last-valid-proposal'});
 assert.equal(result.ok,true);assert.equal(result.proposals,1);assert.equal(result.calls,4);
 assert.equal(result.decisionReport.audit.accepted,true);
 assert.deepEqual(phases,['planning','planning','comparison','audit']);
});
test('redundant self and duplicate comparisons do not discard a genuine feasible alternative',()=>{
 const f=fixture(),real=structuredClone(f.review.comparisons[0]);
 f.review.comparisons=[{...structuredClone(real),parts:structuredClone(f.selectedParts)},real,structuredClone(real)];
 const result=validateBuildDecision(f);assert.equal(result.ok,true);
 assert.equal(result.report.comparisons.length,1);
 assert.deepEqual(result.report.ignoredComparisons,[{reason:'same_as_selected'},{reason:'duplicate_alternative'}]);
});
test('hardware inventories are comparable while raw formatting alone proves no difference',()=>{
 const f=fixture();f.review.comparisons[0].evidence[0].field='specifications.headers';
 f.cards[0].specifications.headers=[{kind:'usb',count:1,raw:'pretty old text'}];
 f.cards[1].specifications.headers=[{kind:'usb',count:1,raw:'another spelling'}];
 assert.equal(validateBuildDecision(f).error,'different_nonprice_facts_required');
 f.cards[1].specifications.headers[0].count=2;const r=validateBuildDecision(f);
 assert.equal(r.ok,true);assert.equal(r.report.comparisons[0].evidence[0].alternativeValue[0].raw,undefined);
});
test('a validated cheaper replacement can be compared back to the premium at identical recorded specifications',()=>{
 const f=fixture();f.cards[1].specifications={...f.cards[0].specifications};
 const result=validateBuildDecision({...f,serverFacts:true});
 assert.equal(result.ok,true);
 assert.deepEqual(result.report.comparisons[0].evidence,[]);
 assert.equal(result.report.comparisons[0].priceDifference,10);
});
test('optional category additions and removals are explicit, quantities are facts of the full composition',()=>{
 const f=fixture();f.cards.push({skuOver:'extra',category:'extra',specifications:{capacityGB:8}});
 f.review.comparisons[0]={changes:[{skuOver:'extra',quantity:1}],reason:'Дополнительное устройство — явный компромисс.',evidence:[{selectedSku:'extra',alternativeSku:'extra',field:'quantity'}]};
 let r=validateBuildDecision(f);assert.equal(r.ok,true);assert.equal(r.report.comparisons[0].evidence[0].selectedValue,0);
 f.selectedParts.push({skuOver:'extra',quantity:1});f.review.comparisons[0].changes[0].quantity=0;
 r=validateBuildDecision(f);assert.equal(r.ok,true);assert.equal(r.report.comparisons[0].evidence[0].alternativeValue,0);
});
test('unchanged context facts are allowed when the comparison also cites a real difference',()=>{
 const f=fixture();f.review.comparisons[0].evidence.push({selectedSku:'old',alternativeSku:'new',field:'specifications.capacityGB'});
 const r=validateBuildDecision(f);assert.equal(r.ok,true);
 assert.equal(r.report.comparisons[0].evidence[1].different,false);
});
test('rejected comparisons identify missing inspections and complete-composition failures',()=>{
 const f=fixture();f.cards.pop();let r=validateBuildDecision(f);
 assert.deepEqual(r.missingSkus,['new']);assert.deepEqual(r.nextAction,{action:'details',skus:['new']});
 const other=fixture();other.catalog.validate=({parts})=>({ok:parts[0].skuOver==='old',parts,total:30,violations:parts[0].skuOver==='new'?[{code:'platform_mismatch',detail:'socket'}]:[]});
 r=validateBuildDecision(other);assert.equal(r.error,'feasible_alternative_required');
 assert.equal(r.comparisonValidations[0].violations[0].code,'platform_mismatch');
});
for(const [label,mutate,error] of [
 ['price alone',f=>{f.review.comparisons[0].evidence[0].field='price';},'invalid_fact_reference'],
 ['equal facts',f=>{f.review.comparisons[0].evidence[0].field='specifications.capacityGB';},'different_nonprice_facts_required'],
 ['invented fact',f=>{f.review.comparisons[0].evidence[0].field='specifications.imaginaryFps';},'missing_fact'],
 ['prototype path',f=>{f.review.comparisons[0].evidence[0].field='specifications.__proto__';},'invalid_fact_reference'],
 ['uninspected alternative',f=>{f.cards.pop();},'inspect_comparison_parts'],
 ['same composition',f=>{f.review.comparisons[0].parts=f.selectedParts;},'distinct_alternative_required'],
 ['incompatible alternatives only',f=>{f.catalog.validate=({parts:p})=>({ok:p[0].skuOver==='old',parts:p,total:30});},'feasible_alternative_required'],
])test(`review rejects ${label}`,()=>{const f=fixture();mutate(f);const r=validateBuildDecision(f);assert.equal(r.ok,false);assert.equal(r.error,error);});
test('different prices do not force spending: a more expensive selected composition can be justified too',()=>{
 const f=fixture();f.selectedParts=[{skuOver:'new',quantity:1}];f.review.comparisons[0].parts=[{skuOver:'old',quantity:1}];
 f.review.comparisons[0].evidence[0]={selectedSku:'new',alternativeSku:'old',field:'specifications.speedMTs'};
 const r=validateBuildDecision(f);assert.equal(r.ok,true);assert.equal(r.report.decision,'revised');assert.equal(r.report.selectedTotal,30);
});
test('measured performance comparisons require the same recorded source and metric',()=>{
 const f=fixture();
 f.cards.forEach((c,i)=>{c.performance={gaming:{source:'Source',url:'https://example.test/cohort',metric:'same reference test',referenceFps:100+i*10}};});
 f.review.comparisons[0].evidence[0].field='performance.gaming.referenceFps';
 assert.equal(validateBuildDecision(f).ok,true);
 f.cards[1].performance.gaming.metric='another resolution and settings';
 assert.equal(validateBuildDecision(f).error,'noncomparable_measurements');
 delete f.cards[1].performance.gaming.source;
 assert.equal(validateBuildDecision(f).error,'noncomparable_measurements');
 f.review.comparisons[0].evidence[0].field='performance.gaming';
 assert.equal(validateBuildDecision(f).error,'concrete_fact_required');
 f.review.comparisons[0].evidence[0].field='performance.gaming.metric';
 assert.equal(validateBuildDecision(f).error,'invalid_fact_reference');
});
test('workload scores are comparable only over the same versioned application cohorts',()=>{
 const f=fixture();
 f.cards.forEach((c,i)=>{c.performance={workload:{score:100+i*20,tasks:[{
  application:'photoshop',operation:'interactive',priority:'primary',status:'measured',score:100+i*20,
  evidence:{cohort:'application-test',version:1,url:'https://example.test/workload',metric:'score',value:100+i*20}}]}};});
 for(const field of ['performance.workload.score','performance.workload.tasks.0.score','performance.workload.tasks.0.evidence.value']){
  f.review.comparisons[0].evidence[0].field=field;assert.equal(validateBuildDecision(f).ok,true);
 }
 f.cards[1].performance.workload.tasks[0].evidence.version=2;
 assert.equal(validateBuildDecision(f).error,'noncomparable_measurements');
});
test('strict planner cannot finish with stop or an unreasoned proposal',async()=>{
 const f=fixture(),action=(action,args)=>({action,arguments:JSON.stringify(args),explanation:''});
 const script=[action('details',{skus:['old']}),action('propose',{parts:f.selectedParts}),
  action('search',{}),action('stop',{}),action('details',{skus:['new']}),
  action('review',{parts:f.selectedParts,review:f.review})];
 const result=await createAiBuildPlanner({catalog:f.catalog,reviewFirstBuild:true,requireQualityEvidence:true,
  provider:async()=>script.shift()}).run({requestId:'strict'});
 assert.equal(result.ok,true);assert.equal(result.calls,6);assert.equal(result.decisionReport.comparisons.length,1);
 assert.ok(result.trace.some(row=>row.error==='quality_review_required'));
});
test('call limit never certifies a baseline as a reviewed choice',async()=>{
 const f=fixture();let n=0;
 const result=await createAiBuildPlanner({catalog:f.catalog,maxCalls:3,reviewFirstBuild:true,requireQualityEvidence:true,
  provider:async()=>++n===1?{action:'details',arguments:'{"skus":["old"]}',explanation:''}:
  {action:'propose',arguments:JSON.stringify({parts:f.selectedParts}),explanation:''}}).run({requestId:'no-review'});
 assert.equal(result.ok,false);assert.equal(result.qualityReviewComplete,false);assert.equal(result.decisionReport,undefined);
});

test('confirmed audit token exhaustion retries the identical decision once with compact checks within the original call limit',async()=>{
 for(const [error,expectedAudits,maxCalls,ok,maxAuditCalls=0]of [['ai_output_limit',2,3,true,2],['ai_output_limit',1,3,false,1],['ai_output_limit',2,5,true],['ai_audit_text_incomplete',2,5,true],['ai_output_limit',1,4,false],['ai_http_502',1,6,false],['ai_output_limit',2,6,false]]){
  const f=fixture();let commands=0,audits=0,firstInput;
  const script=[{action:'details',arguments:JSON.stringify({skus:['old','new']}),explanation:''},
   {action:'propose',arguments:JSON.stringify({parts:f.selectedParts}),explanation:''},
   {action:'review',arguments:JSON.stringify({parts:f.selectedParts,review:f.review}),explanation:''}];
  const result=await rawCreatePlanner({catalog:f.catalog,maxCalls,maxAuditCalls,provider:async()=>{commands++;return script.shift();},
   reviewFirstBuild:true,requireQualityEvidence:true,decisionAuditor:async({input,schema})=>{
    audits++;if(audits===1){firstInput=JSON.stringify(input);throw Error(error);}
    assert.equal(JSON.stringify(input),firstInput);assert.ok(schema.properties.comparisonReview.properties.checks);
    if(!ok)throw Error('ai_output_limit');
    const d=JSON.parse(input[0].content),b=d.decision.budgetReview;
    return {findings:[],approvedNarrative:null,comparisonReview:{basisId:d.decision.comparisonBasis.id,
     checks:Object.fromEntries(d.decision.comparisons.map((_,i)=>['c'+i,{verdict:'verified',reason:null}]))},
     budgetAssessment:{basisId:b.basisId,remainingBudget:b.remainingBudget,verdict:'justified',reason:'Fixture.',evidence:[Object.keys(d.evidenceIndex).find(k=>d.evidenceIndex[k][2]==='budgetReview')]}};
   }}).run({requestId:'audit-output-recovery'});
  assert.equal(result.ok,ok);assert.equal(commands,3);assert.equal(audits,expectedAudits);assert.ok(result.calls<=maxCalls+maxAuditCalls);
  if(ok){assert.equal(result.decisionReport.audit.accepted,true);assert.equal(result.trace.filter(t=>t.action==='audit_output_recovery').length,1);}
 }
});
