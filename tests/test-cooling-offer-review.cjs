'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
const {createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
const {coolingOfferBoard,reviewOfferCooling}=require('../tools/cooling-offer-review.cjs');
const {air,liquid}=require('../tools/cooler-load-evidence.cjs');
const {fanCategory}=require('../tools/case-fan-options.cjs');

function fixture(coolingReserve=true,jointAir=false){
  const rows=createBuildFixture().getBuildCandidates().filter(r=>r.product.name!=='GeForce RTX 5060');
  const base=rows.find(r=>r.category===air);
  const spec=row=>row.component.facts.cpuCoolerSpecifications.value;
  spec(base).tdpW=105;
  const tight=structuredClone(base);
  tight.skuOver='tight';
  spec(tight).tdpW=90;
  const tested=structuredClone(base);
  tested.skuOver='tested';
  tested.product.manufacturer='ID-Cooling';
  tested.component.officialModel='SE-224-XTS Black';
  tested.offer.price+=2000;
  const aio=structuredClone(base);
  aio.skuOver='aio';
  aio.category=liquid;
  aio.offer.price+=5000;
  Object.assign(spec(aio),{tdpW:200,type:'aio',radiatorSizeMm:240,pumpConnectors:[{kind:'fan_pwm_4pin',count:1,current_a:0.3}]});
  const enclosure=structuredClone(rows.find(r=>r.category==='Корпуса'));
  enclosure.skuOver='case-with-radiator';
  enclosure.offer.price+=500;
  enclosure.component.facts.caseSpecifications.value.radiatorSupport=['top 240 mm'];
  const parts=rows.map(({skuOver})=>({skuOver,quantity:1}));
  if(jointAir){
    const caseSpecs=row=>row.component.facts.caseSpecifications.value;
    const original=rows.find(r=>r.category==='Корпуса');
    const height=caseSpecs(original).maxCpuCoolerHeightMm;
    spec(tested).dimensionsMm.heightMm=height+12;
    Object.assign(caseSpecs(original),{preinstalledFans:'Нет',fanMounts:['Front: 120 mm','Rear: 120 mm']});
    Object.assign(caseSpecs(enclosure),{maxCpuCoolerHeightMm:height+15,preinstalledFans:'Front: 2 x 120 mm; Rear: 1 x 120 mm'});
    rows.find(r=>r.category==='Материнские платы').component.facts.motherboardSpecifications.value.fanHeaders=2;
    rows.push({skuOver:'case-fan',category:fanCategory,product:{name:'120 mm fan'},offer:{price:1000,quantity:4,days:0},
      component:{facts:{caseFanSpecifications:{value:{size:'120 mm',connector:[{kind:'fan_pwm_4pin',count:1,current_a:0.2}]}}}}});
    parts.push({skuOver:'case-fan',quantity:2});
  }
  rows.push(tight,tested,aio,enclosure);
  const city='Павлодар',pickupBranch='PAV';
  const request={city,purpose:'Для игр',tasks:'Cyberpunk',budget:550000,cpu:'AMD',coolingReserve,partPreferences:{skus:{}}};
  const cat=createAiCatalogSession({organizationId:1,city,pickupBranch,request,localData:{getBuildCandidates:()=>rows}});
  const validate=parts=>cat.validate({snapshotId:cat.snapshotId,parts});
  return {cat,base,parts,validate,offer:validate(parts)};
}

test('borderline cooler passes ordinary compatibility but fails the reserve rule for a new quote',()=>{
  const {base,parts,validate,offer}=fixture();
  assert.equal(offer.coolingAssessment.reserve.requiredW,102);
  const swapped=parts.map(p=>p.skuOver===base.skuOver?{...p,skuOver:'tight'}:p);
  assert.equal(fixture(false).validate(swapped).ok,true);
  const tight=validate(swapped);
  assert.equal(tight.ok,false);
  assert.ok(tight.violations.some(x=>x.code==='cooling_reserve_insufficient'));
});

test('tested tower becomes a comparison when a compatible case replaces the original fans',()=>{
  const {cat,offer}=fixture(true,true);
  assert.ok(offer.ok);
  const cooling=coolingOfferBoard(cat,offer,offer.total+6000);
  const tower=cooling.options.find(o=>o.group==='verified_air');
  assert.ok(tower);
  assert.equal(tower.reserve.testedW,193);
  assert.ok(tower.added.some(p=>p.skuOver==='case-with-radiator'));
  assert.ok(tower.removed.some(p=>p.skuOver==='case-fan'&&p.quantity===2));
  assert.equal(tower.delta,500);
});

test('one selection and one independent audit compare each offer with the same CPU and GPU',async()=>{
  const {cat,parts,offer,validate}=fixture();
  const withMoreRam=validate(parts.map(p=>({ ...p,quantity:p.skuOver==='3'?2:1})));
  const calls=[];
  const review=await reviewOfferCooling({catalog:cat,offers:[offer,withMoreRam],ceiling:550000,
    select:async({input,schema})=>{
      calls.push('selection');
      const {boards}=JSON.parse(input[0].content);
      assert.equal(boards.length,2);
      for(const board of boards){
        const tested=board.options.find(o=>o.group==='verified_air');
        assert.ok(tested);
        assert.equal(tested.reserve.testedW,193);
        assert.equal(tested.delta,2000);
        const liquid=board.options.find(o=>o.group==='liquid');
        assert.equal(liquid.delta,5500);
        assert.ok(liquid.added.some(p=>p.skuOver==='case-with-radiator'));
        for(const option of board.options)
          assert.ok([...option.removed,...option.added].every(p=>![board.cpu.category,'Видеокарты'].includes(p.category)));
      }
      return Object.fromEntries(Object.keys(schema.properties).map(key=>[key,{recommend:true,reason:'Для проверки.'}]));
    },
    audit:async({input,schema})=>{
      calls.push('audit');
      const {proposed}=JSON.parse(input[0].content);
      const keys=Object.keys(schema.properties);
      assert.deepEqual(Object.keys(proposed),keys);
      return Object.fromEntries(keys.map(key=>[key,{justified:key.startsWith('o0'),reason:'Проверена доплата.'}]));
    }});
  assert.deepEqual(calls,['selection','audit']);
  assert.equal(review.status,'reviewed');
  assert.ok(review.approved.length>0);
  assert.ok(review.approved.every(r=>r.index===0));
});
