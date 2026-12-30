'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
const {calculateAiBuildResponse}=require('../tools/ai-build-service.cjs');
const {resolveRequirements}=require('../tools/requirement-profile.cjs');
const {buildPc}=require('../tools/pc-builder.cjs');
const {balance,evidence}=require('../tools/assembly-balance.cjs');
const {preferences,enclosure,matches}=require('../tools/case-preferences.cjs');

// Synthetic catalogue. Only the complete cheaper graphics platform can
// afford the stronger CPU AND the requested enclosure.
function sample(){
  const rows=createBuildFixture().getBuildCandidates();
  const row=category=>rows.find(r=>r.category.startsWith(category));
  const clone=(source,sku,name,price)=>{
    const r=structuredClone(source);
    r.product.skuOver=r.skuOver=sku;
    r.component.officialModel=r.product.name=name;
    r.offer.price=price;rows.push(r);return r;
  };
  const cpu=row('Процессоры');
  cpu.product.name=cpu.component.officialModel='AMD Ryzen 5 4500';
  cpu.offer.price=52000;
  Object.assign(cpu.component.facts.processorSpecifications.value,{socket:'AM4',memoryTypes:['DDR4'],integratedGraphics:false});
  clone(cpu,'201','AMD Ryzen 5 5600',100000);
  Object.assign(row('Материнские').component.facts.motherboardSpecifications.value,{socket:'AM4',chipset:'B550',memoryType:'DDR4'});
  const ram=row('Оперативная');
  ram.offer.price=85000;ram.product.name='DDR4 16 GB';
  Object.assign(ram.component.facts.memorySpecifications.value,{memoryType:'DDR4',speedMTs:3200});
  Object.assign(row('Кулеры').component.facts.cpuCoolerSpecifications.value,{mountingSockets:['AM4'],noiseDba:25});
  row('Твердотельные').offer.price=65000;
  row('Блоки питания').offer.price=35000;
  const card=row('Видеокарты');
  card.product.name=card.component.officialModel='GeForce RTX 5060 Ti';
  Object.assign(card.component.facts.graphicsCardSpecifications.value,{gpu:'GeForce RTX 5060 Ti',memoryGB:16});
  card.offer.price=380000;
  rows.find(r=>r.product.name==='GeForce RTX 5070').offer.price=495000;
  const box=row('Корпуса');
  box.offer.price=20000;
  Object.assign(box.component.facts.caseSpecifications.value,
    {color:'Белый',sidePanel:'Стекло',frontPanel:'Сетка',preinstalledFans:'front 3 x 120 mm; rear 1 x 120 mm'});
  const lit=clone(box,'202','White TG ARGB',42000);
  lit.component.facts.caseSpecifications.value.preinstalledFans='front 3 x 120 mm ARGB; rear 1 x 120 mm ARGB';
  const branch={code:'PAV',source_label:'OVER PAV',city:'Павлодар',name:'Shop',kind:'branch',active:true};
  const data={getBuildCandidates:()=>rows,getBranches:()=>[branch],getRules:()=>[],getRulesVersion:()=> 'v1',
    getPaymentPricing:()=> 'p1',getOperations:()=>({branches:[branch],routes:[],version:1})};
  const tasks='Играю в CS2, Киберпанк и Сталкер 2. Монтаж в Premiere Pro, иногда в 4К. Монитор 2К 165 Гц. Хочу 32 ГБ и SSD минимум на терабайт. Видеокарту желательно от NVIDIA. Корпус хочу белый, со стеклом и красивой подсветкой. Желательно тихий.';
  const request={city:branch.city,cpu:'На усмотрение специалиста',budget:900000,purpose:'Для игр',
    budgetPayment:'installment',tasks,queuePolicy:'ai_required',buildEngine:'ai',conversation:[{role:'user',text:tasks}],
    partPreferences:{skus:{},colorPreference:'white',colorScope:'case',minMemoryGB:32,ssdCapacityGB:1000,gamingResolution:'1440p'}};
  const index=new Map(rows.map(r=>[r.skuOver,r]));
  const parts=(processor,gpu,box)=>[processor,'2','3',gpu,'6','7',box,'9'].map(skuOver=>({skuOver,quantity:skuOver==='3'?2:1}));
  return {rows,index,data,request,parts};
}
test('balance compares complete combinations, preserves explicit constraints and favours useful resources',()=>{
  const {index,request,parts}=sample();
  const profile=resolveRequirements(request);
  const weaker={parts:parts('1','5','8'),total:897000},stronger={parts:parts('201','4','202'),total:852000};
  assert.equal(balance([weaker,stronger],index,profile,request)[0],stronger);
  assert.equal(balance([weaker,stronger],index,profile,{...request,manualEdit:true})[0],weaker);
  const plain={...request,tasks:'Игры и видеомонтаж в Premiere Pro'};
  const litWeak={parts:parts('1','5','202'),total:919000};
  assert.equal(balance([litWeak,stronger],index,profile,plain)[0],stronger);
  assert.equal(balance([weaker,stronger],index,{...profile,useOfficePool:true},{tasks:'Документы'})[0],weaker);
});
test('a mixed task fits with a different CPU and GPU, confirmed lighting and two independent calls',async()=>{
  const {data,request}=sample();
  const calls=[];
  const answer=await calculateAiBuildResponse(request,{organizationId:1,hybrid:true,loadData:async()=>data,
    providerFactory:()=>async input=>{
      const wire=JSON.parse(input.input[0].content);
      calls.push(wire);
      if(!input.wishAudit)return {order:[0],upgrades:[]};
      return {choice:0,reason:'Сверены ресурсы',findings:[{wish:'Монтаж и игры',priority:'required',interpretation:'Проверить комплектацию',
        checks:Object.fromEntries(wire.options.map(({hardware:h},i)=>['v'+i,{
          status:h?.premiere?.recommended4kResources&&h.enclosure.glass&&h.enclosure.lighting?'met_with_limitations':'unmet',
          evidence:'Плавность зависит от исходных файлов.'}]))}]};
    }});
  assert.equal(answer.status,200,JSON.stringify([answer.payload.error,answer.payload.reasons,calls.map(w=>w.options.map(o=>o.hardware))]));
  assert.equal(calls.length,2);
  for(const call of calls){
    const h=call.options[0].hardware;
    assert.equal(h.ramGB,32);assert.equal(h.ssdGB,1000);
    assert.equal(h.premiere.cpu,'AMD Ryzen 5 5600');
    assert.equal(h.premiere.vramGB,16);
    assert.equal(h.enclosure.lighting,'argb');
    assert.equal(h.cpuCoolerDba,25);
    assert.equal(call.requestedPriceBasis,'installment');
  }
  assert.equal(answer.payload.build.total,852000);
  assert.equal(answer.payload.wishAudit.state,'reviewed');
  assert.ok(answer.payload.build.wishesChecked);
  const local=buildPc({...request,localData:data});
  assert.ok(local.ok,JSON.stringify(local.reasons));
  assert.ok(!local.build.overBudget&&local.build.parts.some(p=>p.skuOver==='202'));
});
test('hardware evidence recomputes actual quantities and never invents Premiere support',()=>{
  const {parts,index,request}=sample();
  const pp=parts('1','5','8');
  const facts=evidence(pp,index,request);
  assert.equal(facts.premiere.basicCpuRamGpu,true);
  assert.equal(facts.premiere.recommended4kResources,true);
  assert.equal(facts.enclosure.lighting,null);
  pp.find(p=>p.skuOver==='3').quantity=1;
  assert.equal(evidence(pp,index,request).premiere.recommended4kResources,false);
  assert.equal(evidence(pp,index,{tasks:'Без монтажа, только работа в Excel'}).premiere,undefined);
  assert.equal(evidence(pp.filter(p=>p.skuOver!=='1'),index,request).premiere,undefined);
  assert.equal(evidence(pp.filter(p=>p.skuOver!=='5'),index,request).premiere,undefined);
});
test('glass and installed lighting are independent from photos, support, a cooler and unrelated wishes',()=>{
  const wish=preferences({tasks:'Нужен корпус со стеклом и подсветкой'});
  const box={sidePanel:'Стекло',preinstalledFans:'2 x 120 mm'};
  assert.ok(!matches(enclosure(box,'RGB support'),wish));
  assert.ok(matches(enclosure(box,'White','120mm ARGB fan'),wish));
  assert.ok(!matches(enclosure({...box,sidePanel:'Металл'},'White ARGB'),wish));
  assert.ok(!matches(enclosure(box,'White RGB'),preferences({tasks:'Корпус с ARGB'})));
  assert.equal(preferences({tasks:'Корпус без подсветки'}).lighting,null);
  assert.equal(preferences({tasks:'Белый корпус. Подсветка клавиатуры.'}).lighting,null);
});
test('factory lighting satisfies the request without buying a duplicate fan or losing a pinned part',()=>{
  const {caseFanOptions,fanCategory}=require('../tools/case-fan-options.cjs');
  const box={preinstalledFans:'3 × 120 мм ARGB спереди, 1 × 120 мм ARGB сзади',color:'Белый'};
  const look=enclosure(box,'White TG','Rear fan ARGB');
  assert.equal(look.installedFanLighting,'argb');
  assert.equal(look.source,'case');
  assert.equal(look.color,'Белый');
  assert.deepEqual(caseFanOptions({},[],box,{},null,'rgb').map(o=>o.cost),[0]);
  assert.deepEqual(caseFanOptions({partPreferences:{skus:{[fanCategory]:'42'}}},[],box,{},null,'rgb'),[]);
  assert.deepEqual(caseFanOptions({},[],{preinstalledFans:'4 x 120 mm RGB'},{},null,'argb'),[]);
});
test('audit sends the delivery date, separates transfer time and leaves room to finish customer notes',async()=>{
  const {review}=require('../tools/customer-wishes.cjs');
  const offers=[{readyDate:'2027-01-09',maxTransferBusinessDays:5,total:100,parts:[]}];
  const wish='Могу подождать',note='Для монтажа хватает памяти и видеопамяти. Скорость при работе с большими проектами будет зависеть от эффектов, кодеков и исходного разрешения видео.';
  const report=await review({offers,rows:[],conversation:[{role:'user',text:wish}],request:{budget:150},provider:async({instructions,input,schema})=>{
    const option=JSON.parse(input[0].content).options[0];
    assert.equal(option.date,offers[0].readyDate);
    assert.equal(option.maxTransferBusinessDays,5);
    assert.match(instructions,/options\[i\]\.date/);
    assert.ok(schema.properties.findings.items.properties.checks.properties.v0.properties.evidence.maxLength>note.length);
    return {choice:0,reason:'Сверены сроки и ресурсы.',findings:[{wish:'Монтаж',priority:'required',interpretation:'Монтаж видео',
      checks:{v0:{status:'met_with_limitations',evidence:note}}}]};
  }});
  assert.equal(report.state,'reviewed');
  assert.deepEqual(offers[0].preferenceNotes,[note]);
});
test('verified enclosure data applies only to the exact catalog item and does not override changed layouts',()=>{
  const {createCorelabData}=require('../tools/corelab-data.cjs');
  const skuOver='88956167',ref=require('../tools/case-reference-specs.json')[skuOver];
  const operations={branches:[{code:'PAV',name:'PAV',city:'Павлодар',kind:'branch',active:true,source_label:'OVER PAV'}],routes:[]};
  const {manufacturer,article,name,confirmedLayout}=ref;
  const base={category:'Корпуса',skuOver,manufacturer,article,name,
    offers:[{price:20000,dealersData:['OVER PAV (1)']}]};
  const inspect=(attributes={},item={})=>createCorelabData([{...base,...item,
    attributes:{case_preinstalled_fans:confirmedLayout,case_gpu_max_length_mm:310,...attributes}}],undefined,{operations})
    .getBuildCandidates('Павлодар')[0].component.facts.caseSpecifications.value;
  const stock=inspect();
  const invader=require('../tools/case-reference-specs.json')['88931337'];
  assert.equal(inspect({},{...invader,skuOver:'88931337'}).lighting,'RGB');
  assert.equal(inspect({},{...invader,skuOver:'88931337',article:'different'}).lighting,undefined);
  for(const id of ['88948179','88948180','88948134','88948135','88941276']){
    const item=require('../tools/case-reference-specs.json')[id];
    const specs=inspect({case_preinstalled_fans:item.confirmedLayout},{...item,skuOver:id});
    assert.equal(specs.preinstalledFans,item.preinstalledFans);
    assert.equal(require('../tools/lighting-policy.cjs').lighting({category:'Корпуса',component:{facts:{caseSpecifications:{value:specs}}}}),'on');
  }
  assert.equal(enclosure(stock,name).installedFanLighting,'argb');
  assert.equal(stock.sidePanel,'Стекло');
  assert.equal(stock.maxGpuLengthMm,290);
  assert.equal(inspect({case_gpu_max_length_mm:270}).maxGpuLengthMm,270);
  assert.equal(inspect({case_preinstalled_fans:'Нет'}).preinstalledFans,'Нет');
  assert.equal(inspect({case_side_panel:'Металл'}).sidePanel,'Металл');
  for(const changed of [{article:article+' V2'},{name:name+' V2'},{skuOver:'999123'}])
    assert.equal(inspect({},changed).preinstalledFans,confirmedLayout);
});
test('a flexible mixed-use buyer can see a preferred GPU from another warehouse without relaxing a deadline',async()=>{
  const {canWaitForFit,planEarliestBuild}=require('../tools/urgent-build.cjs');
  const {choose}=require('../tools/ai-quote-selection.cjs');
  const {desiredGpu}=require('../tools/assembly-balance.cjs');
  const {request,rows}=sample();
  request.customerWishes='Видеокарту желательно от NVIDIA, по процессору без разницы. Если есть смысл немного подождать ради более мощной сборки, то я не тороплюсь.';
  assert.ok(canWaitForFit(request));
  assert.equal(planEarliestBuild({request,search:()=>assert.fail('unexpected early cutoff')}),null);
  for(const customerWishes of ['Не могу подождать','Готов ждать до 3 дней','Не хочу ждать','Ждать нельзя','Поторопитесь']){
    assert.equal(canWaitForFit({...request,customerWishes}),false);
  }
  assert.equal(canWaitForFit({...request,partPreferences:{localStock:true}}),false);
  assert.equal(canWaitForFit({...request,deliveryDeadline:'2027-01-01'}),false);
  assert.equal(desiredGpu({tasks:'Видеокарта Radeon, Intel процессор'}),'amd');
  assert.equal(desiredGpu({tasks:'Хочу Intel Arc B580'}),'intel');
  assert.equal(desiredGpu({tasks:'Не хочу NVIDIA'}),null);
  assert.equal(desiredGpu({tasks:'AMD процессор, видеокарта не важна'}),null);
  assert.equal(desiredGpu({tasks:'GeForce или AMD Radeon'}),null);
  rows.find(r=>r.skuOver==='5').component.facts.graphicsCardSpecifications.value.gpu='Radeon RX 9070 GRE';
  const offer=(skuOver,readyDate)=>({parts:[{skuOver,quantity:1,price:123,category:'Видеокарты'}],readyDate,total:123});
  const early=offer('5','2027-01-01'),preferred=offer('4','2027-01-05');
  const pick=async offers=>choose({offers,request,rows,upgrades:new Map(),invoke:async()=>({order:[0],upgrades:[]})});
  assert.equal((await pick([early,preferred])).selected[0],preferred);
  assert.equal((await pick([early])).selected[0],early);
  request.partPreferences.localStock=true;
  assert.equal((await pick([early,preferred])).selected[0],early);
});
test('joint audit promotes the verified choice with its report even without intake estimates',async()=>{
  const {review}=require('../tools/customer-wishes.cjs');
  const make=(skuOver,total,readyDate='2027-01-09')=>({total,readyDate,parts:[{skuOver,quantity:1}],choiceSummary:'old pair'});
  async function run(offers,tasks){
    const report=await review({offers,request:{budget:200,tasks},rows:[],batch:true,conversation:[{role:'user',text:tasks}],
      provider:async({schema})=>{
        assert.ok(schema.properties.findings.maxItems>12);
        return {choice:1,reason:'Та же задача за меньшую цену.',findings:[{
          wish:'Монтаж',priority:'required',interpretation:'Видео',checks:{
            v0:{status:'met_with_limitations',evidence:'Базовые ресурсы.'},
            v1:{status:'met',evidence:'Достаточно ресурсов.'}}}]};
      }});
    assert.deepEqual(report.composition,[[offers[0].parts[0].skuOver,1]]);
    return offers[0];
  }
  const a=make('11',150),b=make('12',120);
  const first=await run([a,b],'Монтаж видео');
  assert.equal(first.total,120);
  assert.equal(first.choiceSummary,undefined);
  const late=make('13',110,'2027-01-11');
  assert.equal((await run([a,late],'Монтаж видео')).total,150);
  assert.equal((await run([a,late],'Монтаж видео, могу подождать')).total,110);
  assert.equal((await run([{...a,offerRole:'earliest'},{...late,offerRole:'performance'}],'Могу подождать')).total,150);
});

