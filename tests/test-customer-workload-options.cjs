const test=require('node:test'),assert=require('node:assert/strict');
const {representatives}=require('../tools/customer-workload-options.cjs');
const {auditDisputes}=require('../tools/ai-choice-disputes.cjs');
const run=require('./fixtures/premiere-2k-workload-options.json');
const cards=new Map(run.cards.map(c=>[c.skuOver,c]));
test('saved Pavlodar Premiere: twenty comparisons have thirteen alternative workload profiles',()=>{
  const groups=representatives(run.selected,run.comparisons,cards,run.budget);
  const ids=groups.map(g=>g.option.id);
  assert.equal(groups.length,13);
  for(const id of ['c5','c19','c6','c4'])assert.ok(!ids.includes(id));
  assert.ok(ids.includes('c11')&&ids.includes('c1'));
  assert.equal(ids.filter(id=>['c7','c8','c9'].includes(id)).length,1);
});
test('offline Premiere audit keeps auxiliary price disputes but only publishes explicitly ranked useful options',async()=>{
  const parts=run.selected.parts;
  const pairs=run.comparisons.map(c=>({...c,validation:{...c,ok:true},changes:c.parts.flatMap(p=>{
    const card=cards.get(p.skuOver),selected=parts.find(q=>cards.get(q.skuOver).category===card.category);
    return selected&&selected.skuOver!==p.skuOver?[{category:card.category,selectedSku:selected.skuOver,alternativeSku:p.skuOver,
      selectedResources:cards.get(selected.skuOver).specifications,alternativeResources:card.specifications,selectedQuantity:selected.quantity,alternativeQuantity:p.quantity}]:[];
  })}));
  const audit=await auditDisputes({request:{budget:run.budget,variantCount:3,tasks:'Premiere 2K'},decision:{selectedParts:parts,selectedTotal:run.selected.total,comparisons:pairs},
    cards:run.cards,issues:pairs.map((c,index)=>({id:c.id,index,flags:[],delta:c.total-run.selected.total})),
    provider:async({input,schema})=>{
      const data=JSON.parse(input[0].content);assert.equal(data.disputes.length,20);
      assert.ok(!schema.properties.customerOffers.items.enum.includes('c5'));assert.deepEqual(schema.properties.c19.properties.mainPriority.enum,[null]);
      // Recorded tradeoffs; simulate the new ranked response without an AI call.
      const rows=Object.fromEntries(pairs.map(c=>[c.id,{verdict:'justified',reason:c.reason}]));
      for(const [id,priority] of [['c11','vram'],['c1','Процессоры']])Object.assign(rows[id],{mainPriority:priority,alternativePriority:'price',workloadValue:rows[id].reason});
      assert.equal(schema.properties.customerOffers.maxItems,13);
      assert.ok(schema.properties.c1.required.includes('customerDisposition'));
      // The independently approved reserve still fills an open slot when the ranking omits it.
      rows.c1.customerDisposition='offer';
      return {...rows,customerOffers:['c11']};
    }});
  assert.deepEqual(audit.customerOffers,['c11','c1']);assert.ok(audit.accepted);
});
test('audited enclosure and liquid cooling options require distinct recorded features',async()=>{
 const air='Кулеры для процессоров',liquid='Системы водяного / жидкостного охлаждения (СЖО)';
 const list=[['air',air,{}],['aio',liquid,{radiatorSizeMm:360}],['plain','Корпуса',{maxGpuLengthMm:340}],
  ['cosmetic','Корпуса',{maxGpuLengthMm:340}],['large','Корпуса',{maxGpuLengthMm:425}]]
  .map(([skuOver,category,specifications])=>({skuOver,category,specifications,name:skuOver}));
 const items=new Map(list.map(c=>[c.skuOver,c]));
 const parts=(...ids)=>ids.map(skuOver=>({skuOver,quantity:1}));
 const base=parts('air','plain');
 const options=[parts('aio','plain'),parts('air','large'),parts('air','cosmetic')].map((p,i)=>({parts:p,id:'c'+i,total:110+i,ok:true,warnings:[]}));
 const choices=representatives({parts:base},options,items,120);
 assert.deepEqual(choices.map(c=>c.axes),[['cooling'],['gpuRoom']]);
 const changes=(category,a,b)=>({category,selectedSku:a,alternativeSku:b,selectedResources:items.get(a)?.specifications||{},alternativeResources:items.get(b)?.specifications||{}});
 const pairs=options.map((v,i)=>({parts:v.parts,validation:v,changes:i===0?[changes(air,'air',null),changes(liquid,null,'aio')]:[changes('Корпуса','plain',v.parts[1].skuOver)]}));
 const decision={selectedParts:base,selectedTotal:100,comparisons:pairs};
 const issues=pairs.map((_,index)=>({id:'c'+index,index,flags:[]}));
 const audit=await auditDisputes({request:{variantCount:3,budget:120},decision,cards:list,issues,provider:async({schema})=>{
  assert.ok(schema.properties.c0.properties.alternativePriority.enum.includes('cooling'));
  assert.ok(schema.properties.c1.properties.alternativePriority.enum.includes('gpuRoom'));
  const offer=key=>({verdict:'justified',reason:'Проверено.',customerDisposition:'offer',mainPriority:'price',alternativePriority:key,workloadValue:'Учтено пожелание клиента.'});
  return {c0:offer('cooling'),c1:offer('gpuRoom'),c2:{verdict:'justified',reason:'Отличается только модель.'},customerOffers:['c1','c0']};
 }});
 assert.deepEqual(audit.customerOffers,['c1','c0']);
});
