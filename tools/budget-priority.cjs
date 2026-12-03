'use strict';
const budgetPriority='The requested budget is PRIMARY even for light tasks. Prefer a complete near-target build with useful CPU/GPU, capacity or platform headroom. Sufficiency today, savings alone or unmeasured FPS do not justify underspending. Explain material losses or lack of useful upgrades before choosing cheaper. Pure markups do not count.';
function usesBudgetTarget(request){
  return request?.budgetPolicy==='budget_target'&&!request.partPreferences?.maxTotal;
}
module.exports={budgetPriority,usesBudgetTarget};