// Both graphics cards fit the case. The faster one cannot be paired with
// the eight-core CPU inside the limit. No GPU model is requested.
test('open minimum compares the processor alongside the GPU and honours CPU locks',()=>{
  const {strongerGamingBuild}=require('../tools/catalog-build-options.cjs');
  const {request,data,index,parts}=sample();
  request.partPreferences.minimumCost=true;
  request.budget=Number.MAX_SAFE_INTEGER;
  const primary={...request,parts:parts('1','4','202').map(p=>({...p,category:index.get(p.skuOver).category,
    name:index.get(p.skuOver).product.name,price:index.get(p.skuOver).offer.price*p.quantity,transferBusinessDays:0}))};
  primary.total=primary.parts.reduce((sum,p)=>sum+p.price,0);
  const find=()=>strongerGamingBuild(primary,{request,data,organizationId:1,branch:data.getBranches()[0]});
  const upgrade=find();
  assert.ok(upgrade?.parts.some(p=>p.skuOver==='5'));
  assert.ok(upgrade.parts.some(p=>p.skuOver==='201'));
  assert.ok(upgrade.total<=primary.total*1.30);
  request.partPreferences.skus={'Процессоры':'1'};
  assert.ok(find().parts.some(p=>p.skuOver==='1'));
});

function tradeoffFixture(){
  const f=sample(),get=sku=>f.index.get(sku);
  get('1').product.name=get('1').component.officialModel='AMD Ryzen 5 5500';
  get('201').product.name=get('201').component.officialModel='AMD Ryzen 7 5700';
  Object.assign(get('201').component.facts.processorSpecifications.value,{cores:8,threads:16});
  get('5').offer.price=460000;
  f.request.tasks+=' Если есть смысл подождать ради более мощной сборки, я не тороплюсь.';
  f.request.conversation[0].text=f.request.tasks;
  return f;
}

