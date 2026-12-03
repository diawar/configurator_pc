'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {auditBuildDecision:rawAuditBuildDecision}=require('../tools/ai-decision-audit.cjs');
const {reviewedAudit}=require('./fixtures/audit-response.cjs');
const auditBuildDecision=args=>rawAuditBuildDecision({...args,provider:reviewedAudit(args.provider)});
const {createAiBuildPlanner:rawCreatePlanner}=require('../tools/ai-build-planner.cjs');
const createAiBuildPlanner=args=>rawCreatePlanner({...args,decisionAuditor:args.decisionAuditor&&reviewedAudit(args.decisionAuditor)});
const decision={selectedParts:[{skuOver:'a',quantity:1}],comparisons:[{parts:[{skuOver:'b',quantity:1}],reason:'unsupported faster claim'}]};
const blocking={accepted:false,findings:[{severity:'blocking',code:'unsupported_claim',detail:'Утверждение о скорости не подтверждено.',evidence:[{scope:'decision',skuOver:null,field:'comparisons.0.reason'}]}]};
const args={catalog:{customerRequest:()=>({purpose:'Для игр'}),validate:()=>({ok:true,parts:decision.selectedParts})},baseline:{parts:decision.selectedParts},decision,cards:[]};
test('audit retains the actual card facts once instead of duplicating inventories in every evidence row',async()=>{
 const specifications={headers:Array.from({length:20},(_,i)=>({kind:'header'+i,details:'recorded-fact-'+i}))};
 const reviewed={...decision,selectedTotal:99,selectedWarnings:[],
  comparisons:decision.comparisons.map(c=>({...c,evidence:[{selectedSku:'a',alternativeSku:'b',field:'specifications.headers',
   selectedValue:specifications.headers,alternativeValue:[],different:true}]}))};
 await auditBuildDecision({...args,decision:reviewed,cards:[{skuOver:'a',specifications}],provider:async({input})=>{
  const data=JSON.parse(input[0].content);
  assert.deepEqual(data.cards.a.specifications,specifications);
  assert.equal(data.decision.comparisons[0].evidence[0].selectedValue,undefined);
  assert.deepEqual(data.selectedValidation.parts,decision.selectedParts);
  assert.equal(input[0].content.split('recorded-fact-19').length-1,1);
  return {findings:[]};
 }});
 assert.deepEqual(reviewed.comparisons[0].evidence[0].selectedValue,specifications.headers);
});
test('live audit uses indexed real evidence and cannot invent a path',async()=>{
 const report=await auditBuildDecision({...args,provider:async({schema,input})=>{
  const data=JSON.parse(input[0].content),entry=Object.entries(data.evidenceIndex).find(([,r])=>r[0]==='decision'&&r[2]==='comparisons.0.reason');
  const item=schema.properties.findings.items.properties.evidence.items;
  assert.equal(item.type,'string');assert.ok(item.enum.includes(entry[0]));
  return {findings:[{...blocking.findings[0],evidence:[entry[0]]}]};
 }});
 assert.equal(report.accepted,false);
 assert.equal(report.findings[0].resolvedEvidence[0].value,'unsupported faster claim');
 assert.deepEqual(report.findings[0].evidence,blocking.findings[0].evidence);
 await assert.rejects(auditBuildDecision({...args,provider:async()=>({findings:[{...blocking.findings[0],evidence:['invented']}]})}),/invalid_audit_reference/);
});
test('live audit derives acceptance from blocking findings without contradictory flags',async()=>{
 const rejected=await auditBuildDecision({...args,provider:async({schema})=>{
  assert.deepEqual(schema.required,['findings','approvedNarrative','comparisonReview']);assert.equal(schema.properties.accepted,undefined);
  return {findings:blocking.findings};
 }});
 assert.equal(rejected.accepted,false);
 const accepted=await auditBuildDecision({...args,provider:async()=>({findings:[]})});
 assert.equal(accepted.accepted,true);
 const limited=await auditBuildDecision({...args,provider:async()=>({findings:blocking.findings.map(f=>({...f,severity:'limitation'}))})});
 assert.equal(limited.accepted,true);
});
test('semantic audit findings must refer to actual supplied evidence and remain internal judgements',async()=>{
 const report=await auditBuildDecision({...args,provider:async()=>blocking});
 assert.equal(report.accepted,false);assert.equal(report.narrativeVerified,false);
 assert.equal(report.findings[0].resolvedEvidence[0].value,'unsupported faster claim');
 await assert.rejects(auditBuildDecision({...args,provider:async()=>({...blocking,accepted:true})}),/inconsistent_decision_audit/);
 await assert.rejects(auditBuildDecision({...args,provider:async()=>({...blocking,findings:[{...blocking.findings[0],evidence:[{scope:'card',skuOver:'missing',field:'invented'}]}]})}),/invalid_audit_reference/);
});
test('audit may reference explicit null measurements as an evidence gap',async()=>{
 const response={accepted:true,findings:[{severity:'limitation',code:'unsupported_claim',detail:'Нет измерений.',evidence:[{scope:'card',skuOver:'a',field:'performance'}]}]};
 const r=await auditBuildDecision({...args,cards:[{skuOver:'a',performance:null}],provider:async()=>response});
 assert.equal(r.accepted,true);assert.equal(r.findings[0].resolvedEvidence[0].value,null);
});
test('a rejected rationale returns to the planner before any build can be published',async()=>{
 const cards=['a','b'].map((skuOver,i)=>({skuOver,category:'resource',specifications:{capacityGB:16+i*16}}));
 const catalog={snapshotId:'s',customerRequest:()=>({budget:100}),summary:()=>({}),details:()=>({items:cards}),
  validate:({parts})=>({ok:true,parts,total:50,warnings:[]})};
 const review={summary:'Записанные ресурсы и ограничения.',comparisons:[{parts:decision.comparisons[0].parts,
  reason:'Не обещаем прирост скорости; дополнительный объём — отдельный ресурс.',evidence:[{selectedSku:'a',alternativeSku:'b',field:'specifications.capacityGB'}]}],limitations:['Нет измерений производительности.']};
 let calls=0,audits=0;
 const planner=createAiBuildPlanner({catalog,maxCalls:5,reviewFirstBuild:true,requireQualityEvidence:true,
  decisionAuditor:async({input})=>{
   const data=JSON.parse(input[0].content);
   if(++audits===1){assert.equal(data.previousAudits,undefined);return blocking;}
   assert.equal(data.previousAudits.length,1);
   assert.deepEqual(data.previousAudits[0].selectedParts,decision.selectedParts);
   assert.equal(data.previousAudits[0].findings[0].code,'unsupported_claim');
   return {accepted:true,findings:[]};
  },provider:async({input})=>{
   calls++;
   if(calls===1)return {action:'details',arguments:'{"skus":["a","b"]}',explanation:''};
   if(calls===2)return {action:'propose',arguments:JSON.stringify({parts:decision.selectedParts}),explanation:''};
   if(calls===4){
    assert.ok(input.some(t=>t.content.includes('decision_audit_rejected')));
    review.summary='По карточкам подтверждена ёмкость памяти. Скорость приложения для этих вариантов не измерялась.';
   }
   return {action:'review',arguments:JSON.stringify({parts:decision.selectedParts,review}),explanation:''};
  }});
 const result=await planner.run({requestId:'audit-feedback'});
 assert.equal(result.ok,true);assert.equal(result.calls,6);assert.equal(audits,2);
 assert.equal(result.decisionReport.audit.accepted,true);
 assert.ok(result.trace.some(t=>t.action==='decision_audit'&&!t.ok));
 calls=0;
 const failed=await createAiBuildPlanner({catalog,reviewFirstBuild:true,requireQualityEvidence:true,
  decisionAuditor:async()=>{throw Error('ai_http_429');},provider:async()=>{
   calls++;
   return calls===1?{action:'details',arguments:'{"skus":["a","b"]}',explanation:''}:
    calls===2?{action:'propose',arguments:JSON.stringify({parts:decision.selectedParts}),explanation:''}:
    {action:'review',arguments:JSON.stringify({parts:decision.selectedParts,review}),explanation:''};
  }}).run({requestId:'failed-audit'});
 assert.equal(failed.ok,false);assert.equal(failed.providerError,'ai_http_429');assert.equal(calls,3);
 assert.ok(failed.trace.some(t=>t.action==='decision_audit'&&t.error==='ai_http_429'));
});
test('audit shares the deadline and cannot hang the planner',async()=>{
 const parts=[{skuOver:'a',quantity:1}],other=[{skuOver:'b',quantity:1}];let calls=0;
 const catalog={snapshotId:'s',customerRequest:()=>({budget:100}),summary:()=>({}),
  details:()=>({items:['a','b'].map((skuOver,i)=>({skuOver,category:'resource',specifications:{capacityGB:i+1}}))}),
  validate:({parts})=>({ok:true,parts,total:50})};
 const planner=createAiBuildPlanner({catalog,timeoutMs:20,reviewFirstBuild:true,requireQualityEvidence:true,
  decisionAuditor:()=>new Promise(()=>{}),provider:async()=>({action:++calls===1?'details':calls===2?'propose':'review',
   arguments:JSON.stringify(calls===1?{skus:['a','b']}:calls===2?{parts}:{parts,review:{summary:'choice',comparisons:[{parts:other,reason:'resource difference',evidence:[{selectedSku:'a',alternativeSku:'b',field:'specifications.capacityGB'}]}],limitations:[]}}),explanation:''})});
 const result=await planner.run({requestId:'audit-timeout'});assert.equal(result.code,'timeout');assert.equal(result.qualityReviewComplete,false);
});
test('auditor receives calculated CAS delay instead of ranking raw CL cycle counts',async()=>{
 const report=await auditBuildDecision({...args,cards:[
  {skuOver:'a',category:'Оперативная память',specifications:{speedMTs:2400,timings:'15-15-15-35'}},
  {skuOver:'b',category:'Оперативная память',specifications:{speedMTs:3200,timings:'16-18-18-38'}}],provider:async({input})=>{
   const data=JSON.parse(input[0].content);
   assert.equal(data.cards.a.derivedMemory.casLatencyNs,12.5);assert.equal(data.cards.b.derivedMemory.casLatencyNs,10);
   assert.ok(Object.values(data.evidenceIndex).some(r=>r[0]==='card'&&r[2]==='derivedMemory'));
   return {findings:[]};
  }});
 assert.equal(report.accepted,true);
});

