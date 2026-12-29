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
 // Cheaper parts appear on the final stock refresh. The audit must see the new price.
 const extra=officeStock().rows.filter(r=>Number(r.skuOver)>=201);
 const fresh={...data,getBuildCandidates:()=>[...rows,...extra]};
 let audited=false;
 const retry=await calculateAiBuildResponse({...body,constraints:rules},{organizationId:1,initialData:data,
   loadData:async()=>fresh,hybrid:true,providerFactory:mode=>async args=>{
     const answer=await providerFactory(mode)(args);
     if(args.wishAudit){
       const options=JSON.parse(args.input[0].content).options;
       assert.equal(options[0].total,456595);
       audited=true;
       answer.choice=options.length-1;
     }
     return answer;
   }});
 assert.equal(retry.status,200,JSON.stringify(retry.payload).slice(0,240));
 assert.ok(audited);
 assert.equal(retry.payload.build.total,456595);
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

function officeStock(){
 const {rows,data}=sample();
 rows.pop();
 const add=(category,sku,price,name)=>{
   const r=structuredClone(rows.find(r=>r.category===category));
   r.skuOver=r.product.skuOver=sku;r.product.name=r.component.officialModel=name;
   r.offer.price=price;rows.push(r);
   return Object.values(r.component.facts)[0].value;
 };
 const board=add('Материнские платы','201',46982,'ASRock B760M-H2/M.2 DDR5');
 board.memorySlots=2;
 add('Материнские платы','202',35457,'H610M').chipset='H610';
 add('Корпуса','203',16196,'Huntkey G35 Black');
 add('Корпуса','204',9000,'Short').maxCpuCoolerHeightMm=120;
 return {rows,data};
}
test('84: local office quote uses the inexpensive compatible pair',()=>{
 const {data}=officeStock();
 const result=require('../tools/preview-app.cjs').calculateBuildResponse({...body,buildEngine:'local'},data);
 assert.equal(result.status,200,JSON.stringify(result.payload).slice(0,250));
 assert.equal(result.payload.build.total,456595);
});
test('84: optimize office pair together before wish audit, protect pinned parts and dates',async()=>{
 const {data,rows}=officeStock();
 const request={...body,partPreferences:{skus:{}}};
 const original=sample().rows.slice(0,-1).map(r=>({skuOver:r.skuOver,quantity:1}));
 const result=await calculateAiBuildResponse({...request,proposalParts:original},{organizationId:1,loadData:async()=>data,includeCaseOptions:false});
 assert.equal(result.status,200);
 const build=result.payload.build;
 assert.equal(build.total,495312);
 const menu=(extra={})=>require('../tools/case-quote-options.cjs').withCaseMenus([build],[{
   data,branch:data.getBranches()[0],scope:{city:body.city,organizationId:1,pickupBranch:'PAV',request:{...request,...extra}},optimizeOffice:true}])[0];
 const cheap=menu();
 assert.equal(cheap.total,456595);
 assert.equal(cheap.readyDate,build.readyDate);
 assert.equal(cheap.pickupOptions[0].total,cheap.total);
 assert.equal(cheap.caseAppearance.sku,'203');
 assert.equal(menu({tasks:'Нужен Wi-Fi'}).total,485029);
 assert.equal(menu({partPreferences:{skus:{'Корпуса':'8'}}}).total,466878);
 assert.equal(menu({manualEdit:true}).total,495312);
 assert.equal(menu({rankBy:['panoramic']}).total,466878);
 assert.equal(menu({tasks:'Нужна материнская плата с Wi-Fi и тихий корпус'}).total,495312);
 const box=rows.find(r=>r.skuOver==='203');
 Object.assign(box.offer,{local:false,days:5,supplier:'Warehouse'});
 const branch=data.getBranches()[0];
 data.getOperations=()=>({branches:[branch,{code:'WH',source_label:'Warehouse',kind:'warehouse',active:true,city:'Алматы'}],
  routes:[{from_branch:'WH',to_branch:'PAV',workdays:5}]});
 assert.equal(menu().total,466878);
 Object.assign(rows[0].offer,{local:false,days:5,supplier:'Warehouse'});
 const delayed=await calculateAiBuildResponse({...request,proposalParts:original},{organizationId:1,loadData:async()=>data,includeCaseOptions:false});
 assert.equal(delayed.status,200);
 Object.assign(build,delayed.payload.build);
 assert.equal(menu().total,456595);
});

