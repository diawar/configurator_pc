const test=require('node:test'),assert=require('node:assert/strict');
const {offerComparison}=require('../tools/customer-offer-comparison.cjs');
const {offers,comparisons,oldSummary}=require('./fixtures/cs2-visible-offers.json');
const [main,...others]=offers;
const decision={selectedTotal:main.total,selectedPrices:main.parts,audit:{accepted:true},summary:oldSummary};
function explain(index,overrides={}){
  const alternative=others[index];
  const comparison={...comparisons[index],validation:{total:alternative.total,parts:alternative.parts}};
  // Replay the two priorities stated in the original pair-specific audit verdict.
  const verdict={...comparison.verdict,mainPriority:index?'Видеокарты':'ram',alternativePriority:index?'storage':'Видеокарты'};
  return offerComparison(main,overrides.quote||alternative,decision,comparison,overrides.verdict||verdict,index+2);
}
test('saved CS2 quotes display only their own audited pair and exact retail delta',()=>{
  assert.match(oldSummary,/4500/);
  const two=explain(0),three=explain(1);
  assert.match(two.main,/14400F/);assert.match(two.main,/32 ГБ против 16 ГБ/);assert.match(two.main,/RTX 5080/);
  assert.match(two.main,/17\s251/);assert.match(three.main,/9600X/);assert.match(three.main,/46\s403/);
  assert.doesNotMatch(JSON.stringify([two,three]),/4500/);
  assert.doesNotMatch(JSON.stringify(two),/9600X/);
});
test('unverified model references, changed quantities or prices invalidate the exact customer comparison',()=>{
  const quote=structuredClone(others[0]);
  assert.equal(explain(0,{quote:{...quote,total:quote.total+1}}),null);
  quote.parts[0].price++;quote.parts[1].price--;
  assert.equal(explain(0,{quote}),null);
  assert.equal(explain(0,{verdict:{verdict:'justified',mainPriority:'Ryzen 4500',alternativePriority:'ram'}}),null);
  assert.equal(explain(0,{quote:{...others[0],parts:others[0].parts.map((p,i)=>i?p:{...p,quantity:3})}}),null);
});
test('independent audit receives both complete priced lists and can select only facts from each pair',async()=>{
  const {auditDisputes}=require('../tools/ai-choice-disputes.cjs');
  const pairs=others.map((quote,index)=>({...comparisons[index],parts:quote.parts,validation:quote}));
  const result=await auditDisputes({request:{variantCount:3},decision:{...decision,selectedParts:main.parts,comparisons:pairs},
    cards:offers.flatMap(q=>q.parts.map(p=>({...p,specifications:{gpu:p.category==='Видеокарты'?p.name:undefined,...pairs.flatMap(c=>c.changes).find(c=>c.alternativeSku===p.skuOver)?.alternativeResources,...pairs.flatMap(c=>c.changes).find(c=>c.selectedSku===p.skuOver)?.selectedResources}}))),issues:pairs.map((c,index)=>({index,id:'c'+index,flags:[],delta:c.validation.total-main.total})),
    provider:async({input,schema})=>{
      const data=JSON.parse(input[0].content);
      for(const build of [data.selected,...data.disputes])assert.equal(build.parts.reduce((s,p)=>s+p.price,0),build.total);
      assert.ok(schema.properties.c0.properties.mainPriority.enum.includes('ram'));
      assert.ok(!schema.properties.c0.properties.alternativePriority.enum.includes('storage'));
      assert.ok(schema.properties.c1.properties.alternativePriority.enum.includes('storage'));
      return {customerOffers:['c1','c0'],c0:{workloadValue:'Больше памяти для задач.',verdict:'justified',reason:comparisons[0].verdict.reason,mainPriority:'ram',alternativePriority:'Видеокарты'},
        c1:{workloadValue:'Больше места для проектов.',verdict:'justified',reason:comparisons[1].verdict.reason,mainPriority:'Видеокарты',alternativePriority:'storage'}};
    }});
  assert.equal(result.accepted,true);
});