test('auditor sees exact GPU identity and price arithmetic beside each comparison reason',async()=>{
 const cards=[{skuOver:'g1',name:'GPU One',category:'Видеокарты',price:100,specifications:{gpu:'Chip One',memoryGB:16}},
  {skuOver:'g2',name:'GPU Two',category:'Видеокарты',price:80,specifications:{gpu:'Chip Two',memoryGB:16}}];
 const chosen=[{skuOver:'g1',quantity:1}],other=[{skuOver:'g2',quantity:1}];
 const result=await auditBuildDecision({catalog:{customerRequest:()=>({purpose:'Для игр',budget:100}),validate:()=>({ok:true,total:100,parts:chosen})},
  baseline:{parts:chosen,total:100},decision:{selectedParts:chosen,selectedTotal:100,comparisons:[{parts:other,reason:'same GPU and more expensive',validation:{ok:true,total:80}}]},cards,
  provider:async input=>{const d=JSON.parse(input.input[0].content),facts=d.decision.comparisons[0].facts;
   assert.equal(facts.sameGpuChip,false);assert.equal(facts.selected.gpu,'Chip One');assert.equal(facts.alternative.gpu,'Chip Two');
   assert.equal(facts.alternativeMinusSelected,-20);assert.equal(facts.selectedTotal,100);assert.equal(facts.alternativeTotal,80);
   assert.ok(Object.values(d.evidenceIndex).some(r=>r[2]==='comparisons.0.facts'));return {findings:[]};}});
 assert.equal(result.accepted,true);
});

