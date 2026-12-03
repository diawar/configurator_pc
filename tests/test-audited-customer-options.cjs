const test=require('node:test'),assert=require('node:assert/strict');
const {customerOfferOrder}=require('../tools/audited-customer-options.cjs');
const {buildAdvantages}=require('../tools/build-advantages.cjs');

test('Premiere: an empty presentation list cannot hide an audited GPU/storage tradeoff in budget',()=>{
 const request={purpose:'Для работы и творчества',variantCount:3};
 function pair(total,gb,score){
   return {validation:{ok:true,total,warnings:[]},changes:[
     {category:'Видеокарты',selectedSku:'gpu1',alternativeSku:'gpu2'},
     {category:'Твердотельные диски (SSD)',selectedResources:{capacityGB:2000},alternativeResources:{capacityGB:gb},selectedQuantity:1,alternativeQuantity:1}],
     evidence:[{field:'performance.workload.score',selectedSku:'gpu1',alternativeSku:'gpu2',selectedValue:102.1003736241543,alternativeValue:score}]};
 }
 const decision={selectedTotal:1453620,comparisons:[pair(1489301,128,108.3712),pair(1483414,1024,108.3712),pair(1128187,4000,88.7004)]};
 const issues=decision.comparisons.map((_,index)=>({id:'c'+index,index}));
 const eligible=new Map([['c0',['gpu','ssd','interface']],['c1',['gpu','ssd']],['c2',['gpu','ssd']]]);
 const properties=Object.fromEntries(issues.map(({id})=>[id,{properties:{mainPriority:{enum:[null,'storage','Видеокарты']}}}]));
 const result={customerOffers:[]};
 for(const {id} of issues)result[id]={verdict:'justified',mainPriority:id==='c2'?'Видеокарты':'storage',
   alternativePriority:id==='c2'?'storage':'Видеокарты',reason:'Аудитор сверил SSD и измерение для Premiere.'};
 const run=()=>customerOfferOrder({request,decision,eligible,schema:{properties},result,issues});
 assert.deepEqual(run(),['c2','c1']);
 result.c1.customerExclusion='Не выполнено требование клиента';decision.comparisons[0].validation.warnings.push('Требует проверки');
 assert.deepEqual(run(),['c2']);
 decision.comparisons[2].evidence[0].field='performance.gaming.rankingFps';
 assert.deepEqual(run(),[]);
});

test('editing benefits omit capacities already visible in the product names',()=>{
 const parts=[{skuOver:'m',quantity:1},{skuOver:'s',quantity:1}];
 const inventory=[{skuOver:'m',component:{facts:{memorySpecifications:{value:{capacityGB:64,moduleCount:2}}}}},
   {skuOver:'s',component:{facts:{solidStateDriveSpecifications:{value:{capacityGB:2000,interface:'PCIe NVMe'}}}}}];
 const text=buildAdvantages(parts,inventory,{tasks:'Premiere 2K'}).join(' ');
 assert.equal(text,'');
});
test('gaming benefits explain how two drives can be used',()=>{
 const parts=[{skuOver:'g',quantity:1},{skuOver:'m',quantity:2},{skuOver:'s',quantity:1},{skuOver:'t',quantity:1}];
 const row=(skuOver,key,value)=>({skuOver,component:{facts:{[key]:{value}}}});
 const inventory=[row('g','graphicsCardSpecifications',{memoryGB:12}),row('m','memorySpecifications',{capacityGB:16,moduleCount:1}),
  row('s','solidStateDriveSpecifications',{capacityGB:1000,interface:'PCIe NVMe'}),
  row('t','solidStateDriveSpecifications',{capacityGB:2048,interface:'PCIe NVMe'})];
 const benefits=buildAdvantages(parts,inventory,{purpose:'Для игр'});
 assert.deepEqual(benefits,['Два NVMe SSD позволяют разделить систему и файлы.']);
 assert.doesNotMatch(benefits.join(' '),/FPS|1440p|4K/);
});
test('same SSD capacity benefit cannot fill both public alternatives even if the auditor ranked SATA first',()=>{
 const comparisons=[{total:1430407,capacity:2048},{total:1412100,capacity:2000}].map(c=>({validation:{ok:true,total:c.total,warnings:[]},changes:[{category:'Твердотельные диски (SSD)',selectedResources:{capacityGB:1000},alternativeResources:{capacityGB:c.capacity},selectedQuantity:1,alternativeQuantity:1}]}));
 const ids=['sata','nvme'];
 const priorities={verdict:'justified',workloadValue:'Место для проектов',mainPriority:'price',alternativePriority:'storage'};
 const selected=customerOfferOrder({request:{variantCount:3},decision:{selectedTotal:1325582,comparisons},eligible:new Map([['sata',['ssd','interface']],['nvme',['ssd']]]),
   schema:{properties:Object.fromEntries(ids.map(id=>[id,{properties:{mainPriority:{enum:['price','storage']}}}]))},
   result:{customerOffers:ids,sata:priorities,nvme:priorities},issues:ids.map((id,index)=>({id,index}))});
 assert.deepEqual(selected,['nvme']);
});