test('85: live queue path ranks only verified options then independently audits all groups',async()=>{
 const {data,rows}=officeStock();
 const ssd=structuredClone(rows.find(r=>r.category.startsWith('Твердотельные')));
 ssd.skuOver=ssd.product.skuOver='222';ssd.offer.price=49000;
 ssd.component.facts.solidStateDriveSpecifications.value.capacityGB=1000;
 rows.push(ssd);
 const stages=[];
 let used=0;
 const providerFactory=()=>async args=>{
   const ctx=JSON.parse(args.input[0].content);
   if(ctx.products){
     stages.push('rank');
     assert.ok(ctx.options.length>=2);
     assert.ok(ctx.options.every(o=>o.total<=500000));
     return {order:[0,1]};
   }
   if(!args.wishAudit)throw Error('unexpected_call');
   stages.push('audit');
   assert.ok(ctx.options.every(o=>o.date&&o.total<=500000));
   return {choice:0,reason:'Подходит',findings:[{wish:'Core i7',priority:'required',interpretation:tasks,
    checks:Object.fromEntries(ctx.options.map((_,i)=>['v'+i,{status:'met',evidence:'i7-12700'}]))}]};
 };
 const run=(callsUsed=0)=>calculateAiBuildResponse({...body,queuePolicy:'ai_required',constraints:rules},
  {organizationId:1,loadData:async()=>data,hybrid:true,providerFactory,onCall:()=>used++,callsUsed});
 const response=await run();
 assert.deepEqual(stages,['rank','audit']);
 assert.equal(response.status,200,JSON.stringify(response.payload).slice(0,300));
 assert.equal(response.payload.wishAudit.state,'reviewed');
 assert.equal(response.payload.build.total,456595);
 assert.equal(response.payload.build.variants.length,1);
 assert.equal(used,2);
 const exhausted=await run(5);
 assert.equal(exhausted.status,200,JSON.stringify(exhausted.payload));
 assert.equal(exhausted.payload.build.catalogFallback,true);
 assert.match(exhausted.payload.build.parts.find(part=>part.category==='Процессоры').name,/Core i7/);
 assert.equal(exhausted.payload.calculationIssue.reason,'build_call_limit');
 assert.equal(used,2);
});
test('86: replace oversized PSU and audit 16/32 GB together even when AI ranks only one',async()=>{
 const {data,rows}=officeStock();
 const psu=rows.find(r=>r.category==='Блоки питания');
 const ram=rows.find(r=>r.category==='Оперативная память');
 ram.offer.price=56000;
 psu.offer.price=57907;
 psu.component.facts.powerSupplySpecifications.value.ratedPowerW=850;
 for(const [sku,watts,price] of [['351',350,2000],['352',550,18803]]){
   const r=structuredClone(psu);
   r.skuOver=r.product.skuOver=sku;
   r.offer.price=price;
   r.product.name=r.component.officialModel='Office '+watts+' W';
   r.component.facts.powerSupplySpecifications.value.ratedPowerW=watts;
   rows.push(r);
 }
 const pair=structuredClone(ram);
 pair.skuOver=pair.product.skuOver='353';
 pair.offer.price=52000;
 pair.component.facts.memorySpecifications.value.moduleCount=2;
 rows.push(pair);
 let calls=0;
 const providerFactory=()=>async args=>{
   calls++;
   const ctx=JSON.parse(args.input[0].content);
   if(ctx.products){
     assert.ok(ctx.options.every(o=>o.parts.some(([sku])=>sku==='352')));
     return {order:[0]};
   }
   assert.ok(args.wishAudit);
   return {choice:0,reason:'Подходит',findings:[{wish:'Core i7',priority:'required',interpretation:tasks,
    checks:Object.fromEntries(ctx.options.map((_,i)=>['v'+i,{status:'met',evidence:'i7-12700'}]))}]};
 };
 const response=await calculateAiBuildResponse({...body,queuePolicy:'ai_required',constraints:rules},
  {organizationId:1,loadData:async()=>data,hybrid:true,providerFactory});
 assert.equal(response.status,200,JSON.stringify(response.payload).slice(0,300));
 const b=response.payload.build;
 assert.equal(calls,2);
 assert.equal(b.variants?.length,1);
 assert.deepEqual([b,...b.variants].map(c=>c.parts.find(p=>p.category===ram.category).quantity),[1,2]);
 for(const c of [b,...b.variants]){
   assert.ok(c.total<=500000);
   assert.ok(b.readyDate);assert.equal(c.readyDate,b.readyDate);
   assert.ok(c.parts.some(p=>p.skuOver==='352'));
 }
});

