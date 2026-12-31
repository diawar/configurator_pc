'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
const {calculateAiBuildResponse}=require('../tools/ai-build-service.cjs');
const {createChatService}=require('../tools/corelab-ai.cjs');
const {downloadOrderPdf}=require('../tools/order-checkout.cjs');
const {fanCategory}=require('../tools/case-fan-options.cjs');
const {caseAppearance}=require('../tools/case-quote-options.cjs');
const {distinctCaseQuotes}=require('../app/quote-part-order.js');

test('minimum gaming quotes include separate fan cost in both engines',async()=>{
  const {request,context}=fixture();
  const rows=context.initialData.getBuildCandidates();
  const box=rows.find(r=>r.skuOver==='8');
  box.component.facts.caseSpecifications.value.sidePanel='Сталь';
  const glass=rows.find(r=>r.skuOver==='glass');
  glass.offer={...box.offer,price:box.offer.price+8000};
  rows.splice(0,rows.length,...rows.filter(r=>r.category!=='Корпуса'||r===box||r===glass));
  const body={...request,budget:null,partPreferences:{skus:{},minimumCost:true}};
  const local=await require('../tools/preview-app.cjs').calculateLocalBuildResponse({...body,buildEngine:'local'},context.initialData,undefined,1);
  const ai=await calculateAiBuildResponse(body,{...context,includeCaseOptions:true});
  for(const result of [local,ai]){
    assert.equal(result.status,200,result.payload.error);
    const build=result.payload.build;
    assert.equal(build.caseAppearance.sku,'8');
    assert.equal(build.caseOptions?.[0].caseAppearance.sku,'glass');
    assert.equal(build.caseOptions[0].total-build.total,4000);
  }
});

function fixture(){
  const city='Павлодар';
  const branch={code:'PAV',name:'Павлодар',source_label:'OVER PAV',city,kind:'branch',active:true};
  const stock={code:'STOCK',name:'Склад',source_label:'Склад',city:'Алматы',kind:'warehouse',active:true};
  const rows=createBuildFixture().getBuildCandidates().filter(r=>r.skuOver!=='4');
  rows.find(r=>r.skuOver==='2').component.facts.motherboardSpecifications.value.fanHeaders=2;
  const baseCase=rows.find(r=>r.skuOver==='8');
  Object.assign(baseCase.component.facts.caseSpecifications.value,{frontPanel:'Сетка',sidePanel:'Стекло',
    widthMm:210,heightMm:450,depthMm:425,preinstalledFans:'Нет',fanMounts:['Front: 120 mm','Rear: 120 mm']});
  function enclosure(skuOver,price,spec){
    const row=structuredClone(baseCase);
    row.skuOver=skuOver;row.product.name=skuOver;
    row.offer={...row.offer,price,days:5,local:false,supplier:'Склад'};
    Object.assign(row.component.facts.caseSpecifications.value,spec);
    rows.push(row);
  }
  const panoramic={frontPanel:'Стекло',sidePanel:'Стекло',preinstalledFans:'Side: 2 x 120 mm; Rear: 1 x 120 mm'};
  enclosure('glass',45000,panoramic);
  enclosure('white-mesh',42000,{color:'Белый'});
  enclosure('white-glass',40000,{...panoramic,color:'Белый'});
  enclosure('case-with-white-label',38000,panoramic);
  rows.at(-1).product.name='Example Gaming WH';
  enclosure('case-with-white-article',38000,panoramic);
  rows.at(-1).product.article='Gamma-C52-WHD000XX-GL';
  enclosure('too-short',22000,{...panoramic,maxGpuLengthMm:220});
  enclosure('over-budget',90000,{...panoramic,widthMm:180,heightMm:380,depthMm:350});
  enclosure('unknown-style',23000,{frontPanel:undefined,sidePanel:undefined});
  rows.push({skuOver:'fan',category:fanCategory,product:{skuOver:'fan',name:'120 mm fan'},
    offer:{price:2000,quantity:10,days:0,supplier:'OVER PAV',local:true},
    component:{officialModel:'120mm',facts:{caseFanSpecifications:{value:{size:'120 mm',
      connector:[{kind:'fan_pwm_4pin',count:1,current_a:0.2}]}}}}});
  const localData={getBuildCandidates:()=>rows,getBranches:()=>[branch],getRules:()=>[],
    getRulesVersion:()=> 'v1',getOperations:()=>({branches:[branch,stock],routes:[{from_branch:'STOCK',to_branch:'PAV',workdays:5}]})};
  const request={city,purpose:'Для игр',tasks:'Cyberpunk 2077',cpu:'AMD',budget:555000,partPreferences:{skus:{}}};
  const proposalParts=['1','2','3','9','5','6','7','8','fan'].map(skuOver=>({skuOver,quantity:['3','fan'].includes(skuOver)?2:1}));
  const context={organizationId:1,initialData:localData,loadData:async()=>localData,
    providerFactory:()=>assert.fail('The offline case switch must not call an AI provider')};
  return {request,proposalParts,context};
}