test('auditor text corrections cannot override blocking quality findings or contain part changes',async()=>{
 const patch={summary:'Исправленное объяснение.',comparisonReasons:{c0:null},limitations:null};
 const rejected=await auditBuildDecision({...args,provider:async()=>({findings:blocking.findings,approvedNarrative:patch})});
 assert.equal(rejected.accepted,false);assert.equal(rejected.approvedNarrative,undefined);
 await assert.rejects(auditBuildDecision({...args,provider:async()=>({findings:[],approvedNarrative:{...patch,parts:[{skuOver:'invented',quantity:1}]}})}),/invalid_decision_audit/);
});

function premiumFixture(){
 const cards=[
  {skuOver:'cpu',category:'Процессоры',specifications:{}},
  {skuOver:'gpu',category:'Видеокарты',specifications:{gpu:'Recorded GPU',memoryGB:16}},
  {skuOver:'ram',category:'Оперативная память',specifications:{capacityGB:64,moduleCount:4,speedMTs:6400,timings:null}},
  {skuOver:'other-ram',category:'Оперативная память',specifications:{capacityGB:64,moduleCount:2,speedMTs:5600,timings:'38-46-46-84'}},
  {skuOver:'ssd',category:'Твердотельные диски (SSD)',specifications:{capacityGB:1000,interface:'PCIe 4.0 NVMe'}},
  {skuOver:'other-ssd',category:'Твердотельные диски (SSD)',specifications:{capacityGB:4000,interface:'PCIe 4.0 NVMe'}}];
 const parts=skus=>skus.map(skuOver=>({skuOver,quantity:1}));
 const chosen=parts(['cpu','gpu','ram','ssd']),other=parts(['cpu','gpu','other-ram','other-ssd']);
 return {catalog:{customerRequest:()=>({purpose:'Для игр',budget:1700000}),validate:()=>({ok:true,parts:chosen,total:1680000})},
  baseline:{parts:chosen,total:1680000},cards,decision:{selectedParts:chosen,selectedTotal:1680000,
   summary:'Более высокая частота, игровой эффект неизвестен.',comparisons:[{parts:other,reason:'Предпочли частоту памяти.',validation:{ok:true,total:1610000}}]}};
}
test('an admitted uncertain RAM preference cannot approve a premium over same CPU/GPU and larger NVMe',async()=>{
 const f=premiumFixture();
 const result=await auditBuildDecision({...f,provider:async({input,schema,instructions})=>{
  assert.ok(instructions.length<=12000,`instructions: ${instructions.length}`);
  const d=JSON.parse(input[0].content),candidate=d.decision.premiumCandidates[0];
  assert.equal(candidate.saving,70000);assert.equal(candidate.facts.alternative.ssdGB,4000);
  assert.ok(schema.required.includes('premiumAssessments'));
  const ref=Object.keys(d.evidenceIndex).find(k=>d.evidenceIndex[k][2]==='comparisons.0.facts');
  return {findings:[],premiumAssessments:{p0:{verdict:'unjustified',practicalBenefit:'Только MT/s без подтверждённой практической пользы; SSD меньше.',evidence:[ref]}},
   approvedNarrative:{summary:'Игровой выигрыш неизвестен.',comparisonReasons:{c0:null},limitations:null}};
 }});
 assert.equal(result.accepted,false);assert.equal(result.approvedNarrative,undefined);
 assert.equal(result.findings[0].severity,'blocking');assert.equal(result.findings[0].code,'unjustified_tradeoff');
 assert.equal(result.premiumAssessments.p0.verdict,'unjustified');
});
test('premium value assessment is mandatory and missing evidence cannot silently approve',async()=>{
 const f=premiumFixture();
 await assert.rejects(auditBuildDecision({...f,provider:async()=>({findings:[]})}),/invalid_decision_audit/);
 await assert.rejects(auditBuildDecision({...f,provider:async()=>({findings:[],premiumAssessments:{p0:{verdict:'justified',practicalBenefit:'Нужная функция.',evidence:['invented']}}})}),/invalid_decision_audit/);
 const r=await auditBuildDecision({...f,provider:async({input})=>{
  const d=JSON.parse(input[0].content),ref=Object.keys(d.evidenceIndex).find(k=>d.evidenceIndex[k][2]==='comparisons.0.facts');
  return {findings:[],premiumAssessments:{p0:{verdict:'needs_investigation',practicalBenefit:'Практическая польза переплаты не установлена.',evidence:[ref]}}};
 }});
 assert.equal(r.accepted,false);
});
test('a documented customer-relevant function can justify a premium without FPS tests',async()=>{
 const f=premiumFixture();f.catalog.customerRequest=()=>({purpose:'Для игр',budget:1700000,tasks:'Требуется встроенный Wi-Fi'});
 f.cards.push({skuOver:'wifi',category:'Материнские платы',specifications:{wifiBuiltIn:true}},
  {skuOver:'wired',category:'Материнские платы',specifications:{wifiBuiltIn:false}});
 f.decision.selectedParts.push({skuOver:'wifi',quantity:1});f.decision.comparisons[0].parts.push({skuOver:'wired',quantity:1});
 const r=await auditBuildDecision({...f,provider:async({input})=>{
  const d=JSON.parse(input[0].content),refs=Object.keys(d.evidenceIndex).filter(k=>
   d.evidenceIndex[k][0]==='card'&&['wifi','wired'].includes(d.evidenceIndex[k][1])&&d.evidenceIndex[k][2]==='specifications');
  return {findings:[],premiumAssessments:{p0:{verdict:'justified',practicalBenefit:'Клиент явно требует встроенный Wi-Fi; у более дешёвой платы его нет. Эта функция нужна для подключения, а большой SSD не заменяет её.',evidence:refs}}};
 }});
 assert.equal(r.accepted,true);assert.equal(r.premiumAssessments.p0.verdict,'justified');
});

