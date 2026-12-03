const test=require('node:test'),assert=require('node:assert/strict');
const {budgetAlternatives}=require('../tools/budget-alternatives.cjs');
const {auditDisputes}=require('../tools/ai-choice-disputes.cjs');
const cards=['a','b','c'].map(skuOver=>({skuOver,name:skuOver,category:'Процессоры',specifications:{}}));
const option=(id,cpu,total)=>({id,total,warnings:[],parts:[{skuOver:cpu,quantity:1}]});
test('premium witnesses use complete affordable allocations and keep the cheaper representative',()=>{
 const opts=[option('same','a',130),option('x','b',190),option('unnecessary-premium','b',199),option('y','c',196),option('over','a',201)];
 assert.deepEqual(budgetAlternatives(opts,130,200,cards).map(o=>o.id),['y','x']);
 assert.deepEqual(budgetAlternatives(opts,196,200,cards),[]);
});
test('a near-budget alternative receives a separate verdict against the current selected total',async()=>{
 const selected=option('s','a',130),alternative=option('near','c',196);
 const result=await auditDisputes({request:{budget:200},cards,groupPremiums:true,
   decision:{selectedParts:selected.parts,selectedTotal:130,selectedWarnings:[],comparisons:[{parts:alternative.parts,validation:alternative,reason:'Проверить пользу доплаты.'}]},
   issues:[{index:0,id:'c0',flags:['budget_target_value'],delta:66}],
   provider:async({input})=>{const data=JSON.parse(input[0].content);assert.equal(data.selected.total,130);assert.deepEqual(data.disputes[0].parts,alternative.parts);assert.equal(data.disputes[0].delta,66);
     return {c0:{verdict:'justified',reason:'Сравнение проверено.',independentOfSharedAuxiliaries:false}};}});
 assert.equal(result.accepted,true);assert.ok(result.verdicts.c0);
});
test('catalogue expansion combines affordable CPU and larger NVMe on the retained whole build and validates exact compositions',()=>{
 const products=[
   {skuOver:'p',category:'Процессоры',name:'Basic',price:20,specifications:{socket:'S',cores:6}},
   {skuOver:'p2',category:'Процессоры',name:'Strong',price:40,specifications:{socket:'S',cores:8}},
   {skuOver:'d',category:'Твердотельные диски (SSD)',price:10,specifications:{capacityGB:1000,interface:'NVMe'}},
   {skuOver:'d2',category:'Твердотельные диски (SSD)',price:40,specifications:{capacityGB:2000,interface:'NVMe'}},
   {skuOver:'bad',category:'Твердотельные диски (SSD)',price:39,specifications:{capacityGB:4000,interface:'NVMe'}}];
 const bySku=new Map(products.map(c=>[c.skuOver,c]));
 const cat={snapshotId:'s',details:({skus})=>({items:skus.map(s=>bySku.get(s))}),validate:({parts})=>({
   ok:!parts.some(p=>p.skuOver==='bad'),total:parts.reduce((v,p)=>v+bySku.get(p.skuOver).price*p.quantity,0),warnings:[]})};
 const base={total:30,parts:['p','d'].map(skuOver=>({skuOver,quantity:1}))};
 const options=require('../tools/budget-alternatives.cjs').expandBudgetOptions(cat,products,base,80);
 assert.ok(options.some(o=>o.total===80&&o.parts.map(p=>p.skuOver).join(',')==='p2,d2'));
 assert.ok(options.every(o=>o.total<=80&&!o.parts.some(p=>p.skuOver==='bad')));
});
test('a previous whole-build delta cannot be used in a new selection reason',()=>{
 const {wrongWholeBuildDelta}=require('../tools/budget-alternatives.cjs');
 assert.equal(wrongWholeBuildDelta('Вариант с Ryzen 7 9800X3D и 64 ГБ стоит на 479 244 ₸ дороже.',231459),true);
 assert.equal(wrongWholeBuildDelta('Альтернатива на 231 459 ₸ дороже.',231459),false);
 assert.equal(wrongWholeBuildDelta('Видеокарта на 4 100 ₸ дешевле.',231459),false);
});
test('a budget target takes priority even for basic tasks and remains separate from minimum estimates',()=>{
 const {usesBudgetTarget,budgetPriority}=require('../tools/budget-priority.cjs');
 assert.ok(usesBudgetTarget({budgetPolicy:'budget_target',purpose:'Для офиса',tasks:'Word'}));
 assert.ok(!usesBudgetTarget({budgetPolicy:'minimum_required'}));
 assert.ok(!usesBudgetTarget({budgetPolicy:'budget_target',partPreferences:{maxTotal:100}}));
 assert.match(budgetPriority,/PRIMARY even for light tasks/);
});