test('every case gets its own compatible, timely upgrade checked on a complete build',async()=>{
  const {request,proposalParts,context}=fixture();
  const rows=context.initialData.getBuildCandidates();
  const base=rows.find(row=>row.skuOver==='3');
  Object.assign(base.component.facts.memorySpecifications.value,{speedMTs:5200,timings:'CL42'});
  const add=(id,type,price)=>{
    const row=structuredClone(base);
    row.skuOver=row.product.skuOver=row.product.name=id;
    Object.assign(row.component.facts.memorySpecifications.value,{memoryType:type,timings:'CL32'});
    row.offer.price=price;
    rows.push(row);
  };
  add('wrong-ddr','DDR4',40100);
  add('fast-ram','DDR5',41000);
  const output=await calculateAiBuildResponse({...request,proposalParts},{...context,includeCaseOptions:true});
  assert.equal(output.status,200);
  const main=output.payload.build;
  assert.ok(main.consultantPoints.length);
  assert.equal(main.suggestedUpgrade?.skuOver,'fast-ram');
  for(const offer of [main,...(main.caseOptions||[])]){
    if(offer.total+2000>request.budget)assert.equal(offer.suggestedUpgrade,undefined);
    else{
      assert.equal(offer.suggestedUpgrade.total,offer.total+2000);
      assert.equal(offer.suggestedUpgrade.quantity,2);
      assert.ok(offer.suggestedUpgrade.readyDate<=offer.readyDate);
    }
  }
});
test('ordinary quotes prefer whole-build readiness and use cheaper non-blocking shipments in both modes',async()=>{
  const {request,context}=fixture();
  const base=context.initialData;
  const rows=base.getBuildCandidates().filter(row=>
    (row.category!=='Корпуса'||row.skuOver==='8')&&row.category!==fanCategory);
  rows.find(row=>row.skuOver==='8').component.facts.caseSpecifications.value.preinstalledFans='Front: 1 x 120 mm; Rear: 1 x 120 mm';
  const local=base.getBranches()[0];
  const source=(code,workdays)=>({code,workdays,city:'Алматы',kind:'warehouse',active:true,weekly_days_off:[]});
  const warehouses=[source('FAST',1),source('BY_GPU',2),source('LATER',5)];
  const operations={assembly_workdays:1,branches:[{...local,weekly_days_off:[]},...warehouses],
    routes:warehouses.map(({code,workdays})=>({from_branch:code,to_branch:local.code,workdays}))};
  const offers=structuredClone(rows);
  const supply=(sku,code,price,quantity)=>{
    const original=offers.find(row=>row.skuOver===sku);
    const row=structuredClone(original);
    row.offer={price,quantity,days:warehouses.find(w=>w.code===code).workdays,supplier:code,local:false};
    offers.push(row);
  };
  for(const [sku,price] of [['5',250000],['8',30000],['3',40000]]){
    const row=offers.find(r=>r.skuOver===sku);
    Object.assign(row.offer,{supplier:sku==='5'?'BY_GPU':'FAST',days:sku==='5'?2:1,local:false,
      price:sku==='8'?35000:price,quantity:sku==='3'?1:10});
  }
  supply('5','LATER',240000,10);
  supply('8','BY_GPU',30000,10);
  supply('3','BY_GPU',42000,2);
  const data={...base,getOperations:()=>operations,getBuildCandidates(_city,_branch,{allOffers=false}={}){
    return allOffers?offers:offers.filter(row=>row.offer.supplier!=='LATER'&&!(
      row.offer.supplier==='BY_GPU'&&['3','8'].includes(row.skuOver)));
  }};
  const {calculateLocalBuildResponse}=require('../tools/preview-app.cjs');
  const cfg={...context,initialData:data,loadData:async()=>data,hybrid:true};
  const body={...request,budget:550000,partPreferences:{skus:{'Видеокарты':'5','Корпуса':'8'}}};
  let observedReadyBy;
  const providerFactory=()=>async({input})=>{
    const state=JSON.parse(input[0].content);
    observedReadyBy=state.request.deliveryPriority.readyBy;
    throw Error('ai_daily_limit');
  };
  const localQuote=await calculateLocalBuildResponse({...body,buildEngine:'local'},data,undefined,1);
  const aiQuote=await calculateAiBuildResponse(body,{...cfg,providerFactory});
  for(const quote of [localQuote,aiQuote]){
    assert.equal(quote.status,200,JSON.stringify(quote.payload));
    const build=quote.payload.build;
    const parts=new Map(build.parts.map(part=>[part.skuOver,part]));
    assert.equal(parts.get('5').price,250000);
    assert.equal(parts.get('8').price,30000);
    assert.equal(parts.get('3').price,84000);
    assert.equal(build.readyDate,build.deliveryPriority.readyBy);
    assert.ok(build.total<=body.budget);
    const checkout=await calculateAiBuildResponse({...body,pickupBranch:local.code,proposalParts:build.parts},
      {...cfg,referenceBuild:build});
    assert.equal(checkout.status,200,JSON.stringify(checkout.payload));
    assert.equal(checkout.payload.build.total,build.total);
    assert.equal(checkout.payload.build.readyDate,build.readyDate);
  }
  assert.equal(observedReadyBy,localQuote.payload.build.readyDate);
  const later=await calculateLocalBuildResponse({...body,buildEngine:'local',budget:525000},data,undefined,1);
  assert.equal(later.status,200,JSON.stringify(later.payload));
  assert.equal(later.payload.build.parts.find(part=>part.skuOver==='5').price,240000);
  assert.ok(later.payload.build.readyDate>localQuote.payload.build.readyDate);
});

test('a same-date case upgrade is optional and only recommended for gaming and creative PCs with a GPU',async()=>{
  const {request,proposalParts,context}=fixture();
  const data=context.initialData;
  const rows=data.getBuildCandidates().filter(row=>row.category!=='Корпуса'||row.skuOver==='8');
  const base=rows.find(row=>row.skuOver==='8');
  Object.assign(base.component.facts.caseSpecifications.value,{frontPanel:'Стекло',sidePanel:'Стекло',
    preinstalledFans:'Front: 1 x 120 mm; Rear: 1 x 120 mm',frontUsbHeaders:[]});
  function add(sku,price,properties,late=false){
    const row=structuredClone(base);
    row.skuOver=row.product.skuOver=sku;
    row.product.name=sku;
    Object.assign(row.component.facts.caseSpecifications.value,properties);
    row.offer={...row.offer,price,...(late?{days:5,supplier:'Склад',local:false}:{})};
    rows.push(row);
  }
  const cooling={frontPanel:'Сетка',preinstalledFans:'Front: 2 x 120 mm; Rear: 1 x 120 mm'};
  add('cosmetic-case',31000,{sidePanel:'Сплошная'});
  add('incompatible-case',32000,{...cooling,maxGpuLengthMm:200});
  add('late-upgrade',33000,cooling,true);
  add('case-upgrade',36000,{...cooling,driveBays35:3});
  add('over-ceiling-upgrade',57000,cooling);
  const parts=proposalParts.filter(p=>p.skuOver!=='fan');
  const primary=await calculateAiBuildResponse({...request,proposalParts:parts},{
    ...context,initialData:{...data,getBuildCandidates:()=>rows},
    loadData:async()=>({...data,getBuildCandidates:()=>rows}),includeCaseOptions:true
  });
  assert.equal(primary.status,200,JSON.stringify(primary.payload));
  const main=primary.payload.build;
  assert.equal(main.caseAppearance.sku,'8');
  const upgrades=main.caseOptions.filter(option=>option.caseUpgradeBenefits);
  assert.deepEqual(upgrades.map(option=>option.caseAppearance.sku),['case-upgrade']);
  const [upgrade]=upgrades;
  assert.equal(upgrade.total-main.total,6000);
  assert.ok(upgrade.total<=request.budget);
  assert.equal(upgrade.readyDate,main.readyDate);
  assert.deepEqual(upgrade.caseUpgradeBenefits,['Вентиляторов в сборке — 3 вместо 2','Сетчатая передняя панель']);
  const fixed=quote=>quote.parts.filter(part=>part.category!=='Корпуса');
  assert.deepEqual(fixed(upgrade),fixed(main));
  const second={...main,parts:main.parts.map(part=>part.category==='Процессоры'?{...part,skuOver:'second-cpu'}:part),
    caseOptions:[]};
  assert.equal(distinctCaseQuotes([{...main,caseOptions:[upgrade]},second])[0].quote.caseAppearance.sku,'8');
  assert.equal(distinctCaseQuotes([main],{0:'case-upgrade'})[0].quote.caseAppearance.sku,'case-upgrade');

  const localData={...data,getBuildCandidates:()=>rows};
  const checkout=await calculateAiBuildResponse({...request,pickupBranch:data.getBranches()[0].code,proposalParts:upgrade.parts},
    {...context,initialData:localData,loadData:async()=>localData,referenceBuild:main});
  assert.equal(checkout.status,200,JSON.stringify(checkout.payload));
  assert.equal(checkout.payload.build.caseAppearance.sku,'case-upgrade');
  assert.equal(checkout.payload.build.total,upgrade.total);
  assert.equal(checkout.payload.build.readyDate,main.readyDate);
  for(const [purpose,discrete,shouldRecommend] of [
    ['Для работы и творчества',true,true],['Для работы и творчества',false,false],['Для офиса',false,false]
  ]){
    const response=await calculateAiBuildResponse({...request,purpose,tasks:'Документы',partPreferences:{skus:{},includeGpu:discrete},
      proposalParts:discrete?parts:parts.filter(p=>p.skuOver!=='5')},
      {...context,initialData:localData,loadData:async()=>localData,includeCaseOptions:true});
    assert.equal(response.status,200,JSON.stringify(response.payload));
    const marked=response.payload.build.caseOptions?.find(option=>option.caseUpgradeBenefits);
    assert.equal(Boolean(marked),shouldRecommend);
    if(marked)assert.match(marked.caseUpgradeBenefits.join(' '),/Отсеков 3,5″ — до 3 вместо 1/);
  }
});