test('every comparison must be independently rebased to the final CPU, PSU and quantities',async()=>{
 const parts=skus=>skus.map(skuOver=>({skuOver,quantity:1}));
 const original=parts(['cpu-old','psu','ram']),chosen=parts(['cpu-final','psu','ram']);chosen[2].quantity=2;
 const alternatives=[original,parts(['cpu-final','psu-other','ram'])];
 const f={catalog:{customerRequest:()=>({purpose:'Для игр'}),validate:()=>({ok:true,parts:chosen,total:100})},
  baseline:{parts:original,total:90},decision:{selectedParts:chosen,comparisons:alternatives.map(p=>({parts:p,reason:'Сохраняет прежний CPU и меняет БП.'}))},
  cards:[{skuOver:'cpu-old',name:'Original CPU',category:'Процессоры',specifications:{}},
   {skuOver:'cpu-final',name:'Final CPU',category:'Процессоры',specifications:{}},
   {skuOver:'psu',category:'Блоки питания',specifications:{ratedPowerW:850}},
   {skuOver:'psu-other',category:'Блоки питания',specifications:{ratedPowerW:1200}},
   {skuOver:'ram',category:'Оперативная память',specifications:{capacityGB:16,moduleCount:2}}]};
 let captured;
 const provider=async({input,schema,instructions})=>{
  assert.ok(instructions.length<=12000,`instructions: ${instructions.length}`);
  const d=JSON.parse(input[0].content),basis=d.decision.comparisonBasis;
  assert.equal(basis.resources.cpu,'Final CPU');assert.deepEqual(basis.parts,chosen);
  assert.equal(basis.resources.ramTotalGB,32);
  assert.ok(schema.required.includes('comparisonReview'));
  assert.deepEqual(schema.properties.comparisonReview.properties.reasons.required,['c0','c1']);
  const cpu=d.decision.comparisons[0].componentPairs.find(p=>p.category==='Процессоры');
  assert.equal(cpu.selected.skuOver,'cpu-final');assert.equal(cpu.alternative.skuOver,'cpu-old');assert.equal(cpu.changed,true);
  assert.equal(d.decision.comparisons[0].componentPairs.find(p=>p.category==='Блоки питания').changed,false);
  assert.equal(d.decision.comparisons[1].componentPairs.find(p=>p.category==='Процессоры').changed,false);
  captured={findings:[],approvedNarrative:{summary:'Верная сводка.',comparisonReasons:{c0:null,c1:null},limitations:null},
   comparisonReview:{basisId:basis.id,reasons:{c0:'CPU отличается от итогового, БП тот же; памяти вдвое меньше.',c1:'CPU тот же, БП 1200 вместо 850 Вт; памяти вдвое меньше.'}}};
  return captured;
 };
 const result=await rawAuditBuildDecision({...f,provider});
 const savedResponse=structuredClone(captured);
 assert.equal(result.accepted,true);assert.equal(result.allComparisonsRebased,true);
 assert.match(result.approvedNarrative.comparisonReasons.c0,/БП тот же/);
 for(const breakReview of [r=>{delete r.comparisonReview;},r=>{delete r.comparisonReview.reasons.c1;},
  r=>{r.comparisonReview.reasons.c0=null;},r=>{r.comparisonReview.basisId='previous-build';}]){
  await assert.rejects(rawAuditBuildDecision({...f,provider:async input=>{const r=await provider(input);breakReview(r);return r;}}),/invalid_decision_audit/);
 }
 const reordered={...f,decision:{...f.decision,comparisons:[...f.decision.comparisons].reverse()}};
 await assert.rejects(rawAuditBuildDecision({...reordered,provider:async()=>savedResponse}),/invalid_decision_audit/);
 const repriced={...f,decision:{...f.decision,comparisons:f.decision.comparisons.map(c=>({...c,validation:{ok:true,total:75}}))}};
 await assert.rejects(rawAuditBuildDecision({...repriced,provider:async()=>savedResponse}),/invalid_decision_audit/);
 assert.deepEqual(f.decision.selectedParts,chosen);assert.equal(f.decision.comparisons[0].reason,'Сохраняет прежний CPU и меняет БП.');
});

