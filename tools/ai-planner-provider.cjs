'use strict';
const crypto=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const command=require('./ai-planner-command.cjs');
const {compactPlannerInput}=require('./ai-planner-context.cjs');
const {packAuditInput}=require('./ai-audit-wire.cjs');
const {packCatalogInput}=require('./ai-catalog-wire.cjs');
const {createPlannerCooldown}=require('./planner-cooldown.cjs');
const {comparableFactFields}=require('./ai-build-decision.cjs');
const {requiresDiscreteGpu}=require('./workload-profile.cjs');
const MAX_DIALOGUE_INSTRUCTION_CHARS=12000;
function signedHeaders(secret,organizationId,body){
  const timestamp=String(Math.floor(Date.now()/1000));
  const digest=crypto.createHash('sha256').update(body).digest('hex');
  return {'X-CoreLab-AI-Timestamp':timestamp,'X-CoreLab-AI-Auth':crypto.createHmac('sha256',secret).update(`${timestamp}:${organizationId}:${digest}`).digest('hex')};
}
async function awaitExplanation({organizationId,requestId,fetcher,signal,receipt}){
  if(!/^[a-f0-9]{64}$/.test(requestId))throw Error('invalid_explanation_id');
  const base=process.env.CORELAB_INTERNAL_API,secret=process.env.CORELAB_INTERNAL_SECRET||process.env.SESSION_SECRET;
  if(!base||!secret)throw Error('ai_not_configured');
  signal=signal||AbortSignal.timeout(180000);
  try{
    for(;;){
      signal.throwIfAborted();
      if(receipt){
        if(receipt.request_id!==requestId)throw Error('ai_invalid_response');
        if(receipt.status==='completed')return receipt.result;
        if(receipt.status==='failed')throw Error(/^(ai_http_\d{3}|ai_invalid_response|ai_explanation_(failed|expired|interrupted))$/.test(receipt.error)?receipt.error:'ai_explanation_failed');
        if(receipt.status!=='running')throw Error('ai_invalid_response');
        await delay(1000,undefined,{signal});
      }
      const response=await fetcher(`${base}/api/v1/internal/ai/explanations/${requestId}?organization_id=${organizationId}`,{
        signal,redirect:'error',headers:signedHeaders(secret,organizationId,`explanation:${requestId}`)});
      if(!response.ok)throw Error(`ai_http_${response.status}`);
      receipt=await response.json();
    }
  }catch(error){error.requestId=requestId;throw error;}
}
// Uses the existing internal provider selection; never reads/logs provider keys.
async function fetchProviderAvailability(fetcher,url,{headers,signal}){
  for(let attempt=0;;attempt++){
    try{return await fetcher(url,{method:'GET',signal,redirect:'error',headers});}
    catch(error){
      // A failed availability read has no generation or purchase side effect.
      // Never apply this recovery to the subsequent generation POST.
      if(attempt||signal?.aborted||error.name!=='TypeError')throw error;
    }
  }
}
function createPlannerProvider({organizationId,runId,fetcher=fetch,minIntervalMs=0,structuredCommands=false,serverFacts=false,reasoningMode='off',explanationMode=false,decisionAuditMode=false,comparisonMode=false,openaiEffort='medium',retryRateLimitOnce=false,rateLimitBackoffMs=30000,cooldownStore=fetcher===fetch?createPlannerCooldown():null}){
  if(!['medium','low'].includes(openaiEffort)||openaiEffort==='low'&&!structuredCommands)throw Error('invalid_openai_effort');
  if(explanationMode&&structuredCommands)throw Error('invalid_explanation_mode');
  if(decisionAuditMode&&(explanationMode||structuredCommands))throw Error('invalid_decision_audit_mode');
  if(!['off','adaptive','on','review'].includes(reasoningMode))throw Error('invalid_reasoning_mode');
  if(!Number.isSafeInteger(organizationId)||organizationId<1)throw Error('invalid_organization');
  if(!Number.isFinite(minIntervalMs)||minIntervalMs<0||minIntervalMs>60000)throw Error('invalid_interval');
  if(!Number.isFinite(rateLimitBackoffMs)||rateLimitBackoffMs<0||rateLimitBackoffMs>60000)throw Error('invalid_interval');
  let nextStart=0;
  const perform=async ({instructions,schema,input,signal,onReceipt,photos,selectionRecovery=false,auditRecovery=false,disputeAudit=false,wishAudit=false})=>{
    const originalToolInput=structuredCommands?input:null;
    let provider;
    if(fetcher===fetch&&cooldownStore){
      const base=process.env.CORELAB_INTERNAL_API,secret=process.env.CORELAB_INTERNAL_SECRET||process.env.SESSION_SECRET;
      if(!base||!secret)throw Error('ai_not_configured');
      const timestamp=String(Math.floor(Date.now()/1000));
      const digest=crypto.createHash('sha256').update('').digest('hex');
      const signature=crypto.createHmac('sha256',secret).update(`${timestamp}:${organizationId}:${digest}`).digest('hex');
      const status=await fetchProviderAvailability(fetcher,`${base}/api/v1/internal/ai/status?organization_id=${organizationId}`,{signal,headers:{'X-CoreLab-AI-Timestamp':timestamp,'X-CoreLab-AI-Auth':signature}});
      if(!status.ok)throw Error(`ai_http_${status.status}`);
      const data=await status.json();
      if(!data.ready||!['openai','kimi','openrouter'].includes(data.provider))throw Error('ai_not_configured');
      provider=data.provider;
    }
    if(cooldownStore?.remainingMs(organizationId,provider)>0)throw Error('ai_cooldown');
    let reasoning=false,comparison=false;
    if(structuredCommands){
      input=compactPlannerInput(input);
      const state=JSON.parse(input[1].content),categories=new Set(state.inspectedDetails.map(i=>i.category));
      const lastSearchFound=state.lastResult?.tool==='search'?state.lastResult.result?.total>0:
        state.lastResult?.tool==='batch'&&state.lastResult.result?.results?.some(entry=>entry.result?.total>0);
      reasoning=reasoningMode==='on'||reasoningMode==='adaptive'&&state.inspectedDetails.length>=6||
        reasoningMode==='review'&&(state.lastValidation?.ok===false||Boolean(state.qualityReview));
      instructions=command.instructions;schema=structuredClone(command.schema);
      const evidenceReview=state.qualityReview?.requireEvidence===true;
      const auditCorrection=state.auditFeedback||state.lastResult?.result?.error==='decision_audit_rejected';
      comparison=evidenceReview&&state.reviewProgress?.readyForReview!==false&&!auditCorrection;
      if(evidenceReview){
        schema=structuredClone(command.reviewSchema);
        instructions=instructions.replace('exactly action, queries, skus, parts. Always include these four fields.',
          'exactly action, queries, skus, parts, review. Always include these five fields. review is null except for action review.');
      }
      instructions+='\nBUDGET MEMORY: budgetEvidence retains inspected unit/kit prices even when full cards were omitted, plus exact arithmetic for your last proposed quantities. Use its price ledger to plan the complete total before further searches. These are observed alternatives, not server recommendations or proof of compatibility. Do not mistake an old expensive proposal for a fixed allocation. If it exceeds budget, change the allocation or optional search constraints; do not repeat it. progress.stalled means repeated tools produced no new information: inspect a new option, change a meaningful constraint, or propose a complete inspected composition for validation.';
      instructions+='\nCONNECTION EVIDENCE: Before choosing a motherboard, inspect its recorded CPU cooling connections as well as socket/chipset. The catalog filter hasRecordedCpuFanHeader eq true locates boards with recorded pins, control and current; it does not certify the full build. inspectionWarnings lists inspected boards missing this evidence, even when their detailed card was omitted. Do not repeatedly choose a flagged board expecting a different cooler to fill missing board data. Unknown does not mean physically incompatible; prefer a documented alternative when feasible and validate the exact composition. Never invent or modify connector data.';
      if(state.observedSearchBounds?.some(b=>b.problem))instructions+='\nSEARCH MEMORY: observedSearchBounds groups prior searches by the same technical conditions, independent of price caps and pagination. minAvailablePrice is observed before the price cap. Repeating a lower cap cannot reveal a cheaper matching part in this immutable snapshot. Choose a feasible price range, change an optional technical condition, or allocate budget across another platform. matchingCount=0 applies ONLY to the listed conditions, not the entire category. Never infer compatibility or performance from these bounds. Inspect promising candidates and submit a complete provisional composition for validation rather than repeatedly searching the same impossible allocations. A partial supportedCpuSeries list is not exhaustive: do not require that text in motherboard searches unless explicitly requested by the customer; socket/chipset compatibility is validated by the server.';
      if(state.qualityReview)instructions+='\nQUALITY REVIEW: A compatible baseline has been validated and preserved in qualityReview.baseline. Compare useful improvements for the actual requested tasks within the original total budget. Search and inspect concrete alternatives, considering CPU/GPU evidence, RAM capacity, speed and CAS latency, supported XMP/EXPO profiles, storage, cooling and balanced case/PSU choices. Spend only for a justified benefit; price alone proves no quality. Do not weaken compatibility or invent performance. Return propose with the complete revised composition for validation, or stop to retain the baseline if no justified improvement was found. This review shares the remaining call budget.';
      if(structuredCommands==='kimi')schema.properties.queries.items.required=[];
      if(state.qualityReview?.validatedAlternatives?.length)instructions+='\nVALIDATED ALTERNATIVES: qualityReview.validatedAlternatives contains server-checked COMPLETE compositions for inspected single replacements, with exact totals, failures and warnings. Compare feasible cheaper compositions against the baseline before keeping a premium component. A missing application benchmark is not evidence that a motherboard is slower; examine the recorded functional differences and actual customer needs without inventing a Wi-Fi, port or size requirement. Passing compatibility alone is not evidence of equal performance or suitability. Do not automatically choose the cheapest. Failed compositions are not available choices; changing multiple parts requires a new full validation. Prefer a supplied feasible alternative if the premium has no justified benefit, or keep the baseline if its recorded benefit matters to the request. Submit the complete chosen composition with propose; do not claim optimality from this limited sample.';
      if(state.qualityReview)instructions+='\nWHOLE-BUILD REVIEW: The effective total ceiling is budgetEvidence.budget = min(request.budget, request.partPreferences.maxTotal when present); preserve this ceiling during every replacement. The original customer budget alone does not override a cheaper-build request for reallocating across components; remainingBudget is NOT a cap on an alternative component. Before deciding to keep the baseline, investigate a materially different allocation appropriate to the requested workloads, using recorded evidence. For example, a less expensive CPU/platform may fund a more suitable GPU, or GPU savings may fund CPU/RAM for CPU-heavy tasks. Neither direction is mandatory: compare actual workload tradeoffs, including VRAM, supported software technologies, and preserved user requirements. Search paired alternatives in one batch where possible, inspect them, and compare complete totals including affected motherboard, cooling and PSU costs. Do not restrict searches to components priced at baseline component price plus remainingBudget or assume a higher model number is better. Retain the baseline when alternatives lack evidence of worthwhile benefit or cannot meet constraints; do not force a change or exceed the call budget. Single-component comparisons do not prove whole-build optimality.';
      if(state.qualityReview)instructions+='\nMARGINAL VALUE: qualityReview.comparisons gives server-calculated price differences and recorded specification changes, NOT recommendations. Compare extraCost against the concrete benefit for the requested workload and the baseline, including tradeoffs. A higher memory data rate with unchanged capacity and worse calculated CAS delay is not an unconditional upgrade. Profiles require board support; unknown support is not evidence. Do not claim an FPS gain without measured evidence. Do not spend the remainder merely because it fits. If the benefit is weak, uncertain or disproportionate to the premium, retain the validated baseline with stop; a lower total is acceptable. Consider useful improvements to the whole build, but do not replace components solely to raise spending.';
      const request=JSON.parse(input[0].content).request;
      const gpuRequired=requiresDiscreteGpu(request?.purpose,request?.partPreferences,request?.tasks);
      const ready=(!gpuRequired||categories.has('Видеокарты'))&&['Процессоры','Материнские платы','Оперативная память','Твердотельные диски (SSD)','Блоки питания','Корпуса'].every(c=>categories.has(c))&&(categories.has('Кулеры для процессоров')||categories.has('Системы водяного / жидкостного охлаждения (СЖО)'));
      if(!evidenceReview&&ready&&state.lastResult?.tool==='details'&&state.lastValidation?.ok!==false){
        instructions+='\nCURRENT PHASE: You have inspected candidates in all core categories. Prefer a complete provisional proposal using inspected SKUs if feasible. Check the sum against budget. Coverage of all categories does not mean these candidates form a compatible affordable build. If they do not, use a targeted search or inspect an alternative for the specific gap. All search and detail tools remain available. Include a GPU for required GPU workloads. Do not stop merely because the currently inspected combination is unsuitable; distinguish it from an exhausted catalog.';
      }else if(!state.inspectedDetails.length&&state.previouslySeenCandidates.length>=8&&(!state.lastResult||lastSearchFound)||state.lastValidation?.ok===false&&lastSearchFound){
        schema.properties.action.enum=['details','stop'];
        instructions+='\nCURRENT PHASE: Candidates were found. Inspect up to 8 promising SKUs, preferably one per required component category, before further searching. Do not repeat searches before checking these candidates. Read their prices and choose a sensible provisional combination within the total budget.';
      }
      if(lastSearchFound&&state.searchProgress?.consecutiveSearches>=2&&state.searchProgress.uninspectedCandidateCount>0){
        schema.properties.action.enum=['details','propose','stop'];
        instructions+='\nINSPECTION PHASE: At least two consecutive searches were made. The latest search returned products, and uninspected candidates remain in memory. Inspect promising candidates before another search, or propose an already inspected complete composition for validation. The next response cannot be another batch. No SKU is automatically selected; stop only when there is no justified way to continue, not merely because one page or allocation was unsuitable. Search remains available after inspection and when searches are empty.';
      }
      if(evidenceReview){
        schema.properties.action.enum=lastSearchFound&&state.searchProgress?.consecutiveSearches>=2?['details','review']:['batch','details','review'];
        instructions=command.reviewInstructions+'\nOUTPUT: Only review completes selection. Root parts is ONE COMPLETE chosen build. Each review.comparisons[].changes contains ONLY replacements relative to that chosen build, one SKU per changed category. A positive quantity replaces that category; quantity 0 removes that exact optional SKU. All unchanged parts are retained automatically. The server reconstructs and validates each complete independent alternative before audit. Never merge competing SKUs into root parts. Inspect every new SKU. At least one distinct alternative must pass validation and budget. If revising, include changes that reconstruct the original baseline as an alternative. References use selected/alternative SKUs in that particular pair of complete builds and the same category, plus a recorded field from the enum. Price, model names, null and unchanged facts do not establish a useful difference. Use validatedAlternatives full compositions as source data for your changes, not as arrays to copy unchanged. Only same-cohort measurements are comparable. Keep reasons short, with concrete tradeoffs and uncertainty; no repeated narrative. Use retained facts without rereading cards. Fix all invalidReferences together using evidenceOptions. Reserve time for independent audit. batch/details uses review:null; unused arrays are empty.';
        if(state.reviewProgress?.readyForReview===false){
          schema.properties.action.enum=['batch','details'];reasoning=false;
          instructions+='\nREQUIRED RESEARCH: reviewProgress.pending lists categories still lacking inspected resource/warning leads. Inspect promising candidateSku and fundedBy SKUs together (up to eight per call), or make a targeted search. No selection rationale is accepted in this catalog-only step. The later review and independent audit retain full reasoning.';
        }
        const cards=new Map();
        for(const turn of originalToolInput){if(turn.role!=='user')continue;const data=JSON.parse(turn.content);
          if(data.tool==='details')for(const card of data.result?.items||[])if(!card.detailsUnavailable)cards.set(card.skuOver,card);}
        const fields=new Set(['quantity','validation.warnings','validation.constraints']);
        const all=[...cards.values()];
        for(let i=0;i<all.length;i++)for(let j=i+1;j<all.length;j++)
          if(all[i].category===all[j].category)for(const field of comparableFactFields(all[i],all[j]))fields.add(field);
        schema.properties.review.properties.comparisons.items.properties.evidence.items.properties.field.enum=[...fields].sort();
        instructions+='\nReference field is restricted to recorded comparable paths in the schema enum. Never use GPU model names or absent/null benchmark fields as evidence. On a rejected review fix ALL invalidReferences together using the per-comparison evidenceOptions; do not repair just the first field.';
        instructions+='\nBefore review, cover reviewProgress.warningComparisons: either remove the cited warnings in your chosen build, or include a feasible complete warning-reducing alternative with validation.warnings evidence and a concrete competing benefit. Merely inspecting a warning-removal SKU does not complete this comparison. One combined alternative may cover several groups; validate all dependencies and include the original baseline if revising. Keep reasons concise and do not repeat the same limitations in every comparison.';
        if(auditCorrection)instructions+='\nAUDIT CORRECTION: auditFeedback (or lastResult.result) retains the latest blocking findings even after catalog reads. Address EVERY blocking finding before resubmitting review, using the cited facts and required investigation. Reading a card does not resolve a finding. Correct unsupported claims and unexplained tradeoffs explicitly; do not repeat a rejected rationale or change unrelated parts.';
      }
    }
    let directWire,carefulSelection=false;
    if(structuredCommands&&serverFacts){
      const first=JSON.parse(input[0].content),state=JSON.parse(input[1].content);
      if(first.directCatalog){
        try{directWire=require('./ai-selection-wire.cjs').selectionWire(first,{compactReasons:true});}
        catch(error){error.buildFailureStage='selection_schema';throw error;}
        if(first.approvedReasons&&Object.keys(first.approvedReasons).length){
          const done=new Set(Object.keys(first.approvedReasons));
          delete first.approvedReasons;
          first.comparisonRequirements=first.comparisonRequirements.filter(r=>r.optionIds.length!==1||!done.has(r.optionIds[0]));
          if(first.finalComparisonFacts)first.finalComparisonFacts.alternatives=first.finalComparisonFacts.alternatives.filter(o=>!done.has(o.optionId));
          first.previouslyApproved={optionIds:[...done],instruction:'Existing reasons and independent verdicts are preserved by the server. Write only pending required comparisons. Use current build facts for the summary.'};
          input[0]={...input[0],content:JSON.stringify(first)};
        }
        instructions=directWire.instructions;schema=directWire.schema;
        reasoning=true;comparison=true;
        const screen=first.priceResourceComparisons,extraIndex=screen?.columns?.indexOf('extraCostKzt');
        const materialOpportunity=extraIndex>=0&&screen.rows?.some(row=>row[extraIndex]>first.request?.budget*0.05);
        carefulSelection=directWire.choosing&&(Boolean(first.finalReview)&&
          (first.finalReview.remainingBudget>first.request?.budget*0.05||Boolean(first.auditCorrection))||!first.finalReview&&materialOpportunity||Boolean(first.warningRepairComparisons?.rows?.length));
      }else{
        const reviewing=state.qualityReview?.requireEvidence===true;
        schema=structuredClone(reviewing?command.reviewSchema:command.schema);
        instructions=reviewing?command.simpleReviewInstructions:command.simpleInstructions;
        if(!reviewing){reasoning=false;comparison=false;}
        if(reviewing){
          schema.properties.action.enum=['batch','details','review'];
          const item=schema.properties.review.properties.comparisons.items;
          schema.properties.review.properties.summary.maxLength=900;item.properties.reason.maxLength=900;item.properties.changes.maxItems=24;
          delete item.properties.evidence;item.required=item.required.filter(k=>k!=='evidence');
        }
      }
    }
    const base=process.env.CORELAB_INTERNAL_API,secret=process.env.CORELAB_INTERNAL_SECRET||process.env.SESSION_SECRET;
    if(!base||!secret)throw Error('ai_not_configured');
    if(structuredCommands||decisionAuditMode)instructions+='\n'+require('./storage-power-quality.cjs').guidance;
    if(!disputeAudit&&(structuredCommands||decisionAuditMode||comparisonMode))
      instructions+='\n'+require('./build-price-narrative.cjs').pricingRule;
    if(selectionRecovery)instructions+="\nFinish the current step concisely. Keep every required comparison and address the outstanding findings. Avoid repeating shared facts.";
    // The backend counts Unicode code points, not JavaScript UTF-16 units.
    const instructionsChars=Array.from(instructions).length;
    if(instructionsChars>MAX_DIALOGUE_INSTRUCTION_CHARS)throw Object.assign(Error('ai_context_limit'),{
      contextUsage:{instructionsChars,limit:MAX_DIALOGUE_INSTRUCTION_CHARS}});
    const splitTurns=items=>packCatalogInput(items).flatMap(turn=>{const chunks=[];for(let i=0;i<turn.content.length;i+=9000)chunks.push({role:turn.role,content:turn.content.slice(i,i+9000)});return chunks;});
    // Use the same lossless reference encoding for ordinary dispute audits
    // as for oversized audit requests. packAuditInput keeps the smaller form.
    const packedDisputes=decisionAuditMode&&disputeAudit;
    let turns=splitTurns(packedDisputes?packAuditInput(input):input);
    const explanationId=explanationMode?crypto.createHash('sha256').update(JSON.stringify({instructions,input:turns,schema})).digest('hex'):null;
    // An independent verdict for each wish x case can exceed 4096 tokens.
    // Wish checks have their own accounting stage and retain case photos.
    const comparisonModelMode=provider==='openai'?(wishAudit?'audit_fast':'planner_fast'):'planner';
    const serialize=()=>JSON.stringify({instructions,input:turns,schema,...(provider==='openai'&&photos?.length?{photos}:{}),...(runId?{build_run_id:runId,build_stage:decisionAuditMode||wishAudit?(auditRecovery?"audit_retry":"audit"):"selection"}:{}),...(provider?{expected_provider:provider}:{}),...(decisionAuditMode?{mode:auditRecovery?'audit_recovery':provider==='openai'?'audit_fast':'planner'}:explanationMode?{mode:'explanation',request_id:explanationId}:structuredCommands?{mode:selectionRecovery&&provider==='openai'?'selection_recovery':openaiEffort==='low'&&provider!=='kimi'&&!carefulSelection||provider==='openai'&&directWire&&!directWire.choosing?'planner_fast':reasoning?(comparison?'planner_review':'planner'):'dialogue'}:comparisonMode?{mode:comparisonModelMode}:{})});
    let body=serialize();
    const maxBodyBytes=decisionAuditMode||serverFacts&&JSON.parse(input[0].content).directCatalog?256000:40000;
    if(decisionAuditMode&&!packedDisputes&&(Buffer.byteLength(body)>maxBodyBytes||turns.length>61)){
      turns=splitTurns(packAuditInput(input));
      body=serialize();
    }
    if(originalToolInput&&Buffer.byteLength(body)>maxBodyBytes)for(const maxBytes of [22000,18000,14000,10000]){
      input=compactPlannerInput(originalToolInput,{maxBytes});turns=splitTurns(input);body=serialize();
      if(Buffer.byteLength(body)<=maxBodyBytes&&turns.length<=61)break;
    }
    if(Buffer.byteLength(body)>maxBodyBytes||turns.length>61)throw Object.assign(Error('ai_context_limit'),{
      contextUsage:{bodyBytes:Buffer.byteLength(body),instructionsBytes:Buffer.byteLength(instructions),schemaBytes:Buffer.byteLength(JSON.stringify(schema)),turns:turns.length}});
    if(explanationId)onReceipt?.(explanationId);
    const wait=Math.max(0,nextStart-Date.now());nextStart=Date.now()+wait+minIntervalMs;
    if(wait)await delay(wait,undefined,{signal});
    signal?.throwIfAborted();
    if(cooldownStore?.remainingMs(organizationId,provider)>0)throw Error('ai_cooldown');
    const timestamp=String(Math.floor(Date.now()/1000));
    const digest=crypto.createHash('sha256').update(body).digest('hex');
    const signature=crypto.createHmac('sha256',secret).update(`${timestamp}:${organizationId}:${digest}`).digest('hex');
    // A long generation can outlive the backend keep-alive window. Use a
    // fresh internal connection for each POST; never replay an ambiguous POST.
    let response;
    try{response=await fetcher(`${base}/api/v1/internal/ai/dialogue?organization_id=${organizationId}`,{
      method:'POST',redirect:'error',signal,headers:{'Content-Type':'application/json','Connection':'close','X-CoreLab-AI-Timestamp':timestamp,'X-CoreLab-AI-Auth':signature},body});}
    catch(error){
      const code=error?.cause?.code;
      if(typeof code==='string'&&/^[A-Z0-9_]{1,60}$/.test(code))error.contextUsage={transportCode:code,phase:'internal_generation_post'};
      throw error;
    }
    if(!response.ok){
      if([502,504].includes(response.status)&&response.headers?.get('X-CoreLab-AI-Transport')==='interrupted')throw Error('ai_transport_interrupted');
      let retryAfterMs=null;
      if(response.status===429){
        const retry=response.headers?.get('Retry-After');
        if(typeof retry==='string'&&/^[0-9]{1,5}$/.test(retry)&&Number(retry)<=86400){
          const seconds=retryRateLimitOnce&&Number(retry)<=5?Math.max(Number(retry),Math.ceil(rateLimitBackoffMs/1000)):Number(retry);
          cooldownStore?.defer(organizationId,seconds,provider);
          if(Number(retry)<=5)retryAfterMs=seconds*1000+100;
        }
      }
      let error;try{error=await response.json();}catch{}
      if(response.status===429&&error?.detail?.code==='ai_daily_limit')throw Error('ai_daily_limit');
      if(response.status===502&&error?.detail?.code==='ai_response_lost')throw Error('ai_response_lost');
      if(response.status===502&&error?.detail?.code==='ai_output_limit')throw Error('ai_output_limit');
      if(error?.detail?.code==='ai_invalid_response')throw Error('ai_invalid_response');
      if(response.status===502)throw Object.assign(Error('ai_http_502'),{
        diagnostic:require('./ai-transport.cjs').diagnostic(error?.detail?.code)});
      throw Object.assign(Error(`ai_http_${response.status}`),{retryAfterMs,retryHandled:response.headers?.get('X-CoreLab-AI-Retry-Handled')==='1'});
    }
    const data=await response.json();
    if(explanationMode)return awaitExplanation({organizationId,requestId:explanationId,fetcher,signal,receipt:data});
    return directWire?directWire.decode(data):structuredCommands?command.decode(data):data;
  };
  // Reading an existing receipt never starts a generation, even after provider switch.
  const invoke=async args=>{
    try{return await perform(args);}
    catch(error){
      // Only an explicitly rejected request with a short Retry-After is eligible.
      // Never retry network failures, successful generations or an uncertain result.
      if(!retryRateLimitOnce||error.retryHandled||error.message!=='ai_http_429'||error.retryAfterMs===null||error.retryAfterMs===undefined)throw error;
      await delay(error.retryAfterMs,undefined,{signal:args.signal});
      return perform(args);
    }
  };
  invoke.resumeExplanation=({requestId,signal})=>awaitExplanation({organizationId,requestId,fetcher,signal});
  return invoke;
}
module.exports={createPlannerProvider,fetchProviderAvailability};