test('automatic gaming and discrete creative defaults improve a single-fan case without compromising parts or pickup',async()=>{
 const {request,proposalParts,context}=fixture();
 const {withCaseMenus}=require('../tools/case-quote-options.cjs');
 const data=context.initialData,branch=data.getBranches()[0];
 const rows=data.getBuildCandidates().filter(r=>r.category!=='Корпуса'||r.skuOver==='8');
 const simple=rows.find(r=>r.skuOver==='8');
 Object.assign(simple.component.facts.caseSpecifications.value,{frontPanel:'Комбинированная',preinstalledFans:'Спереди: 1 × 120 мм Blue LED'});
 function add(sku,price,spec={},late=false){
  const r=structuredClone(simple);
  r.skuOver=r.product.skuOver=sku;
  r.product.name=sku;
  Object.assign(r.component.facts.caseSpecifications.value,{frontPanel:'Стекло',
    preinstalledFans:'сверху: 2 × 120 мм ARGB; сбоку: 2 × 120 мм ARGB; сзади: 1 × 120 мм ARGB',...spec});
  Object.assign(r.offer,{price,...(late?{days:5,supplier:'Склад',local:false}:{})});
  rows.push(r);
 }
 add('late',31000,{},true);
 add('short',32000,{maxGpuLengthMm:120});
 add('one-side',33000,{preinstalledFans:'Front: 3 x 120 mm'});
 add('panorama',34000);
 add('mesh',36000,{frontPanel:'Сетка',preinstalledFans:'Front: 2 x 120 mm; Rear: 1 x 120 mm'});
 const localData={...data,getBuildCandidates:()=>rows};
 const parts=proposalParts.filter(p=>p.skuOver!=='fan');
 const result=await calculateAiBuildResponse({...request,proposalParts:parts},{...context,initialData:localData,loadData:async()=>localData,includeCaseOptions:true});
 assert.equal(result.status,200);
 const base=result.payload.build;
 assert.equal(base.caseAppearance.sku,'8');
 const menus=(overrides={},opts={},req={})=>withCaseMenus([{...base,...overrides}],
   [{scope:{organizationId:1,city:request.city,pickupBranch:branch.code,request:{...request,...req}},data:localData,branch,preferCooling:true,...opts}])[0];
 const main=menus();
 assert.equal(main.caseAppearance.sku,'panorama');
 assert.equal(main.total,base.total+4000);
 assert.equal(main.readyDate,base.readyDate);
 assert.equal(main.caseAppearance.preferredCooling,true);
 const fixed=b=>b.parts.filter(p=>p.category!=='Корпуса').map(p=>[p.skuOver,p.quantity]).sort();
 assert.deepEqual(fixed(main),fixed(base));
 assert.deepEqual(main.caseOptions.map(o=>o.caseAppearance.sku),['mesh','8']);
 assert.equal(menus({purpose:'Для работы и творчества'}).caseAppearance.sku,'panorama');
 assert.equal(menus({purpose:'Для офиса'}).caseAppearance.sku,'8');
 assert.equal(menus({effectiveBudget:base.total+3999}).caseAppearance.sku,'8');
 assert.equal(menus({manualEdit:true}).caseAppearance.sku,'8');
 assert.equal(menus({},{preserveCase:true}).caseAppearance.sku,'8');
 assert.equal(menus({},{},{partPreferences:{skus:{'Корпуса':'8'}}}).caseAppearance.sku,'8');
 assert.equal(menus({},{},{rankBy:['mesh']}).caseAppearance.sku,'mesh');
 const {review}=require('../tools/customer-wishes.cjs');
 const audit=async mismatch=>{
  const offers=[structuredClone(main)];
  await review({offers,rows,request,conversation:[{role:'user',text:'Для игр'}],
   provider:async({input})=>{
    const options=JSON.parse(input[0].content).options,choice=options.findIndex(o=>o.case.sku==='8');
    return {choice,reason:'Выбор',findings:[{wish:'Стиль',priority:'required',interpretation:'Стиль',
     checks:Object.fromEntries(options.map((o,i)=>['v'+i,{status:mismatch&&choice!==i?'unmet':'met',evidence:'Проверено'}]))}]};
   }});
  return offers[0].caseAppearance.sku;
 };
 assert.equal(await audit(false),'panorama');
 assert.equal(await audit(true),'8');
 // A closed case is justified by a significant saving or a minimum-price request.
 Object.assign(simple.component.facts.caseSpecifications.value,{sidePanel:'Сталь'});
 assert.equal(menus().caseAppearance.sku,'panorama');
 const minimum={partPreferences:{minimumCost:true,skus:{}},priceSearch:{customerLimit:null},budget:base.total};
 const low=menus({budget:base.total,effectiveBudget:base.total},{},minimum);
 assert.equal(low.caseAppearance.sku,'8');
 assert.equal(low.caseOptions[0].total-base.total,3000);
 assert.equal(low.caseOptions[0].budget,low.caseOptions[0].total);
 const capped=menus({budget:base.total,effectiveBudget:base.total},{},{...minimum,priceSearch:{customerLimit:base.total}});
 assert.equal(capped.caseOptions,undefined);
 for(const row of rows)if(['panorama','mesh','one-side'].includes(row.skuOver))row.offer.price+=16000;
 assert.equal(menus().caseAppearance.sku,'8');
});

test('deadline preview offers the next verified date when the branch cannot build today',async()=>{
  const {request,proposalParts,context}=fixture();
  const initial=await calculateAiBuildResponse({...request,proposalParts},context);
  assert.equal(initial.status,200,JSON.stringify(initial.payload));
  const original=initial.payload.build;
  const today=require('../tools/branch-calendar.cjs').calendarDate(new Date().toISOString());
  const output=await calculateAiBuildResponse({...request,deliveryDeadline:today,selectedVariant:0,variantQuoteDate:original.createdAt},
    {...context,referenceBuild:original});
  assert.equal(output.status,200,JSON.stringify(output.payload));
  assert.equal(output.payload.replacement.deliveryDeadline,today);
  assert.ok(output.payload.build.readyDate>today);
  assert.equal(output.payload.build.city,request.city);
  assert.ok(output.payload.build.total<=request.budget);
});