test('unchanged initial selection also requires all comparison reasons, not merely a corrected summary',async()=>{
 await assert.rejects(rawAuditBuildDecision({...args,provider:async()=>({findings:[],
  approvedNarrative:{summary:'Проверенная сводка.',comparisonReasons:{c0:null},limitations:null}})}),/invalid_decision_audit/);
});

test('a large final budget remainder requires an explicit independently justified assessment',async()=>{
 const f=premiumFixture();f.catalog.customerRequest=()=>({purpose:'Для игр',budget:1900000});
 const r=await rawAuditBuildDecision({...f,provider:async({input,schema,instructions})=>{
  assert.ok(instructions.length<=12000,`instructions: ${instructions.length}`);
  const d=JSON.parse(input[0].content),basis=d.decision.comparisonBasis.id;
  assert.equal(d.decision.budgetReview.remainingBudget,220000);assert.ok(schema.required.includes('budgetAssessment'));
  const evidence=Object.keys(d.evidenceIndex).find(k=>d.evidenceIndex[k][2]==='budgetReview');
  const facts=Object.keys(d.evidenceIndex).find(k=>d.evidenceIndex[k][2]==='comparisons.0.facts');
  return {findings:[],comparisonReview:{basisId:basis,reasons:{c0:'Ресурсы сравнены относительно итогового состава.'}},
   premiumAssessments:{p0:{verdict:'justified',practicalBenefit:'Fixture.',evidence:[facts]}},
   budgetAssessment:{basisId:basis,remainingBudget:220000,verdict:'useful_improvement_unresolved',reason:'Нужно сравнить улучшение SSD без потери уже выбранной памяти, а не ссылаться на достаточный минимум.',evidence:[evidence]}};
 }});
 assert.equal(r.accepted,false);assert.equal(r.findings[0].code,'unjustified_tradeoff');assert.equal(r.approvedNarrative,undefined);
 await assert.rejects(rawAuditBuildDecision({...f,provider:async()=>({findings:[]})}),/invalid_decision_audit/);
});

