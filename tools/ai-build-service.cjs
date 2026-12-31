'use strict';
const {caseWithinSchedule}=require('./organization-logistics.cjs');
const crypto=require('node:crypto');
const {createAiCatalogSession}=require('./ai-catalog-session.cjs');
const {createAiBuildPlanner,compositionKey}=require('./ai-build-planner.cjs');
const {createPlannerProvider}=require('./ai-planner-provider.cjs');
const {createExactBuildValidator}=require('./exact-build-validator.cjs');
const {validatePartPreferences,resolvePartChange,partChangeErrorPayload}=require('./part-preferences.cjs');
const {buildAdvantages,memoryTradeoff}=require('./build-advantages.cjs');
const {buildGameBenchmark}=require('./performance-evidence.cjs');
const {partKey,offerComparison}=require('./customer-offer-comparison.cjs');
const {isUrgent, prioritizesLocalStock, canWaitForFit, scopeData, planUrgent, planEarliestBuild, withQuantityOffers, offerForQuantity, urgencyDetails}=require('./urgent-build.cjs');
const {withCaseMenus,addAdvice,quoteWithCase,findQuotedComposition,caseAppearance}=require('./case-quote-options.cjs');
const {findDeadlineBuild,validDeliveryDate}=require('./delivery-deadline.cjs');
const {catalogBuildOptions,strongerGamingBuild,verifiedGamingDetails,gamingShortlist}=require('./catalog-build-options.cjs');
const {isIntercityDelivery}=require('./organization-logistics.cjs');
const wishReview=require('./customer-wishes.cjs');
const {isStandardGamingRequest,requiresFrameRate}=require('./game-context.cjs');

function lateIssue(error,phase,onDiagnostic){
  const reason=error?.message==='corelab_catalog_unavailable'?'corelab_catalog_unavailable':
    error instanceof TypeError?'build_type_error':error instanceof ReferenceError?'build_reference_error':'build_worker_failed';
  onDiagnostic?.({code:reason,phase,type:error?.name,frames:String(error?.stack||'').match(/[A-Za-z0-9_-]+\.cjs:\d+:\d+/g)?.slice(0,4)});
  return {reason,phase};
}

function selectionIssue(result){
  const code=result.providerError||result.trace?.at(-1)?.error||result.code;
  const reason=providerIssue(code,({no_progress:'planner_stalled',no_proposal:'planner_no_proposal',
    proposal_limit:'planner_proposal_limit',call_limit:'build_call_limit',timeout:'build_timeout',
    ai_invalid_response:'ai_invalid_response',ai_output_limit:'ai_output_limit'})[code]||'no_verified_build');
  return {reason,phase:result.trace?.at(-1)?.action==='decision_audit'?'audit':'selection'};
}
function providerIssue(code,fallback){
  if(code==='build_call_limit')return code;
  if(['ai_http_502','ai_http_503','ai_http_504','ai_transport_interrupted','ai_response_lost',
      'ai_response_interrupted','ai_send_failed','ai_transport_failed','ai_upstream_unavailable'].includes(code))
    return 'ai_provider_retry';
  if(['ai_not_configured','ai_http_401','ai_http_403','ai_http_409'].includes(code))return 'ai_provider_unavailable';
  if(['ai_http_402','ai_quota_exceeded'].includes(code))return 'ai_funds_exhausted';
  if(['ai_daily_limit','ai_cooldown','ai_http_429','ai_rate_limited'].includes(code))return 'ai_temporarily_limited';
  return fallback;
}