test('catalogue previews apply storage, RAM and per-part price together and support adding or removing parts',async()=>{
  const {request,proposalParts,context}=fixture();
  request.purpose='Для офиса';request.tasks='Документы';request.budget=650000;
  const rows=context.initialData.getBuildCandidates();
  const bySku=sku=>rows.find(row=>row.skuOver===sku);
  bySku('8').component.facts.caseSpecifications.value.preinstalledFans='Front: 1 x 120 mm';
  const board=bySku('2').component.facts.motherboardSpecifications.value;
  board.m2Interfaces=['M2_1 PCIe 2280','M2_2 PCIe 2280'];
  const drive=structuredClone(bySku('6'));
  drive.skuOver='ssd-2tb';drive.product.name='NVMe на 2 ТБ';drive.offer.price=34000;
  drive.component.facts.solidStateDriveSpecifications.value.capacityGB=2048;
  rows.push(drive,{...structuredClone(drive),skuOver:'ssd-too-expensive',offer:{...drive.offer,price:45000}});
  const hdd='Жесткие диски 3.5" (для ПК)',ssd='Твердотельные диски (SSD)';
  rows.push({skuOver:'hdd',category:hdd,product:{name:'HDD на 2 ТБ'},offer:{...drive.offer,price:30000},
    component:{facts:{hardDriveSpecifications:{value:{capacityGB:2000,formFactor:'3.5',interface:'SATA',connection:'SATA'}}}}});
  const first=await calculateAiBuildResponse({...request,proposalParts:proposalParts.filter(p=>!['5','fan'].includes(p.skuOver))
    .map(p=>p.skuOver==='3'?{...p,quantity:1}:p)},context);
  assert.equal(first.status,200,JSON.stringify(first.payload));
  const original=first.payload.build;
  const preview=(changeRequest,build=original,partPreferences=request.partPreferences,deliveryDeadline)=>calculateAiBuildResponse({
    ...request,partPreferences,changeRequest,deliveryDeadline,previewReplacement:true,selectedVariant:0,variantQuoteDate:build.createdAt},
    {...context,referenceBuild:build});
  const together=await preview('SSD 2 ТБ до 35 тысяч и 32 ГБ ОЗУ');
  assert.equal(together.status,200,JSON.stringify(together.payload));
  assert.equal(together.payload.build.budget,650000);
  assert.equal(together.payload.build.parts.find(p=>p.category===ssd).skuOver,'ssd-2tb');
  assert.equal(together.payload.build.parts.find(p=>p.skuOver==='3').quantity,2);
  assert.equal(together.payload.partPreferences.partPriceLimits[ssd],35000);
  for(const [command,sku] of [['Добавь HDD на 2 ТБ','hdd'],['Добавь видеокарту','5'],['Добавь корпусные вентиляторы','fan']]){
    const result=await preview(command);
    assert.equal(result.status,200,JSON.stringify(result.payload));
    assert.ok(result.payload.build.parts.some(p=>p.skuOver===sku));
    if(sku==='hdd'){
      const removed=await preview('Убери HDD',result.payload.build,result.payload.partPreferences);
      assert.equal(removed.status,200,JSON.stringify(removed.payload));
      assert.ok(removed.payload.build.parts.every(p=>p.skuOver!=='hdd'));
    }
  }
  const second=await preview('Добавь второй SSD на 2 ТБ');
  assert.equal(second.status,200,JSON.stringify(second.payload));
  assert.deepEqual(second.payload.build.parts.filter(p=>p.category===ssd).map(p=>p.skuOver),['6','ssd-2tb']);
  const twoIdentical=await preview('Можно два SSD по 2 ТБ?');
  assert.equal(twoIdentical.status,200,JSON.stringify(twoIdentical.payload));
  assert.equal(twoIdentical.payload.build.parts.find(p=>p.skuOver==='ssd-2tb').quantity,2);
  const confirmed=await calculateAiBuildResponse({...request,partPreferences:twoIdentical.payload.partPreferences,
    proposalParts:twoIdentical.payload.build.parts.map(({skuOver,quantity})=>({skuOver,quantity}))},context);
  assert.equal(confirmed.status,200,JSON.stringify(confirmed.payload));

  const today=require('../tools/branch-calendar.cjs').calendarDate(new Date().toISOString());
  const dated=await preview('Поменяй корпус',original,request.partPreferences,today);
  assert.equal(dated.status,200,JSON.stringify(dated.payload));
  assert.equal(dated.payload.replacement.deliveryDeadline,today);
  assert.notEqual(dated.payload.build.caseAppearance?.sku,original.caseAppearance.sku);
  assert.deepEqual(dated.payload.build.parts.filter(p=>p.category!=='Корпуса').map(p=>p.skuOver).sort(),
    original.parts.filter(p=>p.category!=='Корпуса').map(p=>p.skuOver).sort());
  assert.ok(dated.payload.build.readyDate>=today);

  board.m2Interfaces=['M2_1 PCIe 2280','M2_2 PCIe 2230'];
  const missingMount=await preview('Добавь второй SSD на 2 ТБ');
  assert.equal(missingMount.status,422);
  assert.equal(missingMount.payload.error,'replacement_no_fit');
});

test('a cheaper graphics card for a gaming build retains benchmarked gaming performance',async()=>{
  const {request,proposalParts,context}=fixture();
  const rows=context.initialData.getBuildCandidates();
  const modern=createBuildFixture().getBuildCandidates().find(row=>row.skuOver==='4');
  const obsolete=structuredClone(modern);
  obsolete.skuOver='gt-210';obsolete.product.name='GeForce GT 210';obsolete.offer.price=10000;
  Object.assign(obsolete.component.facts.graphicsCardSpecifications.value,{gpu:'GeForce GT 210',memoryGB:1});
  rows.push(modern,obsolete);
  const initial=await calculateAiBuildResponse({...request,proposalParts},context);
  assert.equal(initial.status,200,JSON.stringify(initial.payload));
  const build=initial.payload.build;
  const result=await calculateAiBuildResponse({...request,previewReplacement:true,selectedVariant:0,
    changeRequest:'Видеокарту дешевле',variantQuoteDate:build.createdAt},{...context,referenceBuild:build});
  assert.equal(result.status,200,JSON.stringify(result.payload));
  assert.equal(result.payload.build.parts.find(part=>part.category==='Видеокарты').skuOver,'4');
});

test('daily planner quota switches to a verified catalog quote without requesting an AI audit',async()=>{
  const {request,context}=fixture();
  for(const providerError of ['ai_daily_limit','ai_cooldown']){
    const progress=[];
    const result=await calculateAiBuildResponse(request,{...context,hybrid:true,onCheckpoint(){},
      onProgress:event=>progress.push(event),providerFactory:({decisionAuditMode})=>async()=>{
        assert.ok(!decisionAuditMode);
        throw Error(providerError);
      }});
    assert.equal(result.status,200,JSON.stringify(result.payload));
    assert.equal(result.payload.build.catalogFallback,true);
    assert.ok(result.payload.build.total<=request.budget);
    assert.ok(progress.some(event=>event.phase==='catalog_fallback'&&event.catalogFallback));
  }
  const knownLimit=await calculateAiBuildResponse({...request,catalogOnly:true},{...context,hybrid:true});
  assert.equal(knownLimit.status,200,JSON.stringify(knownLimit.payload));
  assert.equal(knownLimit.payload.build.catalogFallback,true);
});

