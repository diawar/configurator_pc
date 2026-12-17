'use strict';
const {createHash}=require('node:crypto');
const {withoutMoney,checkLineTotals}=require('./build-price-narrative.cjs');
const {cpuModel}=require('./model-identity.cjs');
// Evidence for a decision, not a score or an automatic choice of components.
const object=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
const maxReviewComparisons=32; // Up to 12 categories with direct and warning alternatives, plus eight whole builds.
const schema=object({summary:{type:'string',maxLength:900},comparisons:{type:'array',minItems:1,maxItems:maxReviewComparisons,items:object({
  parts:{type:'array',minItems:1,maxItems:12,items:object({skuOver:{type:'string'},quantity:{type:'integer',minimum:1,maximum:32}})},
  evidence:{type:'array',minItems:1,maxItems:6,items:object({selectedSku:{type:'string'},alternativeSku:{type:'string'},field:{type:'string',maxLength:200}})},
  reason:{type:'string',maxLength:900}})},limitations:{type:'array',maxItems:5,items:{type:'string',maxLength:700}}});
const key=parts=>JSON.stringify(parts.map(p=>[p.skuOver,p.quantity]).sort(([a],[b])=>a.localeCompare(b)));
const text=(s,max)=>typeof s==='string'&&s.trim().length>0&&s.length<=max;
function valueAt(card,path){
  if(!/^(specifications|performance)(\.[A-Za-z0-9_]+)+$/.test(path)||
    path.split('.').some(k=>['__proto__','constructor','prototype','raw','model','name','gpu','manufacturer','article','price','source','url','chartUrl','scope','metric','reviewedAt','cohortId','testId'].includes(k)))throw Error('invalid_fact_reference');
  let value=card;
  for(const segment of path.split('.')){
    if(!value||typeof value!=='object'||!Object.hasOwn(value,segment))throw Error('missing_fact');
    value=value[segment];
  }
  if(value===null||value===undefined||value===''||Array.isArray(value)&&!value.length)throw Error('missing_fact');
  if(path.startsWith('performance.')&&typeof value==='object'&&!(Array.isArray(value)&&value.every(v=>['string','number','boolean'].includes(typeof v))))throw Error('concrete_fact_required');
  return value;
}
function normalizedFact(v){
  if(Array.isArray(v))return v.every(x=>typeof x==='string')?[...v].sort():v.map(normalizedFact);
  if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).filter(([k])=>k!=='raw').sort(([a],[b])=>a.localeCompare(b)).map(([k,value])=>[k,normalizedFact(value)]));
  return v;
}
function comparableFactFields(a,b){
  if(!a||!b||a.category!==b.category)return [];
  const fields=[];
  function visit(x,y,path,depth){
    if(depth>6||fields.length>=16||x===undefined||y===undefined)return;
    try{
      const before=valueAt(a,path),after=valueAt(b,path);
      if(JSON.stringify(normalizedFact(before))!==JSON.stringify(normalizedFact(after))){
        const measured=path.startsWith('performance.')&&typeof before==='number'&&typeof after==='number';
        const ca=measured?measurementContext(a,path):true,cb=measured?measurementContext(b,path):true;
        if(ca&&cb&&JSON.stringify(ca)===JSON.stringify(cb)){fields.push(path);return;}
      }
    }catch{}
    if(x&&y&&typeof x==='object'&&typeof y==='object'&&!Array.isArray(x)&&!Array.isArray(y))
      for(const k of Object.keys(x).sort())if(Object.hasOwn(y,k))visit(x[k],y[k],path+'.'+k,depth+1);
  }
  const roots=a.performance?.gaming?.gameBenchmark&&b.performance?.gaming?.gameBenchmark
    ?['performance','specifications']:['specifications','performance'];
  for(const root of roots)visit(a[root],b[root],root,0);
  return fields;
}
function measurementContext(card,path){
  const cohort=e=>e?.cohort&&e.version&&e.url&&e.metric?
    Object.fromEntries(['cohort','version','url','date','metric','scope'].filter(k=>e[k]!==undefined).map(k=>[k,e[k]])):null;
  let value=card,context=null;
  for(const segment of path.split('.').slice(0,-1)){
    value=value?.[segment];
    if(Array.isArray(value?.tasks)){
      const tasks=value.tasks.filter(t=>t.priority==='primary'&&t.status==='measured');
      const sources=tasks.map(t=>({application:t.application,operation:t.operation,evidence:cohort(t.evidence)}));
      if(sources.length&&sources.every(t=>t.evidence))context={tasks:sources};
    }
    if(cohort(value?.evidence))context={application:value.application,operation:value.operation,evidence:cohort(value.evidence)};
    if(value&&typeof value==='object'&&value.source&&value.metric&&(value.url||value.cohortId||value.testId))
      context=Object.fromEntries(['source','url','metric','baseFps','baseScore','cohortId','testId','reviewedAt']
        .filter(k=>value[k]!==undefined).map(k=>[k,value[k]]));
  }
  return context;
}
function validateBuildDecision({catalog,baseline,selectedParts,review,cards,serverFacts=false,requiredReviewCount=0}){
  const comparisonValidations=[];
  try{
    const bySku=new Map(cards.filter(c=>!c.detailsUnavailable).map(c=>[c.skuOver,c]));
    const checked=parts=>{
      if(!Array.isArray(parts)||!parts.length||parts.length>12||parts.some(p=>!p||typeof p.skuOver!=='string'||!Number.isSafeInteger(p.quantity)||p.quantity<1||p.quantity>32)||new Set(parts.map(p=>p.skuOver)).size!==parts.length)throw Error('invalid_comparison_parts');
      const missingSkus=[...new Set(parts.filter(p=>!bySku.has(p.skuOver)).map(p=>p.skuOver))];
      if(missingSkus.length)throw Object.assign(Error('inspect_comparison_parts'),{missingSkus});
      return catalog.validate({snapshotId:catalog.snapshotId,parts});
    };
    const selected=checked(selectedParts);
    if(!selected.ok)return {ok:false,error:'invalid_review_selection',validation:selected,
      selectedParts,hint:'Root parts must be ONE COMPLETE chosen build, not changes or multiple candidates. Fix exactly validation.violations/unknowns, or copy qualityReview.baseline.parts unchanged to keep the validated baseline. Put only category replacements in each comparison.changes, relative to the chosen build; the server validates every reconstructed full alternative. Never merge competing CPUs/boards/RAM into one build.'};
    if(!review||Object.keys(review).some(k=>!['summary','comparisons','limitations'].includes(k))||
      !text(review.summary,900)||!Array.isArray(review.comparisons)||!review.comparisons.length||review.comparisons.length>Math.max(maxReviewComparisons,serverFacts?requiredReviewCount:0)||
      !Array.isArray(review.limitations)||review.limitations.length>5||review.limitations.some(s=>!text(s,700)))throw Error('invalid_quality_review');
    checkLineTotals(selected.parts,selected.total);
    const selectedKey=key(selectedParts),seen=new Set(),reports=[],pending=[],ignoredComparisons=[];
    for(const [comparisonIndex,comparison] of review.comparisons.entries()){
      if(!comparison||Object.keys(comparison).some(k=>!['parts','changes','evidence','reason'].includes(k))||!text(comparison.reason,900)||!serverFacts&&(!Array.isArray(comparison.evidence)||!comparison.evidence.length||comparison.evidence.length>6))throw Error('invalid_quality_comparison');
      if((comparison.parts!==undefined)===(comparison.changes!==undefined))throw Error('invalid_comparison_changes');
      let alternativeParts=comparison.parts;
      if(comparison.changes!==undefined){
        if(!Array.isArray(comparison.changes)||!comparison.changes.length||comparison.changes.length>(serverFacts?24:12))throw Error('invalid_comparison_changes');
        alternativeParts=selectedParts.map(({skuOver,quantity})=>({skuOver,quantity}));const categories=new Set();
        const missingSkus=comparison.changes.filter(p=>p&&typeof p.skuOver==='string'&&!bySku.has(p.skuOver)).map(p=>p.skuOver);
        if(missingSkus.length)throw Object.assign(Error('inspect_comparison_parts'),{missingSkus});
        let changes=comparison.changes;
        if(serverFacts){
          const groups=new Map();
          for(const change of changes){const category=bySku.get(change?.skuOver)?.category;
            if(!groups.has(category))groups.set(category,[]);groups.get(category).push(change);}
          changes=[...groups.entries()].flatMap(([category,group])=>{
            const unique=group.filter((p,i)=>group.findIndex(q=>q?.skuOver===p?.skuOver&&q?.quantity===p?.quantity)===i);
            const positive=unique.filter(p=>p?.quantity>0),removed=unique.filter(p=>p?.quantity===0);
            const current=selectedParts.find(p=>bySku.get(p.skuOver)?.category===category);
            if(positive.length===1&&positive.length+removed.length===unique.length&&removed.every(p=>p.skuOver===current?.skuOver))return positive;
            return unique;
          });
        }
        for(const change of changes){
          if(!change||!bySku.has(change.skuOver)||!Number.isSafeInteger(change.quantity)||change.quantity<0||change.quantity>32)throw Error('invalid_comparison_changes');
          const category=bySku.get(change.skuOver).category;
          if(!category||categories.has(category))throw Error('duplicate_category_change');categories.add(category);
          const index=alternativeParts.findIndex(p=>bySku.get(p.skuOver).category===category);
          if(change.quantity===0){if(index<0||alternativeParts[index].skuOver!==change.skuOver)throw Error('invalid_comparison_removal');alternativeParts.splice(index,1);}
          else if(index<0)alternativeParts.push({skuOver:change.skuOver,quantity:change.quantity});
          else alternativeParts[index]={skuOver:change.skuOver,quantity:change.quantity};
        }
      }
      const alternative=checked(alternativeParts),alternativeKey=key(alternativeParts);
      comparisonValidations.push({parts:alternativeParts,ok:alternative.ok,total:alternative.total,
        violations:alternative.violations?.map(({code,detail})=>({code,detail})),unknowns:alternative.unknowns?.map(({code,detail})=>({code,detail}))});
      if(alternativeKey===selectedKey||seen.has(alternativeKey)){
        ignoredComparisons.push({reason:alternativeKey===selectedKey?'same_as_selected':'duplicate_alternative'});
        continue;
      }
      seen.add(alternativeKey);
      pending.push({comparisonIndex,comparison,alternative,alternativeParts});
    }
    if(!pending.length)throw Error('distinct_alternative_required');
    if(!pending.some(p=>p.alternative.ok))throw Error('feasible_alternative_required');
    const invalidReferences=[],evidenceOptions=[],unchangedComparisons=[];
    for(let {comparisonIndex,comparison,alternative,alternativeParts} of pending){
      const pairs=[];
      for(const chosen of selectedParts)for(const other of alternativeParts){
        const a=bySku.get(chosen.skuOver),b=bySku.get(other.skuOver);
        if(!a?.category||a.category!==b?.category)continue;
        const fields=comparableFactFields(a,b);
        if(serverFacts&&a.category==='Процессоры'&&a.skuOver!==b.skuOver&&cpuModel(a.name)&&cpuModel(b.name)&&cpuModel(a.name)!==cpuModel(b.name))
          fields.push('cpuIdentity');
        if(chosen.quantity!==other.quantity)fields.push('quantity');
        if(JSON.stringify(selected.warnings||[])!==JSON.stringify(alternative.warnings||[]))fields.push('validation.warnings');
        if(fields.length)pairs.push({selectedSku:chosen.skuOver,alternativeSku:other.skuOver,fields:[...new Set(fields)]});
      }
      if(serverFacts){
        for(const p of [...selectedParts,...alternativeParts]){
          const a=selectedParts.find(s=>s.skuOver===p.skuOver),b=alternativeParts.find(s=>s.skuOver===p.skuOver);
          if(!a||!b){
            const category=bySku.get(p.skuOver)?.category;
            if(!selectedParts.some(s=>bySku.get(s.skuOver)?.category===category)||!alternativeParts.some(s=>bySku.get(s.skuOver)?.category===category))
              pairs.push({selectedSku:p.skuOver,alternativeSku:p.skuOver,fields:['quantity']});
          }
        }
        let warningAdded=false;
        comparison={...comparison,evidence:pairs.flatMap(p=>p.fields.filter(field=>{
          if(field!=='validation.warnings')return true;
          if(warningAdded)return false;warningAdded=true;return true;
        }).map(field=>({selectedSku:p.selectedSku,alternativeSku:p.alternativeSku,field})))};
      }
      evidenceOptions.push({comparisonIndex,pairs});
      const errorsBefore=invalidReferences.length;
      let different=false;
      const evidence=comparison.evidence.map(ref=>{try{
        if(!ref||Object.keys(ref).some(k=>!['selectedSku','alternativeSku','field'].includes(k))||typeof ref.field!=='string'||ref.field.length>200)throw Error('invalid_fact_reference');
        const chosen=selectedParts.find(p=>p.skuOver===ref.selectedSku),other=alternativeParts.find(p=>p.skuOver===ref.alternativeSku);
        const a=bySku.get(ref.selectedSku),b=bySku.get(ref.alternativeSku);
        if((ref.field!=='quantity'&&(!chosen||!other))||(!chosen&&!other)||!a?.category||a.category!==b?.category)throw Error('comparison_reference_mismatch');
        let before,after;
        if(ref.field==='quantity'){before=chosen?.quantity||0;after=other?.quantity||0;}
        else if(serverFacts&&ref.field==='cpuIdentity'){before=cpuModel(a.name);after=cpuModel(b.name);}
        else if(ref.field==='validation.warnings'){before=selected.warnings||[];after=alternative.warnings||[];}
        else if(ref.field==='validation.constraints'){
          before={violations:selected.violations||[],unknowns:selected.unknowns||[]};
          after={violations:alternative.violations||[],unknowns:alternative.unknowns||[]};
        }else{
          before=valueAt(a,ref.field);after=valueAt(b,ref.field);
          if(ref.field.startsWith('performance.')&&typeof before==='number'&&typeof after==='number'){
            const chosenContext=measurementContext(a,ref.field),otherContext=measurementContext(b,ref.field);
            if(!chosenContext||!otherContext||JSON.stringify(chosenContext)!==JSON.stringify(otherContext))throw Error('noncomparable_measurements');
          }
        }
        before=normalizedFact(before);after=normalizedFact(after);
        const changed=JSON.stringify(before)!==JSON.stringify(after);different||=changed;
        return {...ref,selectedValue:before,alternativeValue:after,different:changed};
      }catch(error){invalidReferences.push({comparisonIndex,reference:ref,error:error.message,
        allowedEvidenceFields:comparableFactFields(bySku.get(ref?.selectedSku),bySku.get(ref?.alternativeSku))});return null;}}).filter(Boolean);
      // A validated direct saving is evidence of cost only. It cannot certify
      // higher performance or justify a more expensive cosmetic substitute.
      const directPriceDifference=serverFacts&&alternative.ok&&Number.isFinite(alternative.total)&&Number.isFinite(selected.total)&&alternative.total!==selected.total&&
        selectedParts.length===alternativeParts.length&&selectedParts.filter(p=>
          !alternativeParts.some(a=>a.skuOver===p.skuOver&&a.quantity===p.quantity)).length===1;
      if(invalidReferences.length===errorsBefore&&!different&&!directPriceDifference)unchangedComparisons.push(comparisonIndex);
      const changes=[];
      if(serverFacts){
        const categories=new Set([...selectedParts,...alternativeParts].map(p=>bySku.get(p.skuOver)?.category));
        for(const category of categories){
          const a=selectedParts.find(p=>bySku.get(p.skuOver)?.category===category),b=alternativeParts.find(p=>bySku.get(p.skuOver)?.category===category);
          if(a?.skuOver!==b?.skuOver||a?.quantity!==b?.quantity){
            const resources=p=>{
              const s=bySku.get(p?.skuOver)?.specifications||{};
              const keys=['socket','cores','threads','memoryGB','capacityGB','moduleCount','speedMTs','timings','profiles','memoryType','memoryProfiles','ratedPowerW','tdpW','pptW','radiatorSizeMm','driveBays35','maxGpuLengthMm'];
              return Object.fromEntries(keys.filter(k=>s[k]!==undefined).map(k=>[k,s[k]]));
            };
            changes.push({category,selectedSku:a?.skuOver||null,alternativeSku:b?.skuOver||null,selectedQuantity:a?.quantity||0,alternativeQuantity:b?.quantity||0,
              selectedResources:resources(a),alternativeResources:resources(b)});
          }
        }
      }
      if(alternative.ok)checkLineTotals(alternative.parts,alternative.total);
      const reason=withoutMoney(comparison.reason);
      if(!reason)throw Error('invalid_quality_comparison');
      reports.push({parts:alternativeParts,validation:alternative,evidence,reason,...(serverFacts?{changes}:{}),
        priceDifference:Number.isFinite(alternative.total)?(Math.round(alternative.total*100)-Math.round(selected.total*100))/100:null});
    }
    if(invalidReferences.length){const first=invalidReferences[0];throw Object.assign(Error(first.error),{
      reference:first.reference,allowedEvidenceFields:first.allowedEvidenceFields,invalidReferences,evidenceOptions});}
    if(unchangedComparisons.length)throw Object.assign(Error('different_nonprice_facts_required'),{unchangedComparisons,evidenceOptions});
    if(!reports.some(r=>r.validation.ok))throw Error('feasible_alternative_required');
    const changed=key(baseline.parts)!==selectedKey;
    if(!serverFacts&&changed&&!seen.has(key(baseline.parts))){
      const originalParts=baseline.parts.map(p=>({skuOver:p.skuOver,quantity:p.quantity??1}));
      const category=p=>bySku.get(p.skuOver)?.category;
      const originalCategories=new Set(originalParts.map(category));
      const changes=originalParts.filter(p=>!selectedParts.some(s=>category(s)===category(p)&&s.skuOver===p.skuOver&&s.quantity===p.quantity));
      for(const p of selectedParts)if(!originalCategories.has(category(p)))changes.push({skuOver:p.skuOver,quantity:0});
      const evidenceOptions=[];
      for(const a of selectedParts)for(const b of originalParts)if(category(a)===category(b)){
        const fields=comparableFactFields(bySku.get(a.skuOver),bySku.get(b.skuOver));
        if(a.quantity!==b.quantity)fields.push('quantity');
        if(JSON.stringify(selected.warnings||[])!==JSON.stringify(baseline.warnings||[]))fields.push('validation.warnings');
        if(fields.length)evidenceOptions.push({selectedSku:a.skuOver,alternativeSku:b.skuOver,fields:[...new Set(fields)]});
      }
      for(const p of selectedParts)if(!originalCategories.has(category(p)))evidenceOptions.push({selectedSku:p.skuOver,alternativeSku:p.skuOver,fields:['quantity']});
      for(const p of originalParts)if(!selectedParts.some(s=>category(s)===category(p)))evidenceOptions.push({selectedSku:p.skuOver,alternativeSku:p.skuOver,fields:['quantity']});
      throw Object.assign(Error('compare_original_build'),{requiredOriginalComparison:{parts:originalParts,changes,evidenceOptions,
        hint:'Add this original baseline as a comparison using changes relative to your selected build. Choose actual evidence from evidenceOptions and explain its tradeoff. Reserve one of the three comparisons for it. No additional search is needed for these already inspected parts.'}});
    }
    const comparedSkus=new Set([...selectedParts,...reports.flatMap(r=>r.parts),...(serverFacts?baseline.parts:[])].map(p=>p.skuOver));
    const cardSignatures=[...comparedSkus].sort().map(skuOver=>{
      const {name,category,specifications,performance,transferBusinessDays}=bySku.get(skuOver);
      return {skuOver,hash:createHash('sha256').update(JSON.stringify({name,category,specifications,performance,transferBusinessDays})).digest('hex')};
    });
    return {ok:true,validation:selected,report:{summary:withoutMoney(review.summary),comparisons:reports,ignoredComparisons,limitations:review.limitations.map(withoutMoney).filter(Boolean),cardSignatures,
      selectedParts,selectedPrices:selected.parts.map(({skuOver,quantity,price})=>({skuOver,quantity,price})),
      selectedTotal:selected.total,selectedWarnings:selected.warnings||[],
      ...(selected.coolingAssessment?.reserve?{selectedCooling:selected.coolingAssessment.reserve}:{}),
      originalTotal:baseline.total,decision:changed?'revised':'kept',
      referencesVerified:true,narrativeVerified:false,...(serverFacts?{evidenceSource:'server-recorded-differences',auditBaseline:{ok:baseline.ok??true,total:baseline.total,warnings:baseline.warnings||[],parts:baseline.parts.map(({skuOver,quantity,price})=>({skuOver,quantity,price}))}}:{}),scope:'Inspected alternatives only; no claim of exhaustive search or optimality.'}};
  }catch(error){return {ok:false,error:error.message,...(error.missingSkus?{missingSkus:error.missingSkus,nextAction:{action:'details',skus:error.missingSkus.slice(0,8)}}:{}),
    ...(error.reference?{failedReference:error.reference,allowedEvidenceFields:error.allowedEvidenceFields}:{}),
    ...(error.invalidReferences?{invalidReferences:error.invalidReferences,evidenceOptions:error.evidenceOptions}:{}),
    ...(error.unchangedComparisons?{unchangedComparisons:error.unchangedComparisons,evidenceOptions:error.evidenceOptions}:{}),
    ...(error.requiredOriginalComparison?{requiredOriginalComparison:error.requiredOriginalComparison}:{}),
    ...(comparisonValidations.length?{comparisonValidations}:{}),
    hint:serverFacts?'Choose complete root parts and independent alternative changes with reasons. The server handles recorded fact references and the original baseline for audit. Replacement can be one positive SKU or an exact removed old SKU (quantity 0) plus one positive new SKU in that category. Multiple different positive choices in one category are ambiguous and rejected. Resolve actual validation failures; all independent audit findings still apply.':'Use review with ONE complete chosen build in root parts. For each alternative, changes is relative to that chosen build: replace one SKU per changed category with positive quantity, or remove that exact optional SKU with quantity 0; unchanged parts are retained. The server reconstructs and validates each full independent composition. Legacy full comparison.parts is also accepted by the validator, but follow the response schema. Do not merge competing candidates. When revising, include the original baseline using requiredOriginalComparison.changes if provided; reserve one of three comparisons for it. Request missingSkus first; include platform dependencies. Fix comparisonValidations failures. At least one recorded non-price fact must differ per comparison. Price/model names/prose alone cannot complete review.'};}
}
const decisionSignature=report=>JSON.stringify({auditBaseline:report.auditBaseline,cards:report.cardSignatures,prices:report.selectedPrices,total:report.selectedTotal,warnings:report.selectedWarnings,
  comparisons:report.comparisons.map(c=>({ok:c.validation.ok,total:c.validation.total,
    prices:c.validation.parts?.map(({skuOver,quantity,price})=>({skuOver,quantity,price})),
    warnings:c.validation.warnings||[],evidence:c.evidence}))});
module.exports={maxReviewComparisons,schema,validateBuildDecision,decisionSignature,comparableFactFields,valueAt};
