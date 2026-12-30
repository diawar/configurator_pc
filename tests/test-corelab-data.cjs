'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createCorelabData: createData}=require('../tools/corelab-data.cjs');
const operations={branches:[{code:'PAV',name:'PAV',city:'Павлодар',kind:'branch',active:true,source_label:'OVER PAV'},
  {code:'ALP',name:'ALP',city:'Алматы',kind:'branch',active:true,source_label:'OVER ALP'},
  {code:'AS',name:'AS',city:'Астана',kind:'branch',active:true,source_label:'OVER AS'},
  {code:'AZ',name:'Azerti',city:'Алматы',kind:'supplier_warehouse',active:true,source_label:'Azerti'}],
  routes:[{from_branch:'AZ',to_branch:'PAV',workdays:5},{from_branch:'AZ',to_branch:'ALP',workdays:1},{from_branch:'AZ',to_branch:'AS',workdays:5}]};
const createCorelabData=(items,root,settings)=>createData(items,root,{operations,...settings});

test('Astana timed discount and quote expire at the exact minute without a catalogue reload',t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-10T04:59:59.999Z')});
  const promotion={enabled:true,theme:'new_year',name:'Зима',percent:7,
    start:'2026-12-10',start_time:'10:00',end:'2026-12-30',end_time:'19:00'};
  const data=createData([{skuOver:'801',name:'RAM',category:'Оперативная память',attributes:{memory_frequency:6000},
    offers:[{price:118000,priceBonus:114760,dealersData:['OVER PAV (2)']}]}],
    undefined,{paymentPricing:'p1',operations:{...operations,promotion}});
  const read=budgetPayment=>data.getBuildCandidates('Павлодар','PAV',{budgetPayment})[0].offer;
  const {quoteExpiry}=require('../tools/pc-builder.cjs');
  assert.equal(read('full').price,114760);
  t.mock.timers.tick(1);
  assert.equal(read('full').price,106727);
  assert.equal(quoteExpiry(new Date().toISOString(),[read()]),'2026-12-11T05:00:00.000Z');
  t.mock.timers.setTime(Date.parse('2026-12-30T13:59:59.999Z'));
  const discounted=read('full');
  assert.equal(discounted.price,106727);
  assert.equal(discounted.promotion.end_time,'19:00');
  assert.equal(quoteExpiry(new Date().toISOString(),[discounted]),'2026-12-30T14:00:00.000Z');
  assert.equal(quoteExpiry(new Date().toISOString(),[read()]),'2026-12-30T14:00:00.000Z');
  assert.equal(read().price,118000);
  t.mock.timers.tick(1);
  assert.equal(read().price,118000);
  assert.equal(read('full').price,114760);
  assert.equal(read().promotion,undefined);
});

test('promotion discounts city bonus per unit, inclusive Kazakhstan dates, preserves loan',t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-16T18:59:59Z')});
  const promotion={enabled:true,theme:'new_year',name:'Зимняя акция',percent:7,start:'2026-12-17',end:'2026-12-17'};
  const data=createData([{skuOver:'801',name:'RAM',category:'Оперативная память',attributes:{memory_frequency:6000},
    offers:[{price:118000,priceBonus:95000,cityPrices:{Павлодар:{priceBonus:114760}},dealersData:['OVER PAV (2)']}]}],
    undefined,{operations:{...operations,promotion}});
  const read=budgetPayment=>data.getBuildCandidates('Павлодар','PAV',{budgetPayment})[0].offer;
  assert.equal(read().bonusPrice,114760);
  t.mock.timers.tick(1000);
  const offer=read('full');
  assert.equal(offer.price,106727);
  assert.equal(offer.loanPrice,118000);
  assert.equal(read().price,118000);
  const {bonusPriceForQuantity}=require('../tools/pc-builder.cjs');
  const {clubQuotePricing}=require('../app/quote-part-order.js');
  const club=clubQuotePricing({total:236000,parts:[{price:236000,...bonusPriceForQuantity(offer.bonusPrice,2,offer.promotion)}]});
  assert.equal(club.total,213454);
  assert.equal(club.promotion.base,229520);
  assert.equal(club.promotion.theme,'new_year');
  assert.equal(require('../tools/pc-builder.cjs').quoteExpiry('2026-12-17T12:00:00Z',[offer]),'2026-12-17T19:00:00.000Z');
  t.mock.timers.tick(86400000);
  assert.equal(read().bonusPrice,114760);
});