test('catalog-only builds give up to three configurations with the same pinned case and a factual comparison',async()=>{
  const {request,context}=fixture();
  const rows=context.initialData.getBuildCandidates();
  for(const [source,sku,key,capacity,price] of [
    ['6','larger-ssd','solidStateDriveSpecifications',2000,41000],
    ['3','larger-ram','memorySpecifications',32,51000],
    ['6','expensive-ssd','solidStateDriveSpecifications',8000,900000],
  ]){
    const row=structuredClone(rows.find(p=>p.skuOver===source));
    row.skuOver=sku;
    row.product={...row.product,skuOver:sku,name:sku};
    row.component.facts[key].value.capacityGB=capacity;
    row.offer.price=price;
    rows.push(row);
  }
  const pinned={'Корпуса':'8','Видеокарты':'5'};
  const body={...request,budget:590000,partPreferences:{skus:pinned}};
  const result=await calculateAiBuildResponse({...body,catalogOnly:true},{...context,hybrid:true});
  assert.equal(result.status,200,JSON.stringify(result.payload));
  const build=result.payload.build;
  const offers=[build,...build.variants];
  assert.equal(offers.length,3);
  assert.equal(distinctCaseQuotes(offers).length,3);
  const resources=new Set(offers.map(quote=>JSON.stringify(quote.parts.filter(p=>['Оперативная память','Твердотельные диски (SSD)'].includes(p.category)).map(p=>[p.skuOver,p.quantity]))));
  assert.equal(resources.size,3);
  assert.ok(offers.every(quote=>quote.city===body.city&&quote.total<=body.budget&&quote.catalogFallback&&
    quote.readyDate&&quote.caseAppearance.sku==='8'&&quote.parts.some(p=>p.skuOver==='5')));
  for(const quote of build.variants){
    assert.ok(quote.parts.some(part=>['Оперативная память','Твердотельные диски (SSD)'].includes(part.category)&&
      !build.parts.some(original=>original.skuOver===part.skuOver&&original.quantity===part.quantity)));
    assert.doesNotMatch(quote.catalogTradeoff,/\d+\s*(?:ГБ|ТБ)/);
  }
  assert.ok(offers.every(quote=>quote.parts.every(p=>p.skuOver!=='expensive-ssd')));
  const restored=await calculateAiBuildResponse({...body,proposalParts:build.parts},{...context,restoreOffers:offers});
  assert.equal(restored.status,200,JSON.stringify(restored.payload));
  assert.deepEqual(restored.payload.build.variants.map(quote=>quote.catalogTradeoff),build.variants.map(quote=>quote.catalogTradeoff));
  const local=require('../tools/preview-app.cjs').calculateBuildResponse({...body,buildEngine:'local'},context.initialData);
  assert.equal(local.status,200,JSON.stringify(local.payload));
  assert.equal(local.payload.build.variants?.length,2);
  const tight=await calculateAiBuildResponse({...body,catalogOnly:true,budget:534000,
    partPreferences:{minMemoryGB:32,skus:{...pinned,'Оперативная память':'3','Твердотельные диски (SSD)':'6'}}},context);
  assert.equal(tight.status,200,JSON.stringify(tight.payload));
  assert.equal(tight.payload.build.total,534000);
  assert.equal(tight.payload.build.variants,undefined);
});

test('a higher memory frequency alone does not justify a more expensive catalog offer with less RAM',async()=>{
  const {request,proposalParts,context}=fixture();
  const data=context.initialData;
  const rows=data.getBuildCandidates();
  const baseRam=rows.find(p=>p.skuOver==='3');
  baseRam.component.facts.memorySpecifications.value.speedMTs=2400;
  const faster=structuredClone(baseRam);
  faster.skuOver='faster-16';
  faster.product={...faster.product,skuOver:faster.skuOver,name:'DDR5 16 GB 3200'};
  faster.component.facts.memorySpecifications.value.speedMTs=3200;
  faster.offer.price=81000;
  rows.push(faster);
  const base=(await calculateAiBuildResponse({...request,proposalParts},context)).payload.build;
  const lessRam=proposalParts.map(p=>p.skuOver==='3'?{skuOver:faster.skuOver,quantity:1}:p);
  assert.equal((await calculateAiBuildResponse({...request,proposalParts:lessRam},context)).status,200);
  const {catalogBuildOptions}=require('../tools/catalog-build-options.cjs');
  const offers=catalogBuildOptions(base,{data,request,branch:data.getBranches()[0],organizationId:1});
  assert.ok(offers.every(offer=>!offer.parts.some(p=>p.skuOver===faster.skuOver)));
});

test('combined and perforated front panels have distinct case types',()=>{
  const row=fixture().context.initialData.getBuildCandidates().find(part=>part.skuOver==='8');
  const specs=row.component.facts.caseSpecifications.value;
  specs.frontPanel='Комбинированная';
  assert.equal(caseAppearance(row).kind,'combined');
  specs.frontPanel='Перфорированная';
  assert.equal(caseAppearance(row).kind,'vented');
});

test('desk request puts the smallest compatible on-time footprint first and avoids oversized switches',async()=>{
 const {request,proposalParts,context}=fixture();
 const rows=context.initialData.getBuildCandidates();
 const base=rows.find(r=>r.skuOver==='8');
 function add(sku,w,h,d,days=0){
   const row=structuredClone(base);row.skuOver=sku;row.product.name=sku;
   Object.assign(row.component.facts.caseSpecifications.value,{widthMm:w,heightMm:h,depthMm:d});
   if(days)Object.assign(row.offer,{days,local:false,supplier:'Склад'});
   rows.push(row);return row;
 }
 add('desk',210,380,350);
 add('low',215,290,350);
 add('wide',286,300,340);
 add('late',180,350,340,5);
 add('invalid',160,350,300).component.facts.caseSpecifications.value.maxGpuLengthMm=120;
 const response=await calculateAiBuildResponse({...request,proposalParts,tasks:'Хочу маленький компьютер, который не занимает много места на столе. GTA V максимум'},
   {...context,includeCaseOptions:true});
 const build=response.payload.build;
 assert.equal(build.caseAppearance.sku,'desk');
 assert.deepEqual(build.caseOptions.map(o=>o.caseAppearance.sku),['low']);
 assert.equal(build.total,build.parts.reduce((n,p)=>n+p.price,0));
 assert.ok(build.total<=request.budget);
 const small=await calculateAiBuildResponse({...request,proposalParts,rankBy:['volume']},{...context,includeCaseOptions:true});
 assert.equal(small.payload.build.caseAppearance.sku,'low');
});
test('a compatible case with an unspecified panel remains selectable within the budget',async()=>{
  const {request,proposalParts,context}=fixture();
  const response=await calculateAiBuildResponse({...request,proposalParts},{...context,includeCaseOptions:true});
  assert.equal(response.status,200,JSON.stringify(response.payload));
  const build=response.payload.build;
  assert.equal(build.caseAppearance.sku,'8');
  assert.deepEqual(build.caseOptions.map(option=>option.caseAppearance.sku),['glass','unknown-style']);
  const option=build.caseOptions[1];
  assert.equal(option.caseAppearance.label,'Другой корпус');
  assert.equal(option.caseAppearance.frontPanel,undefined);
  assert.equal(option.total,build.total-7000);
  assert.ok(option.total<=request.budget);
  assert.deepEqual(option.parts.filter(part=>part.category!=='Корпуса'),build.parts.filter(part=>part.category!=='Корпуса'));
});

