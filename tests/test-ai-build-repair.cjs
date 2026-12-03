'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
const {createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
const {buildRepairOptions}=require('../tools/ai-build-repair.cjs');
function fixture(pinned=false){
 const rows=createBuildFixture().getBuildCandidates();
 const enclosure=rows.find(r=>r.category==='Корпуса');enclosure.component.facts.caseSpecifications.value.preinstalledFans='0';
 const replacement=structuredClone(enclosure);replacement.skuOver='factory-fans';replacement.product.name='Documented case with included fans';
 replacement.offer.price+=1000;replacement.component.facts.caseSpecifications.value.preinstalledFans='3 x 120 mm';rows.push(replacement);
 for(const row of rows.filter(r=>r.category==='Видеокарты'))row.component.facts.graphicsCardSpecifications.value.powerConnectors=[{kind:'pcie_8',count:1}];
 rows.find(r=>r.category==='Блоки питания').component.facts.powerSupplySpecifications.value.pcieConnectors=[{kind:'pcie_8',count:2,cables:2}];
 const request={city:'Павлодар',purpose:'Для игр',tasks:'Civilization V',budget:1000000,cpu:'На усмотрение специалиста',
  partPreferences:{skus:pinned?{'Корпуса':enclosure.skuOver}:{},gamingResolution:'1080p'}};
 const catalog=createAiCatalogSession({localData:{getBuildCandidates:()=>rows},organizationId:1,city:request.city,request});
 const selected=rows.filter(r=>r.skuOver!==replacement.skuOver&&r.component.officialModel!=='GPU B');
 const parts=selected.map(r=>({skuOver:r.skuOver,quantity:1})),cards=[];
 for(let i=0;i<parts.length;i+=8)cards.push(...catalog.details({skus:parts.slice(i,i+8).map(p=>p.skuOver)}).items);
 const validation=catalog.validate({snapshotId:catalog.snapshotId,parts});
 return {catalog,parts,cards,validation};
}
test('repair offers a fully validated case replacement without changing the selected CPU/GPU',()=>{
 const f=fixture(),before=JSON.stringify(f.parts);
 assert.ok(f.validation.violations.some(v=>v.code==='case_fans_required'));
 const options=buildRepairOptions(f);assert.ok(options.length>0);assert.ok(options.length<=4);
 const option=options.find(o=>o.candidateSku==='factory-fans');assert.ok(option);
 assert.equal(f.catalog.validate({snapshotId:f.catalog.snapshotId,parts:option.parts}).ok,true);
 assert.equal(JSON.stringify(f.parts),before);
 for(const p of f.parts.filter(p=>p.skuOver!==option.replacedSku))assert.ok(option.parts.some(o=>o.skuOver===p.skuOver&&o.quantity===p.quantity));
});
test('repair cannot override an explicitly pinned case to make validation pass',()=>{
 const f=fixture(true);assert.deepEqual(buildRepairOptions(f),[]);
});

test('creative build repairs a pinned empty case with priced and validated fans',()=>{
 const rows=createBuildFixture().getBuildCandidates().filter(r=>r.component.officialModel!=='GPU B');
 const row=cat=>rows.find(r=>r.category===cat);
 const box=row('Корпуса'),board=row('Материнские платы'),fan='Охлаждение для корпусов ПК';
 Object.assign(box.component.facts.caseSpecifications.value,{preinstalledFans:'Нет',fanMounts:['front: 3 x 120 mm','rear: 1 x 120 mm']});
 board.component.facts.motherboardSpecifications.value.fanHeaders=2;
 row('Видеокарты').component.facts.graphicsCardSpecifications.value.powerConnectors=[{kind:'pcie_8',count:1}];
 row('Блоки питания').component.facts.powerSupplySpecifications.value.pcieConnectors=[{kind:'pcie_8',count:2,cables:2}];
 const parts=rows.map(r=>({skuOver:r.skuOver,quantity:1}));
 const single={skuOver:'fan-120',category:fan,product:{name:'120 mm PWM'},offer:{price:1808,quantity:2,days:0,supplier:'OVER PAV'},
  component:{facts:{caseFanSpecifications:{value:{size:'120 mm',connector:[{kind:'fan_pwm_4pin',count:1,current_a:0.12}]}}}}};
 rows.push(single);
 const request={city:'Павлодар',purpose:'Для работы и творчества',tasks:'Premiere',budget:1000000,cpu:'AMD',partPreferences:{skus:{'Корпуса':box.skuOver}}};
 function repair(){
  const catalog=createAiCatalogSession({localData:{getBuildCandidates:()=>rows},organizationId:1,city:request.city,request});
  const cards=catalog.details({skus:parts.map(p=>p.skuOver)}).items;
  const check=pp=>catalog.validate({snapshotId:catalog.snapshotId,parts:pp}),validation=check(parts);
  return {check,validation,options:buildRepairOptions({catalog,parts,validation,cards})};
 }
 const f=repair();
 assert.ok(f.validation.violations.some(v=>v.code==='case_fans_required'));
 assert.ok(f.check(parts.concat({skuOver:single.skuOver,quantity:1})).violations.some(v=>v.code==='case_fans_required'));
 assert.equal(f.options.length,1);
 assert.deepEqual(f.options[0].parts,[...parts,{skuOver:single.skuOver,quantity:2}]);
 assert.equal(f.options[0].total,f.validation.total+3616);
 request.budget=f.options[0].total-1;assert.deepEqual(repair().options,[]);
 request.budget=1000000;single.offer.quantity=1;assert.deepEqual(repair().options,[]);
 single.product.name='120 mm PWM (2 шт)';single.component.facts.caseFanSpecifications.value.connector[0].count=2;
 const pack=repair();assert.equal(pack.options[0].parts.at(-1).quantity,1);
 assert.equal(pack.options[0].total,pack.validation.total+1808);
 box.component.facts.caseSpecifications.value.preinstalledFans='2 х 120 мм на передней панели';
 assert.equal(repair().validation.ok,true);
});
