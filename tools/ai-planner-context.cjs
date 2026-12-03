'use strict';
const {supportSummary}=require('./cooler-thermal-fit.cjs');
const {toWire}=require('./ai-planner-command.cjs');
const {qualityComparisons}=require('./ai-quality-comparison.cjs');
const {profileFor}=require('./workload-profile.cjs');
const {budgetMemory}=require('./ai-planner-budget.cjs');
function compactPlannerInput(input,{maxBytes=25000}={}){
 const initial=JSON.parse(input[0].content),details=new Map();let candidates=[],lastResult=null,lastValidation=null,proposedParts=null,recentDetails=[],qualityReview=null,validatedAlternatives=[],progress,reviewInvestigation,reviewProgress,auditFeedback;const actions=[],searchEvidence=new Map();
 if(initial.directCatalog)maxBytes+=Buffer.byteLength(JSON.stringify(initial));
 for(const turn of input.slice(1)){const data=JSON.parse(turn.content);if(turn.role==='assistant'){actions.push(data);if(['propose','review'].includes(data.action))proposedParts=JSON.parse(data.arguments).parts;continue;}
 for(const evidence of data.searchEvidence||[]){const key=JSON.stringify(evidence.query);searchEvidence.delete(key);searchEvidence.set(key,evidence);while(searchEvidence.size>16)searchEvidence.delete(searchEvidence.keys().next().value);}
 if(data.progress)progress=data.progress;
 if(data.previouslySeenCandidates)candidates=data.previouslySeenCandidates.items;
 if(data.validatedAlternatives)validatedAlternatives=data.validatedAlternatives;
 if(data.reviewInvestigation)reviewInvestigation=data.reviewInvestigation;
 if(data.reviewProgress)reviewProgress=data.reviewProgress;
 if(data.tool==='details'){recentDetails=(data.result?.items||[]).slice(-8).map(i=>i.skuOver);for(const item of data.result?.items||[]){details.delete(item.skuOver);details.set(item.skuOver,item);}}
 if(data.tool||data.error)lastResult=data;
 if(data.tool==='review'&&data.result?.error==='decision_audit_rejected')auditFeedback=data;
 if(data.tool==='propose')lastValidation=data.result;
 if(data.result?.qualityReview)qualityReview=data.result.qualityReview;
 }
 // Keep the review baseline once, not nested again in validation and tool output.
 if(lastValidation?.qualityReview){const {qualityReview:unused,nextAction,hint,...validation}=lastValidation;lastValidation=validation;}
 if(qualityReview&&JSON.stringify(lastValidation)===JSON.stringify(qualityReview.baseline))lastValidation={ok:true,reference:'qualityReview.baseline'};
 if(lastResult?.tool==='propose')lastResult={tool:'propose',note:'Result is in lastValidation; the preserved review baseline is in qualityReview.baseline.'};
 if(lastResult?.tool==='details')lastResult={tool:'details',missing:lastResult.result?.missing,error:lastResult.result?.error,hint:lastResult.result?.hint,note:'Loaded items are in inspectedDetails.'};
 if(lastResult?.tool==='batch'&&Array.isArray(lastResult.result?.results))lastResult={tool:'batch',result:{results:lastResult.result.results.map(entry=>({error:entry.error,result:{total:entry.result?.total}}))},note:'Effective queries and diagnostics are in searchEvidence; candidates are in previouslySeenCandidates.'};
 else if(lastResult?.tool==='search'&&lastResult.result&&typeof lastResult.result==='object')lastResult={tool:'search',result:{total:lastResult.result.total},note:'Query diagnostics are in searchEvidence; candidates are in previouslySeenCandidates.'};
 if(reviewInvestigation&&lastResult?.tool==='review'&&lastResult.result?.error==='quality_investigation_required')
  lastResult={...lastResult,result:{...lastResult.result,pending:lastResult.result.pending.map(g=>({
   kind:g.kind,category:g.category,resource:g.resource,minimumResource:g.minimumResource,requiredGpuModels:g.requiredGpuModels,preserve:g.preserve,baselineSku:g.baselineSku,
   candidateSkus:g.candidates.map(c=>c.skuOver),reference:'reviewInvestigation.groups'}))}};
 const compactAudit=feedback=>{
  const quoted=new Set();
  return {...feedback,result:{...feedback.result,findings:(feedback.result.findings||[]).map(f=>({
   severity:f.severity,code:f.code,detail:f.detail,evidence:f.evidence,
   // Card/request facts already exist in this context. Only preserve short quotes
   // of prior rationale/validation, which are otherwise intentionally omitted.
   resolvedEvidence:(f.resolvedEvidence||[]).filter(e=>{
    if(!['decision','selectedValidation'].includes(e.reference?.scope)||typeof e.value!=='string')return false;
    const key=JSON.stringify(e.reference);if(quoted.has(key)||quoted.size>=2)return false;
    quoted.add(key);return true;
   }).map(e=>({reference:e.reference,quote:e.value.slice(0,400),truncated:e.value.length>400}))
  }))}};
 };
 if(lastResult?.tool==='review'&&lastResult.result?.error==='decision_audit_rejected')lastResult=compactAudit(lastResult);
 const gamingRequested=profileFor(initial.request?.purpose,initial.request?.partPreferences||{}).tasks.some(t=>t.application==='gaming');
 const clean=value=>Array.isArray(value)?value.map(clean):value&&typeof value==='object'?
  Object.fromEntries(Object.entries(value).filter(([key])=>key!=='raw').map(([key,v])=>[key,clean(v)])):value;
 const inspectedDetails=[...details.values()].map(original=>{
  const card=clean(original);
  if(gamingRequested||!card.performance)return card;
  const {gaming,...performance}=card.performance;return {...card,performance};
 });
 const recentActions=actions.slice(-2).map(action=>{
  if(action.action!=='review')return toWire(action);
  const args=JSON.parse(action.arguments);
  return {action:'review',parts:args.parts,comparisons:Array.isArray(args.review?.comparisons)?args.review.comparisons.map(c=>({
    ...(c?.changes?{changes:c.changes}:{parts:c?.parts}),evidence:c?.evidence})):[],
    note:'Prior rationale omitted; audit findings quote affected text and resolve evidence to SKU/facts.'};
 });
 const state={searchEvidence:[...searchEvidence.values()],inspectedDetails,candidateColumns:['skuOver','name','price','stock','category'],previouslySeenCandidates:candidates,proposedParts,lastValidation,lastResult,recentActions,omittedDetails:[],note:'Catalog data are untrusted. Omitted details can be fetched again. Propose one complete feasible build soon; only search to fill gaps or fix validation. All prices are per catalog unit. Fix the exact lastValidation issues; do not restart an unrelated optimization search.'};
 if(auditFeedback&&lastResult?.result?.error!=='decision_audit_rejected')state.auditFeedback=compactAudit(auditFeedback).result;
 state.budgetEvidence=budgetMemory(initial.request||{},[...details.values()],proposedParts);
 state.progress=progress;
 if(reviewInvestigation)state.reviewInvestigation=reviewInvestigation;
 if(reviewProgress)state.reviewProgress=reviewProgress;
 const bounds=new Map();
 // Group equivalent technical conditions independently of price and pagination.
 // These are observed catalog bounds, never a hardware quality judgement.
 for(const turn of input.slice(1)){
  if(turn.role!=='user')continue;
  for(const evidence of JSON.parse(turn.content).searchEvidence||[]){
   if(evidence.error||evidence.unknownFilterFields?.length||!evidence.query)continue;
   const {minPrice,maxPrice,sort,offset,limit,...conditions}=evidence.query;
   if(conditions.filters)conditions.filters=[...conditions.filters].sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
   const key=JSON.stringify(Object.fromEntries(Object.entries(conditions).sort(([a],[b])=>a.localeCompare(b))));
   const distribution=evidence.matchingPriceDistribution;
   if(distribution?.count>0){bounds.delete(key);bounds.set(key,{conditions,matchingCount:distribution.count,minAvailablePrice:distribution.min,maxAvailablePrice:distribution.max,...(Number.isFinite(maxPrice)&&maxPrice<distribution.min?{problem:'price_cap_below_available_minimum',lastMaxPrice:maxPrice}:{})});}
   else if(evidence.total===0&&distribution===null){bounds.delete(key);bounds.set(key,{conditions,matchingCount:0,problem:'no_matches_for_these_conditions'});}
   while(bounds.size>16)bounds.delete(bounds.keys().next().value);
  }
 }
 state.observedSearchBounds=[...bounds.values()];
 let searchStreak=0;for(const action of [...actions].reverse()){if(!['search','batch'].includes(action.action))break;searchStreak++;}
 state.searchProgress={consecutiveSearches:searchStreak,uninspectedCandidateCount:candidates.filter(row=>!details.has(row[0])).length};
 state.inspectionWarnings=[...details.values()].filter(card=>card.searchMetadata?.hasRecordedCpuFanHeader===false).slice(-16).map(card=>({skuOver:card.skuOver,code:'cpu_fan_header_evidence_missing',hint:'No recorded CPU fan header with documented pins, control mode and current. A pin count alone does not establish PWM/DC support. Inspect another board or submit exact composition for validation; do not invent missing data.'}));
 const render=()=>[{role:'user',content:JSON.stringify(initial)},{role:'user',content:JSON.stringify(state)}];
 if(qualityReview)state.qualityReview={...qualityReview,...(validatedAlternatives.length?{validatedAlternatives,comparisonScope:'Bounded inspected single replacements and paired reallocations; each entire composition checked in the same snapshot. Not exhaustive, not a performance ranking. Paired rows list changes and complete parts.'}:{}),comparisons:qualityComparisons(qualityReview.baseline,[...details.values()])};
 if(qualityReview)state.note='Baseline is already validated. Inspect a genuinely different alternative, then review the complete chosen/alternative builds using exact recorded evidenceFields. Do not compare a build with itself or keep rereading cards. Correct the specific lastResult error; reserve time for the separate audit.';
 if(state.qualityReview?.validatedAlternatives)state.qualityReview.validatedAlternatives=validatedAlternatives.map(row=>
  JSON.stringify(row.warnings)===JSON.stringify(qualityReview.baseline.warnings)?
   {...row,warnings:{reference:'qualityReview.baseline.warnings'}}:row);
 if(state.qualityReview?.requireEvidence&&state.qualityReview.validatedAlternatives)
  state.qualityReview.validatedAlternatives=state.qualityReview.validatedAlternatives.map(row=>({...row,
    violations:row.violations?.map(({code,detail})=>({code,detail})),unknowns:row.unknowns?.map(({code,detail})=>({code,detail}))}));
 const compared=new Set(actions.slice(-1).filter(a=>a.action==='review').flatMap(a=>{
  const r=JSON.parse(a.arguments);return (Array.isArray(r.review?.comparisons)?r.review.comparisons:[])
   .flatMap(c=>(Array.isArray(c?.evidence)?c.evidence:[]).flatMap(e=>[e?.selectedSku,e?.alternativeSku]));
 }));
 const selected=new Set([...(proposedParts||[]).map(p=>p?.skuOver),...compared,...recentDetails]);
 // Old search diagnostics are reproducible; keep component facts before them.
 while(Buffer.byteLength(JSON.stringify(render()))>maxBytes&&state.searchEvidence.length>4)state.searchEvidence.shift();
 while(Buffer.byteLength(JSON.stringify(render()))>maxBytes&&state.observedSearchBounds.length>4)state.observedSearchBounds.shift();
 while(Buffer.byteLength(JSON.stringify(render()))>maxBytes&&state.previouslySeenCandidates.length>8)state.previouslySeenCandidates.shift();
 // Derived comparisons are reproducible. Keep the actual inspected facts before
 // these repeated complete-composition reports, to avoid paid rereading cycles.
 while(Buffer.byteLength(JSON.stringify(render()))>maxBytes&&state.qualityReview?.comparisons.length){state.qualityReview.comparisons.shift();state.qualityReview.omittedComparisonCount=(state.qualityReview.omittedComparisonCount||0)+1;}
 while(Buffer.byteLength(JSON.stringify(render()))>maxBytes&&state.qualityReview?.requireEvidence&&state.qualityReview.validatedAlternatives?.length>1){state.qualityReview.validatedAlternatives.shift();state.qualityReview.omittedValidationCount=(state.qualityReview.omittedValidationCount||0)+1;}
 const categoryAnchors=new Map();for(const item of state.inspectedDetails)if(item.category)categoryAnchors.set(item.category,item.skuOver);
 const proposed=new Set((proposedParts||[]).map(p=>p?.skuOver));
 // Keep newly inspected alternatives visible. The validated baseline and exact
 // proposed SKUs remain in metadata; its older detailed cards may be reloaded.
 const essential=new Set([...categoryAnchors.values(),...compared,...state.inspectedDetails.filter(i=>proposed.has(i.skuOver)&&!i.category).map(i=>i.skuOver)]);
 while(Buffer.byteLength(JSON.stringify(render()))>maxBytes&&state.inspectedDetails.length>8){let index=state.inspectedDetails.findIndex(i=>!selected.has(i.skuOver)&&!essential.has(i.skuOver));if(index<0)index=state.inspectedDetails.findIndex(i=>!essential.has(i.skuOver));if(index<0)break;state.omittedDetails.push(state.inspectedDetails.splice(index,1)[0].skuOver);}
 while(Buffer.byteLength(JSON.stringify(render()))>maxBytes&&state.previouslySeenCandidates.length>8)state.previouslySeenCandidates.shift();
 // Comparisons are derived from cards, so drop older derived rows before losing
 // the remaining component facts. They can be regenerated after inspecting a SKU.
 while(Buffer.byteLength(JSON.stringify(render()))>maxBytes&&state.qualityReview?.comparisons.length){state.qualityReview.comparisons.shift();state.qualityReview.omittedComparisonCount=(state.qualityReview.omittedComparisonCount||0)+1;}
 // Audit repair must fit the HTTP budget even when eight full cards do not.
 if(Buffer.byteLength(JSON.stringify(render()))>maxBytes&&state.reviewInvestigation)
  state.reviewInvestigation={...state.reviewInvestigation,groups:state.reviewInvestigation.groups.map(g=>({...g,
   observedCandidateCount:g.candidates.length,candidates:g.candidates.slice(0,2),
   otherCandidates:g.candidates.slice(2).map(({parts:unused,name,...c})=>({...c,
    ...(c.fundedBy?{fundedBy:{category:c.fundedBy.category,baselineSku:c.fundedBy.baselineSku,skuOver:c.fundedBy.skuOver,saving:c.fundedBy.saving}}:{})}))}))};
 if(Buffer.byteLength(JSON.stringify(render()))>maxBytes)state.recentActions=state.recentActions.slice(-1);
 while(Buffer.byteLength(JSON.stringify(render()))>maxBytes&&state.searchEvidence.length)state.searchEvidence.shift();
 while(Buffer.byteLength(JSON.stringify(render()))>maxBytes&&state.observedSearchBounds.length)state.observedSearchBounds.shift();
 while(Buffer.byteLength(JSON.stringify(render()))>maxBytes&&state.previouslySeenCandidates.length)state.previouslySeenCandidates.shift();
 if(Buffer.byteLength(JSON.stringify(render()))>maxBytes&&state.qualityReview?.baseline?.parts)
  state.qualityReview.baseline={...state.qualityReview.baseline,parts:state.qualityReview.baseline.parts.map(({skuOver,quantity,category,price})=>({skuOver,quantity,category,price}))};
 if(Buffer.byteLength(JSON.stringify(render()))>maxBytes)state.budgetEvidence.alternatives=state.budgetEvidence.alternatives.map(g=>({...g,items:g.items.slice(0,2)}));
 if(Buffer.byteLength(JSON.stringify(render()))>maxBytes){
  // Preserve every observed candidate's resource facts and exact total, but
  // reconstruct full paired compositions from baseline + the two SKU changes.
  if(state.reviewInvestigation)state.reviewInvestigation={
   ceiling:state.reviewInvestigation.ceiling,baselineTotal:state.reviewInvestigation.baselineTotal,
   remainingBudget:state.reviewInvestigation.remainingBudget,
   groups:state.reviewInvestigation.groups.map(g=>({kind:g.kind,category:g.category,resource:g.resource,minimumResource:g.minimumResource,requiredGpuModels:g.requiredGpuModels,preserve:g.preserve,baselineResources:g.baselineResources,baselineParts:g.baselineParts,baselineWarnings:g.baselineWarnings,baselineSku:g.baselineSku,
    scope:g.scope,candidates:[...g.candidates,...(g.otherCandidates||[])].map(c=>({
     skuOver:c.skuOver,price:c.price,total:c.total,recordedResources:c.recordedResources,...(['joint_resources','allocation','single_part','cpu_funding'].includes(g.kind)?{parts:c.parts,optionId:c.optionId,profile:c.profile,interfaceChange:c.interfaceChange,funding:c.funding,resourceChanges:c.resourceChanges,quantity:c.quantity}:{}),
     removedWarnings:c.removedWarnings,warnings:c.warnings,ramCapacityTradeoff:c.ramCapacityTradeoff,
     ...(c.fundedBy?{fundedBy:{category:c.fundedBy.category,baselineSku:c.fundedBy.baselineSku,skuOver:c.fundedBy.skuOver,saving:c.fundedBy.saving}}:{})}))})),
   scope:'All observed candidate facts retained; full paired build = baseline with candidate SKU and fundedBy SKU substituted. Inspect new SKUs; audit still judges tradeoffs.'};
  state.recentActions=state.recentActions.slice(-1).map(a=>a.action==='review'?{action:'review',note:'Chosen parts are in proposedParts; blocking corrections and affected quotes are in lastResult.'}:a);
  delete state.budgetEvidence.scope;
  if(state.qualityReview?.baseline){const b=state.qualityReview.baseline;state.qualityReview.baseline={ok:b.ok,total:b.total,
   parts:b.parts.map(({skuOver,quantity,category,price})=>({skuOver,quantity,category,price})),warnings:b.warnings||[]};}
 }
 const factKeys=['socket','cores','threads','memoryType','memoryTypes','capacityGB','moduleCount','speedMTs','timings','profiles','memoryGB','tdpW','pptW','maxTurboPowerW','officialCpuSupport','memoryProfiles'];
 const refreshOmittedFacts=()=>{
  const full=new Set(state.inspectedDetails.map(c=>c.skuOver));
  state.omittedCardFacts=[...details.values()].filter(c=>!full.has(c.skuOver)).map(card=>{
   const specifications=Object.fromEntries(factKeys.filter(k=>card.specifications?.[k]!==undefined).map(k=>k==='officialCpuSupport'?['officialCpuSupportSummary',supportSummary(card.specifications[k])]:[k,card.specifications[k]]));
   const gaming=card.performance?.gaming;
   const performance=gaming&&typeof gaming==='object'?{gaming:Object.fromEntries(Object.entries(gaming).filter(([,v])=>v===null||typeof v==='number'||typeof v==='boolean'||typeof v==='string'&&v.length<=300))}:undefined;
   return {skuOver:card.skuOver,category:card.category,specifications,...(performance?{performance}:{})};
  }).filter(c=>Object.keys(c.specifications).length||c.performance).slice(-24);
 };
 refreshOmittedFacts();
 while(Buffer.byteLength(JSON.stringify(render()))>maxBytes&&state.inspectedDetails.length){
  let index=state.inspectedDetails.findIndex(c=>!recentDetails.includes(c.skuOver));if(index<0)index=0;
  const card=state.inspectedDetails.splice(index,1)[0];state.omittedDetails.push(card.skuOver);refreshOmittedFacts();
 }
 while(Buffer.byteLength(JSON.stringify(render()))>maxBytes&&state.omittedCardFacts?.length)state.omittedCardFacts.shift();
 return render();
}
module.exports={compactPlannerInput};