test('near-budget allocations require value verdicts even above 95% spending, and a preferred alternative blocks approval',async()=>{
 const f=premiumFixture();f.catalog.customerRequest=()=>({purpose:'Для игр',budget:1700000});
 f.decision.investigation={groups:[{kind:'allocation',budgetTarget:true,candidates:[{parts:f.decision.comparisons[0].parts,total:1610000,changedCategories:['Оперативная память','Твердотельные диски (SSD)']}]}]};
 let captured;
 const provider=async({input,schema})=>{
  const d=JSON.parse(input[0].content),basis=d.decision.comparisonBasis.id;
  assert.deepEqual(schema.properties.budgetAssessment.properties.alternatives.required,['c0']);
  assert.equal(schema.properties.budgetAssessment.properties.alternatives.properties.c0.properties.reason,undefined);
  const allowed=schema.properties.budgetAssessment.properties.alternatives.properties.c0.properties.evidence.items.enum;
  assert.ok(allowed.length>0);
  assert.ok(allowed.every(id=>d.evidenceIndex[id][0]==='decision'&&d.evidenceIndex[id][2].startsWith('comparisons.0.')));
  assert.deepEqual(schema.properties.approvedNarrative.anyOf[1].properties.comparisonReasons.properties.c0,{type:'null'});
  const evidence=Object.keys(d.evidenceIndex).find(k=>d.evidenceIndex[k][2]==='budgetReview'),facts=Object.keys(d.evidenceIndex).find(k=>d.evidenceIndex[k][2]==='comparisons.0.facts');
  captured={findings:[],comparisonReview:{basisId:basis,reasons:{c0:'Полная альтернатива итоговой сборке.'}},
   premiumAssessments:{p0:{verdict:'justified',practicalBenefit:'Fixture.',evidence:[facts]}},
   budgetAssessment:{basisId:basis,remainingBudget:20000,verdict:'justified',reason:'Общий положительный вердикт не может скрыть предпочтительную альтернативу.',evidence:[evidence],
    alternatives:{c0:{verdict:'prefer_alternative',evidence:[facts]}}}};
  return captured;
 };
 const r=await rawAuditBuildDecision({...f,provider});assert.equal(r.accepted,false);
 assert.equal(r.budgetAssessment.alternatives.c0.reason,'Полная альтернатива итоговой сборке.');
 assert.match(r.findings[0].detail,/c0/);assert.equal(r.approvedNarrative,undefined);
 delete captured.budgetAssessment.alternatives.c0;
 await assert.rejects(rawAuditBuildDecision({...f,provider:async()=>captured}),/invalid_decision_audit/);
});

