'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
const constraints=require('../tools/customer-constraints.cjs');
const {calculateAiBuildResponse}=require('../tools/ai-build-service.cjs');
const tasks='Системный блок для офиса. Intel Core i7, не менее 10 ядер; ОЗУ 16 ГБ; SSD 500 ГБ.';
const body={tasks,city:'Павлодар',purpose:'Для офиса',cpu:'Intel',budget:500000,
  conversation:[{role:'user',text:'Core i7 не менее 10ядр Озу 16гб ССД 500гб'}]};
const rules=constraints.fromRequest(body);
function sample(){
 const rows=createBuildFixture().getBuildCandidates().filter(r=>r.category!=='Видеокарты');
 const [cpu,board,ram,ssd]=rows;
 const name=(row,text)=>{row.product.name=row.component.officialModel=text;};
 const facts=r=>Object.values(r.component.facts)[0].value;
 name(cpu,'Intel Core i7-12700');cpu.product.manufacturer='Intel';
 Object.assign(facts(cpu),{socket:'LGA1700',cores:12,threads:20,maxTurboPowerW:180});
 name(board,'ASRock B760M PRO RS');Object.assign(facts(board),{socket:'LGA1700',chipset:'B760'});
 name(ram,'AMD R5516G5600U1S-UO');name(ssd,'Colorful CN600');facts(ssd).capacityGB=512;
 Object.assign(facts(rows.at(-1)),{mountingSockets:['LGA1700'],tdpW:260});
 const prices=[147508,75416,132420,41536,32631,26479,39322];
 rows.forEach((r,i)=>{r.offer.price=prices[i];});
 const cheap=structuredClone(cpu);name(cheap,'Intel Core i5-14400');facts(cheap).cores=10;
 cheap.skuOver=cheap.product.skuOver='99';cheap.offer.price=90975;
 rows.push(cheap);
 const branch={code:'PAV',source_label:'OVER PAV',city:body.city,name:'Shop',kind:'branch',active:true};
 const data={getBuildCandidates:()=>rows,getBranches:()=>[branch],getRules:()=>[],getRulesVersion:()=> 'v1',
   getOperations:()=>({branches:[branch],routes:[],version:1})};
 return {data,rows};
}
test('84: office hybrid prepares a qualifying i7 within budget, never the cheaper ten-core i5',()=>{
 const {data}=sample(),localData=constraints.restrict(data,rules);
 assert.deepEqual(rules.map(r=>r.minimum),[10,16,500]);
 const incomplete=constraints.fromRequest({...body,constraints:[{part:'cpu',minimum:10,model:''}]});
 assert.ok(!constraints.restrict(data,incomplete).getBuildCandidates().some(r=>r.skuOver==='99'));
 assert.ok(!localData.getBuildCandidates().some(r=>r.skuOver==='99'));
 const scope={city:body.city,pickupBranch:'PAV',organizationId:1,request:{...body,partPreferences:{skus:{},minMemoryGB:16}}};
 const cat=require('../tools/ai-catalog-session.cjs').createAiCatalogSession({...scope,localData});
 const start=require('../tools/hybrid/prepare.cjs').prepare({cat,localData,scope});
 assert.equal(start.options[0]?.total,495312);
 assert.ok(start.options.every(o=>o.parts.some(p=>p.skuOver==='1')));
});
test('84: simulated planner receives only eligible CPUs and publishes the verified total',async()=>{
 const {data,rows}=sample();
 const alt=structuredClone(rows.find(r=>r.category.startsWith('Твердотельные')));
 alt.skuOver=alt.product.skuOver='100';alt.product.name=alt.component.officialModel='Alternate 500 GB';
 alt.component.facts.solidStateDriveSpecifications.value.capacityGB=500;alt.offer.price-=3000;
 rows.push(alt);
 const providerFactory=mode=>async({input,schema})=>{
  const ctx=JSON.parse(input[0].content);
  if(ctx.boards)return Object.fromEntries(Object.keys(schema.properties).map(k=>[k,{[ctx.proposed?'justified':'recommend']:true,reason:'Проверено.'}]));
  if(mode.comparisonMode)return {choice:0,reason:'Подходит',findings:[{wish:'Core i7',priority:'required',interpretation:tasks,
   checks:Object.fromEntries(ctx.options.map((_,i)=>['v'+i,{status:'met',evidence:'i7-12700'}]))}]};
  if(mode.decisionAuditMode)return Object.fromEntries(Object.keys(schema.properties).map(k=>[k,k==='customerOffers'?[]:
   {verdict:'justified',reason:'Проверено',independentOfSharedParts:false,mainPriority:null,alternativePriority:null,
    customerDisposition:'exclude',exclusionBasis:'value',workloadValue:'Документы',customerExclusion:'Доплата не нужна'}]));
  const options=ctx.selectionOptions.options;
  assert.ok(options.every(o=>o.parts.every(p=>p.skuOver!=='99')));
  if(!ctx.finalReview)return {action:'select',arguments:JSON.stringify({parts:options[0].parts}),explanation:''};
  const reason='Учтены требования к процессору и объёму памяти.';
  return require('../tools/ai-selection-wire.cjs').selectionWire(ctx).decode({action:'choose',optionId:options[0].id,
   summary:reason,limitations:['Проверено на тестовом каталоге'],comparisons:options.slice(1).map(o=>({optionId:o.id,reason})),
   requiredComparisons:Object.fromEntries(ctx.comparisonRequirements.map(r=>[r.key,{optionId:r.optionIds[0],reason}]))});
 };
 const response=await calculateAiBuildResponse({...body,constraints:rules},{organizationId:1,loadData:async()=>data,hybrid:true,providerFactory});
 assert.equal(response.status,200,JSON.stringify(response.payload).slice(0,220));
 assert.equal(response.payload.build.total,495312);
 assert.match(response.payload.build.parts.find(p=>p.category==='Процессоры').name,/i7-12700/);
 assert.equal(response.payload.wishAudit.state,'reviewed');
});
test('84: no i7 means clarification before any paid request',async()=>{
 const {rows,data}=sample();rows.shift();
 const response=await calculateAiBuildResponse(body,{organizationId:1,initialData:data,providerFactory:()=>assert.fail()});
 assert.equal(response.payload.error,'requirements_unmet');
 assert.match(response.payload.reasons[0],/i7/);
});
test('84: exact i7-12700 does not admit KF, newer preferences and alternatives do not force i7',()=>{
 const {data,rows}=sample();
 rows[0].product.name=rows[0].component.officialModel='Intel Core i7-12700KF';
 const filtered=constraints.restrict(data,[{part:'cpu',model:'Core i7-12700',minimum:10}]);
 assert.ok(!filtered.getBuildCandidates().some(r=>r.category==='Процессоры'));
 assert.deepEqual(constraints.fromRequest({tasks:'Желательно Core i7 или Ryzen 7'}),[]);
});
test('cooling uses complete server facts even with clipped model text',()=>{
 const text=require('../tools/cooling-offer-review.cjs').customerReason({reserve:{basis:'rated_capacity',ratingW:180,requiredW:171},reason:'об'});
 assert.match(text,/180 Вт.*171 Вт.*9 Вт\.$/);
});
