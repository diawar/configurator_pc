'use strict';
const {conditionalCeiling,buildBudgetMentions}=require('../app/build-intake.js');
const {catalogBuildOptions,strongerGamingBuild}=require('./catalog-build-options.cjs');
function ceiling(body){
  if(!body?.budget||body.proposalParts||body.changeRequest||body.deliveryDeadline||body.manualEdit)return;
  const turns=(body.conversation||[]).filter(t=>t.role==='user').map(t=>t.text);
  for(const text of (turns.length?turns:[body.tasks]).reverse()){
    if(!text)continue;
    const limit=conditionalCeiling(text,body.budget);
    if(limit)return limit;
    if(buildBudgetMentions(text).length||/без доплат|не доплач|не готов.*доплат/iu.test(text))break;
  }
}
function upgrade(primary,body,context){
  const limit=ceiling(body);
  if(!limit||!primary||primary.overBudget||primary.total>body.budget||!context.branch)return;
  const budget=Math.min(limit,context.request.partPreferences?.maxTotal??Infinity);
  if(budget<=body.budget)return;
  const request={...context.request,budget};
  const search={...context,request,officeCpuAlternatives:true};
  const eligible=o=>o&&o.total>body.budget&&o.total<=budget&&!o.overBudget;
  const better=strongerGamingBuild(primary,search);
  const option=eligible(better)?better:catalogBuildOptions(primary,search).find(eligible);
  if(option)return {...option,optionalBudget:budget,offerRole:'upgrade'};
}
module.exports={ceiling,upgrade};