test('case changes are complete quotes with their own fans, price and delivery date',async()=>{
  const {request,proposalParts,context}=fixture();
  const response=await calculateAiBuildResponse({...request,proposalParts},{...context,includeCaseOptions:true});
  assert.equal(response.status,200,JSON.stringify(response));
  const build=response.payload.build;
  assert.equal(build.caseAppearance.kind,'mesh');
  assert.equal(build.parts.find(p=>p.category===fanCategory).quantity,2);
  assert.equal(build.caseOptions[0].caseAppearance.sku,'glass');
  const next=build.caseOptions[0];
  assert.equal(next.caseAppearance.label,'Панорамный');
  assert.ok(!next.parts.some(p=>p.category===fanCategory));
  assert.equal(next.total,build.total+11000);
  assert.equal(next.maxTransferBusinessDays,5);
  assert.ok(next.readyDate>build.readyDate);
  assert.deepEqual(next.pickupOptions.map(p=>[p.total,p.readyDate]),[[next.total,next.readyDate]]);
  const fixed=o=>o.parts.filter(p=>!['Корпуса',fanCategory].includes(p.category));
  assert.deepEqual(fixed(next),fixed(build));
  const locked=await calculateAiBuildResponse({...request,partPreferences:{skus:{'Корпуса':'8'}},proposalParts},
    {...context,includeCaseOptions:true});
  assert.equal(locked.status,200);
  assert.equal(locked.payload.build.caseOptions,undefined);
  const white=await calculateAiBuildResponse({...request,tasks:'Cyberpunk 2077, нужен белый корпус',
    proposalParts:proposalParts.map(p=>p.skuOver==='8'?{...p,skuOver:'white-mesh'}:p)},
    {...context,includeCaseOptions:true});
  assert.equal(white.status,200,JSON.stringify(white));
  assert.deepEqual(white.payload.build.caseOptions.map(o=>o.caseAppearance.sku),['white-glass']);
  for(const skuOver of ['case-with-white-label','case-with-white-article']){
    const unrequested=await calculateAiBuildResponse({...request,
      proposalParts:proposalParts.filter(p=>p.skuOver!=='fan').map(p=>p.skuOver==='8'?{...p,skuOver}:p)},context);
    assert.equal(unrequested.status,422);
    assert.equal(unrequested.payload.error,'needs_review');
  }
});

test('asking for a faster CPU checks the measured upgrade against the selected parts without a planner call',async()=>{
  const {request,proposalParts,context}=fixture();
  const rows=context.initialData.getBuildCandidates();
  const [cpu,board,memory]=rows;
  cpu.component.officialModel=cpu.product.name='AMD Ryzen 7 PRO 4750G';
  Object.assign(cpu.component.facts.processorSpecifications.value,{socket:'AM4',cores:8,threads:16,memoryTypes:['DDR4']});
  Object.assign(board.component.facts.motherboardSpecifications.value,{socket:'AM4',chipset:'B550',memoryType:'DDR4'});
  memory.component.facts.memorySpecifications.value.memoryType='DDR4';
  rows.find(row=>row.skuOver==='9').component.facts.cpuCoolerSpecifications.value.mountingSockets=['AM4'];
  const next=structuredClone(cpu);
  next.skuOver=next.product.skuOver='faster';
  next.component.officialModel=next.product.name='AMD Ryzen 5 5600X';
  next.offer.price-=1000;
  Object.assign(next.component.facts.processorSpecifications.value,{cores:6,threads:12,integratedGraphics:false});
  rows.push(next);
  const source=await calculateAiBuildResponse({...request,proposalParts},context);
  assert.equal(source.status,200,JSON.stringify(source.payload));
  const original=source.payload.build;
  const result=await calculateAiBuildResponse({...request,previewReplacement:true,selectedVariant:0,
    variantQuoteDate:original.createdAt,changeRequest:'Проц мощнее'}, {...context,referenceBuild:original});
  assert.equal(result.status,200,JSON.stringify(result.payload));
  assert.deepEqual(result.payload.replacement.added,[{name:'AMD Ryzen 5 5600X',quantity:1}]);
  assert.equal(result.payload.replacement.cpuUpgrade.source,'PassMark');
  assert.equal(result.payload.build.total,original.total-1000);
  const fixed=build=>build.parts.filter(part=>part.category!=='Процессоры');
  assert.deepEqual(fixed(result.payload.build),fixed(original));

  const boxed=rows.find(row=>row.skuOver==='8');
  const gpu=rows.find(row=>row.skuOver==='5').component.facts.graphicsCardSpecifications.value;
  boxed.component.facts.caseSpecifications.value.maxGpuLengthMm=gpu.dimensions.lengthMm-1;
  const repaired=await calculateAiBuildResponse({...request,previewReplacement:true,selectedVariant:0,
    variantQuoteDate:original.createdAt,changeRequest:'Проц мощнее'}, {...context,referenceBuild:original});
  assert.equal(repaired.status,200,JSON.stringify(repaired.payload));
  assert.equal(repaired.payload.replacement.caseConflict,true);
  assert.equal(repaired.payload.build.parts.find(part=>part.category==='Процессоры').skuOver,'faster');
  assert.equal(repaired.payload.build.parts.find(part=>part.category==='Видеокарты').skuOver,'5');
  assert.notEqual(repaired.payload.build.caseAppearance.sku,'8');
});

