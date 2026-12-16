'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {graphicsPool,boardPool,enclosureSearch,workloadGraphicsOption}=require('../tools/hybrid/hardware-pool.cjs');
const card=(skuOver,specifications,price=100)=>({skuOver,specifications,price});
test('work GPUs do not require a game sample; keep declared workload and SKU requirements',()=>{
 const gpu=(id,gb)=>({...card(id,{gpu:id,memoryGB:gb}),category:'Видеокарты'});
 const cards=[gpu('NVIDIA A',16),gpu('Radeon B',16),gpu('NVIDIA C',8)];
 const request={purpose:'Для работы и творчества',partPreferences:{workloadGpu:{minVramGB:12,technology:'cuda'}}};
 assert.deepEqual(graphicsPool(cards,request,500),[cards[0]]);
 assert.deepEqual(graphicsPool(cards,{purpose:'Для игр'},500),[]);
 const row=(score,total)=>({total,workloadGpu:{status:'measured',score,tasks:[{priority:'primary',application:'premiere',operation:'interactive',evidence:{cohort:'a',version:'1'}}]}});
 const good=row(105,200);
 assert.equal(workloadGraphicsOption([row(95,100),good,{total:1}]),good);
});
test('heavy Premiere prefers measured graphics while retaining the RAM target and warning level',()=>{
 const {choose}=require('../tools/hybrid/platform-choice.cjs');
 const base={bus:'nvme',ram:64,ssd:4000,cores:20,vram:8,w:0,gpu:'Radeon RX 580',total:833344};
 const measured=(score)=>({status:'measured',score,tasks:[{priority:'primary',application:'premiere',operation:'interactive',evidence:{cohort:'a',version:'1'}}]});
 const balanced={...base,ssd:1000,cores:6,vram:12,gpu:'GeForce RTX 5070',total:909332,workloadGpu:measured(100)};
 const higherScore={...balanced,gpu:'GeForce RTX 5070 Ti',vram:16,workloadGpu:measured(110)};
 const preferences={work:true,recommendedVramGB:8,prioritizeMeasuredGpu:true};
 assert.equal(choose([base,balanced,{...higherScore,ram:32},{...higherScore,w:1}],preferences).row,balanced);
 assert.equal(choose([base,{...balanced,ram:32}],preferences).row,base);
 assert.equal(choose([base,{...balanced,workloadGpu:null}],preferences).row,base);
 assert.equal(choose([base,balanced],{...preferences,prioritizeMeasuredGpu:false}).row,base);
});
test('a validated gaming platform with the same GPU is ranked by a common broad CPU test',()=>{
 const {measuredGamingPlatform}=require('../tools/hybrid/platform-choice.cjs');
 const {url,metric}=require('../tools/performance-evidence.cjs').getBenchmarkData().computerbase.cpu;
 const anchor={gpu:'RTX 5080',vram:16,w:0,total:1500000};
 const platform=(model,referenceFps,total)=>({...anchor,total,cpuEvidence:{model,url,metric,referenceFps}});
 const sixCore=platform('Ryzen 5 9600X',126.2,1160000),fast=platform('Ryzen 7 9800X3D',182.2,1300000);
 const differentTest={...fast,cpuEvidence:{...fast.cpuEvidence,url:'other',referenceFps:300}};
 const differentGpu={...fast,gpu:'RTX 5070 Ti'};
 assert.equal(measuredGamingPlatform([anchor,sixCore,fast,differentTest,differentGpu],anchor),fast);
 assert.equal(measuredGamingPlatform([anchor,sixCore,differentTest,differentGpu],anchor),null);
});
test('gaming compares complete platforms after normalizing equivalent socket and DIMM labels',()=>{
 const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
 const {createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
 const {prepare}=require('../tools/hybrid/prepare.cjs');
 const branch={code:'PAV',source_label:'OVER PAV',city:'Павлодар',kind:'branch',active:true};
 const request={city:branch.city,purpose:'Для игр',tasks:'Cyberpunk 2077',budget:1080000,cpu:'На усмотрение специалиста',
   partPreferences:{skus:{},gamingResolution:'1440p'}};
 const scope={organizationId:1,city:branch.city,pickupBranch:branch.code,request};
 function result(normalized){
   const rows=createBuildFixture().getBuildCandidates();
   const intel=structuredClone(rows[0]),board=structuredClone(rows[1]);
   const rename=(row,sku,name)=>{
     row.skuOver=sku;
     row.product={skuOver:sku,name,manufacturer:'Intel'};
     row.component.officialModel=name;
   };
   rename(intel,'11','Intel Core i5-14400F');
   rename(board,'12','Intel B760 DDR5');
   Object.assign(intel.component.facts.processorSpecifications.value,{socket:'LGA1700',integratedGraphics:false});
   Object.assign(board.component.facts.motherboardSpecifications.value,{socket:normalized?'LGA1700':'LGA 1700',chipset:'B760'});
   rows.push(intel,board);
   rows.find(r=>r.skuOver==='3').component.facts.memorySpecifications.value.formFactor=normalized?'DIMM':'UDIMM';
   rows.find(r=>r.skuOver==='9').component.facts.cpuCoolerSpecifications.value.mountingSockets.push(normalized?'LGA1700':'LGA 1700');
   rows.find(r=>r.skuOver==='5').offer.price=800000;
   const localData={getBuildCandidates:()=>rows,getBranches:()=>[branch],getRules:()=>[],getRulesVersion:()=>null,
     getOperations:()=>({branches:[branch],routes:[],version:1})};
   const cat=createAiCatalogSession({...scope,localData});
   const {options,minimum}=prepare({cat,scope,localData});
   assert.equal(minimum,null);
   const witness=cpu=>options.find(o=>o.parts.some(p=>p.skuOver===cpu)&&o.parts.some(p=>p.skuOver==='5')&&
     o.parts.some(p=>p.skuOver==='3'&&p.quantity===2));
   return ['1','11'].map(cpu=>{
     const option=witness(cpu);
     assert.ok(option,JSON.stringify(options));
     assert.equal(option.total,request.budget);
     assert.ok(cat.validate({snapshotId:cat.snapshotId,parts:option.parts}).ok);
     return option.parts;
   });
 }
 assert.deepEqual(result(false),result(true));
});
test('editing seeds include a full CPU and SSD upgrade with the same GPU and 64 GB across sockets',()=>{
 const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
 const {createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
 const {prepare}=require('../tools/hybrid/prepare.cjs');
 const rows=createBuildFixture().getBuildCandidates();
 function add(source,sku,name,facts,price){
   const row=structuredClone(rows.find(r=>r.skuOver===source));
   row.skuOver=sku;
   row.product={...row.product,skuOver:sku,name};
   row.component.officialModel=name;
   Object.assign(Object.values(row.component.facts)[0].value,facts);
   row.offer.price=price;
   rows.push(row);
 }
 add('1','11','AMD Ryzen 7 5700X',{socket:'AM4',cores:8,threads:16,memoryTypes:['DDR4'],integratedGraphics:false},80000);
 add('2','12','X570 mATX board',{socket:'AM4',chipset:'X570',memoryType:'DDR4'},55000);
 add('3','13','DDR4 16 GB DIMM',{memoryType:'DDR4'},25000);
 add('3','14','DDR5 32 GB UDIMM',{capacityGB:32,formFactor:'UDIMM'},100000);
 add('6','15','NVMe 2 TB',{capacityGB:2000,tbw:1200},95000);
 rows.find(r=>r.skuOver==='9').component.facts.cpuCoolerSpecifications.value.mountingSockets.push('AM4');
 const branch={code:'OVER_PAV',source_label:'OVER PAV',city:'Павлодар',name:'Shop',kind:'branch',active:true};
 const localData={getBuildCandidates:()=>rows,getBranches:()=>[branch],getRules:()=>[],getRulesVersion:()=>null,
   getOperations:()=>({branches:[branch],routes:[],version:1})};
 const request={city:branch.city,cpu:'AMD',purpose:'Для работы и творчества',tasks:'Premiere Pro, монтаж 4K',budget:650000};
 const scope={organizationId:1,city:request.city,pickupBranch:branch.code,request};
 const cat=createAiCatalogSession({...scope,localData});
 const {options}=prepare({cat,scope,localData});
 const target=options.find(o=>o.parts.some(p=>p.skuOver==='11')&&o.parts.some(p=>p.skuOver==='15')&&
   o.parts.some(p=>p.skuOver==='5')&&o.parts.some(p=>p.skuOver==='13'&&p.quantity===4));
 assert.ok(target,JSON.stringify(options));
 assert.equal(target.total,request.budget);
 assert.deepEqual(target.warnings,[]);
 assert.ok(options.some(o=>o.parts.some(p=>p.skuOver==='1')&&o.parts.some(p=>p.skuOver==='5')&&
   o.parts.some(p=>p.skuOver==='14'&&p.quantity===2)));
});
test('equipment on a board beyond nine cheaper boards remains available',()=>{
 const boards=Array.from({length:15},(_,i)=>card(String(i),{chipset:'B860',memoryType:'DDR5',m2Slots:i===12?3:1}));
 const {all,features}=boardPool(boards);
 assert.equal(all.length,15);
 assert.deepEqual(features,[boards[0],boards[12]]);
});
test('office seeds use the normal budget when a verified build fits and the minimum estimate otherwise',()=>{
 const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
 const {createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
 const {prepare}=require('../tools/hybrid/prepare.cjs');
 const rows=createBuildFixture().getBuildCandidates();
 const branch={code:'PAV',source_label:'OVER PAV',city:'Павлодар',name:'Shop',kind:'branch',active:true};
 const localData={getBuildCandidates:()=>rows,getBranches:()=>[branch],getRules:()=>[],getRulesVersion:()=>null,
   getOperations:()=>({branches:[branch],routes:[],version:1})};
 function office(budget){
   const request={city:branch.city,cpu:'AMD',purpose:'Для офиса',tasks:'Word и 1С',budget};
   const scope={organizationId:1,city:branch.city,pickupBranch:branch.code,request};
   const cat=createAiCatalogSession({...scope,localData});
   return {cat,...prepare({scope,cat,localData})};
 }
 const fits=office(240000);
 assert.equal(fits.minimum,null);
 assert.equal(fits.options[0].total,240000);
 assert.ok(fits.cat.validate({snapshotId:fits.cat.snapshotId,parts:fits.options[0].parts}).ok);
 const short=office(239999);
 assert.equal(short.minimum.total,240000);
 assert.equal(short.minimum.shortfall,1);
 assert.equal(short.cat.validate({snapshotId:short.cat.snapshotId,parts:short.options[0].parts}).ok,false);
});
test('search all enclosures against actual GPU, board, cooling and PSU before sampling',()=>{
 const spec={motherboardFormFactors:['Micro ATX'],maxGpuLengthMm:200,maxCpuCoolerHeightMm:150,
  maxPsuLengthMm:145,psuFormFactors:['ATX'],preinstalledFans:'0',radiatorSupport:['top 240 mm']};
 const cards=Array.from({length:14},(_,i)=>card(String(i),{...spec,maxGpuLengthMm:i<10?180:275,
  preinstalledFans:i===13?'1 x 120 mm':'0'}));
 const search=enclosureSearch(cards,'Для игр');
 const b=card('board',{formFactor:'Micro ATX',rearConnector:false}),k=card('tower',{dimensionsMm:{heightMm:140}}),
  g=card('gpu',{dimensions:{lengthMm:250}}),p=card('psu',{lengthMm:140,formFactor:'ATX'});
 const result=search(b,k,g,p);
 assert.equal(result.all.length,4);
 assert.deepEqual(result.features,[cards[10],cards[13]]);
 Object.assign(cards[12].specifications,{widthMm:210,depthMm:350,heightMm:380});
 Object.assign(cards[10].specifications,{widthMm:286,depthMm:340,heightMm:300});
 const ranked=enclosureSearch(cards,'Для игр',{rankBy:['deskArea']})(b,k,g,p);
 assert.equal(ranked.features[0],cards[12]);
 assert.deepEqual(ranked.all,result.all);
 assert.equal(search(b,card('aio',{radiatorSizeMm:360}),g,p).all.length,0);
 assert.equal(search(b,card('aio',{radiatorSizeMm:240}),g,p).all.length,4);
 assert.equal(search(b,k,g,card('long psu',{lengthMm:160,formFactor:'ATX'})).all.length,0);
 assert.equal(search(card('rear',{...b.specifications,rearConnector:true}),k,g,p).all.length,0);
});

test('enclosure search separates the cache for microATX boards of different widths',()=>{
 const common={motherboardFormFactors:['Micro-ATX','Mini-ITX'],maxGpuLengthMm:275,maxCpuCoolerHeightMm:150,
  maxPsuLengthMm:145,psuFormFactors:['ATX'],preinstalledFans:'0'};
 const compact=card('compact',{...common,maxMicroAtxBoardWidthMm:185});
 const standard=card('standard',common);
 const search=enclosureSearch([compact,standard],'Для игр');
 const b={formFactor:'Micro-ATX',rearConnector:false};
 const k=card('tower',{dimensionsMm:{heightMm:140}}),g=card('gpu',{dimensions:{lengthMm:250}}),
   p=card('psu',{lengthMm:140,formFactor:'ATX'});
 assert.deepEqual(search(card('wide',{...b,boardWidthMm:193}),k,g,p).all,[standard]);
 assert.deepEqual(search(card('narrow',{...b,boardWidthMm:185}),k,g,p).all,[compact,standard]);
 assert.deepEqual(search(card('unknown',b),k,g,p).all,[standard]);
});