test('P1 bonus price follows the selected warehouse offer and zero is omitted',()=>{
  const data=createCorelabData([
    {skuOver:'801',name:'RAM',category:'Оперативная память',attributes:{memory_frequency:6000},
      offers:[{price:10000,priceBonus:'9500.25',dealersData:['OVER PAV (2)']}]},
    {skuOver:'802',name:'RAM',category:'Оперативная память',attributes:{memory_frequency:5200},
      offers:[{price:8000,priceBonus:'0.00',dealersData:['OVER PAV (2)']}]}
  ]);
  const [first,second]=data.getBuildCandidates('Павлодар');
  assert.equal(first.offer.price,10000);
  assert.equal(first.offer.bonusPrice,9500.25);
  assert.equal(second.offer.bonusPrice,undefined);
});

test('P1 uses the destination city price and falls back separately for each payment method',()=>{
  const data=createCorelabData([{
    skuOver:'803',name:'SSD',category:'Твердотельные диски (SSD)',attributes:{capacity:480},
    offers:[{price:'50000.00',priceBonus:'47500.00',dealersData:['Azerti (4)'],
      cityPrices:{'Алматы':{price:48460},'Астана':{price:52318,priceBonus:49500.25}}}]
  }]);
  const row=(city,branch,budgetPayment)=>data.getBuildCandidates(city,branch,{budgetPayment})[0].offer;
  assert.deepEqual([row('Алматы','ALP').price,row('Астана','AS').price,row('Павлодар','PAV').price],
    [48460,52318,50000]);
  assert.equal(row('Алматы','ALP','full').price,47500);
  assert.equal(row('Алматы','ALP','full').loanPrice,48460);
  assert.equal(row('Астана','AS','full').price,49500.25);
  assert.equal(row('Астана','AS','full').loanPrice,52318);
  assert.equal(row('Павлодар','PAV','full').price,47500);
});

test('an OVER intercity quote uses Almaty prices even when the assembly branch is elsewhere',async()=>{
  const {withIntercityBuild}=require('../tools/organization-logistics.cjs');
  const data=createCorelabData([{
    skuOver:'803',name:'SSD',category:'Твердотельные диски (SSD)',attributes:{capacity:480},
    offers:[{price:50000,priceBonus:47500,dealersData:['Azerti (4)'],
      cityPrices:{'Алматы':{price:48460},'Павлодар':{price:51100},'Астана':{price:52318}}}]
  }],undefined,{operations:{...operations,intercity_branch_code:'PAV',intercity_delivery:{terms:'Доставка'}}});
  const request={city:'Павлодар',intercityDelivery:true,deliveryCity:'Астана'};
  const result=await withIntercityBuild(request,data,1,(body,catalog,scope)=>{
    assert.equal(body.pickupBranch,'PAV');
    const [candidate]=catalog.getBuildCandidates(body.city,body.pickupBranch);
    assert.equal(candidate.offer.price,48460);
    assert.equal(candidate.offer.days,5);
    assert.equal(scope(data).getBuildCandidates(body.city,body.pickupBranch)[0].offer.price,48460);
    return {status:200,payload:{build:{total:candidate.offer.price}}};
  });
  assert.equal(result.payload.build.deliveryCity,'Астана');
});

test('editor can use a supplier with enough units without adding stock across warehouses',()=>{
  const {offerForQuantity,withQuantityOffers}=require('../tools/urgent-build.cjs');
  const data=createCorelabData([{skuOver:'801',name:'RAM',category:'Оперативная память',attributes:{memory_frequency:6000},
    offers:[{price:10000,dealersData:['OVER PAV (1)','Azerti (4)']}]}]);
  const [row]=withQuantityOffers(data).getBuildCandidates('Павлодар','PAV');
  assert.equal(offerForQuantity(row,1).supplier,'OVER PAV');
  assert.equal(offerForQuantity(row,3).supplier,'Azerti');
  assert.equal(offerForQuantity(row,3).days,5);
  assert.equal(offerForQuantity(row,5),undefined);
});