async function calculateAttempt(body,{callBudget,onSizing,resourceRetry=false,runId=crypto.randomUUID(),organizationId,loadData,initialData,providerFactory=createPlannerProvider,
  restoreOffers=null,stages={},preparedStart=null,onPreparedStart=null,initialRepair=null,onRepair=null,checkpoint=[],onCheckpoint=null,hybrid=false,disputesOnly=true,signal,onProgress=()=>{},onSearchStage=()=>{},onDiagnostic=()=>{},onCoolingDiagnostic=()=>{},referenceBuild=null,localCpuReplacement=false,includeCaseOptions=!body?.proposalParts,onCaseContext,intercityReviewBudgetMs=55000,manualEdit=false,checkoutOnly=false,confirmedOnly=false,profileSearch=false,auditCatalog=false,catalogMinimum=false,allowCatalogMinimum=false,allowVerifiedFallback=false,restoreMinimum=false}={}){
  const buildStarted=performance.now();
  const openPrice=body?.budget===null&&body.partPreferences?.minimumCost===true;
  let minimize=(catalogMinimum||body?.partPreferences?.minimumCost===true||resourceRetry)&&!body.proposalParts&&!body.changeRequest&&!body.deliveryDeadline&&!manualEdit;
  // Use an unbounded search internally. Only the verified price can become a quote.
  if(openPrice)body={...body,budget:restoreOffers?.[0]?.budget||referenceBuild?.budget||Number.MAX_SAFE_INTEGER};
  const fixedComposition=checkoutOnly||confirmedOnly;
  if(!body||typeof body.city!=='string'||!body.city.trim()||
    !Number.isSafeInteger(body.budget)||body.budget<1||
    !['AMD','Intel','На усмотрение специалиста'].includes(body.cpu)||
    !['Для офиса','Для игр','Для работы и творчества'].includes(body.purpose))
    return {status:400,payload:{error:'invalid_build_request'}};
  let preferences;
  try{preferences=validatePartPreferences(body.partPreferences);}catch{return {status:400,payload:{error:'invalid_build_request'}};}
  if(!Number.isSafeInteger(organizationId)||organizationId<1||
    checkoutOnly&&!body.pickupBranch||
    fixedComposition&&(!Array.isArray(body.proposalParts)||!initialData))
    return {status:400,payload:{error:'invalid_build_request'}};
  let data=initialData??await loadData();
  if(restoreOffers?.length){
    const restored=[],caseContexts=[];
    // A promotion can now end earlier than the deadline on a saved receipt.
    const restoredExpiry=(saved,fresh)=>Date.parse(fresh.expiresAt)<Date.parse(saved.expiresAt)?fresh.expiresAt:saved.expiresAt;
    for(const saved of restoreOffers){
      const parts=saved.parts.map(({skuOver,quantity})=>({skuOver,quantity}));
      const quote=await calculateAiBuildResponse({...body,changeRequest:null,proposalParts:parts,
        ...(saved.urgency?.branchCode?{pickupBranch:saved.urgency.branchCode}:{})},{
        organizationId,initialData:data,loadData:async()=>data,signal,referenceBuild:saved,includeCaseOptions:false,
        restoreMinimum:saved.minimumEstimate===true,
        onCaseContext:context=>caseContexts.push({...context,preserveCase:true})
      });
      if(quote.status!==200)return quote;
      const fresh=quote.payload.build;
      if(saved.optionalBudget)Object.assign(fresh,{budget:saved.optionalBudget,effectiveBudget:saved.optionalBudget,
        optionalBudget:saved.optionalBudget,overBudget:fresh.total>saved.optionalBudget});
      if(fresh.total!==saved.total||(saved.sameDayAssembly&&fresh.readyDate!==saved.readyDate)||partKey(fresh.parts)!==partKey(saved.parts)||
        !require('node:util').isDeepStrictEqual(fresh.warnings||[],saved.warnings||[])||
        saved.parts.some(p=>fresh.parts.find(q=>q.skuOver===p.skuOver)?.name!==p.name))
        return {status:422,payload:{error:'needs_review'}};
      if(saved.wishesChecked){
        fresh.wishesChecked=true;
        fresh.caseMenuVersion=require('./case-quote-options.cjs').CASE_MENU_VERSION;
        fresh.preferenceNotes=saved.preferenceNotes;
        fresh.caseAppearance=saved.caseAppearance||fresh.caseAppearance;
        // Revalidate only previously audited swaps. Rebuilding a menu from the
        // entire catalogue here could expose new, unchecked cases on reconnect.
        for(const option of saved.caseOptions||[]){
          const recheck=await calculateAiBuildResponse({...body,budget:fresh.budget,changeRequest:null,
            proposalParts:option.parts.map(({skuOver,quantity})=>({skuOver,quantity})),
            pickupBranch:saved.urgency?.branchCode||body.pickupBranch},
            {organizationId,initialData:data,loadData:async()=>data,signal,referenceBuild:option,includeCaseOptions:false});
          const candidate=recheck.payload?.build;
          if(!candidate||candidate.total!==option.total||!caseWithinSchedule({...fresh,offerRole:saved.offerRole,deliveryPriority:saved.deliveryPriority||fresh.deliveryPriority},candidate)||
            partKey(candidate.parts)!==partKey(option.parts)||
            !require('node:util').isDeepStrictEqual(candidate.warnings||[],option.warnings||[])||
            option.parts.some(p=>candidate.parts.find(q=>q.skuOver===p.skuOver)?.name!==p.name))continue;
          (fresh.caseOptions??=[]).push({...candidate,...(option.manualCaseChoice?{manualCaseChoice:true}:{wishesChecked:true}),
            ...(saved.optionalBudget?{optionalBudget:saved.optionalBudget}:{}),caseAppearance:option.caseAppearance,
            preferenceNotes:option.preferenceNotes,caseUpgradeBenefits:option.caseUpgradeBenefits,
            createdAt:saved.createdAt,expiresAt:restoredExpiry(saved,candidate),offerRole:saved.offerRole});
        }
      }
      restored.push({...fresh,choiceExplanation:saved.choiceExplanation,customerTradeoff:saved.customerTradeoff,
        ...(saved.preferenceNotes?.length?{preferenceNotes:saved.preferenceNotes}:{}),
        ...(saved.choiceSummary?{choiceSummary:saved.choiceSummary}:{}),
        ...(saved.catalogFallback?{catalogFallback:true,catalogTradeoff:saved.catalogTradeoff}:{}),
        ...(saved.offerRole?{offerRole:saved.offerRole}:{}),createdAt:saved.createdAt,expiresAt:restoredExpiry(saved,fresh)});
    }
    const audited=restored.every(o=>o.wishesChecked),renewed=new Map();
    const [main,...variants]=audited?addAdvice(restored,caseContexts,renewed):withCaseMenus(restored,caseContexts);
    // A reconnect must not publish a new suggestion, or revive a declined one.
    if(audited)for(const [i,offer] of restored.entries()){
      const saved=restoreOffers[i].suggestedUpgrade;
      const approved=saved&&renewed.get(offer)?.find(u=>u.skuOver===saved.skuOver&&u.from===saved.from&&
        u.quantity===saved.quantity&&u.total===saved.total&&u.readyDate===saved.readyDate&&u.name===saved.name);
      if(approved)offer.suggestedUpgrade=approved;
    }
    return {status:200,payload:{partPreferences:preferences,build:{...main,variants,buildEngine:main.catalogFallback?'validated':'ai'}}};
  }
  const branches=data.getBranches(body.city);
  const referenceOffers=referenceBuild?[referenceBuild,...(referenceBuild.variants||[])]:[];
  const referenceQuote=findQuotedComposition(referenceOffers,body.proposalParts)?.quote;
  const editedComposition=manualEdit||referenceQuote?.manualEdit===true;
  if(editedComposition)data=withQuantityOffers(data);
  const deadline=body.deliveryDeadline;
  if(deadline!==undefined&&(!validDeliveryDate(deadline)||body.proposalParts))
    return {status:400,payload:{error:'invalid_delivery_date'}};
  const replacementPreview=body.previewReplacement===true&&typeof body.changeRequest==='string'&&!body.proposalParts;
  const preview=replacementPreview||Boolean(deadline);
  const selected=referenceBuild?.createdAt===body.variantQuoteDate&&referenceOffers[body.selectedVariant];
  let original=selected&&quoteWithCase(selected,body.caseSku);
  if(preview&&(!original||!(Date.parse(original.expiresAt)>Date.now())))
    return {status:409,payload:{error:'replacement_source_expired'}};
  const branchCode=body.pickupBranch||(localCpuReplacement?body.replacementSourceBranch:null)||original?.pickupBranch?.code||original?.urgency?.branchCode||original?.caseAppearance?.branchCode||
    referenceQuote?.urgency?.branchCode||referenceQuote?.deliveryPriority?.branchCode||referenceQuote?.caseAppearance?.branchCode;
  let branch=branchCode?branches.find(b=>b.code===branchCode):branches[0];
  if(!branch)return {status:422,payload:{error:'invalid_build_request'}};
  const budgetError=!minimize&&!profileSearch&&require('./pc-builder.cjs').gamingBudgetError(body,data);
  if(budgetError&&!body.queuePolicy&&!body.conversation?.length&&isStandardGamingRequest(body.tasks||'')&&
     !requiresFrameRate(body.tasks)&&!manualEdit&&!fixedComposition){
    // A direct, plain games request has no dialogue to audit. Do the same
    // minimum search as the queue instead of quoting a sum of unrelated parts.
    catalogMinimum='shortfall';
    minimize=true;
  }
  if(budgetError&&!catalogMinimum)return {status:422,payload:budgetError};
  if(localCpuReplacement){
    const source=body.replacementSourceParts;
    const rows=data.getBuildCandidates(body.city,branch.code);
    const bySku=new Map(rows.map(row=>[row.skuOver,row]));
    if(!Array.isArray(source)||!source.length||source.length>32||
      new Set(source.map(part=>part?.skuOver)).size!==source.length||
      source.some(part=>!bySku.has(part?.skuOver)||!Number.isSafeInteger(part.quantity)||part.quantity<1||part.quantity>32))
      return {status:422,payload:{error:'faster_cpu_baseline_unknown'}};
    original={parts:source.map(({skuOver,quantity})=>({skuOver,quantity,category:bySku.get(skuOver).category}))};
    if(!original.parts.some(part=>part.category==='Процессоры'))
      return {status:422,payload:{error:'faster_cpu_baseline_unknown'}};
  }
  if(body.changeRequest){
    if(referenceBuild&&referenceBuild.createdAt===body.variantQuoteDate){
      const selected=referenceOffers[body.selectedVariant]||referenceBuild;
      referenceBuild=quoteWithCase(selected,body.caseSku)||selected;
    }
    try{preferences=resolvePartChange(body.changeRequest,data.getBuildCandidates(body.city,branch.code),preferences,localCpuReplacement?original:referenceBuild);}
    catch(error){return {status:422,payload:partChangeErrorPayload(error)};}
  }
  const assessWishes=body.conversation?.length&&!body.proposalParts&&!body.changeRequest&&!body.deliveryDeadline&&
    !body.catalogOnly&&body.buildEngine!=='local'&&!restoreOffers?.length&&!manualEdit&&!fixedComposition;
  const request={city:body.city,purpose:body.purpose,budget:body.budget,budgetPolicy:'budget_target',
    cpu:editedComposition?'На усмотрение специалиста':body.cpu,
    ...(editedComposition?{manualEdit:true}:{}),
    ...(body.rankBy?.length?{rankBy:body.rankBy}:{}),
    ...(assessWishes?{customerWishes:body.conversation.filter(t=>t.role==='user').map(t=>t.text).join('\n').slice(-1600)}:{}),
    tasks:body.tasks||'',graphicsPreference:body.graphicsPreference||null,partPreferences:preferences,
    ...(body.buildEngine==='local'?{buildEngine:'local',minimizeOfficeCaseCost:true}:{}),
    ...(body.budgetPayment?{budgetPayment:body.budgetPayment}:{}),
    assemblyCapabilities:{biosUpdate:process.env.BUILDER_BIOS_UPDATE_AVAILABLE!=='false'}};
  if(!body.proposalParts&&!preview&&!localCpuReplacement){request.variantCount=3;request.coolingReserve=true;}
  if(body.repairWishes)request.customerWishes+='\nОбязательные условия, нарушенные в первом подборе: '+body.repairWishes
    .filter(wishReview.missing).map(f=>f.wish+' ('+f.evidence+')').join('; ').slice(0,900);
  if(body.buildEngine!=='local'&&referenceQuote?.caseAppearance?.verifiedSwap)request.coolingReserve=true;
  if(!editedComposition&&preferences.colorPreference)request.requiredWhiteCategories=require('./build-color.cjs').colorCategories(preferences);
  if(assessWishes&&body.constraints?.length)request.constraints=body.constraints;
  const workload=resolveRequirements(request);
  request.requirements={minMemoryGB:workload.minMemoryGB,minSsdGB:workload.minSsdGB,
    requiresGpu:workload.requiresGpu,minVramGB:workload.minVramGB};
  if(assessWishes&&body.constraints?.length){
    const minimum=part=>Math.max(0,...body.constraints.filter(r=>r.part===part).map(r=>r.minimum));
    const memory=minimum('ram');
    if(memory)request.partPreferences={...preferences,minMemoryGB:Math.max(8,memory,preferences.minMemoryGB||0)};
    // The shared workload floor already includes any explicit SSD minimum.
    if(body.constraints.some(r=>r.part==='gpu'))request.partPreferences={...request.partPreferences,includeGpu:true};
    preferences=request.partPreferences;
  }
  const urgent=Boolean(deadline)||isUrgent(body,preferences);
  const prioritizeLocal=Boolean(deadline)||prioritizesLocalStock(body,preferences);
  if(prioritizeLocal)request.partPreferences={...preferences,urgent};
  let budgetLimit=Math.min(request.budget,preferences.maxTotal||Infinity);
  // Delivery tiers and the preliminary price check are hints for the AI
  // shortlist. Never let one hint consume the entire worker lifetime.
  const probeFor=(phase,ms)=>{
    if(!callBudget||!assessWishes||!hybrid)return null;
    const until=performance.now()+ms;
    let limited=false;
    return {ceiling:budgetLimit,expired(){
      signal?.throwIfAborted();
      if(!limited&&performance.now()>=until){
        limited=true;
        (stages.limitedProbes??=[]).push(phase);
        onDiagnostic({code:'catalog_probe_limit',phase});
      }
      return limited;
    }};
  };
  const priorUrgent=original||referenceQuote;
  let urgencyPlan=prioritizeLocal&&priorUrgent?.urgency?{mode:priorUrgent.urgency.withinBudgetSearch===false?'unresolved':priorUrgent.urgency.mode,
    readyBy:priorUrgent.readyDate,expedited:urgent,sameDay:priorUrgent.sameDayAssembly===true,branch}:null;
  let searchData=scopeData(data,urgencyPlan);
  const selectReplacement=(scope,localData)=>require('./quote-replacement.cjs').selectQuoteReplacement({quote:original,message:body.changeRequest,
    rows:localData.getBuildCandidates(body.city,scope.pickupBranch),scope,localData,
    baselineRows:data.getBuildCandidates(body.city,scope.pickupBranch),previousPreferences:body.partPreferences,signal});
  const keepSsdSelection=sku=>{
    if(sku)request.partPreferences={...request.partPreferences,skus:{...request.partPreferences.skus,'Твердотельные диски (SSD)':sku}};
  };
  if(deadline){
    onProgress({type:'progress',phase:'delivery_deadline'});
    urgencyPlan=findDeadlineBuild({data,organizationId,request,deadline,signal,selectReplacement:body.changeRequest?selectReplacement:null});
    if(!urgencyPlan)return {status:422,payload:{error:'delivery_deadline_no_build'}};
    keepSsdSelection(urgencyPlan.ssdSku);
    branch=urgencyPlan.branch;
    searchData=scopeData(data,urgencyPlan);
  }
  if(preview&&prioritizeLocal)request.deliveryPriority={localOnly:urgencyPlan?.mode==='local'||preferences.localStock===true,readyBy:urgencyPlan?.readyBy??null};
  if(prioritizeLocal&&!body.proposalParts&&!preview&&!localCpuReplacement){
    onProgress({type:'progress',phase:'inventory'});
    urgencyPlan=planUrgent({data,request,branches:body.pickupBranch?[branch]:branches,
      search(localData,target){
        const scope={organizationId,city:body.city,pickupBranch:target.code,request};
        const candidate=require('./pc-builder.cjs').buildPc({...request,budget:budgetLimit,localData,pickupBranch:target.code});
        if(candidate.ok&&!candidate.build.overBudget){
          const validator=createExactBuildValidator({...scope,localData});
          const parts=candidate.build.parts.map(({skuOver,quantity})=>({skuOver,quantity}));
          const checked=validator.validate({snapshotId:validator.snapshotId,parts});
          if(checked.ok)return {options:[{id:'urgent1',parts,total:checked.total,warnings:checked.warnings,source:'urgent_catalogue'}]};
        }
        try{
          const cat=createAiCatalogSession({...scope,localData});
          const starts=require('./hybrid/prepare.cjs').prepare({cat,localData,scope});
          if(!starts.minimum&&starts.options.length)return starts;
        }catch(error){if(!/minimum not verified|unproven office minimum/.test(error.message))throw error;}
        return null;
      }});
    branch=urgencyPlan.branch;
    searchData=scopeData(data,urgencyPlan);
    request.deliveryPriority={localOnly:urgencyPlan.mode==='local',readyBy:urgencyPlan.readyBy??null};
  }
  let earliestPlan=null;
  if(!prioritizeLocal&&referenceQuote?.deliveryPriority){
    earliestPlan={earliest:true,mode:'transfer',branch,readyBy:referenceQuote.pickupOptions?.find(option=>option.code===branch.code)?.readyDate||
      referenceQuote.deliveryPriority.readyBy};
  }else if(!minimize&&!prioritizeLocal&&!body.proposalParts&&!body.repairWishes){
    onSearchStage('earliest_delivery');
    const started=performance.now(),seedProbe=probeFor('earliest_delivery',2500);
    earliestPlan=planEarliestBuild({data,request,branches:body.pickupBranch?[branch]:branches,search(scoped,plan){
      signal?.throwIfAborted();
      if(seedProbe?.expired())return null;
      const scope={organizationId,city:body.city,pickupBranch:plan.branch.code,request,localData:scoped};
      if(preview||localCpuReplacement){
        const replacement=selectReplacement(scope,scoped);
        return replacement.parts&&replacement.readyDate<=plan.readyBy?replacement:null;
      }
      const result=require('./pc-builder.cjs').buildPc({...request,localData:scoped,pickupBranch:plan.branch.code,seedProbe});
      if(!result.ok||result.build.overBudget)return null;
      const validator=createExactBuildValidator(scope);
      const parts=result.build.parts.map(({skuOver,quantity})=>({skuOver,quantity}));
      const verified=validator.validate({snapshotId:validator.snapshotId,parts});
      return verified.ok&&verified.schedule.readyDate<=plan.readyBy?{total:verified.total,parts,warnings:verified.warnings}:null;
    }});
    stages.earliestMs=performance.now()-started;
  }
  if(earliestPlan){
    branch=earliestPlan.branch;
    searchData=scopeData(data,earliestPlan);
    request.deliveryPriority={localOnly:false,readyBy:earliestPlan.readyBy};
  }
  const deliveryPlan=urgencyPlan||earliestPlan;
  const deliveryPriority=earliestPlan?{branchCode:branch.code,readyBy:earliestPlan.readyBy}:null;
  const scope={organizationId,city:body.city,pickupBranch:branch.code,request,
    ...(restoreMinimum?{minimumEstimate:true}:{})};
  let proposal,decisionReport=null,coolingReviewContext=null,wishJournal=null,catalogFallback=false,cpuUpgrade,caseConflict=false;
  let catalogSeeds=[],shortlistedOffers=null,shortlistRecovery=false,calculationIssue;
  const blockedCatalogSelections=new Set();
  if(minimize){
    onProgress({type:'progress',phase:'compare'});
    request.variantCount=1;
    const requestedModels=(body.constraints||[]).filter(r=>['cpu','gpu'].includes(r.part)&&/\d{4}/.test(r.model)).map(r=>r.part);
    let searchRequest=request;
    if(catalogMinimum){
      // The cheapest compatible parts may have different finishes. Carry the
      // same price-only preference into exact validation and quote rechecks.
      request.partPreferences={...request.partPreferences,minimumCost:true};
      const {maxTotal,...preferences}=request.partPreferences;
      searchRequest={...request,budget:Number.MAX_SAFE_INTEGER,recommendationLimit:budgetLimit,partPreferences:preferences};
    }
    onSearchStage(catalogMinimum||'minimum');
    const preferred=require('./pc-builder.cjs').buildPc({...searchRequest,localData:searchData,requestedModels,
      pickupBranch:body.pickupBranch||urgencyPlan?.branch?.code,signal,
      seedProbe:catalogMinimum==='shortfall'?probeFor('shortfall',2500):null});
    if(preferred.code==='catalog_probe_limit')return {status:422,payload:{error:preferred.code}};
    if(!preferred.ok&&catalogMinimum)onDiagnostic({code:'catalog_rejected',phase:'search',reason:preferred.code||'no_compatible_build'});
    if(!preferred.ok)return {status:422,payload:{error:'requirements_unmet',
      reasons:preferred.reasons?.slice(0,4)||['Нет совместимой сборки с заданными требованиями.']}};
    const best=preferred.build;
    if(resourceRetry){
      const index=new Map(searchData.getBuildCandidates(body.city,body.pickupBranch).map(r=>[r.skuOver,r]));
      if(require('./requirement-profile.cjs').resourceGaps(best,index,workload.resourceTargets).length||
         !openPrice&&best.total>budgetLimit)return {status:422,payload:{error:'no_verified_build'}};
    }
    if(catalogMinimum==='shortfall'&&best.total<=budgetLimit)return {status:422,payload:{error:'minimum_not_above_budget'}};
    if(catalogMinimum){
      catalogFallback=true;
      onProgress({type:'progress',phase:'catalog_fallback',catalogFallback:true});
    }
    // A fixed-budget resource retry ranks candidates by utility. Only
    // minimum-price searches collect counters or establish a price floor.
    if(!resourceRetry||preferences.minimumCost){
      const {considered,checked,earlyCuts}=best.searchStats;
      request.priceSearch={considered,pruned:considered-checked,earlyCuts,evaluated:checked,lowestTotal:best.total,customerLimit:openPrice?null:budgetLimit};
    }
    const target=best.pickupOptions?.find(p=>p.total===best.total);
    branch=branches.find(b=>b.code===target?.code)||branch;
    scope.pickupBranch=branch.code;
    if(openPrice)budgetLimit=request.budget=Math.ceil(best.total);
    if(best.total>budgetLimit)scope.minimumEstimate=true;
    proposal=best.parts.map(({skuOver,quantity})=>({skuOver,quantity}));
  }
  else if(localCpuReplacement){
    const replacement=earliestPlan?.seed||selectReplacement(scope,searchData);
    if(replacement.error)return {status:422,payload:replacement};
    proposal=replacement.parts;
  }
  else if(body.proposalParts){proposal=body.proposalParts;}
  else if(deadline){
    proposal=urgencyPlan.parts;
    cpuUpgrade=urgencyPlan.cpuUpgrade;
    caseConflict=urgencyPlan.caseConflict===true;
  }
  else if(replacementPreview){
    const replacement=earliestPlan?.seed||selectReplacement(scope,searchData);
    if(replacement.error)return {status:422,payload:replacement};
    proposal=replacement.parts;
    cpuUpgrade=replacement.cpuUpgrade;
    caseConflict=replacement.caseConflict===true;
    keepSsdSelection(replacement.ssdSku);
  }
  else{
    let catalog;
    try{catalog=createAiCatalogSession({...scope,localData:searchData});}
    catch{return {status:400,payload:{error:'invalid_build_request'}};}
    // Initial catalog commands stay fast; comparing whole allocations uses the
    // fast OpenAI mode; the independent auditor retains full reasoning.
    const makeJournal=steps=>onCheckpoint&&require('./build-step-journal.cjs').createStepJournal(catalog.snapshotId,steps,onCheckpoint,stages);
    const catalogOnly=body.catalogOnly===true;
    const provider=catalogOnly?null:providerFactory({organizationId,runId,structuredCommands:true,reasoningMode:'review',serverFacts:true,openaiEffort:'low'});
    const decisionAuditor=catalogOnly?null:providerFactory({organizationId,runId,decisionAuditMode:true});
    let hybridStart=urgencyPlan?.seed??null;
    let usingRepairStart=false;
    if(initialRepair?.options?.length){
      const view=initialRepair.minimum?catalog.forMinimumEstimate():catalog;
      const options=initialRepair.options.flatMap(o=>{
        const check=view.validate({snapshotId:view.snapshotId,parts:o.parts});
        return check.ok?[{...o,total:check.total,warnings:check.warnings}]:[];
      });
      if(options.length){
        hybridStart={...initialRepair,options};
        usingRepairStart=true;
      }
    }
    if((hybrid||callBudget)&&!hybridStart){
      signal?.throwIfAborted();onProgress({type:'progress',phase:'inventory'});
      const started=performance.now();
      // This transient cache belongs to one running job. Even on a hit the
      // worker loads current stock and the planner validates its chosen parts.
      const key=crypto.createHash('sha256').update(JSON.stringify(['hybrid-seeds-v16',catalog.snapshotId,branches,
        require('./performance-evidence.cjs').getBenchmarkData(),require('./game-context.cjs').getPopularGames(),
        new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Almaty'})])).digest('hex');
      stages.reusedStart=preparedStart?.key===key;
      try{
        if(stages.reusedStart)hybridStart=structuredClone(preparedStart.start);
        else{
          onSearchStage('hybrid_candidates');
          hybridStart=require('./hybrid/prepare.cjs').prepare({cat:catalog,localData:searchData,scope,
            platformProbe:probeFor('platform_comparison',8000)});
        }
      }catch(error){
        // Bounded research is not proof of infeasibility. Keep the original open search.
        if(!/minimum not verified|unproven office minimum/.test(error.message))throw error;
        hybridStart={options:[],fallback:'minimum_unproven'};
      }finally{stages.prepareMs=performance.now()-started;}
      if(!stages.reusedStart&&onPreparedStart)onPreparedStart({key,start:structuredClone(hybridStart)});
    }
    if(hybrid&&earliestPlan?.seed){
      const witness=earliestPlan.seed;
      const options=hybridStart?.minimum?[]:hybridStart?.options||[];
      if(!options.some(option=>compositionKey(option.parts)===compositionKey(witness.parts))){
        hybridStart={options:[...options.slice(0,9),{...witness,id:'ready1',source:'earliest_delivery'}]};
      }
    }
    const expanded=new Map();
    const findBudgetOptions=base=>{
      if(!hybrid||base.total>=budgetLimit*.95)return [];
      const key=JSON.stringify(base.parts.map(p=>[p.skuOver,p.quantity||1]).sort());
      if(!expanded.has(key))expanded.set(key,require('./budget-alternatives.cjs').expandBudgetOptions(
        catalog,searchData.getBuildCandidates(body.city,branch.code),base,budgetLimit));
      return expanded.get(key);
    };
    const catalogueSeed=usingRepairStart?null:hybridStart;
    // Bound AI review of a first delivery estimate when the catalogue already
    // has complete candidates. Fresh prices and fit are still checked below.
    const useReviewDeadline=body.queuePolicy!=='ai_required'&&!catalogOnly&&isIntercityDelivery(body)&&!referenceBuild&&!body.changeRequest&&catalogueSeed?.options?.length;
    let reviewBudget=useReviewDeadline?intercityReviewBudgetMs:Infinity;
    if(allowCatalogMinimum){
      // Leave room for catalog work before the queue's worker deadline.
      reviewBudget=Math.min(reviewBudget,catalogueSeed?.minimum?30000:450000);
    }
    const reviewDeadline=Number.isFinite(reviewBudget)
      ?AbortSignal.timeout(Math.max(1,Math.ceil(reviewBudget-(performance.now()-buildStarted)))):null;
    const reviewSignal=reviewDeadline&&signal?AbortSignal.any([signal,reviewDeadline]):reviewDeadline||signal;
    if(hybrid&&body.continueBudgetReview===true&&referenceBuild&&!hybridStart?.minimum){
      const parts=referenceBuild.parts.map(({skuOver,quantity})=>({skuOver,quantity}));
      const check=catalog.validate({snapshotId:catalog.snapshotId,parts});
      if(check.ok){
        const options=hybridStart?.options||[];
        const key=items=>JSON.stringify(items.map(p=>[p.skuOver,p.quantity||1]).sort());
        const targeted=findBudgetOptions({parts,total:check.total});
        hybridStart={...hybridStart,options:[...targeted,{id:'priorQuote',parts,total:check.total,warnings:check.warnings,source:'earlier_ai_quote'},...options.filter(o=>key(o.parts)!==key(parts))]};
      }
    }
    const runPlanner=(start,journal)=>createAiBuildPlanner({catalog,hybridStart:start,findBudgetOptions,timeoutMs:510000,maxCalls:10,maxAuditCalls:5,maxInputChars:400000,reviewFirstBuild:true,requireQualityEvidence:true,serverFacts:true,precomputeResearch:true,
      decisionAuditor:journal?journal.wrap('audit',decisionAuditor):decisionAuditor,disputesOnly,provider:journal?journal.wrap('selection',provider):provider,onProgress});
    let journal=catalogOnly?null:makeJournal(checkpoint);
    // Fresh customer builds only need a pool of legal alternatives here.
    // Choose after repricing, adding the later performance option and swaps.
    const batch=callBudget&&assessWishes&&includeCaseOptions;
    let quickResult;
    if(batch){
      const rows=searchData.getBuildCandidates(request.city,branch.code);
      const seen=new Set(),verifiedOptions=[];
      const verify=parts=>catalog.validate({snapshotId:catalog.snapshotId,parts});
      const consider=option=>{
        if(!option?.parts?.length)return;
        const parts=option.parts.map(({skuOver,quantity})=>({skuOver,quantity}));
        const key=compositionKey(parts);
        if(seen.has(key))return;
        seen.add(key);
        const check=verify(parts);
        if(!check.ok||check.total>budgetLimit||check.warnings.length||
           deliveryPlan?.readyBy&&check.schedule.readyDate>deliveryPlan.readyBy)return;
        verifiedOptions.push(check);
      };
      const seeds=hybridStart?.options||[];
      const office=workload.officeOnly?require('./office-review.cjs').officeCandidates(request,seeds,catalog,rows):[];
      for(const option of office.length?office:seeds)consider(option);
      if(!verifiedOptions.length){
        onSearchStage('shortlist');
        const local=require('./pc-builder.cjs').buildPc({...request,localData:searchData,pickupBranch:branch.code,signal,
          seedProbe:probeFor('shortlist',5000)});
        if(local.ok)consider(local.build);
      }
      if(verifiedOptions.length){
        const ranked=require('./requirement-profile.cjs').rankCandidates(verifiedOptions,rows,workload,request);
        if(workload.mixed)require('./assembly-balance.cjs').reserveGraphicsChoice(
          ranked,new Map(rows.map(r=>[r.skuOver,r])),workload,request);
        shortlistedOffers=workload.gaming&&workload.requiresGpu&&!workload.mixed?
          gamingShortlist(ranked,{rows,request,budget:budgetLimit,signal,verify,includeChoices:true}):ranked.slice(0,5);
        stages.profileCandidates=ranked.length;
        if(!shortlistedOffers.length)shortlistedOffers=[ranked[0]];
        quickResult={code:'validated',ok:true,validation:shortlistedOffers[0],calls:0,proposals:ranked.length,
          trace:[{action:'profile_shortlist',count:ranked.length}],elapsedMs:performance.now()-buildStarted};
      }else{
        // No legal item list to choose from. Route the shortfall to the
        // verified minimum instead of spending the audit budget on searches.
        quickResult={code:'no_proposal',calls:0,proposals:0,trace:[]};
      }
    }
    let result=quickResult??(catalogOnly?{code:'catalog_requested',providerError:'ai_daily_limit'}:
      await runPlanner(hybridStart,journal).run({requestId:crypto.randomUUID(),signal:reviewSignal}));
    if(result.repairStart&&!reviewDeadline?.aborted&&!callBudget){
      onProgress({type:'progress',phase:'review_recovery'});
      const before=result;
      if(hybridStart?.options?.length&&!before.minimumEstimate){
        const keys=new Set(before.repairStart.options.map(o=>JSON.stringify(o.parts.map(p=>[p.skuOver,p.quantity||1]).sort())));
        const near=[...hybridStart.options].sort((a,b)=>b.total-a.total).slice(0,2);
        const original=hybridStart.options.find(o=>o.source==='earlier_ai_quote');
        if(original)near.push(original);
        for(const [i,o] of near.entries()){
          const key=JSON.stringify(o.parts.map(p=>[p.skuOver,p.quantity||1]).sort());
          if(!keys.has(key)){before.repairStart.options.push({...o,id:'budgetPrior'+i});keys.add(key);}
          else if(o===original)before.repairStart.options.find(p=>JSON.stringify(p.parts.map(q=>[q.skuOver,q.quantity||1]).sort())===key).source='earlier_ai_quote';
        }
      }
      onRepair?.(before.repairStart);
      journal=makeJournal([]);
      result=await runPlanner(before.repairStart,journal).run({requestId:crypto.randomUUID(),signal:reviewSignal});
      result={...result,calls:before.calls+result.calls,proposals:before.proposals+result.proposals,
        elapsedMs:before.elapsedMs+result.elapsedMs,trace:[...before.trace,{action:'continue_from_rejected_review'},...result.trace],
        timings:[...before.timings,...result.timings]};
    }
    signal?.throwIfAborted();
    if(result.repairStart)onRepair?.(result.repairStart);
    if(result.minimumEstimate)scope.minimumEstimate=true;
    onDiagnostic({code:result.code,calls:result.calls,proposals:result.proposals,minimumEstimate:result.minimumEstimate,
      trace:result.trace,lastAuditFindings:result.lastAuditFindings,timings:result.timings,elapsedMs:result.elapsedMs,providerError:result.providerError,failureLocation:result.failureLocation,contextUsage:result.contextUsage,qualityReviewComplete:result.qualityReviewComplete,
      qualityReviewDecision:result.qualityReviewDecision,decisionReport:result.decisionReport});
    // Catalog estimates use deterministic candidates during a quota pause or
    // when the delivery review runs out of time.
    let selection=result.ok&&(shortlistedOffers?.length||result.decisionReport?.audit?.accepted===true||result.decisionReport?.programCheck?.status==='clear')?result.validation:null;
    // The queue reserves an AI call for the independent wish audit. When
    // iterative selection runs out of calls, offer the audit a bounded list of
    // already researched, warning-free configurations. Never publish a shortlist
    // until fresh validation and the same required-wish checks have passed.
    if(!selection&&assessWishes&&includeCaseOptions&&body.queuePolicy==='ai_required'&&
      (request.purpose!=='Для офиса'||workload.mixed)&&!scope.minimumEstimate&&!result.providerError&&
      ['call_limit','no_progress'].includes(result.code)&&callBudget?.remaining()>0){
      const blocked=new Set(result.blockedSelections);
      const seen=new Set();
      const seeds=[...(result.repairStart?.options||[]),...(catalogueSeed?.options||[])];
      shortlistedOffers=[];
      for(const {parts} of seeds){
        const signature=compositionKey(parts);
        if(blocked.has(signature)||seen.has(signature))continue;
        seen.add(signature);
        const checked=catalog.validate({snapshotId:catalog.snapshotId,parts});
        if(!checked.ok||checked.warnings.length||checked.total>budgetLimit||
          deliveryPlan?.readyBy&&checked.schedule?.readyDate>deliveryPlan.readyBy)continue;
        shortlistedOffers.push(checked);
        if(shortlistedOffers.length===3)break;
      }
      if(shortlistedOffers.length){
        selection=shortlistedOffers[0];
        shortlistRecovery=true;
        stages.shortlistRecoveryCount=shortlistedOffers.length;
        calculationIssue=selectionIssue(result);
      }else shortlistedOffers=null;
    }
    if(!selection&&body.queuePolicy==='ai_required'){
      const error=result.providerError||result.trace?.at(-1)?.error;
      if(['ai_http_402','ai_quota_exceeded'].includes(error))return {status:402,payload:{error:'ai_funds_exhausted'}};
      if(['ai_not_configured','ai_http_401','ai_http_403','ai_http_409'].includes(error))return {status:503,payload:{error:'ai_provider_unavailable'}};
      if(['ai_daily_limit','ai_cooldown','ai_http_429','ai_rate_limited'].includes(error))
        return {status:429,payload:{error:'ai_temporarily_limited',retryAfterMs:error==='ai_daily_limit'?300000:30000}};
      if(['ai_http_502','ai_http_503','ai_http_504','ai_transport_interrupted'].includes(error))
        return {status:503,payload:{error:'ai_provider_retry',retryAfterMs:15000}};
      if(reviewDeadline?.aborted)return {status:503,payload:{error:'build_temporarily_unavailable'}};
    }
    if(!selection&&body.queuePolicy!=='ai_required'&&(reviewDeadline?.aborted||['ai_daily_limit','ai_cooldown'].includes(result.providerError||result.trace?.at(-1)?.error))){
      catalogFallback=true;
      for(const value of result.blockedSelections||[])blockedCatalogSelections.add(value);
      onProgress({type:'progress',phase:'catalog_fallback',catalogFallback:true});
      const options=(catalogueSeed?.options||[]).filter(option=>!blockedCatalogSelections.has(compositionKey(option.parts)));
      catalogSeeds=options;
      const validate=(view,parts)=>view.validate({snapshotId:view.snapshotId,parts});
      for(const option of options){
        const checked=validate(catalog,option.parts);
        if(checked.ok){selection=checked;break;}
      }
      if(!selection&&catalogueSeed?.minimum?.parts&&!blockedCatalogSelections.has(compositionKey(catalogueSeed.minimum.parts))){
        const minimum=catalog.forMinimumEstimate();
        const checked=validate(minimum,catalogueSeed.minimum.parts);
        if(checked.ok)selection=checked;
      }
      if(!selection){
        const local=require('./pc-builder.cjs').buildPc({...request,localData:searchData,pickupBranch:branch.code,signal});
        const checked=local.ok&&!local.build.overBudget&&!blockedCatalogSelections.has(compositionKey(local.build.parts))&&
          validate(catalog,local.build.parts.map(({skuOver,quantity})=>({skuOver,quantity})));
        if(checked?.ok)selection=checked;
      }
      if(!selection)return {status:422,payload:{error:'catalog_fallback_no_build',catalogFallback:true}};
      scope.minimumEstimate=selection.total>budgetLimit;
    }
    if(!selection&&result.providerError==='ai_http_422')
      return {status:503,payload:{error:'ai_review_request_failed'}};
    if(!selection&&onCheckpoint&&['ai_not_configured','ai_http_401','ai_http_402','ai_http_403','ai_http_409','ai_http_429'].includes(result.providerError))
      return {status:503,payload:{error:'build_waiting_for_service'}};
    if(!selection&&(result.code==='timeout'||['ai_http_502','ai_http_503','ai_http_504','ai_transport_interrupted'].includes(result.providerError)))return {status:503,payload:{error:'build_temporarily_unavailable'}};
    if(!selection&&result.providerError==='ai_response_lost')return {status:503,payload:{error:'ai_response_lost'}};
    if(!selection&&result.trace?.at(-1)?.action==='decision_audit'&&['ai_output_limit','ai_audit_text_incomplete'].includes(result.trace.at(-1).error))
      return {status:503,payload:{error:'ai_audit_incomplete',reasons:['Аудитор не завершил ответ. Ваши пожелания сохранены.']}};
    if(!selection&&result.trace?.at(-1)?.action==='decision_audit'&&result.trace.at(-1).error==='ai_context_limit')
      return {status:503,payload:{error:'ai_audit_context_unavailable',reasons:['Объём данных для независимой проверки превысил лимит. Ваши пожелания сохранены.']}};
    if(!selection&&['ai_context_limit','context_limit'].includes(result.providerError||result.code))return {status:503,payload:{error:'ai_catalog_context_unavailable',reasons:['Техническая ошибка обработки каталога. Ваши пожелания сохранены; менять бюджет или задачи не требуется.']}};
    if(!selection&&!body.changeRequest&&!referenceBuild&&request.purpose==='Для офиса'&&
        ['call_limit','no_progress','proposal_limit','no_proposal'].includes(result.code)&&!result.providerError){
      const minimumView=catalog.forMinimumEstimate();
      const candidates=[catalogueSeed?.minimum,...(result.minimumCandidates||[])].filter(Boolean);
      let leastChecked=Infinity;
      for(const {parts} of candidates){
        if(result.blockedSelections?.includes(compositionKey(parts)))continue;
        const checked=minimumView.validate({snapshotId:minimumView.snapshotId,parts});
        if(checked.ok)leastChecked=Math.min(leastChecked,checked.total);
      }
      if(Number.isFinite(leastChecked)&&leastChecked>budgetLimit){
        return {status:422,payload:{error:'office_budget_example',exampleTotal:leastChecked,budgetLimit}};
      }
    }
    if(!selection&&(allowCatalogMinimum||workload.mixed)&&result.code==='call_limit')
      return {status:422,payload:{error:'build_call_limit'}};
    if(!selection&&['call_limit','no_progress'].includes(result.code)&&result.lastAuditFindings?.length)return {status:422,payload:{error:'ai_quality_unresolved',
      reasons:['В этот раз не удалось подготовить предложение. Ваши условия сохранены.']}};
    if(!selection)return {status:422,payload:{error:'ai_build_unavailable',calculationIssue:selectionIssue(result),
      reasons:['Не удалось получить проверенную сборку. Попробуйте уточнить условия подбора.']}};
    proposal=selection.parts.map(({skuOver,quantity})=>({skuOver,quantity}));
    decisionReport=catalogFallback||shortlistRecovery?null:result.decisionReport;
    if(assessWishes&&!catalogFallback)wishJournal=journal;
    if(hybrid&&disputesOnly&&decisionReport?.audit?.accepted&&!scope.minimumEstimate)
      coolingReviewContext={journal,decisionAuditor,calls:result.calls,reviewSignal};
  }
  signal?.throwIfAborted();
  // A successful AI proposal is not a quote until checked against a fresh feed.
  onProgress({type:'progress',phase:'verifying',...(catalogFallback?{catalogFallback:true}:{})});
  if(!fixedComposition&&(!catalogMinimum||auditCatalog&&profileSearch)){
    data=await loadData();
    if(editedComposition)data=withQuantityOffers(data);
  }
  searchData=scopeData(data,deliveryPlan);
  const quotedLimit=referenceQuote?.manualCaseChoice?Math.ceil(referenceQuote.total):referenceQuote?.optionalBudget;
  const validationRequest=quotedLimit>budgetLimit?{...request,budget:quotedLimit,
    partPreferences:{...request.partPreferences,maxTotal:Math.ceil(quotedLimit)}}:request;
  const validators=new Map();
  const check=(code,candidate=proposal)=>{
    const start=performance.now();
    try{
      if(!validators.has(code))validators.set(code,createExactBuildValidator({...scope,request:validationRequest,pickupBranch:code,localData:searchData}));
      const validator=validators.get(code);
      return validator.validate({snapshotId:validator.snapshotId,parts:candidate});
    }finally{stages.finalValidationMs=(stages.finalValidationMs||0)+performance.now()-start;}
  };
  // Only an exact, server-quoted selection may exceed the original limit.
  const paidCase=referenceQuote?.manualCaseChoice;
  const verified=check(branch.code);
  if(paidCase&&verified.total!==referenceQuote.total)return {status:422,payload:{error:'needs_review'}};
  if(catalogMinimum&&!verified.ok)onDiagnostic({code:'catalog_rejected',phase:'validation',reasons:[...verified.violations,...verified.unknowns].map(v=>v.code)});
  if(catalogMinimum&&verified.ok&&body.constraints?.length){
    const rows=searchData.getBuildCandidates(body.city,branch.code);
    if(!require('./customer-constraints.cjs').satisfies(verified,new Map(rows.map(row=>[row.skuOver,row])),body.constraints))
      return {status:422,payload:{error:'requirements_unmet'}};
  }
  if(!verified.ok||((deadline||earliestPlan)&&verified.schedule.readyDate>deliveryPlan.readyBy))return {status:422,payload:{error:deadline?'delivery_deadline_changed':preview?'replacement_quote_changed':catalogFallback?'catalog_fallback_no_build':'needs_review',
    ...(catalogFallback?{catalogFallback:true}:{}),
    ...(manualEdit?{compatibilityIssues:[...verified.violations.map(issue=>({...issue,kind:'violation'})),...verified.unknowns]}:{}),
    reasons:['Состав не прошёл повторную проверку актуальных характеристик, цен или наличия. Требуется новый подбор.']}};
  if(decisionReport){
    const comparisonStarted=performance.now();
    const {validateBuildDecision,decisionSignature}=require('./ai-build-decision.cjs');
    const fresh=createAiCatalogSession({...scope,localData:searchData});
    const skus=[...new Set([...proposal,...decisionReport.comparisons.flatMap(c=>c.parts),...(decisionReport.auditBaseline?.parts||[])].map(p=>p.skuOver))],cards=[];
    for(let i=0;i<skus.length;i+=8)cards.push(...fresh.details({skus:skus.slice(i,i+8)}).items);
    const freshBaseline=decisionReport.auditBaseline?fresh.validate({snapshotId:fresh.snapshotId,
      parts:decisionReport.auditBaseline.parts.map(({skuOver,quantity})=>({skuOver,quantity}))}):{parts:proposal,total:verified.total};
    const checked=validateBuildDecision({catalog:fresh,requiredReviewCount:decisionReport.comparisons.length,baseline:freshBaseline,selectedParts:proposal,cards,serverFacts:decisionReport.evidenceSource==='server-recorded-differences',
      review:{summary:decisionReport.summary,limitations:decisionReport.limitations,comparisons:decisionReport.comparisons.map(c=>({
        parts:c.parts,reason:c.reason,evidence:c.evidence.map(({selectedSku,alternativeSku,field})=>({selectedSku,alternativeSku,field}))}))}});
    stages.finalValidationMs=(stages.finalValidationMs||0)+performance.now()-comparisonStarted;
    if(!checked.ok||decisionSignature(checked.report)!==decisionSignature(decisionReport))
      return {status:422,payload:{error:'needs_review',reasons:['Условия сравнения изменились во время подбора. Нужно обновить предложение.']}};
  }
  // Retain prose only for the identical server-owned confirmed quote, never a
  // different build whose merits could have changed. Fresh AI prose needs audit.
  const matchingQuote=referenceQuote?.total===verified.total?referenceQuote:null;
  const urgency=prioritizeLocal?urgencyDetails(data,body.city,branch,verified.parts,urgencyPlan||matchingQuote?.urgency||{mode:'unresolved'}):undefined;
  let choiceExplanation=matchingQuote?.comparisonVersion===1?matchingQuote.choiceExplanation:null;
  const amendedSummary=decisionReport?.audit?.accepted?decisionReport.audit.approvedNarrative?.summary:undefined;
  const choiceSummary=amendedSummary||(matchingQuote?.choiceSummary&&partKey(verified.parts)===partKey(matchingQuote.parts)
    ?matchingQuote.choiceSummary:undefined);
  const createdAt=new Date().toISOString();
  const rows=data.getBuildCandidates(body.city,branch.code);
  const verifiedRows=deliveryPlan?new Map(searchData.getBuildCandidates(body.city,branch.code).map(row=>[row.skuOver,row])):null;
  const parts=verified.parts.map(part=>{
    const row=rows.find(r=>r.skuOver===part.skuOver);
    const shipment=offerForQuantity(verifiedRows?.get(part.skuOver),part.quantity);
    return {...part,...(prioritizeLocal&&shipment?{inCity:shipment.local===true}:{}),productUrl:row?.product.productUrl||null};
  });
  const showPerformanceAlternative=request.variantCount>1&&workload.gaming&&workload.requiresGpu&&!minimize&&
    !prioritizeLocal&&!deadline&&!body.changeRequest;
  const variants=[],variantCaseContexts=[],comparisons=[];
  if(shortlistedOffers){
    // Reprice every shortlisted option before sending it to the independent wish audit.
    if(verified.warnings.length)return {status:422,payload:{error:'needs_review'}};
    const latest=deliveryPlan?.readyBy||(canWaitForFit(request)?null:verified.schedule.readyDate);
    for(const prior of shortlistedOffers.slice(1)){
      const candidate=prior.parts.map(({skuOver,quantity})=>({skuOver,quantity}));
      const updated=check(branch.code,candidate);
      if(!updated.ok||updated.warnings.length||updated.total>budgetLimit||
        latest&&updated.schedule.readyDate>latest)continue;
      let context;
      const quote=await calculateAiBuildResponse({...body,proposalParts:candidate,pickupBranch:branch.code,
        partPreferences:request.partPreferences},{organizationId,initialData:searchData,loadData:async()=>searchData,
        includeCaseOptions:false,signal,onCaseContext:value=>{context=value;}});
      if(quote.status!==200||!context||partKey(quote.payload.build.parts)!==partKey(updated.parts))continue;
      variants.push({...quote.payload.build,...(deliveryPriority?{deliveryPriority}:{}),buildEngine:'ai'});
      variantCaseContexts.push(context);
    }
  }
  if(request.variantCount>1&&decisionReport?.audit?.accepted&&!scope.minimumEstimate){
    const measurements=verifiedRows??new Map(rows.map(row=>[row.skuOver,row]));
    const seen=new Set([partKey(verified.parts)]);
    for(const id of [...(decisionReport.audit.customerOffers||[]),...(decisionReport.audit.customerReserves||[])]){
      const issue=decisionReport.programCheck?.issues.find(row=>row.id===id);
      if(!issue)continue;
      const verdict=decisionReport.audit.verdicts?.[issue.id];
      const candidate=decisionReport.comparisons[issue.index];
      if(!candidate||verdict?.verdict!=='justified'||!verdict.mainPriority||!verdict.alternativePriority)continue;
      const validated=candidate.validation;
      if(!validated.ok||validated.total>budgetLimit||seen.has(partKey(validated.parts)))continue;
      let caseContext;
      const quote=await calculateAiBuildResponse({...body,proposalParts:candidate.parts,changeRequest:null,...(deliveryPlan?{pickupBranch:branch.code,partPreferences:request.partPreferences}:{})},
        {organizationId,initialData:earliestPlan?searchData:data,loadData:async()=>deliveryPlan?searchData:data,signal,includeCaseOptions:false,
          onCaseContext:context=>{caseContext=context;}});
      if(quote.status!==200||partKey(quote.payload.build.parts)!==partKey(validated.parts))continue;
      const copy=offerComparison(verified,quote.payload.build,decisionReport,candidate,verdict,variants.length+2);
      if(!copy)continue;
      const value=verdict.workloadValue?.trim();
      const explanation=require('./build-price-narrative.cjs').withoutMoney(value&&value.toLowerCase()!=='null'?value:verdict.reason.trim());
      const facts=verifiedGamingDetails(verified,quote.payload.build.parts,measurements,request);
      const benefit=[explanation,...facts].filter(Boolean).join(' ');
      comparisons.push(copy.main+' '+benefit);
      seen.add(partKey(validated.parts));
      variants.push({...quote.payload.build,...(deliveryPriority?{deliveryPriority}:{}),comparisonVersion:1,customerTradeoff:benefit,choiceExplanation:copy.other+' '+benefit});
      variantCaseContexts.push(caseContext);
      if(variants.length>=request.variantCount-1)break;
    }
  }
  if(comparisons.length)choiceExplanation=comparisons.join('\n');
  const coolingNotes=[];
  if(coolingReviewContext&&!coolingReviewContext.reviewSignal?.aborted&&(!callBudget||callBudget.remaining()>=3)){
    const start=performance.now();
    const {journal,decisionAuditor,calls}=coolingReviewContext;
    const wrap=(stage,phase,step,provider)=>{
      const invoke=journal?journal.wrap(stage,provider):provider;
      return args=>{onProgress({type:'progress',phase,step});return invoke(args);};
    };
    try{
      const catalog=createAiCatalogSession({...scope,localData:searchData});
      const selection=args=>providerFactory({organizationId,runId,comparisonMode:true})(args);
      const result=await require('./cooling-offer-review.cjs').reviewOfferCooling({catalog,offers:[verified,...variants],ceiling:budgetLimit,
        select:wrap('cooling_selection','comparison',calls+1,selection),
        audit:wrap('cooling_audit','audit',calls+2,decisionAuditor),signal:coolingReviewContext.reviewSignal});
      onCoolingDiagnostic(result);
      for(const entry of result.approved){
        const recommendations=entry.index===0?coolingNotes:(variants[entry.index-1].coolingRecommendations??=[]);
        const cost=entry.delta===0?'без изменения цены':(entry.delta>0?'доплата ':'экономия ')+Math.abs(entry.delta).toLocaleString('ru-RU')+' ₸';
        const changes=entry.added.map(p=>p.name).join(', ');
        recommendations.push('Альтернатива охлаждения: '+changes+' — '+cost+'. '+require('./cooling-offer-review.cjs').customerReason(entry));
      }
    }catch(error){
      signal?.throwIfAborted();
      // A failed add-on review cannot invalidate the already audited offer.
      onCoolingDiagnostic({status:'unavailable',code:error.message});
    }finally{stages.coolingReviewMs=performance.now()-start;}
  }
  const pickupOptions=[];
  for(const target of checkoutOnly?[branch]:data.getBranches(body.city)){
    const report=target.code===branch.code?verified:check(target.code);
    if(report.ok&&(!(deadline||earliestPlan)||report.schedule.readyDate<=deliveryPlan.readyBy))pickupOptions.push({code:target.code,name:target.name,city:target.city,address:target.address,
      total:report.total,...report.schedule,
      maxTransferBusinessDays:Math.max(...report.parts.map(p=>p.transferBusinessDays))});
  }
  const casePart=parts.find(p=>p.category==='Корпуса');
  const enclosure=caseAppearance(rows.find(row=>row.skuOver===casePart?.skuOver));
  const gameBenchmark=checkoutOnly?null:buildGameBenchmark(parts,rows,request);
  const paymentPricing=data.getPaymentPricing?.();
  const build={city:body.city,purpose:body.purpose,...(paymentPricing?{paymentPricing}:{}),...(request.budgetPayment==='full'?{budgetPayment:'full'}:{}),
    tasks:request.tasks,budget:request.budget,effectiveBudget:budgetLimit,total:verified.total,overBudget:verified.total>budgetLimit,parts,
    ...(verified.bios?{bios:verified.bios}:{}),
    warnings:[...(verified.warnings||[]),...(scope.minimumEstimate&&verified.total>budgetLimit?[`Для минимального подходящего варианта не хватает ${verified.total-budgetLimit} ₸ относительно запрошенного лимита. Расчёт требует увеличения бюджета.`]:[])],
    ...(scope.minimumEstimate?{minimumEstimate:true,budgetDeficit:Math.max(0,verified.total-budgetLimit)}:{}),advantages:checkoutOnly?[]:buildAdvantages(parts,rows,request),...(choiceExplanation?{choiceExplanation}:{}),...(choiceSummary?{choiceSummary}:{}),rulesVersion:data.getRulesVersion(),
    memoryTradeoff:fixedComposition?(confirmedOnly?matchingQuote?.memoryTradeoff??null:null):memoryTradeoff(parts,verifiedRows?[...verifiedRows.values()]:rows,
      candidate=>check(branch.code,candidate),verified.warnings,verified.schedule?.readyDate),
    comparisonVersion:1,...verified.schedule,maxTransferBusinessDays:Math.max(...parts.map(p=>p.transferBusinessDays)),
    ...(gameBenchmark?{gameBenchmark}:{}),
    createdAt,expiresAt:require('./pc-builder.cjs').quoteExpiry(createdAt,parts),priceValidDays:1,
    assemblyFree:true,pickupOptions,...(deliveryPriority?{deliveryPriority}:{}),...(urgent?{urgent:true}:{}),...(urgency?{urgency}:{}),...(deadline&&body.buildEngine==='local'?{deliveryDeadline:deadline}:referenceQuote?.deliveryDeadline?{deliveryDeadline:referenceQuote.deliveryDeadline}:{}),pickupBranch:body.pickupBranch?pickupOptions.find(b=>b.code===branch.code):null,
    ...(coolingNotes.length?{coolingRecommendations:coolingNotes}:{}),
    ...(enclosure?{caseAppearance:{...enclosure,branchCode:branch.code,
      ...(referenceQuote?.caseAppearance?.verifiedSwap?{verifiedSwap:true}:{})}}:{}),
    ...(variants.length?{variants}:{}),...(catalogFallback||body.buildEngine==='local'?{catalogFallback:true}:{}),
    ...(matchingQuote?.manualCaseChoice?{manualCaseChoice:true,budgetDeficit:Math.max(0,verified.total-budgetLimit)}:{}),
    ...(editedComposition?{manualEdit:true}:{}),buildEngine:body.proposalParts||catalogFallback||localCpuReplacement?'validated':'ai'};
  const caseContext={scope:{...scope,request:{...request,coolingReserve:true}},data,searchData,branch,urgencyPlan};
  onCaseContext?.(caseContext);
  const openAlternative=openPrice&&minimize&&
    !catalogMinimum&&!prioritizeLocal&&!body.repairWishes;
  const canComparePerformance=(showPerformanceAlternative||openAlternative)&&!scope.minimumEstimate;
  const findUpgrade=(base,candidates,ms)=>{
    onSearchStage('performance_alternative');
    return strongerGamingBuild(base,{data,branch,organizationId,request:openAlternative?{...request,budget:Number.MAX_SAFE_INTEGER}:request,signal,candidates,
      seedProbe:probeFor('performance_alternative',ms)});
  };
  const upgradeContext=()=>{
    const {deliveryPriority,...unrestricted}=caseContext.scope.request;
    return {...caseContext,scope:{...caseContext.scope,request:unrestricted},searchData:data,urgencyPlan:null};
  };
  let performanceAlternative=false;
  if(canComparePerformance){
    const upgrade=findUpgrade(build,variants,5000);
    if(upgrade){
      performanceAlternative=true;
      if(!openAlternative&&build.readyDate<=upgrade.readyDate)build.offerRole='earliest';
      variants.splice(0,shortlistedOffers?0:variants.length,upgrade);
      variantCaseContexts.splice(0,shortlistedOffers?0:variantCaseContexts.length,upgradeContext());
      delete build.choiceExplanation;
      build.variants=variants;
    }
  }
  if(!performanceAlternative&&catalogFallback&&request.variantCount>1&&!scope.minimumEstimate){
    const checkCatalogOption=(code,parts)=>blockedCatalogSelections.has(compositionKey(parts))?{ok:false}:check(code,parts);
    const catalogVariants=catalogBuildOptions(build,{data,searchData,branch,organizationId,request,seeds:catalogSeeds,check:checkCatalogOption,urgencyPlan,signal});
    if(catalogVariants.length){
      build.variants=catalogVariants;
      variants.push(...catalogVariants);
      variantCaseContexts.push(...catalogVariants.map(()=>caseContext));
    }
  }
  if(preview){
    const changed=(from,to)=>from.filter(part=>!to.some(other=>part.skuOver===other.skuOver&&part.quantity===other.quantity))
      .map(({name,quantity})=>({name,quantity}));
    return {status:200,payload:{partPreferences:request.partPreferences,build:{...build,buildEngine:'validated'},
      replacement:{previousTotal:original.total,previousReadyDate:original.readyDate,
        ...(cpuUpgrade?{cpuUpgrade}:{}),
        ...(caseConflict?{caseConflict:true}:{}),
        ...(deadline?{deliveryDeadline:deadline}:{}),
        removed:changed(original.parts,build.parts),added:changed(build.parts,original.parts)}}};
  }
  if(!includeCaseOptions)return {status:200,payload:{partPreferences:request.partPreferences,build}};
  const auditWishes=assessWishes&&(!catalogFallback||auditCatalog&&callBudget?.remaining()>0);
  if(body.repairWishes&&callBudget)onProgress({type:'progress',phase:'review_recovery'});
  const preferCooling=!body.proposalParts&&!body.changeRequest&&!manualEdit&&!fixedComposition;
  const contexts=[caseContext,...variantCaseContexts].map(context=>({...context,preferCooling,optimizeOffice:preferCooling&&!restoreOffers?.length}));
  const selection=Boolean(callBudget&&auditWishes&&!minimize&&!catalogFallback&&!shortlistRecovery&&!body.repairWishes&&
    (callBudget.remaining()>1||checkpoint.some(step=>step.stage==='selection')));
  onSearchStage('case_options');
  const upgrades=callBudget&&auditWishes?new Map():null;
  let offers=catalogMinimum||(minimize&&build.purpose!=='Для игр')?[build]:shortlistRecovery?[build,...variants]:
    withCaseMenus([build,...variants],contexts,auditWishes?(performanceAlternative?1:4):2,upgrades);
  if(preferCooling&&!minimize&&!catalogMinimum&&!body.manualEdit){
    const style=require('./case-preferences.cjs'),goals=style.preferences(request);
    if(goals.glass||goals.lighting){
      const index=new Map(rows.map(r=>[r.skuOver,r]));
      const matched=offers.filter(o=>style.matches(style.fromParts(o.parts,index),goals));
      if(matched.length&&matched.length<offers.length){
        // A trade-off only describes the original pair of offers.
        offers=matched;
        for(const o of offers){
          delete o.offerRole;delete o.customerTradeoff;delete o.choiceExplanation;
        }
      }
    }
  }
  let wishAudit,proposed;
  // An unavailable reviewer is not a rejection. Use only the primary quote
  // that passed fresh exact validation, never a seed or an unaudited swap.
  function technicalFallback(reason,phase,error){
    const primary=offers[0];
    if(!['ai_provider_retry','ai_provider_unavailable','ai_temporarily_limited','ai_funds_exhausted'].includes(reason)||
       !allowVerifiedFallback||body.repairWishes||catalogFallback||
       !primary?.pickupOptions?.length||primary.total>budgetLimit)return null;
    const location=primary.pickupOptions.find(p=>p.total===primary.total);
    if(!location)return null;
    const validation=check(location.code,primary.parts.map(({skuOver,quantity})=>({skuOver,quantity})));
    if(!validation.ok||validation.total!==primary.total)return null;
    const index=new Map(rows.map(row=>[row.skuOver,row]));
    if(!require('./customer-constraints.cjs').satisfies(primary,index,body.constraints||[]))return null;
    const {variants,caseOptions,offerRole,choiceExplanation,customerTradeoff,choiceSummary,wishesChecked,...quote}=primary;
    onProgress({type:'progress',phase:'catalog_fallback',catalogFallback:true});
    const failure=error.cause||error;
    const aiIssue=reason==='ai_provider_retry'
      ?require('./ai-transport.cjs').diagnostic(failure.diagnostic||failure.message):reason;
    return {status:200,payload:{partPreferences:request.partPreferences,calculationIssue:{reason,phase},aiIssue,
      wishAudit:{state:'unavailable',reason:'Проверка пожеланий ИИ недоступна.'},
      build:{...quote,buildEngine:'validated',catalogFallback:true,preferenceNotes:[
        'Цена, наличие и совместимость проверены по каталогу. ИИ не смог проверить все пожелания.']}}};
  }
  if(selection){
    const started=performance.now();
    try{
      onSearchStage('selection');
      const select=providerFactory({organizationId,runId,comparisonMode:true});
      onProgress({type:'progress',phase:'compare',step:1});
      const byParts=new Map();
      for(const offer of offers){
        const key=partKey(offer.parts);
        if(!byParts.has(key))byParts.set(key,offer);
      }
      const distinct=[...byParts.values()];
      stages.selectionCandidates=distinct.length;
      const choose=()=>require('./ai-quote-selection.cjs').choose({offers:distinct,request,rows,upgrades,signal,
        invoke:wishJournal?wishJournal.wrap('selection',select):select});
      let decision;
      try{decision=await choose();}
      catch(error){
        signal?.throwIfAborted();
        if(callBudget.remaining()<2||!['ai_invalid_response','ai_output_limit'].includes(error.message))throw error;
        decision=await choose();
      }
      offers=decision.selected;
      proposed=decision.proposed;
      // Selection can change the baseline. Recompute the comparison against
      // the chosen quote instead of dropping a verified, faster platform or
      // showing it with the previous processor, price and performance delta.
      const main=offers[0];
      if(canComparePerformance&&!offers.some(o=>o.offerRole==='performance')&&
         (performanceAlternative||partKey(main.parts)!==partKey(build.parts))){
        const upgrade=findUpgrade(main,distinct,1800);
        if(upgrade){
          const [next]=withCaseMenus([upgrade],[{...upgradeContext(),preferCooling}],1);
          const style=require('./case-preferences.cjs');
          const index=new Map(rows.map(r=>[r.skuOver,r]));
          if(next.total<=budgetLimit&&style.matches(style.fromParts(next.parts,index),style.preferences(request))){
            if(main.readyDate<=next.readyDate)main.offerRole='earliest';
            delete main.choiceExplanation;
            offers=[main,next];
            proposed=new Map([...proposed].filter(([offer])=>offer===main));
          }
        }
      }
      stages.proposedSwaps=proposed.size;
    }catch(error){
      signal?.throwIfAborted();
      const code=error.cause?.message||error.message;
      const reason=providerIssue(code,'ai_build_unavailable');
      onDiagnostic({code:'selection_failure',phase:'selection',reason:/^[a-z_]{1,64}$/.test(code)?code:'invalid_selection'});
      onDiagnostic({code:'selection_unavailable',reason,phase:'selection'});
      return technicalFallback(reason,'selection',error)??{status:503,payload:{error:reason,calculationIssue:{reason:reason==='ai_build_unavailable'?'ai_invalid_response':reason,phase:'selection'}}};
    }finally{stages.selectionMs=performance.now()-started;}
  }else if(callBudget&&auditWishes&&!minimize&&!catalogFallback&&!body.repairWishes&&callBudget.remaining()<=1){
    if(!callBudget.remaining())return {status:422,payload:{error:'build_call_limit'}};
    stages.shortlistRecoveryCount=offers.length;
    calculationIssue={reason:'build_call_limit',phase:'selection'};
    offers=offers.slice(0,2);
  }
  async function fitOffer(offer,targets){
    const code=offer.pickupBranch?.code||offer.caseAppearance?.branchCode||branch.code;
    try{
      return await require('./resource-fit.cjs').fitResources(offer,{
        rows:data.getBuildCandidates(body.city,code),targets,request:openPrice?{...body,budget:null}:body,signal,
        quote:async proposalParts=>{
          const result=await calculateAttempt({...body,...(openPrice?{budget:null}:{}),proposalParts,pickupBranch:code},{
            organizationId,initialData:data,loadData:async()=>data,signal,includeCaseOptions:false});
          return result.payload.build;
        }
      });
    }catch(error){
      signal?.throwIfAborted();
      calculationIssue=lateIssue(error,'resource_review',onDiagnostic);
      return offer;
    }
  }
  function addUpgrade(){
    if(manualEdit||preview||checkoutOnly||fixedComposition||openPrice||restoreOffers?.length)return;
    try{
      const next=require('./optional-budget.cjs').upgrade(offers[0],body,{data,branch,organizationId,request,signal});
      if(next)offers=[offers[0],next];
    }catch(error){
      signal?.throwIfAborted();
      onDiagnostic({code:'optional_upgrade_unavailable',phase:'performance_alternative'});
    }
  }
  if(!auditWishes)addUpgrade();
  // Known sizing requirements belong in the actual cards sent to the auditor.
  if(auditWishes){
    const goals=resolveRequirements(body).resourceTargets;
    for(const [i,offer] of offers.entries()){
      const next=await fitOffer(offer,goals);
      if(next!==offer){
        if(openPrice)next.budget=next.effectiveBudget=next.total;
        offers[i]=next;proposed?.delete(offer);
      }
    }
    addUpgrade();
    if(callBudget){
      // Spend the repair call on different compositions when available.
      if(body.repairWishes){
        const alternatives=offers.filter(o=>!callBudget.tried.has(partKey(o.parts)));
        offers=(alternatives.length?alternatives:offers).slice(0,2);
      }
      for(const o of offers)callBudget.tried.add(partKey(o.parts));
    }
    const started=performance.now();
    try{
      const provider=providerFactory({organizationId,runId,comparisonMode:true});
      onProgress({type:'progress',phase:'verifying'});
      onSearchStage('wish_audit');
      const invoke=wishJournal?wishJournal.wrap('wish_audit',provider):provider;
      wishAudit=await wishReview.review({offers,request,batch:Boolean(callBudget),conversation:body.conversation,rows,signal,previous:body.repairWishes,proposed,
        provider:async input=>{
          const answer=await invoke(input);
          if(answer.resourceUpgrade&&onSizing)onSizing(require('./workload-profile.cjs').validateResources(answer.resourceUpgrade));
          return answer;
        }});
      if(request.priceSearch)wishAudit.priceSearch=request.priceSearch;
    }catch(error){
      if(signal?.aborted)throw error;
      const code=error.cause?.message||error.message;
      const reason=providerIssue(code,'ai_audit_incomplete');
      if(catalogFallback){
        onDiagnostic({code:'catalog_audit_unavailable',phase:'wish_audit',reason});
        wishAudit={state:'unavailable',reason:'Проверка пожеланий не завершена.'};
        build.preferenceNotes=['Совместимость проверена по каталогу. Проверка пожеланий ИИ недоступна.'];
        calculationIssue={reason,phase:'wish_audit'};
      }else return technicalFallback(reason,'wish_audit',error)??{status:503,payload:{error:reason,calculationIssue:{reason,phase:'wish_audit'},
        reasons:['Не удалось проверить пожелания для предложенных сборок. Повторите расчёт.'],
        wishAudit:{state:'unavailable',reason:'Проверка пожеланий не завершена. Предложения не показаны.'}}};
    }finally{stages.wishAuditMs=performance.now()-started;}
  }
  // A final audit may itself supply new targets. No more model calls are
  // needed to check an exact substitution against the current snapshot.
  if(wishAudit?.state==='reviewed'&&onSizing&&(callBudget?.remaining()===0||offers.length>1)){
    for(const [i,offer] of offers.entries()){
      if(offer.optionalBudget)continue;
      const next=await fitOffer(offer,onSizing());
      if(next===offer)continue;
      if(openPrice)next.budget=next.effectiveBudget=next.total;
      const group=wishAudit.groups[i];
      group.catalogAdjustment={composition:next.parts.map(p=>[p.skuOver,p.quantity]),total:next.total};
      offers[i]={...next,preferenceNotes:[...(offer.preferenceNotes||[]),
        'После проверки ИИ конфигуратор увеличил ресурсы по рекомендации и проверил совместимость и стоимость по каталогу.']};
    }
  }
  if(!manualEdit&&!preview&&!fixedComposition&&!restoreOffers?.length&&!body.proposalParts){
    for(const offer of offers){
      try{require('./case-quote-options.cjs').restoreCaseChoices(offer,{organizationId,branch,data,request,urgencyPlan,
        searchData:offer.offerRole==='earliest'||urgent?searchData:data});}
      catch(error){
        signal?.throwIfAborted();
        onDiagnostic({code:'case_choices_unavailable',phase:'finalization'});
      }
    }
  }
  const [main,...alternatives]=offers;
  onSearchStage('finalization');
  if(!body.proposalParts&&!manualEdit){
    try{require('./graphics-workload.cjs').annotate(offers,rows,request);}
    catch(error){
      signal?.throwIfAborted();
      calculationIssue=lateIssue(error,'finalization',onDiagnostic);
    }
  }
  return {status:200,payload:{...(wishAudit?{wishAudit}:{}),...(calculationIssue?{calculationIssue}:{}),partPreferences:request.partPreferences,
    build:{...main,...(alternatives.length?{variants:alternatives}:{})}}};
}
// Remove only profile details that agree with the confirmed request. Keep other words
// for the check that prevents the fallback from dropping unverified requirements.
function stripConfirmedProfileDetails(text,{city,cpu,budgetPayment}){
  const cityNames={Астана:'астан[аеуы]',Алматы:'алмат[ыае]',Павлодар:'павлодар(?:е|а|у)?'};
  const cityName=Object.hasOwn(cityNames,city)?cityNames[city]:(typeof city==='string'&&city.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));
  if(cityName)text=text.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:город\\s+|в\\s+)?(?:${cityName})(?![\\p{L}\\p{N}])`,'giu'),' ');
  if(cpu==='AMD'||cpu==='Intel')text=text.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:процессор\\s+|на\\s+)?${cpu}(?![\\p{L}\\p{N}])`,'giu'),' ');
  if(cpu==='На усмотрение специалиста')text=text.replace(/(?<!\p{L})(?:процессор\s+)?(?:на усмотрение специалиста|на ваш выбор|процессор любой)(?!\p{L})/giu,' ');
  if(budgetPayment==='full')text=text.replace(/(?<!\p{L})(?:полная оплата|при полной оплате|оплата сразу|наличными)(?!\p{L})/giu,' ');
  if(budgetPayment==='installment')text=text.replace(/(?<!\p{L})(?:в рассрочку|в кредит)(?!\p{L})/giu,' ');
  return text;
}