test('compact audit checks every final-relative reason without repeating correct prose and fails closed on missing/stale checks',async()=>{
 const f={...args,decision:{...decision,comparisons:[{...decision.comparisons[0],reason:'Исходный проверяемый компромисс.'},{parts:[{skuOver:'c',quantity:1}],reason:'Устаревшее сравнение.'}]}};
 let saved;
 const provider=async({input,schema,instructions})=>{
  const data=JSON.parse(input[0].content);
  assert.ok(instructions.length<=12000,`instructions: ${instructions.length}`);
  assert.deepEqual(schema.properties.comparisonReview.properties.checks.required,['c0','c1']);
  assert.equal(schema.properties.comparisonReview.properties.reasons,undefined);
  saved={findings:[],approvedNarrative:null,comparisonReview:{basisId:data.decision.comparisonBasis.id,checks:{
   c0:{verdict:'verified',reason:null},c1:{verdict:'corrected',reason:'Исправлено относительно фактической итоговой сборки.'}}}};
  return structuredClone(saved);
 };
 const result=await rawAuditBuildDecision({...f,compactReview:true,provider});
 assert.equal(result.accepted,true);assert.equal(result.allComparisonsRebased,true);
 assert.deepEqual(result.approvedNarrative.comparisonReasons,{c0:'Исходный проверяемый компромисс.',c1:'Исправлено относительно фактической итоговой сборки.'});
 for(const mutate of [s=>delete s.comparisonReview.checks.c1,s=>s.comparisonReview.basisId='stale',
  s=>s.comparisonReview.checks.c0.reason='Unreviewed text',s=>s.comparisonReview.checks.c1.reason=null]){
  const invalid=structuredClone(saved);mutate(invalid);
  await assert.rejects(rawAuditBuildDecision({...f,compactReview:true,provider:async()=>invalid}),/invalid_decision_audit/);
 }
});