function reviewBoth(calls,rejectGraphics=false){
  return ()=>async input=>{
    const ctx=JSON.parse(input.input[0].content);
    calls.push(ctx.options.map(o=>[o.role,o.total,o.hardware?.cores,o.hardware?.premiere?.vramGB]));
    // Even if the selector returns only the main PC, a verified graphics
    // alternative should reach the audit. The audit can still reject it.
    if(!input.wishAudit)return {order:[0],upgrades:[]};
    return {choice:0,reason:'Проверены обе задачи',findings:[{wish:'Игры и монтаж',priority:'required',interpretation:'Вместе',
      checks:Object.fromEntries(ctx.options.map(({hardware:h},i)=>['v'+i,{
        status:rejectGraphics&&h.premiere?.vramGB===12?'unmet':'met_with_limitations',
        evidence:'Проверено без гарантии FPS.'}]))}]};
  };
}

test('mixed tasks keep the balanced system and audit a faster GPU with a different processor in two calls',async()=>{
  const {data,request}=tradeoffFixture(),calls=[];
  const result=await calculateAiBuildResponse(request,{organizationId:1,hybrid:true,loadData:async()=>data,
    providerFactory:reviewBoth(calls)});
  const main=result.payload.build,next=main?.variants?.[0];
  assert.equal(result.status,200,JSON.stringify([result.payload.error,calls]));
  assert.equal(calls.length,2);
  assert.equal(next?.offerRole,'performance',JSON.stringify(calls));
  assert.equal(main.total,852000);
  assert.equal(next.total,884000);
  assert.match(next.catalogTradeoff,/RTX 5070.*RTX 5060 Ti/);
  assert.match(next.catalogTradeoff,/5500 вместо AMD Ryzen 7 5700/);
  const has=(o,sku)=>o.parts.some(p=>p.skuOver===sku);
  assert.ok(has(main,'201')&&has(main,'4')&&has(next,'1')&&has(next,'5'));
  assert.equal(result.payload.wishAudit.groups.length,2);
  for(const o of [main,next]){
    assert.ok(o.wishesChecked&&o.total<=request.budget&&has(o,'202')&&has(o,'6'));
    assert.equal(o.parts.find(p=>p.skuOver==='3').quantity,2);
  }
});