test('87: polluted model field survives the dialogue and exact inventory checks',()=>{
 const bad={part:'cpu',model:'i7 не менее 10 ядер',minimum:10};
 const clean=constraints.fromRequest({...body,constraints:[bad]});
 assert.deepEqual(clean,[{part:'cpu',model:'i7',minimum:10}]);
 const {data,rows}=sample();
 const cpus=()=>constraints.restrict(data,clean).getBuildCandidates().filter(r=>r.category==='Процессоры');
 assert.deepEqual(cpus().map(r=>r.product.name),['Intel Core i7-12700']);
 rows[0].component.facts.processorSpecifications.value.cores=8;
 assert.equal(cpus().length,0);
});
test('87: split real catalogue dimensions without stripping SKU numbers or widening requirements',()=>{
 for(const [part,input,model,minimum] of [
   ['cpu','Core i7-14700KF (минимум 12 ядер)','Core i7-14700KF',12],
   ['cpu','Ryzen 7 7700, от 8 ядер','Ryzen 7 7700',8],
   ['gpu','RTX 5060 Ti с 16 ГБ видеопамяти','RTX 5060 Ti',16],
   ['ram','DDR5 не меньше 32GB','DDR5',32],
   ['psu','БП FSP от 650 Вт','FSP',650],
   ['ssd','SSD Kingston NV3 от 1 ТБ','Kingston NV3',1000],
   ['hdd','HDD 2TB','',2000],
   ['board','B760 не менее 4 слотов ОЗУ','B760',4],
   ['case','Корпус C3 от 320 мм для видеокарты','C3',320],
   ['cooler','Кулер для процессора AK620 TDP 180 Вт','AK620',180],
   ['fan','Вентилятор 120 мм','',120],
   ['aio','СЖО Arctic 360 мм','Arctic',360]
 ]){
   const got=constraints.normalize([{part,model:input,minimum:0}]);
   assert.deepEqual(got,[{part,model,minimum}],input);
   assert.deepEqual(constraints.normalize(got),got);
 }
 const cpu=model=>constraints.normalize([{part:'cpu',model,minimum:12}])[0];
 assert.equal(cpu('i7 минимум 10 ядер').minimum,12);
 assert.equal(cpu('i7 до 10 ядер').model,'i7 до 10 ядер');
 assert.equal(cpu('i7-12700KF').model,'i7-12700KF');
});

test('88: Bronze uses the whole budget independently for each RAM tier, never delaying delivery',async()=>{
 const {data,rows}=sample();
 const [cpu,board,ram,ssd,psu,box,cooler]=rows;
 ram.offer.price=56000;
 psu.offer.price=6883;
 const spec=r=>r.component.facts.powerSupplySpecifications.value;
 Object.assign(spec(psu),{ratedPowerW:400,efficiencyCertification:'80 PLUS Standard'});
 const seed={parts:[cpu,board,ram,ssd,psu,box,cooler].map(r=>({skuOver:r.skuOver,quantity:1}))};
 function add(sku,price,watts,grade){
   const r=structuredClone(psu);
   r.offer.price=price;
   r.skuOver=r.product.skuOver=sku;
   Object.assign(spec(r),{ratedPowerW:watts,efficiencyCertification:'80 PLUS '+grade});
   rows.push(r);return r;
 }
 const bronze=add('701',27644,400,'Bronze');
 add('702',30000,850,'Platinum');
 const office=require('../tools/office-review.cjs');
 const run=(budget,skus={})=>{
   const request={...body,budget,partPreferences:{skus,minMemoryGB:16}};
   const cat=require('../tools/ai-catalog-session.cjs').createAiCatalogSession({city:body.city,pickupBranch:'PAV',organizationId:1,request,localData:data});
   return office.officeCandidates(request,[seed],cat,rows);
 };
 const power=c=>c.parts.find(p=>p.category===psu.category).skuOver;
 const full=run(500000);
 assert.deepEqual(full.map(power),['701','701']);
 const limit=full[1].total-1;
 const tight=run(limit);
 assert.deepEqual(tight.map(power),['701',psu.skuOver]);
 assert.equal(tight[1].parts.find(p=>p.category===ram.category).quantity,2);
 assert.equal((await office.choose({candidates:tight,rows,request:body,invoke:async()=>({order:[0]})})).length,2);
 assert.equal(power(run(full[0].total)[0]),'701');
 assert.equal(power(run(full[0].total-1)[0]),psu.skuOver);
 assert.equal(power(run(500000,{[psu.category]:psu.skuOver})[0]),psu.skuOver);
 const branch=data.getBranches()[0];
 data.getOperations=()=>({branches:[branch,{code:'WH',source_label:'Warehouse',kind:'warehouse',active:true,city:'Алматы'}],
   routes:[{from_branch:'WH',to_branch:'PAV',workdays:5}]});
 Object.assign(bronze.offer,{local:false,days:5,supplier:'Warehouse'});
 assert.equal(power(run(500000)[0]),psu.skuOver);
 Object.assign(cpu.offer,{local:false,days:5,supplier:'Warehouse'});
 assert.equal(power(run(500000)[0]),'701');
});
