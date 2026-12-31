'use strict';
const {createHash}=require('node:crypto');

// The receipt owns the saved steps. Only its original request may resume them.
function createBuildRequestReceipts({sessions,sessionStore,now=Date.now}){
  const running=new Set();
  return async function runBuild(body,execute,{resumeOnly=false,onSavedStep,onImmediateRetry,onPending}={}){
    if(body.buildEngine==='local'||body.requestId===undefined)return execute(body);
    if(typeof body.requestId!=='string'||!/^[a-f0-9]{48}$/.test(body.requestId))
      return {status:400,payload:{error:'invalid_request'}};
    const session=sessions.get(body.sessionId);
    if(!session)return {status:409,payload:{error:'session_expired'}};
    const fingerprint=createHash('sha256').update(JSON.stringify(body)).digest('hex');
    const receipts=session.buildReceipts??={};
    const previous=receipts[body.requestId];
    if(previous){
      if(previous.fingerprint!==fingerprint)return {status:409,payload:{error:'request_conflict'}};
      if(previous.result)return previous.result;
      if(!previous.parts&&(!resumeOnly||(!previous.steps?.length&&!previous.canResume)||running.has(previous)))return {status:409,payload:{error:'build_request_interrupted'}};
      if(previous.parts){
        let offers=previous.offers;
        // Older receipts stored only the primary SKUs. Use a session quote only
        // for its latest matching request and primary composition.
        if(!offers&&!body.proposalParts&&Object.keys(receipts).at(-1)===body.requestId){
          const saved=session.quotedOffers;
          if(saved?.length&&(saved.length>1||saved[0].caseOptions?.length)&&saved[0].budget===body.budget&&saved[0].city===body.city&&
            saved[0].tasks===body.tasks&&JSON.stringify(saved[0].parts.map(({skuOver,quantity})=>({skuOver,quantity})))===JSON.stringify(previous.parts))
            offers=saved;
        }
        const output=await execute({...body,changeRequest:undefined,proposalParts:previous.parts,
          partPreferences:previous.partPreferences},{restoreOffers:offers});
        if(output.status===200&&output.payload?.build){
          if(previous.catalogFallback)output.payload.build.catalogFallback=true;
          if(previous.calculationIssue)output.payload.calculationIssue=previous.calculationIssue;
        }
        return output;
      }
    }
    if(resumeOnly&&!previous)return {status:409,payload:{error:'build_receipt_not_found'}};
    if(!previous&&Object.keys(receipts).length>=60)return {status:429,payload:{error:'conversation_limit'}};
    // A retry button from an older client creates a fresh ID. Carry its pending
    // review only when the entire original request (apart from that ID) matches.
    const predecessor=!previous&&Object.entries(receipts).reverse().find(([id,r])=>
      r.repairStart&&!r.parts&&r.fingerprint===createHash('sha256').update(JSON.stringify({...body,requestId:id})).digest('hex'));
    const receipt=previous||(receipts[body.requestId]={fingerprint,canResume:true,...(predecessor?{repairStart:predecessor[1].repairStart}:{})});
    const persist=()=>{session.touched=now();sessionStore?.save(body.sessionId,session);};
    const temporary=new Set(['build_temporarily_unavailable','ai_response_lost','corelab_catalog_unavailable','build_timeout','build_failed','build_queue_full','build_worker_failed']);
    const recovery=()=>({callsUsed:receipt.callsUsed||0,onCall:()=>{receipt.callsUsed=(receipt.callsUsed||0)+1;persist();},checkpoint:receipt.steps||[],initialRepair:receipt.repairStart,onRepair:start=>{receipt.repairStart=start;delete receipt.steps;persist();},onCheckpoint:steps=>{
      receipt.steps=steps;persist();onSavedStep?.();
    }});
    running.add(receipt);
    let output;
    try{
      persist();
      for(let attempt=0;;attempt++){
        try{output=await execute(body,recovery());}
        catch(error){
          if(!temporary.has(error.code))throw error;
          output={status:503,payload:{error:error.code}};
        }
        const code=output.payload?.error;
        if(temporary.has(code)&&code!=='build_timeout'&&body.queuePolicy==='ai_required'&&
           !body.changeRequest&&!body.proposalParts&&!body.deliveryDeadline&&!body.manualEdit){
          receipt.failures=(receipt.failures||0)+1;
          receipt.issue=output.payload.calculationIssue||{reason:code,phase:'retry'};
          persist();
          if(receipt.failures>=2){
            // Never replay a failed checkpoint or call the model on the last attempt.
            try{output=await execute(body,{catalogRecoveryIssue:receipt.issue});}
            catch(error){
              if(!temporary.has(error.code))throw error;
              output={status:503,payload:{error:error.code}};
            }
            output.payload.calculationIssue??=receipt.issue;
            if(output.status!==200&&temporary.has(output.payload.error))
              output.payload.error='catalog_recovery_failed';
            if(output.status!==200){
              receipts[body.requestId]={fingerprint,result:output};
              persist();
              return output;
            }
            break;
          }
        }
        if(attempt||!receipt.steps?.length||!(temporary.has(code)||code==='needs_review'))break;
        onImmediateRetry?.(output.payload.error);
      }
    }finally{running.delete(receipt);}
    // A saved checkpoint already got its one immediate resume above. Replaying
    // the same timed-out work from scratch can occupy the queue for 45 minutes.
    if(output.payload?.error==='build_timeout'){
      receipts[body.requestId]={fingerprint,result:output};
      persist();
      return output;
    }
    const awaitingReview=['ai_quality_unresolved','ai_build_unavailable','ai_audit_incomplete','ai_catalog_context_unavailable','ai_audit_context_unavailable','needs_review'].includes(output.payload?.error);
    const serviceUnavailable=output.payload?.error==='build_waiting_for_service';
    if(awaitingReview)receipt.reviewFailures=(receipt.reviewFailures??0)+1;
    const reviewExhausted=awaitingReview&&receipt.reviewFailures>=3;
    if(!reviewExhausted&&(temporary.has(output.payload?.error)||awaitingReview||serviceUnavailable)){
      if(awaitingReview&&receipt.steps?.length){
        // Reuse research and rejected audits, but ask for a fresh final decision.
        // Replaying the entire unsuccessful path verbatim cannot resolve it.
        const lastChoice=receipt.steps.findLastIndex(step=>step.stage==='selection');
        if(lastChoice>=0)receipt.steps=receipt.steps.slice(0,lastChoice);
      }
      receipt.canResume=true;persist();onPending?.(output.payload.error);
      return {status:202,payload:{status:'build_pending',phase:awaitingReview?'review_recovery':serviceUnavailable?'service_pending':'build_pending',...(serviceUnavailable?{retryAfterMs:300000}:{}),
        ...(output.payload.calculationIssue?{calculationIssue:output.payload.calculationIssue}:{})}};
    }
    if(reviewExhausted||['build_call_limit','budget_too_low','ai_review_request_failed'].includes(output.payload?.error)){
      receipts[body.requestId]={fingerprint,result:output};
      persist();
    }
    if(output.status===200&&output.payload?.build){
      const {build,partPreferences}=output.payload;
      if(output.payload.replacement){
        // A preview must never replay as an already accepted exact composition.
        delete receipts[body.requestId];
        persist();
        return output;
      }
      receipts[body.requestId]={fingerprint,parts:build.parts.map(({skuOver,quantity})=>({skuOver,quantity})),partPreferences};
      if(build.catalogFallback)receipts[body.requestId].catalogFallback=true;
      if(output.payload.calculationIssue)receipts[body.requestId].calculationIssue=output.payload.calculationIssue;
      if((build.minimumEstimate||build.wishesChecked||build.preferenceNotes?.length||build.variants?.length||build.caseOptions?.length)&&!body.proposalParts){
        receipts[body.requestId].offers=[build,...(build.variants||[])].map(quote=>({
          parts:quote.parts.map(({skuOver,quantity,price,name})=>({skuOver,quantity,price,name})),
          ...(quote.optionalBudget?{optionalBudget:quote.optionalBudget}:{}),
          ...(quote.minimumEstimate?{minimumEstimate:true}:{}),
          ...(quote.preferenceNotes?.length?{preferenceNotes:quote.preferenceNotes}:{}),
          ...(quote.wishesChecked?{wishesChecked:true,
            ...(quote.suggestedUpgrade?{suggestedUpgrade:quote.suggestedUpgrade}:{}),
            caseOptions:(quote.caseOptions||[]).map(c=>({parts:c.parts.map(({skuOver,quantity,price,name})=>({skuOver,quantity,price,name})),
              ...(c.manualCaseChoice?{manualCaseChoice:true}:{}),total:c.total,warnings:c.warnings,readyDate:c.readyDate,caseAppearance:c.caseAppearance,
              preferenceNotes:c.preferenceNotes,caseUpgradeBenefits:c.caseUpgradeBenefits}))}:{}),
          total:quote.total,warnings:quote.warnings,choiceExplanation:quote.choiceExplanation,customerTradeoff:quote.customerTradeoff,
          ...(quote.choiceSummary?{choiceSummary:quote.choiceSummary}:{}),
          createdAt:quote.createdAt,expiresAt:quote.expiresAt,
          ...(quote.catalogFallback?{catalogFallback:true,catalogTradeoff:quote.catalogTradeoff}:{}),
          ...(quote.offerRole?{offerRole:quote.offerRole}:{}),
          ...(quote.deliveryPriority?{deliveryPriority:quote.deliveryPriority}:{}),
          ...(quote.caseAppearance?{caseAppearance:quote.caseAppearance}:{}),
          ...(quote.urgency?{urgency:quote.urgency,readyDate:quote.readyDate,sameDayAssembly:quote.sameDayAssembly}:{})
        }));
      }
      session.touched=now();sessionStore?.save(body.sessionId,session);
    }
    return output;
  };
}
module.exports={createBuildRequestReceipts};