test('exact SSD replacement preserves the selected quote until confirmation and never calls the planner',async t=>{
  const {request,proposalParts,context}=fixture();
  const rows=context.initialData.getBuildCandidates();
  const original=rows.find(row=>row.category==='Твердотельные диски (SSD)');
  const next=structuredClone(original);
  next.skuOver='ssd-upgrade';next.product.name='SSD 2 TB';next.product.article='R3MP32048G8';
  next.component.facts.solidStateDriveSpecifications.value.capacityGB=2048;
  next.offer.price+=1000;rows.push(next);
  const before=await calculateAiBuildResponse({...request,proposalParts},context);
  assert.equal(before.status,200,JSON.stringify(before.payload));
  const chatService=createChatService({minInterval:0,provider:async()=>({
    reply:'Учёл задачи.',tasksClear:true,profile:request,action:{kind:'answer',platformSocket:null,changeRequest:null},
  })});
  const {sessionId}=await chatService.chat({stage:'tasks',profile:request,message:'Cyberpunk 2077'});
  assert.ok(chatService.recordBuild(sessionId,request,before.payload.build));
  const server=require('../tools/preview-app.cjs').createServer({chatService,
    buildQueue:{run:(job)=>calculateAiBuildResponse(job.body,{...context,referenceBuild:job.referenceBuild}),close(){}}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const post=(body,headers={})=>fetch(origin+'/api/pc-build',{method:'POST',
    headers:{Origin:origin,'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  const body={...request,sessionId,requestId:'b'.repeat(48),buildEngine:'ai',previewReplacement:true,
    changeRequest:'Поставь SSD на 2 ТБ (R3MP32048G8)',selectedVariant:0,variantQuoteDate:before.payload.build.createdAt};
  const preview=await post(body,{Accept:'application/x-ndjson'});
  assert.equal(preview.status,200);
  const last=(await preview.text()).trim().split('\n').map(line=>JSON.parse(line)).at(-1);
  assert.equal(last.status,200,JSON.stringify(last.payload));
  assert.equal(last.payload.build.total,before.payload.build.total+1000);
  const fixed=build=>build.parts.filter(part=>part.category!==original.category);
  assert.deepEqual(fixed(last.payload.build),fixed(before.payload.build));
  assert.equal(chatService.recordedBuild(sessionId).total,before.payload.build.total);
  const costly=structuredClone(next);
  costly.skuOver='ssd-costly';costly.product.article='COSTLY2048';costly.offer.price+=request.budget;
  rows.push(costly);
  const rejected=await post({...body,changeRequest:'Заменить SSD на COSTLY2048',requestId:'c'.repeat(48)});
  assert.equal(rejected.status,422);
  const rejectedPayload=await rejected.json();
  assert.equal(rejectedPayload.error,'replacement_over_budget');
  assert.equal(rejectedPayload.minimumTotal,last.payload.build.total+request.budget);
  assert.equal(chatService.recordedBuild(sessionId).total,before.payload.build.total);
  for(let i=0;i<2;i++){
    const confirmed=await post({sessionId,replacementId:last.payload.replacement.id},{'X-Build-Confirm-Replacement':'1'});
    assert.equal(confirmed.status,200);
    assert.equal((await confirmed.json()).build.total,last.payload.build.total);
  }
  assert.equal(chatService.recordedBuild(sessionId).total,last.payload.build.total);
});

test('restored build menus allocate nine different cases and prefer suitable stock fans',async()=>{
  const {request,proposalParts,context}=fixture();
  const rows=context.initialData.getBuildCandidates();
  const enclosure=rows.find(row=>row.skuOver==='glass');
  function addCase(skuOver,price,frontPanel,preinstalledFans=enclosure.component.facts.caseSpecifications.value.preinstalledFans){
    const row=structuredClone(enclosure);
    row.skuOver=skuOver;
    row.product.name=skuOver;
    row.offer.price=price;
    Object.assign(row.component.facts.caseSpecifications.value,{frontPanel,preinstalledFans});
    rows.push(row);
  }
  addCase('other-default',40000,'Сетка','1 × 120 мм на задней панели');
  addCase('third-default',40000,'Сетка','1 × 120 мм на задней панели');
  addCase('glass-b',43000,'Стекло');
  addCase('glass-c',43000,'Стекло');
  addCase('vented-with-fans',45000,'Перфорированная','2 × 120 мм на передней панели; 1 × 120 мм на задней панели');
  addCase('budget-vented',38000,'Перфорированная','Нет');
  addCase('mesh-with-fans',46000,'Сетка','Front: 2 x 120 mm; Rear: 1 x 120 mm');
  addCase('other-vented',47000,'Перфорированная');

  const originals=[];
  for(const skuOver of ['8','other-default','third-default']){
    const parts=skuOver==='8'?proposalParts:proposalParts.filter(p=>p.skuOver!=='fan')
      .map(p=>p.skuOver==='8'?{...p,skuOver}:p);
    const result=await calculateAiBuildResponse({...request,proposalParts:parts},context);
    assert.equal(result.status,200,JSON.stringify(result.payload));
    originals.push(result.payload.build);
  }
  const restore=async offers=>{
    const result=await calculateAiBuildResponse({...request,proposalParts},{...context,restoreOffers:offers});
    assert.equal(result.status,200,JSON.stringify(result.payload));
    return [result.payload.build,...result.payload.build.variants];
  };
  const builds=await restore(originals);
  assert.deepEqual(builds.map(build=>build.caseAppearance.sku),['8','other-default','third-default']);
  const all=builds.flatMap(build=>[build,...build.caseOptions]);
  assert.equal(all.length,9);
  assert.ok(new Set(all.map(build=>build.caseAppearance.sku)).size<all.length);
  assert.ok(builds.every(build=>!build.caseOptions.some(option=>option.caseAppearance.sku===build.caseAppearance.sku)));
  const equipped=all.find(build=>build.caseAppearance.sku==='vented-with-fans');
  assert.ok(equipped);
  assert.ok(!equipped.parts.some(part=>part.category===fanCategory));
  const solo=await calculateAiBuildResponse({...request,proposalParts},{...context,includeCaseOptions:true});
  assert.ok(solo.payload.build.caseOptions.some(build=>build.caseAppearance.sku==='vented-with-fans'));
  assert.ok(!solo.payload.build.caseOptions.some(build=>build.caseAppearance.sku==='budget-vented'));

  const sameDefault={...originals[0],choiceExplanation:'Compared at original prices'};
  const similar=await restore([sameDefault,sameDefault,originals[2]]);
  assert.equal(similar.length,3);
  assert.equal(similar[0].caseAppearance.sku,'8');
  assert.equal(new Set(similar.map(build=>build.caseAppearance.sku)).size,3);
  assert.ok(similar.every(build=>!build.choiceExplanation));
});

test('three variants use distinct cases from whole saved quotes and keep the confirmed quote',()=>{
  const quote=(sku,caseOptions=[])=>({caseAppearance:{sku},caseOptions});
  const first=quote('a',[quote('b')]),second=quote('a',[quote('c')]),third=quote('c');
  const show=(offers,selections,confirmed)=>distinctCaseQuotes(offers,selections,confirmed)
    .map(({index,quote})=>[index,quote.caseAppearance.sku]);
  assert.deepEqual(show([first,second,third]),[[0,'b'],[1,'a'],[2,'c']]);
  assert.deepEqual(show([quote('b',[quote('a')]),quote('a'),third],{0:'a'}),[[0,'a'],[1,'a'],[2,'c']]);
  assert.deepEqual(show([quote('a'),quote('a'),third]),[[0,'a'],[2,'c']]);
  assert.deepEqual(show([quote('a'),quote('a'),third],{},1),[[1,'a'],[2,'c']]);
});

test('restore never adds unchecked cases to an audited menu',async()=>{
  const {request,proposalParts,context}=fixture();
  const glass=context.initialData.getBuildCandidates().find(r=>r.skuOver==='glass');
  const first=await calculateAiBuildResponse({...request,proposalParts},{...context,includeCaseOptions:true});
  const saved=first.payload.build;
  saved.wishesChecked=true;
  saved.caseOptions=saved.caseOptions.filter(o=>o.caseAppearance.sku==='glass');
  Object.assign(glass.offer,{days:0,local:true,supplier:'OVER PAV'});
  saved.caseOptions[0].preferenceNotes=['Ограничение'];
  const result=await calculateAiBuildResponse({...request,proposalParts},{...context,restoreOffers:[saved]});
  assert.equal(result.status,200);
  assert.deepEqual(result.payload.build.caseOptions.map(o=>o.caseAppearance.sku),['glass']);
  assert.deepEqual(result.payload.build.caseOptions[0].preferenceNotes,['Ограничение']);
  Object.assign(glass.offer,{days:5,local:false,supplier:'Склад'});
  const standard=await calculateAiBuildResponse({...request,proposalParts},{...context,restoreOffers:[saved]});
  assert.equal(standard.payload.build.caseOptions[0].maxTransferBusinessDays,5);
  glass.offer.days=6;
  const delayed=await calculateAiBuildResponse({...request,proposalParts},{...context,restoreOffers:[saved]});
  assert.equal(delayed.status,200);
  assert.equal(delayed.payload.build.caseOptions[0].maxTransferBusinessDays,6);
});
test('restore keeps a compatible requested ARGB aquarium in both different builds',async()=>{
  const {request,proposalParts,context}=fixture();
  request.tasks='Cyberpunk 2077. Нужен ARGB корпус-аквариум';
  const rows=context.initialData.getBuildCandidates();
  const glass=rows.find(row=>row.skuOver==='glass');
  glass.component.facts.caseSpecifications.value.preinstalledFans='Side: 2 x 120 mm ARGB; Rear: 1 x 120 mm ARGB';
  const secondCpu=structuredClone(rows.find(row=>row.skuOver==='1'));
  secondCpu.skuOver='cpu-b';
  secondCpu.product.name='Second processor';
  secondCpu.offer.price+=4000;
  rows.push(secondCpu);
  const alternative=structuredClone(glass);
  alternative.skuOver='regular-panoramic';
  alternative.product.name='Regular panoramic';
  alternative.component.facts.caseSpecifications.value.preinstalledFans='Side: 2 x 120 mm; Rear: 1 x 120 mm';
  rows.push(alternative);
  const firstParts=proposalParts.filter(p=>p.skuOver!=='fan')
    .map(p=>p.skuOver==='8'?{...p,skuOver:'glass'}:p);
  const secondParts=proposalParts.map(p=>p.skuOver==='1'?{...p,skuOver:'cpu-b'}:p);
  const saved=[];
  for(const parts of [firstParts,secondParts]){
    const quote=await calculateAiBuildResponse({...request,proposalParts:parts},context);
    assert.equal(quote.status,200,JSON.stringify(quote.payload));
    saved.push(quote.payload.build);
  }
  const restored=await calculateAiBuildResponse({...request,proposalParts:firstParts},{...context,restoreOffers:saved});
  assert.equal(restored.status,200,JSON.stringify(restored.payload));
  const main=restored.payload.build;
  const visible=distinctCaseQuotes([main,...main.variants],{1:'8'}).map(item=>item.quote);
  assert.equal(visible.length,2);
  assert.ok(visible.every(quote=>quote.caseStyleChecked&&quote.caseAppearance.matchesRequestedStyle));
  assert.deepEqual(visible.map(quote=>quote.caseAppearance.sku),['glass','glass']);
  assert.ok(visible.every(quote=>quote.caseOptions===undefined&&quote.total<=request.budget));
  assert.equal(visible[1].total-visible[0].total,4000);
  assert.equal(visible[1].expiresAt,saved[1].expiresAt);
  assert.ok(visible[1].parts.some(p=>p.skuOver==='cpu-b'));
  assert.equal(distinctCaseQuotes([visible[0],visible[0]]).length,1);
});

test('a server-quoted case is selectable for PDF and checkout and an unknown case is refused',async()=>{
  const f=fixture();
  const {request,proposalParts,context}=f;
  const {payload:{build}}=await calculateAiBuildResponse({...request,proposalParts},{...context,includeCaseOptions:true});
  const id='a'.repeat(48),session={profile:{...request,graphicsPreference:null},history:[]};
  const chatService=createChatService({sessionStore:{load:()=>new Map([[id,session]]),save:()=>{}}});
  const selected=build.caseOptions[0];
  selected.memoryTradeoff='DDR4‑2400 экономит 41 420 ₸. Задержка CAS — 12,5 против 13,75 нс.';
  assert.ok(chatService.recordBuild(id,request,build));
  const env={SESSION_SECRET:process.env.SESSION_SECRET,CORELAB_INTERNAL_API:process.env.CORELAB_INTERNAL_API};
  const originalFetch=globalThis.fetch;
  process.env.SESSION_SECRET='test-secret';
  process.env.CORELAB_INTERNAL_API='http://test.invalid';
  let downloaded;
  globalThis.fetch=async(url,{body})=>{
    assert.match(url,/\/preview-pdf\?/);
    downloaded=JSON.parse(body).snapshots;
    return new Response('test PDF');
  };
  try{
    const preview={preview:true,scope:'calculation',sessionId:id,variantQuoteDate:build.createdAt,caseSelections:{0:'glass'}};
    assert.equal((await downloadOrderPdf(preview,1,chatService)).status,200);
    assert.equal(downloaded[0].total,selected.total);
    assert.equal(downloaded[0].readyDate,selected.readyDate);
    assert.equal(downloaded[0].memoryTradeoff,selected.memoryTradeoff);
    assert.equal(downloaded[0].parts.find(p=>p.skuOver==='glass').installedFans,'сбоку: 2 × 120 мм; сзади: 1 × 120 мм');
    assert.ok(!downloaded[0].parts.some(p=>p.skuOver==='fan'));
    assert.equal((await downloadOrderPdf({...preview,caseSelections:{0:'unknown-style'}},1,chatService)).status,200);
    assert.ok(downloaded[0].parts.some(p=>p.skuOver==='unknown-style'));
    assert.equal((await downloadOrderPdf({...preview,caseSelections:{0:'too-short'}},1,chatService)).status,409);
    assert.equal((await downloadOrderPdf({...preview,variantQuoteDate:'old'},1,chatService)).status,409);
  }finally{
    globalThis.fetch=originalFetch;
    for(const [key,value] of Object.entries(env))if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
  const selectedParts=selected.parts.map(({skuOver,quantity})=>({skuOver,quantity}));
  const confirmed=await calculateAiBuildResponse({...request,pickupBranch:'PAV',proposalParts:selectedParts},{...context,referenceBuild:build});
  assert.equal(confirmed.status,200,JSON.stringify(confirmed));
  assert.equal(confirmed.payload.build.caseAppearance.sku,'glass');
  assert.equal(confirmed.payload.build.caseAppearance.installedFans,selected.caseAppearance.installedFans);
  assert.ok(chatService.recordBuild(id,{...request,proposalParts:selectedParts},confirmed.payload.build));
  assert.equal(chatService.recordedCheckout(id).build.total,selected.total);
  assert.equal(chatService.recordedCheckout(id).build.pickupBranch.readyDate,selected.readyDate);
  assert.equal(chatService.recordBuild(id,{...request,proposalParts:[{skuOver:'invented',quantity:1}]},confirmed.payload.build),false);
});

test('paid cases keep the initial budget, include fans and require an exact quoted selection',async()=>{
 const {request,proposalParts,context}=fixture();
 const rows=context.initialData.getBuildCandidates();
 const base=rows.find(r=>r.skuOver==='8');
 const glass=rows.find(r=>r.skuOver==='glass');
 glass.offer={...base.offer,price:45000};
 rows.splice(0,rows.length,...rows.filter(r=>r.category!=='Корпуса'||['8','glass','too-short'].includes(r.skuOver)));
 const result=await calculateAiBuildResponse({...request,proposalParts},{...context,includeCaseOptions:true});
 const build=result.payload.build;
 const budget=build.total+100;
 request.budget=build.budget=build.effectiveBudget=budget;
 delete build.caseOptions;
 const branch=context.initialData.getBranches()[0];
 const add=()=>require('../tools/case-quote-options.cjs').restoreCaseChoices(build,
   {organizationId:1,branch,data:context.initialData,request});
 add();add();
 assert.equal(build.caseOptions.length,1);
 const paid=build.caseOptions[0];
 assert.equal(paid.total,build.total+11000);
 assert.equal(paid.budgetDeficit,10900);
 assert.equal(paid.budget,budget);
 assert.equal(paid.overBudget,true);
 assert.equal(build.overBudget,false);
 assert.equal(distinctCaseQuotes([build])[0].quote,build);
 assert.equal(distinctCaseQuotes([build],{0:'glass'})[0].quote,paid);
 const body={...request,pickupBranch:'PAV',proposalParts:paid.parts.map(({skuOver,quantity})=>({skuOver,quantity}))};
 assert.equal((await calculateAiBuildResponse(body,context)).status,422);
 const confirm=()=>calculateAiBuildResponse(body,{...context,referenceBuild:build});
 const confirmed=await confirm();
 assert.equal(confirmed.status,200,JSON.stringify(confirmed.payload.reasons));
 assert.equal(confirmed.payload.build.total,paid.total);
 glass.offer.price+=100;
 assert.equal((await confirm()).status,422);
});