test('compare the actual AI choice even when only a transfer supplies the full RAM kit',async()=>{
  const {data,request,index}=tradeoffFixture(),calls=[];
  const ram=index.get('3');
  ram.offer.quantity=1;
  ram.largerOffers=[{...ram.offer,quantity:2,local:false,supplier:'Remote',days:5,price:86000}];
  const stock=data.getOperations();
  data.getOperations=()=>({...stock,branches:[...stock.branches,
    {code:'R',name:'Remote',source_label:'Remote',city:'Алматы',kind:'supplier_warehouse',active:true}],
    routes:[{from_branch:'R',to_branch:'PAV',workdays:5}]});
  const review=reviewBoth(calls)();
  let pick;
  const result=await calculateAiBuildResponse(request,{organizationId:1,hybrid:true,loadData:async()=>data,
    providerFactory:()=>async input=>{
      const answer=await review(input);
      if(input.wishAudit)return answer;
      const options=JSON.parse(input.input[0].content).options;
      pick=options.find(o=>o.hardware.cores===6&&o.hardware.premiere?.vramGB===16);
      return {order:[pick?.id??0],upgrades:[]};
    }});
  assert.ok(pick&&pick.id!==0,JSON.stringify(calls));
  assert.equal(calls.length,2);
  const main=result.payload.build,next=main?.variants?.[0];
  assert.equal(main.total,pick.total);
  assert.equal(next?.total,886000,JSON.stringify(calls));
  assert.equal(next.offerRole,'performance');
  assert.doesNotMatch(next.catalogTradeoff,/5700/);
  for(const offer of [main,next]){
    const part=offer.parts.find(p=>p.skuOver==='3');
    assert.deepEqual([part.price,part.quantity,part.supplier,part.transferBusinessDays],[172000,2,'Remote',5]);
    assert.ok(offer.wishesChecked);
  }
});

