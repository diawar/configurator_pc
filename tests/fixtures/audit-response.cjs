'use strict';
// Legacy test doubles explicitly treat their fixture reasons as already checked.
// Production and contract regression tests never use this adapter.
function reviewedAudit(provider){
 return async request=>{
  const response=await provider(request);
  if(!response||response.comparisonReview!==undefined)return response;
  const data=JSON.parse(request.input[0].content);
  const budget=data.decision.budgetReview;
  const evidence=Object.keys(data.evidenceIndex).find(k=>data.evidenceIndex[k][2]==='budgetReview');
  const reasons=Object.fromEntries(data.decision.comparisons.map((c,i)=>['c'+i,response.approvedNarrative?.comparisonReasons?.['c'+i]??c.reason]));
  const checks=request.schema?.properties?.comparisonReview?.properties?.checks;
  return {...response,...(budget&&!response.budgetAssessment?{budgetAssessment:{basisId:budget.basisId,remainingBudget:budget.remainingBudget,verdict:'justified',reason:'Test fixture treats its finite budget tradeoff as justified.',evidence:[evidence],...(data.decision.nearBudgetAlternatives?{alternatives:Object.fromEntries(Object.entries(data.decision.nearBudgetAlternatives).map(([key,c])=>[key,{verdict:'prefer_selected',reason:'Fixture comparison accepted.',evidence:[Object.keys(data.evidenceIndex).find(id=>data.evidenceIndex[id][2]===`comparisons.${c.comparisonIndex}.facts`)]}]))}:{})}}:{}),comparisonReview:{basisId:data.decision.comparisonBasis.id,
   ...(checks?{checks:Object.fromEntries(data.decision.comparisons.map((c,i)=>['c'+i,reasons['c'+i]===c.reason?{verdict:'verified',reason:null}:{verdict:'corrected',reason:reasons['c'+i]}]))}:{reasons})}};
 };
}
module.exports={reviewedAudit};