test('normal builds and the AI search price the full line at one eligible warehouse',()=>{
  const {offerForQuantity}=require('../tools/urgent-build.cjs');
  const {createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
  const data=createCorelabData([{skuOver:'801',name:'RAM',category:'Оперативная память',
    attributes:{memory_frequency:3200,memory_type:'DDR4',capacity:16},
    offers:[{price:10000,dealersData:['OVER PAV (1)']},{price:11000,dealersData:['Azerti (2)']}]}]);
  const [row]=data.getBuildCandidates('Павлодар','PAV');
  assert.equal(offerForQuantity(row,1).supplier,'OVER PAV');
  assert.equal(offerForQuantity(row,2).supplier,'Azerti');
  assert.equal(offerForQuantity(row,3),undefined);
  const session=createAiCatalogSession({localData:data,organizationId:1,city:'Павлодар',pickupBranch:'PAV',
    request:{purpose:'Для игр',tasks:'Игры',budget:600000,cpu:'AMD'}});
  const [pair]=session.search({minStock:2}).items;
  assert.equal(pair.price,11000);
  assert.equal(pair.transferBusinessDays,5);
  assert.equal(session.search({minStock:2,maxPrice:10000}).total,0);
  assert.equal(session.search({minStock:3}).total,0);
  assert.equal(session.search({}).items[0].price,10000);
});

test('manufacturer Sone measurements never become dBA values in selection',()=>{
  const rows=createCorelabData([{skuOver:'803',name:'P8',category:'Охлаждение для корпусов ПК',
    offers:[{price:10000,dealersData:['OVER PAV (2)']}],attributes:{case_fan_noise_sone:0.3}}])
    .getBuildCandidates('Павлодар');
  const spec=rows[0].component.facts.caseFanSpecifications.value;
  assert.equal(spec.noiseSone,0.3);
  assert.equal(spec.noiseDba,undefined);
});

test('rated RAM timings and explicit motherboard profile support reach selection',()=>{
  const offers=[{price:10000,dealersData:['OVER PAV (2)']}];
  const rows=createCorelabData([
    {skuOver:'801',name:'RAM',category:'Оперативная память',offers,attributes:{memory_frequency:6000,memory_timings:'30-36-36-76',memory_profiles:['EXPO','XMP 3.0']}},
    {skuOver:'802',name:'Board',category:'Материнские платы',offers,attributes:{motherboard_memory_profiles:['EXPO']}}
  ]).getBuildCandidates('Павлодар');
  assert.equal(rows[0].component.facts.memorySpecifications.value.timings,'30-36-36-76');
  assert.deepEqual(rows[0].component.facts.memorySpecifications.value.profiles,['EXPO','XMP 3.0']);
  assert.deepEqual(rows[1].component.facts.motherboardSpecifications.value.memoryProfiles,['EXPO']);
});

test('case clearance uses the verified PCB width from catalog dimensions',()=>{
  const offers=[{price:10000,dealersData:['OVER PAV (1)']}];
  const rows=createCorelabData([
    {skuOver:'801',name:'Board',category:'Материнские платы',offers,attributes:{motherboard_form_factor:'Micro-ATX',
      motherboard_dimensions_mm:'226 × 184,5 мм',motherboard_dimensions_reported:true}},
    {skuOver:'802',name:'Unverified board',category:'Материнские платы',offers,attributes:{motherboard_form_factor:'Micro-ATX',
      motherboard_dimensions_mm:'226 x 185 mm'}},
    {skuOver:'803',name:'Compact case',category:'Корпуса',offers,attributes:{case_width_mm:275,case_microatx_max_board_width_mm:185}}
  ]).getBuildCandidates('Павлодар');
  assert.equal(rows[0].component.facts.motherboardSpecifications.value.boardWidthMm,184.5);
  assert.equal(rows[1].component.facts.motherboardSpecifications.value.boardWidthMm,undefined);
  assert.equal(rows[2].component.facts.caseSpecifications.value.maxMicroAtxBoardWidthMm,185);
});

test('cooling and lighting inventories reach the builder without counting CPU/PUMP as chassis headers',()=>{
  const cpu={kind:'cpu_fan_header',count:1,roles:['cpu_fan']};
  const shared={kind:'combo_fan_header',count:2,roles:['pump','system_fan']};
  const fan=[{kind:'fan_pwm_4pin',count:1,current_a:0.3}];
  const light=[{kind:'argb_3pin_5v',count:1}];
  const offers=[{price:5000,dealersData:['OVER PAV (1)']}];
  const rows=createCorelabData([
    {skuOver:'901',name:'Board',category:'Материнские платы',attributes:{motherboard_fan_headers:[cpu,shared],motherboard_lighting_headers:light},offers},
    {skuOver:'902',name:'AIO',category:'Системы водяного / жидкостного охлаждения (СЖО)',attributes:{cooler_fan_connectors:fan,aio_pump_connectors:fan,cooling_lighting_connectors:light},offers}
  ]).getBuildCandidates('Павлодар');
  const b=rows[0].component.facts.motherboardSpecifications.value;
  assert.equal(b.fanHeaders,2);
  assert.deepEqual(b.coolingHeaders,[cpu,shared]);
  const c=rows[1].component.facts.cpuCoolerSpecifications.value;
  assert.deepEqual(c.fanConnectors,fan);
  assert.deepEqual(c.pumpConnectors,fan);
  assert.deepEqual(c.lightingConnectors,light);
});

test('builder candidates use CoreLab name, current offer price and stock',()=>{
  const data=createCorelabData([{skuOver:'55398',name:'Текущее название CoreLab',
    productUrl:'https://over-shop.kz/catalog/example/55398/',
    article:'Core i5-12400 OEM',manufacturer:'Intel',category:'Процессоры',
    attributes:{socket:'LGA1700',cores:6,cpu_memory_type:'DDR4 / DDR5',integrated_graphics:true,cpu_p_core_base_clock_ghz:2.5,cpu_e_core_base_clock_ghz:1.8},
    offers:[{price:'91000.00',dealersData:['OVER PAV (1) - 71590 / 71590 / 88590']}]}]);
  const candidate=data.getBuildCandidates('Павлодар')[0];
  assert.equal(candidate.product.name,'Текущее название CoreLab');
  assert.equal(candidate.product.productUrl,'https://over-shop.kz/catalog/example/55398/');
  assert.equal(candidate.offer.price,91000);
  assert.equal(candidate.offer.quantity,1);
  assert.equal(candidate.component.facts.processorSpecifications.value.socket,'LGA1700');
  assert.equal(candidate.component.facts.processorSpecifications.value.pCoreBaseClockGHz,2.5);
  assert.equal(candidate.component.facts.processorSpecifications.value.eCoreBaseClockGHz,1.8);
  assert.equal(candidate.component.facts.processorSpecifications.value.baseClockGHz,undefined);
  assert.deepEqual(candidate.component.facts.processorSpecifications.value.memoryTypes,['DDR4','DDR5']);
  assert.equal(candidate.component.facts.processorSpecifications.value.tdpW,undefined);
  assert.equal(data.status().catalogSource,'corelab');
  assert.equal(data.status().technicalSource,'corelab');
  assert.equal(createCorelabData([]).getBuildCandidates('Павлодар').length,0);
  assert.equal(createCorelabData([{skuOver:'55398',name:'Несовпадающий товар',
    article:'другой артикул',manufacturer:'Intel',category:'Процессоры',
    offers:[{price:'1.00',dealersData:['OVER PAV (1)']}]}]).getBuildCandidates('Павлодар').length,0);
});

test('PSU connector facts use the configured 12V-2x6 attribute code',()=>{
  const data=createCorelabData([{skuOver:'88900001',name:'FSP VITA GM 850W',
    article:'VITA-850GM',manufacturer:'FSP',category:'Блоки питания',
    attributes:{psu_power_w:850,psu_length_mm:140,psu_form_factor:'ATX',
      psu_pcie_6plus2_count:4,psu_connector12v2x6_count:1,
      psu_cpu_connectors:['2 x CPU 4+4-pin']},
    offers:[{price:'65000.00',dealersData:['OVER PAV (1)']}]}]);
  const spec=data.getBuildCandidates('Павлодар')[0].component.facts.powerSupplySpecifications.value;
  assert.equal(spec.pciE6Plus2Count,4);
  assert.equal(spec.connector12V2x6Count,1);
  assert.deepEqual(spec.cpuConnectors,['2 x CPU 4+4-pin']);
});

test('builder receives verified memory, GPU power and case PSU fit attributes',()=>{
  const offer=[{price:'50000.00',dealersData:['OVER PAV (1)']}];
  const items=[
    {skuOver:'1',name:'CPU',category:'Процессоры',attributes:{max_memory_gb:128},offers:offer},
    {skuOver:'2',name:'GPU',category:'Видеокарты',attributes:{gpu_board_power_w:250,
      gpu_pcie_interface:'PCIe 5.0',gpu_power_connectors:['8-pin x 2']},offers:offer},
    {skuOver:'3',name:'Case',category:'Корпуса',attributes:{case_psu_form_factor:['ATX','SFX'],
      case_drive_bays_25:6,case_drive_bays_35:2,case_drive_bays_shared_25_35:2,
      case_front_panel:'Сетка',case_side_panel:'Стекло',case_width_mm:220.5,case_height_mm:460,case_depth_mm:420},offers:offer}
  ];
  const rows=createCorelabData(items).getBuildCandidates('Павлодар');
  assert.equal(rows[0].component.facts.processorSpecifications.value.maxMemoryGB,128);
  assert.equal(rows[1].component.facts.graphicsCardSpecifications.value.boardPowerW,250);
  assert.deepEqual(rows[1].component.facts.graphicsCardSpecifications.value.powerConnectors,['8-pin x 2']);
  assert.deepEqual(rows[2].component.facts.caseSpecifications.value.psuFormFactors,['ATX','SFX']);
  assert.equal(rows[2].component.facts.caseSpecifications.value.driveBays25,6);
  assert.equal(rows[2].component.facts.caseSpecifications.value.sharedDriveBays,2);
  const {frontPanel,sidePanel,widthMm,heightMm,depthMm}=rows[2].component.facts.caseSpecifications.value;
  assert.deepEqual({frontPanel,sidePanel,widthMm,heightMm,depthMm},
    {frontPanel:'Сетка',sidePanel:'Стекло',widthMm:220.5,heightMm:460,depthMm:420});
});

test('case ventilation and motherboard fan headers reach the builder from CoreLab',()=>{
  const offers=[{price:'50000.00',dealersData:['OVER PAV (1)']}];
  const rows=createCorelabData([
    {skuOver:'4',name:'Board',category:'Материнские платы',attributes:{motherboard_fan_headers:2,
      motherboard_chipset:'B650',motherboard_cpu_power_connectors:['1 x CPU 8-pin']},offers},
    {skuOver:'5',name:'Case',category:'Корпуса',attributes:{case_preinstalled_fans:'0',
      case_fan_mounts:['Front: 120 mm','Rear: 120 mm']},offers}
  ]).getBuildCandidates('Павлодар');
  assert.equal(rows[0].component.facts.motherboardSpecifications.value.fanHeaders,2);
  assert.equal(rows[0].component.facts.motherboardSpecifications.value.chipset,'B650');
  assert.deepEqual(rows[0].component.facts.motherboardSpecifications.value.cpuPowerConnectors,['1 x CPU 8-pin']);
  assert.equal(rows[1].component.facts.caseSpecifications.value.preinstalledFans,'0');
  assert.deepEqual(rows[1].component.facts.caseSpecifications.value.fanMounts,
    ['Front: 120 mm','Rear: 120 mm']);
  assert.equal(rows[1].component.facts.caseSpecifications.value.sidePanel,undefined);
  assert.equal(rows[1].component.facts.caseSpecifications.value.depthMm,undefined);
});

test('X870 platform features and Ryzen series reach the builder in comparable form',()=>{
  const offers=[{price:'255863.00',dealersData:['Azerti (4)']}];
  const rows=createCorelabData([{skuOver:'88956113',name:'ASUS X870E',
    category:'Материнские платы',attributes:{motherboard_chipset:'X870E',
      motherboard_supported_cpu_series:['AMD Ryzen 9000 Series'],
      motherboard_lan:'5 Gigabit Ethernet',motherboard_wifi_built_in:true,
      motherboard_wifi:'Wi-Fi 7',motherboard_usb4_ports:2},offers}])
    .getBuildCandidates('Алматы');
  assert.equal(rows.length,1);
  const spec=rows[0].component.facts.motherboardSpecifications.value;
  assert.deepEqual(spec.supportedCpuSeries,['Ryzen 9000']);
  assert.equal(spec.lan,'5 Gigabit Ethernet');
  assert.equal(spec.wifiBuiltIn,true);
  assert.equal(spec.wifi,'Wi-Fi 7');
  assert.equal(spec.usb4Ports,2);
});

test('front USB requirements and internal motherboard headers retain JSON inventories',()=>{
  const offers=[{price:'50000.00',dealersData:['OVER PAV (1)']}];
  const boardUsb=[{kind:'usb2_9pin',count:1,raw:'1 x USB 2.0 internal header'}];
  const caseUsb=[{kind:'usb2_9pin',count:1,ports:2,raw:'2 x USB 2.0'}];
  const rows=createCorelabData([
    {skuOver:'10',name:'Board',category:'Материнские платы',attributes:{
      motherboard_internal_usb_headers:boardUsb},offers},
    {skuOver:'11',name:'Case',category:'Корпуса',attributes:{
      case_front_usb_headers:caseUsb},offers}
  ]).getBuildCandidates('Павлодар');
  assert.deepEqual(rows[0].component.facts.motherboardSpecifications.value.internalUsbHeaders,boardUsb);
  assert.deepEqual(rows[1].component.facts.caseSpecifications.value.frontUsbHeaders,caseUsb);
});

test('3.5-inch HDD and SSD connection facts retain their mounting types',()=>{
  const offers=[{price:'50000.00',dealersData:['OVER PAV (1)']}];
  const rows=createCorelabData([
    {skuOver:'6',name:'HDD',category:'Жесткие диски 3.5" (для ПК)',attributes:{
      capacity:2000,storage_form_factor:'3.5 inch',storage_interface:'SATA 3',
      storage_connection:'SATA'},offers},
    {skuOver:'7',name:'SSD',category:'Твердотельные диски (SSD)',attributes:{
      capacity:1000,storage_form_factor:'2.5 inch',storage_interface:'SATA 3',
      storage_connection:'SATA'},offers}
  ]).getBuildCandidates('Павлодар');
  assert.equal(rows[0].component.facts.hardDriveSpecifications.value.formFactor,'3.5 inch');
  assert.equal(rows[0].component.facts.hardDriveSpecifications.value.connection,'SATA');
  assert.equal(rows[1].component.facts.solidStateDriveSpecifications.value.connection,'SATA');
});

test('OVER uses city installment prices and leaves city bonus and delivery intact',()=>{
  const data=createCorelabData([{
    skuOver:'88948229',name:'Apacer 2 TB',category:'Твердотельные диски (SSD)',attributes:{capacity:2000},
    offers:[{price:'149776.00',priceBonus:'142290.00',dealersData:['Azerti (4)'],
      cityPrices:{'Алматы':{price:128517,priceBonus:121000}}}]
  }],undefined,{paymentPricing:'p1'});
  const {offer}=data.getBuildCandidates('Алматы','ALP')[0];
  assert.deepEqual([offer.price,offer.bonusPrice,offer.days,offer.quantity],[128520,121000,1,4]);
  const full=data.getBuildCandidates('Алматы','ALP',{budgetPayment:'full'})[0].offer;
  assert.deepEqual([full.price,full.loanPrice],[121000,128520]);
  assert.equal(require('../tools/pc-builder.cjs').loanPriceForQuantity(full,2).loanPrice,257040);
});

test('P1 rounds Pavlodar installment prices and falls back only when the city has no price',()=>{
  const samples=[
    ['88936187','Корпус XG Cronus','Корпуса',7814,8557,8560],
    ['58686','DeepCool AG300','Кулеры для процессоров',5880,6585,6585],
    ['88951425','Hiksemi Hiker 8 GB','Оперативная память',29644,31882,31885],
  ];
  const products=samples.map(([skuOver,name,category,price,cityPrice])=>({
    skuOver,name,category,attributes:{},offers:[{price,priceBonus:4000,dealersData:['OVER PAV (3)'],
      cityPrices:{Павлодар:{price:cityPrice,priceBonus:3900}}}]
  }));
  const data=createCorelabData(products,undefined,{paymentPricing:'p1'});
  const pav=data.getBuildCandidates('Павлодар','PAV');
  assert.deepEqual(pav.map(({offer})=>offer.price),samples.map(row=>row[5]));
  assert.ok(pav.every(({offer})=>offer.bonusPrice===3900&&offer.days===0));
  const otherCity=data.getBuildCandidates('Павлодар','PAV',{priceCity:'Алматы'});
  assert.deepEqual(otherCity.map(({offer})=>offer.price),[7815,5880,29645]);
  for(const item of products) delete item.offers[0].cityPrices.Павлодар.price;
  const fallback=createCorelabData(products,undefined,{paymentPricing:'p1'});
  assert.deepEqual(fallback.getBuildCandidates('Павлодар','PAV').map(({offer})=>offer.price),[7815,5880,29645]);
  assert.deepEqual(fallback.getBuildCandidates('Павлодар','PAV',{budgetPayment:'full'}).map(({offer})=>offer.loanPrice),
    [7815,5880,29645]);
  for(const item of products) delete item.offers[0].price;
  const withoutCity=createCorelabData(products,undefined,{paymentPricing:'p1'});
  assert.deepEqual(withoutCity.getBuildCandidates('Павлодар','PAV'),[]);
  const paidInFull=withoutCity.getBuildCandidates('Павлодар','PAV',{budgetPayment:'full'});
  assert.deepEqual(paidInFull.map(({offer})=>[offer.price,offer.loanPrice,offer.days]),
    samples.map(()=>[3900,undefined,0]));
});