test('the performance search respects explicit parts, actual stock, workload and final audit',async()=>{
  const {strongerGamingBuild}=require('../tools/catalog-build-options.cjs');
  const {request,data,index,parts}=tradeoffFixture(),branch=data.getBranches()[0];
  const primary={...request,total:852000,parts:parts('201','4','202').map(p=>({...p,category:index.get(p.skuOver).category,
    name:index.get(p.skuOver).product.name,price:index.get(p.skuOver).offer.price*p.quantity,transferBusinessDays:0}))};
  const find=()=>strongerGamingBuild(primary,{request,data,organizationId:1,branch});
  assert.ok(find()?.parts.some(p=>p.skuOver==='5'));
  request.partPreferences.skus={'Процессоры':'201'};
  assert.equal(find(),null);
  request.partPreferences.skus={};
  request.budget=883999;
  assert.equal(find(),null);
  request.budget=900000;
  index.get('5').offer.quantity=0;
  assert.equal(find(),null);
  index.get('5').offer.quantity=1;
  const calls=[];
  const result=await calculateAiBuildResponse(request,{organizationId:1,hybrid:true,loadData:async()=>data,
    providerFactory:reviewBoth(calls,true)});
  assert.equal(result.payload.wishAudit.omitted,1,JSON.stringify(calls));
  assert.equal(result.payload.build.variants,undefined);
  assert.equal(result.payload.build.offerRole,undefined);
});

