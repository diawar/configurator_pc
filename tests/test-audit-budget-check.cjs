'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {budgetFacts,falseBudgetExclusion,recheckBudgetExclusions}=require('../tools/audit-budget-check.cjs');
const {createStepJournal}=require('../tools/build-step-journal.cjs');
const request={budget:1490000},selected={total:1441049,parts:[{skuOver:'main'}]};
const budget=budgetFacts(request,selected.total,1489950);
const excluded={verdict:'justified',customerDisposition:'exclude',reason:'Сравнены полные сборки.',
  customerExclusion:'Итоговая стоимость превышает бюджет, а SSD сокращён до 1 ТБ.'};
test('budget veto uses the effective ceiling, including exact fits and customer-specific limits',()=>{
 assert.deepEqual(budget,{ceiling:1490000,total:1489950,remaining:50,extraCost:48901});
 assert.equal(falseBudgetExclusion(excluded,budgetFacts(request,selected.total,1490000)),true);
 assert.equal(falseBudgetExclusion(excluded,budgetFacts({...request,partPreferences:{maxTotal:1480000}},selected.total,1489950)),false);
 assert.equal(falseBudgetExclusion({...excluded,customerExclusion:'Цена не превышает бюджет, но SSD слишком мал.'},budget),false);
 assert.equal(falseBudgetExclusion({...excluded,exclusionBasis:'over_budget',customerExclusion:'Не хватает средств.'},budget),true);
});
test('check only the conflicting pair; allow a substantiated workload rejection and never checkpoint a repeated false veto',async()=>{
 const blocked={...excluded,customerExclusion:'SSD 128 ГБ недостаточен для проектов.'};
 const disputes=['a','b'].map(id=>({id,budget,parts:[{skuOver:id}]}));
 const result={a:excluded,b:blocked};
 const params={request,selected,disputes,facts:['main','a','b'].map(skuOver=>({skuOver})),
  eligible:new Map([['a',['ssd']],['b',['ssd']]]),schema:{properties:{a:{},b:{}}},result};
 let saved=[];
 const call=answer=>createStepJournal('snapshot',saved,s=>{saved=structuredClone(s);}).wrap('audit',async args=>{
  assert.deepEqual(args.schema.required,['a']);
  const packet=JSON.parse(args.input[0].content);
  assert.deepEqual(packet.disputes.map(d=>d.id),['a']);
  assert.deepEqual(packet.facts.map(f=>f.skuOver),['main','a']);
  return {a:answer};
 });
 await assert.rejects(recheckBudgetExclusions({...params,provider:call(excluded)}),/inconsistent_decision_audit/);
 assert.equal(saved.length,0);
 const corrected={...excluded,exclusionBasis:'workload',customerExclusion:'Для этой задачи недостаточно места на SSD.'};
 assert.deepEqual(await recheckBudgetExclusions({...params,provider:call(corrected)}),['a']);
 assert.equal(result.b,blocked);assert.deepEqual(result.a,corrected);
 assert.deepEqual(await recheckBudgetExclusions({...params,provider:()=>assert.fail('unexpected second retry')}),[]);
});