test('compact recovery never waives same-CPU/GPU premium or per-alternative budget judgement',async()=>{
 const f=premiumFixture();f.catalog.customerRequest=()=>({purpose:'Для игр',budget:1900000});
 f.decision.investigation={groups:[{kind:'allocation',budgetTarget:true,candidates:[{parts:f.decision.comparisons[0].parts,total:1610000}]}]};
 const result=await rawAuditBuildDecision({...f,compactReview:true,provider:async({input,instructions,schema})=>{
  assert.ok(instructions.length<=12000,`instructions: ${instructions.length}`);
  const d=JSON.parse(input[0].content),id=d.decision.comparisonBasis.id;
  const facts=Object.keys(d.evidenceIndex).find(k=>d.evidenceIndex[k][2]==='comparisons.0.facts');
  const budget=Object.keys(d.evidenceIndex).find(k=>d.evidenceIndex[k][2]==='budgetReview');
  assert.ok(schema.required.includes('premiumAssessments'));assert.ok(schema.required.includes('budgetAssessment'));
  return {findings:[],approvedNarrative:null,comparisonReview:{basisId:id,checks:{c0:{verdict:'corrected',reason:'Альтернатива сохраняет CPU/GPU и увеличивает SSD; переплата не обоснована.'}}},
   premiumAssessments:{p0:{verdict:'unjustified',practicalBenefit:'Не установлена.',evidence:[facts]}},
   budgetAssessment:{basisId:id,remainingBudget:220000,verdict:'justified',reason:'Общий вердикт не перекрывает выбор альтернативы.',evidence:[budget],alternatives:{c0:{verdict:'prefer_alternative',evidence:[facts]}}}};
 }});
 assert.equal(result.accepted,false);assert.ok(result.findings.some(f=>f.severity==='blocking'));
 assert.equal(result.approvedNarrative,undefined);
});

test('audit cannot publish a reason cut at the output cap; compact repair preserves substantive rejection',async()=>{
 const responseFor=(input,reason,findings=[])=>({findings,approvedNarrative:null,comparisonReview:{basisId:JSON.parse(input[0].content).decision.comparisonBasis.id,reasons:{c0:reason}}});
 await assert.rejects(rawAuditBuildDecision({...args,provider:async({input})=>responseFor(input,'О'.repeat(600))}),/ai_audit_text_incomplete/);
 const accepted=await rawAuditBuildDecision({...args,provider:async({input})=>responseFor(input,'О'.repeat(599)+'.')});
 assert.equal(accepted.accepted,true);
 const rejected=await rawAuditBuildDecision({...args,provider:async({input})=>responseFor(input,'О'.repeat(600),blocking.findings)});
 assert.equal(rejected.accepted,false);assert.equal(rejected.approvedNarrative,undefined);
 await assert.rejects(rawAuditBuildDecision({...args,compactReview:true,provider:async({input})=>({findings:[],approvedNarrative:null,
  comparisonReview:{basisId:JSON.parse(input[0].content).decision.comparisonBasis.id,checks:{c0:{verdict:'corrected',reason:'О'.repeat(350)}}}})}),/ai_audit_text_incomplete/);
});

test('a complete audit correction beyond the former compact cap is preserved without another paid audit',async()=>{
 const reason='Альтернатива сохраняет тот же процессор и видеокарту, но меняет распределение объёма памяти и накопителя. Выбранный состав сохраняет нужный запас оперативной памяти, а дополнительный объём SSD в сравнительном варианте имеет цену и собственные потери. По записанным данным нельзя обещать ускорение экспорта только от ёмкости накопителя; при неизвестном размере исходников выбранный компромисс обоснован.';
 assert.ok(reason.length>350&&reason.length<900);let calls=0;
 const audit=await rawAuditBuildDecision({...args,compactReview:true,provider:async({input,schema})=>{
  calls++;assert.equal(schema.properties.comparisonReview.properties.checks.properties.c0.anyOf[1].properties.reason.maxLength,undefined);
  assert.equal(schema.properties.findings.items.properties.detail.maxLength,undefined);
  return {findings:[],approvedNarrative:null,comparisonReview:{basisId:JSON.parse(input[0].content).decision.comparisonBasis.id,checks:{c0:{verdict:'corrected',reason}}}};
 }});
 assert.equal(calls,1);assert.equal(audit.accepted,true);assert.equal(audit.approvedNarrative.comparisonReasons.c0,reason);
});

test('unbounded prose generation does not accept oversized corrections or old punctuation cutoffs',async()=>{
 const response=(input,reason)=>({findings:[],approvedNarrative:null,comparisonReview:{basisId:JSON.parse(input[0].content).decision.comparisonBasis.id,checks:{c0:{verdict:'corrected',reason}}}});
 await assert.rejects(rawAuditBuildDecision({...args,compactReview:true,provider:async({input})=>response(input,'О'.repeat(901)+'.')}),/invalid_decision_audit/);
 await assert.rejects(rawAuditBuildDecision({...args,compactReview:true,provider:async({input})=>response(input,'О'.repeat(349)+'/')}),/ai_audit_text_incomplete/);
});