test('the graphics candidate survives a crowded shortlist without losing memory, storage or requested lighting',()=>{
  const {request,index,parts}=tradeoffFixture();
  const {reserveGraphicsChoice}=require('../tools/assembly-balance.cjs');
  const profile=resolveRequirements(request);
  const basic={parts:parts('201','4','202')};
  const cheaper={parts:parts('1','5','202')};
  const lessRam=structuredClone(cheaper);
  lessRam.parts.find(p=>p.skuOver==='3').quantity=1;
  const lessDisk={parts:cheaper.parts.filter(p=>p.skuOver!=='6')};
  const dark={parts:parts('1','5','8')};
  const many=[basic,basic,basic,basic,basic,lessRam,lessDisk,dark,cheaper];
  reserveGraphicsChoice(many,index,profile,request);
  assert.equal(many[0],basic);
  assert.equal(many[1],cheaper);
});

test('no surcharge for a different board or PSU alone for gaming, office and creative customers',async()=>{
  const {rows,index,request,parts}=sample();
  const {choose}=require('../tools/ai-quote-selection.cjs');
  const make=(total,psu)=>({readyDate:'2027-01-09',total,parts:parts('201','4','202').map(p=>({
    ...p,category:index.get(p.skuOver).category,skuOver:p.skuOver==='7'?psu:p.skuOver}))});
  for(const [purpose,tasks] of [['Для офиса','Word'],['Для работы и творчества','Premiere'],['Для игр','Игры']]){
    const main=make(852000,'7'),other=make(868000,'999');
    const pair=()=>choose({offers:[main,other],rows,request:{...request,purpose,tasks},upgrades:new Map(),
      invoke:async()=>({order:[0,1],upgrades:[]})});
    assert.deepEqual((await pair()).selected,[main]);
    other.total=819000;
    assert.deepEqual((await pair()).selected,[main,other]);
  }
});