const {resolveRequirements}=require('./requirement-profile.cjs');
// Navigation labels from the task form are not hardware constraints.
// Match whole replies only: "без подсветки" and mixed instructions must survive.
function requirementInput(body){
  if(!body)return body;
  const neutral=text=>typeof text==='string'&&/^(?:без (?:уточнений|вопросов|опроса|подробностей)|сразу к расч[её]ту|не знаю,? подберите сами|на усмотрение специалиста)[.!?]*$/iu.test(text.trim().replace(/\s+/gu,' '));
  const tasks=neutral(body.tasks)?'':body.tasks;
  const conversation=body.conversation;
  if(!Array.isArray(conversation)||!conversation.some(t=>t.role==='user'&&neutral(t.text)))
    return tasks===body.tasks?body:{...body,tasks};
  const kept=[];
  let skipReply=false;
  for(const turn of conversation){
    if(turn.role==='user'){
      skipReply=neutral(turn.text);
      if(skipReply)continue;
    }else if(skipReply&&turn.role==='assistant'){
      skipReply=false;
      continue;
    }
    kept.push(turn);
  }
  return {...body,tasks,conversation:kept.some(t=>t.role==='user')?kept:[]};
}

async function calculateAiBuildResponse(body,options={}){
  body=requirementInput(body);
  const lighting=require('./lighting-policy.cjs');
  const lights=lighting.policy(body);
  if(lights.size&&!body?.manualEdit&&!options.manualEdit&&!options.checkoutOnly&&!options.confirmedOnly&&!options.restoreOffers?.length){
    const {loadData,initialData}=options;
    options={...options,initialData:lighting.filterData(initialData,lights),
      ...(loadData?{loadData:async(...args)=>lighting.filterData(await loadData(...args),lights)}:{})};
    const result=await calculateWithCatalog(body,options);
    lighting.annotate(result.payload?.build,lights);
    return result;
  }
  return calculateWithCatalog(body,options);
}
async function calculateWithCatalog(body,options){
  if(body?.budgetPayment!==undefined){
    const {loadData}=options;
    const initialData=options.initialData??await loadData();
    if(!['full','installment'].includes(body.budgetPayment)||initialData.getPaymentPricing?.()!=='p1')
      return {status:400,payload:{error:'invalid_build_request'}};
    const scope=data=>({...data,getBuildCandidates(city,branch,offerOptions){
      return data.getBuildCandidates(city,branch,{...offerOptions,budgetPayment:body.budgetPayment});
    }});
    options={...options,initialData:scope(initialData),
      ...(loadData?{loadData:async(...args)=>scope(await loadData(...args))}:{})};
  }
  // The same selection and audit apply to a quick-start build from the
  // structured task form, even when no free-text history was retained.
  if((body?.queuePolicy==='ai_required'||options.hybrid)&&!body?.conversation?.length&&body?.buildEngine==='ai'&&
     !body.proposalParts&&!body.changeRequest&&!body.deliveryDeadline)
    body={...body,conversation:[{role:'user',text:body.tasks||body.purpose}]};
  if(!body||(!body.conversation?.length&&body.queuePolicy!=='ai_required')||body.proposalParts||body.changeRequest||body.deliveryDeadline||
    body.buildEngine==='local'||body.catalogOnly||options.manualEdit||options.restoreOffers?.length||
    options.checkoutOnly||options.confirmedOnly)return calculateAttempt(body,options);
  let preferences;
  try{preferences=validatePartPreferences(body.partPreferences);}catch{return {status:400,payload:{error:'invalid_build_request'}};}
  const workload=resolveRequirements({...body,partPreferences:preferences});
  if(workload.mixed||workload.hasEstimates)
    body={...body,partPreferences:{...preferences,workloadProfile:workload.workload}};
  const constraints=require('./customer-constraints.cjs');
  const rules=body.conversation?.length?constraints.fromRequest(body):[];
  const scoped=data=>rules.length?constraints.restrict(data,rules):data;
  const sizedData=data=>require('./graphics-workload.cjs').scope(scoped(data),{...body,constraints:rules});
  const initialData=sizedData(options.initialData??await options.loadData());
  const stop=(reasons,wishAudit)=>({status:422,payload:{error:'requirements_unmet',reasons,
    ...(wishAudit?{wishAudit}:{})}});
  const rows=rules.length?initialData.getBuildCandidates(body.city,body.pickupBranch):[];
  const index=new Map(rows.map(row=>[row.skuOver,row]));
  const inventory={parts:rows.map(row=>({skuOver:row.skuOver,quantity:row.offer.quantity}))};
  const absent=rules.filter(rule=>rule.part==='ram'&&rule.minimum>128||!constraints.satisfies(inventory,index,[rule]));
  if(absent.length)return stop(absent.map(constraints.describe));
  const args={...options,initialData,loadData:async()=>sizedData(await options.loadData())};
  const targets={...workload.resourceTargets};
  args.onSizing=advice=>{
    if(advice)for(const key of Object.keys(targets))targets[key]=Math.max(targets[key],advice[key]);
    return targets;
  };
  if(body.queuePolicy==='ai_required'||options.hybrid&&body.conversation?.length){
    // One choice with substitutions, one separate audit, at most one repair.
    // Replayed steps and button-only confirmations do not spend the budget.
    args.profileSearch=!!(options.hybrid&&body.conversation?.length&&(workload.hasEstimates||workload.mixed));
    const cap=3;
    if(options.stages)options.stages.requirementsVersion=workload.version;
    let used=options.callsUsed||0;
    const create=options.providerFactory||createPlannerProvider;
    args.callBudget={remaining:()=>cap-used,tried:new Set()};
    args.providerFactory=settings=>{
      const invoke=create(settings);
      return input=>{
        // Checkpoints wrap the provider, so replaying an answer never spends a call.
        if(cap-used<=(input.wishAudit||!body.conversation?.length?0:1))throw Error('build_call_limit');
        used++;options.onCall?.();
        return invoke(input);
      };
    };
  }
  const request={...body,constraints:rules};
  const recoverableErrors=new Set(['budget_too_low','office_budget_example','no_verified_build','resolution_budget_unmet','catalog_fallback_no_build','ai_quality_unresolved',
    'ai_build_unavailable','ai_audit_incomplete','ai_audit_context_unavailable','ai_catalog_context_unavailable',
    'ai_review_request_failed','ai_provider_retry','ai_provider_unavailable','ai_response_lost','build_waiting_for_service',
    'build_temporarily_unavailable','ai_temporarily_limited','ai_funds_exhausted','build_call_limit','needs_review']);
  const {parseBuildIntake,stripBuildBudgets,buildResolutionMentions}=require('../app/build-intake.js');
  const userTurns=(body.conversation||[]).filter(turn=>turn.role==='user').map(turn=>turn.text);
  const requestTexts=[body.tasks||'',...userTurns].map(value=>{
    if(typeof value!=='string')return value;
    const text=Number.isSafeInteger(body.budget)?stripBuildBudgets(value,body.budget):value;
    return stripConfirmedProfileDetails(text,body);
  });
  const resolutions=new Set([body.partPreferences?.gamingResolution].filter(Boolean));
  for(const text of requestTexts){
    if(typeof text!=='string')continue;
    for(const mention of buildResolutionMentions(text))resolutions.add(mention.resolution);
    if(parseBuildIntake(text).gamingResolution==='unknown')resolutions.add('unknown');
  }
  const resolution=[...resolutions][0]??'1080p';
  const fps=requestTexts.some(requiresFrameRate);
  args.allowCatalogMinimum=!fps&&body.queuePolicy==='ai_required'&&body.purpose==='Для игр'&&
    resolutions.size<=1&&resolution!=='unknown'&&requestTexts.every(isStandardGamingRequest);
  // Conversational context is not enough to assert a minimum configuration.
  // In an outage it can still qualify for a labelled, in-budget estimate.
  const texts=[body.tasks||'',...userTurns];
  const casualGames=()=>texts.some(t=>require('./game-context.cjs').analyzeGames(t).titles.length)&&
    texts.every(t=>{
      if(typeof t!=='string')return false;
      const amount=parseBuildIntake(t).budget;
      let rest=stripConfirmedProfileDetails(stripBuildBudgets(t,amount===body.budget?undefined:body.budget),body);
      if(isStandardGamingRequest(rest))return true;
      for(const {start,end} of buildResolutionMentions(rest).reverse())rest=rest.slice(0,start)+' '+rest.slice(end);
      return !/[\d]|обязатель|только|строго|минимум|ультра|высоких|настройк|пресет|модами|шейдер|без\s|не ниже|разгон|срок|корпус|видеокарт|процессор|памят|накопител|тихи|белый|(?:amd|intel|radeon|geforce|rtx|gtx|ssd|ddr|cuda)\b/iu.test(rest);
    });
  args.allowVerifiedFallback=body.queuePolicy==='ai_required'&&!fps&&resolutions.size<=1&&resolution!=='unknown'&&
    (body.purpose!=='Для игр'||workload.mixed||args.allowCatalogMinimum||casualGames());
  // Do not treat a technical failure as permission to ignore an unparsed
  // model, amount, or conflicting city/payment answer from a legacy session.
  const unresolvedInput=!rules.length&&requestTexts.some(text=>{
    let rest=text;
    for(const {start,end} of buildResolutionMentions(text).reverse())rest=rest.slice(0,start)+' '+rest.slice(end);
    rest=rest.replace(/(?:[248]\s*[кk]|2160p|1440p|1080p)(?!\p{L})/giu,' ');
    return /\d|обязатель|строго|только|без\s|не ниже|рассроч|оплат|город\s|процессор\s/iu.test(rest)&&!isStandardGamingRequest(rest);
  });
  const minimumRequest={...request,partPreferences:{...body.partPreferences,skus:body.partPreferences?.skus||{},
    gamingResolution:resolution}};
  const profileMinimum=(workload.hasEstimates||workload.mixed&&workload.sized)&&body.queuePolicy==='ai_required'&&
    !fps&&resolutions.size<=1&&resolution!=='unknown'&&!body.partPreferences?.minimumCost;
  let result;
  // Server-only recovery, after a fresh catalogue load. Do not reuse an
  // unsuccessful AI journal or weaken restrictions on unverified FPS.
  if(options.catalogRecoveryIssue){
    result={status:503,payload:{error:'build_temporarily_unavailable',calculationIssue:options.catalogRecoveryIssue}};
  }else if(args.allowCatalogMinimum&&!workload.mixed||profileMinimum){
    // For a known shortfall, verify the least expensive composition and send
    // only that offer to the wish audit, without iterative AI selection.
    const minimum=await calculateAttempt(minimumRequest,{...args,catalogMinimum:'shortfall',auditCatalog:profileMinimum});
    if(minimum.status===200)result=minimum;
    else if(!['minimum_not_above_budget','catalog_probe_limit'].includes(minimum.payload.error))
      options.onDiagnostic?.({code:'catalog_rejected',phase:'shortfall',reason:minimum.payload.error});
  }
  if(!result){
    try{result=await calculateAttempt(request,args);}
    catch(error){
      options.signal?.throwIfAborted();
      if(body.queuePolicy!=='ai_required'||!/^ai_|^build_call_limit$/.test(error?.message||''))throw error;
      const reason=providerIssue(error.message,'ai_build_unavailable');
      result={status:503,payload:{error:reason,calculationIssue:{reason,phase:'selection'}}};
    }
  }
  const exhausted=!result.payload.build&&(result.payload.error==='build_call_limit'||
    args.callBudget?.remaining()<=1&&['ai_quality_unresolved','ai_build_unavailable','ai_audit_incomplete'].includes(result.payload.error));
  let issue;
  const rememberIssue=(reason,phase)=>{issue={reason,phase};};
  const completed=output=>{
    if(issue)output.payload.calculationIssue=issue;
    return output;
  };
  const catalogRecovery=async()=>{
    // Conflicting resolutions and explicit FPS targets need evidence beyond
    // the catalogue's general hardware and price checks.
    const reject=reason=>{options.onDiagnostic?.({code:'catalog_rejected',phase:'recovery',reason});return null;};
    const mixedWorkload=workload.mixed||body.partPreferences?.workloadProfile?.tasks?.some(task=>task.application!=='gaming');
    if(body.queuePolicy!=='ai_required')return reject('unsupported_request');
    const unverified=fps?'fps_evidence_required':resolutions.size>1||resolution==='unknown'?'resolution_unclear':
      body.purpose==='Для игр'&&!args.allowCatalogMinimum&&!mixedWorkload&&!workload.hasEstimates&&unresolvedInput?'unverified_constraints':null;
    const current=options.catalogRecoveryIssue?initialData:options.loadData?await args.loadData():initialData;
    options.signal?.throwIfAborted();
    const estimate=await calculateAttempt(minimumRequest,{...args,initialData:current,catalogMinimum:'recovery',auditCatalog:(workload.mixed||workload.hasEstimates)&&exhausted&&!result.payload.calculationIssue});
    if(unverified){
      reject(unverified);
      return {status:422,payload:{error:'requirements_unmet',calculationIssue:issue,
        reasons:[unverified==='fps_evidence_required'?'Не удалось подтвердить заданную частоту кадров.':
          unverified==='resolution_unclear'?'Уточните разрешение для игр.':'Не удалось проверить все обязательные характеристики по каталогу.']}};
    }
    if(estimate.status!==200){
      reject(estimate.payload.error);
      if(['requirements_unmet','catalog_fallback_no_build'].includes(estimate.payload.error)){
        estimate.payload.calculationIssue=issue;
        return estimate;
      }
      return null;
    }
    if(estimate.payload.wishAudit?.state==='unresolved'&&!budgetEstimate(estimate)){
      const missing=estimate.payload.wishAudit.findings.filter(wishReview.missing);
      if(missing.some(f=>f.status!=='unknown')){
        reject('requirements_unmet');
        return completed(stop(missing.map(f=>f.wish),estimate.payload.wishAudit));
      }
    }
    if(!args.allowCatalogMinimum&&estimate.payload.wishAudit?.state!=='reviewed')
      estimate.payload.build.preferenceNotes=['Сборка проверена по каталогу. Индивидуальные пожелания, для которых нужна отдельная проверка, пока не подтверждены.',
        ...(estimate.payload.build.preferenceNotes||[])];
    return completed(estimate);
  };
  const budgetEstimate=({payload:{build,wishAudit}})=>{
    if(wishAudit?.state!=='unresolved'||!build?.minimumEstimate||!build.overBudget||
      !(build.budgetDeficit>0&&build.budgetDeficit===build.total-build.effectiveBudget))return false;
    const missing=wishAudit.findings.filter(wishReview.missing);
    return missing.length>0&&missing.every(({wish})=>{
      // Price and its deficit are computed from the checked composition.
      // Never discard a bundled hardware wish or a different payment basis.
      const text=stripConfirmedProfileDetails(wish,{budgetPayment:body.budgetPayment});
      if(/^\s*(?:бюджет|лимит бюджета|уложиться в бюджет)[ .!]*$/iu.test(text))return true;
      return parseBuildIntake(text).budget===build.effectiveBudget&&
        !/[\p{L}\p{N}]/u.test(stripBuildBudgets(text,build.effectiveBudget));
    });
  };
  // Reuse the reserved repair call. Rebuild the complete compatible platform,
  // not just the flagged SKU. A failed recommendation cannot erase a quote.
  const original=result.payload.build;
  const resourceIndex=original&&Object.values(targets).some(Boolean)?
    new Map(initialData.getBuildCandidates(body.city,body.pickupBranch).map(r=>[r.skuOver,r])):null;
  const gaps=offer=>require('./requirement-profile.cjs').resourceGaps(offer,resourceIndex,targets);
  let sizedRetry=false;
  if(resourceIndex&&result.payload.wishAudit?.findings&&gaps(original).length&&
      (!original.variants?.length||result.payload.wishAudit.state!=='reviewed')&&
      (!args.callBudget||args.callBudget.remaining()>0)){
    options.signal?.throwIfAborted();
    const sized={...request,partPreferences:{...preferences,workloadProfile:{...workload.workload,resources:{...targets}}}};
    options.onSearchStage?.('resource_review');
    const retry=await calculateAttempt({...sized,repairWishes:result.payload.wishAudit.findings},
      {...args,resourceRetry:true,onSizing:null,preparedStart:null,initialRepair:null,checkpoint:[],
        onPreparedStart:null,onRepair:null,onCheckpoint:null}).catch(error=>{
          options.signal?.throwIfAborted();
          // The optional second search cannot invalidate a verified, reviewed PC.
          if(result.payload.wishAudit.state!=='reviewed')throw error;
          issue=lateIssue(error,'resource_review',options.onDiagnostic);
          return {status:503,payload:{}};
        });
    if(retry.status>=500&&result.payload.wishAudit.state==='reviewed')
      issue??=retry.payload.calculationIssue||{reason:retry.payload.error||'build_worker_failed',phase:'resource_review'};
    sizedRetry=true;
    if(retry.status===200&&retry.payload.wishAudit?.state==='reviewed'&&!gaps(retry.payload.build).length&&
      (body.budget===null||!retry.payload.build.overBudget&&retry.payload.build.total<=body.budget))
      result=retry;
  }
  const first=result.payload.wishAudit;
  if(first?.state==='unresolved'&&!budgetEstimate(result)){
    rememberIssue('requirements_unmet','wish_audit');
    let audit=first;
    if(!sizedRetry&&first.findings.some(f=>wishReview.missing(f)&&f.status!=='unknown')&&(!args.callBudget||args.callBudget.remaining()>=1)){
      options.signal?.throwIfAborted();
      // One fresh search without rejected seeds. Keep the original audit criteria.
      const retry=await calculateAttempt({...request,repairWishes:first.findings},{
        ...args,preparedStart:null,initialRepair:null,checkpoint:[],onPreparedStart:null,onRepair:null,onCheckpoint:null});
      if(body.queuePolicy!=='ai_required'&&(retry.status>=500||retry.status===429||retry.status===202))return retry;
      if(retry.payload.wishAudit?.state==='reviewed')result=retry;
      else if(retry.payload.wishAudit?.state==='unresolved'){
        result=retry;
        audit=retry.payload.wishAudit;
      }
    }
    if(result.payload.wishAudit?.state!=='reviewed'&&!budgetEstimate(result)){
      const missing=audit.findings.filter(wishReview.missing);
      const build=result.payload.build;
      if(!build||missing.some(finding=>finding.status!=='unknown'))
        return stop(missing.map(finding=>finding.wish),audit);
      // The exact composition passed price, quantity and compatibility checks.
      // Make the limits of the independent wish audit visible on the quote.
      build.preferenceNotes=['Сборка прошла проверку каталога. Часть пожеланий требует уточнения.',...(build.preferenceNotes||[])];
    }
  }else if(!result.payload.build&&body.queuePolicy==='ai_required'&&
    (exhausted||recoverableErrors.has(result.payload.error))){
    const reason=result.payload.calculationIssue?.reason||(exhausted?'build_call_limit':result.payload.error);
    rememberIssue(options.catalogRecoveryIssue?.reason||reason,result.payload.calculationIssue?.phase||(reason.startsWith('ai_audit')?'audit':'selection'));
    options.onDiagnostic?.({code:'catalog_recovery_started',...issue});
    const recovered=await catalogRecovery();
    if(recovered)return recovered;
    if(exhausted)result={status:422,payload:{error:reason,reasons:['Не удалось подтвердить все условия подбора. Уточните пожелания.']}};
  }
  if(budgetEstimate(result)){
    const {build,wishAudit}=result.payload;
    rememberIssue('budget_too_low','wish_audit');
    // Keep the true shortfall in the audit. The quote already displays the
    // verified price difference, so omit duplicate model-generated amounts.
    const priceNotes=new Set(wishAudit.findings.filter(wishReview.missing).map(f=>f.evidence));
    if(build.preferenceNotes)build.preferenceNotes=build.preferenceNotes.filter(note=>!priceNotes.has(note));
    if(wishAudit.priceSearch?.lowestTotal===build.total){
      build.catalogFallback=true;
      build.buildEngine='validated';
    }
  }
  if(resourceIndex&&result.payload.build){
    const labels={cores:'ядра процессора',vramGB:'видеопамять, ГБ',memoryGB:'оперативная память, ГБ',ssdGB:'SSD, ГБ'};
    for(const offer of [result.payload.build,...(result.payload.build.variants||[])]){
      const missing=gaps(offer);
      if(missing.length)(offer.preferenceNotes??=[]).push('Для вашей нагрузки рекомендуем больше ресурсов ('+
        missing.map(k=>labels[k]+' — '+targets[k]).join(', ')+'). В этой сборке их меньше.');
    }
  }
  if(rules.length===0)return completed(result);
  const reasons=rules.map(constraints.describe);
  if(['no_verified_build','catalog_fallback_no_build'].includes(result.payload.error))
    return stop(reasons);
  const build=result.payload.build;
  if(!build)return completed(result);
  const valid=offer=>constraints.satisfies(offer,index,rules);
  if(!valid(build))return stop(reasons,result.payload.wishAudit);
  if(build.variants)build.variants=build.variants.filter(valid);
  for(const offer of [build,...(build.variants||[])]){
    if(offer.caseOptions)offer.caseOptions=offer.caseOptions.filter(valid);
  }
  return completed(result);
}
module.exports={calculateAiBuildResponse};
