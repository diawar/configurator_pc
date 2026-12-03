'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {resolvePartChange,partChangeErrorPayload}=require('../tools/part-preferences.cjs');
const {calculateAiBuildResponse}=require('../tools/ai-build-service.cjs');
const category='Твердотельные диски (SSD)';
const row=(sku,name,article,price=10000)=>({skuOver:sku,category,product:{name,article},component:{officialModel:''},offer:{price}});
const standard=row('1001','Диск SSD M.2 NVMe 1TB Kingston NV3 OEM, SNV3S/1000G','SNV3S/1000G',76145);
const short=row('1002','Диск SSD M.2 2230 NVMe 1TB Kingston NV3, SNV3SM3/1T0','SNV3SM3/1T0',53716);
const big=row('1003','Твердотельный накопитель SSD M.2 4TB Kingston NV3, SNV3S/4000G','SNV3S/4000G');
const other=row('1004','Диск SSD M.2 1TB Kingston NV2 OEM','SNV2S/1000G');
for(const q of ['поставь kingston 1tb nv3','Заменить SSD на Kingston NV3 объёмом 1 ТБ','SSD NV3 Kingston 1000 GB','хочу NV3 1тб'])
 test(`model tokens, arbitrary order and capacity aliases: ${q}`,()=>{
  assert.equal(resolvePartChange(q,[standard,big,other],null).skus[category],'1001');
 });
test('different form factors are found and disclosed, not selected by price or mistaken for absence',()=>{
 let caught;try{resolvePartChange('Заменить SSD на Kingston NV3 объёмом 1 ТБ',[standard,short,big,other],null);}catch(e){caught=e;}
 assert.equal(caught?.message,'part_request_ambiguous');
 const payload=partChangeErrorPayload(caught);
 assert.deepEqual(payload.candidates.map(c=>c.skuOver),['1001','1002']);
 assert.match(payload.reasons.join(' '),/2230/);
 assert.match(payload.reasons.join(' '),/76145/);
 assert.match(payload.reasons.join(' '),/SNV3S\/1000G/);
});
test('exact article resolves the intended variant without model metadata',()=>{
 assert.equal(resolvePartChange('Заменить SSD на SNV3S/1000G',[standard,short,big],null).skus[category],'1001');
});
test('unknown series, partial model number and wrong capacity cannot match another product',()=>{
 for(const q of ['Kingston NV30 1ТБ','Kingston NV 1ТБ','Kingston NV3 2ТБ'])
  assert.throws(()=>resolvePartChange(q,[standard,short,big,other],null),/part_request_not_found/);
});
test('capacity still constrains a populated generic official model',()=>{
 const r={...big,component:{officialModel:'Kingston NV3'}};
 assert.throws(()=>resolvePartChange('Kingston NV3 1 ТБ',[r],null),/part_request_not_found/);
});
test('AI endpoint returns concrete variants before calling a paid planner',async()=>{
 const r=await calculateAiBuildResponse({city:'Алматы',budget:890900,cpu:'AMD',purpose:'Для игр',changeRequest:'Заменить SSD на Kingston NV3 объёмом 1 ТБ'},
 {organizationId:1,loadData:async()=>({getBranches:()=>[{code:'A'}],getBuildCandidates:()=>[standard,short,big,other]}),providerFactory:()=>{throw Error('must not call AI');}});
 assert.equal(r.status,422);assert.equal(r.payload.error,'part_request_ambiguous');
 assert.deepEqual(r.payload.candidates.map(c=>c.skuOver),['1001','1002']);
});

function mountFixture(){
 const spec=(row,size)=>({...row,component:{officialModel:'',facts:{solidStateDriveSpecifications:{value:{capacityGB:1000,formFactor:`M.2 ${size}`,interface:'PCIe 4.0 NVMe',connection:'M.2'}}}}});
 const board={skuOver:'9001',category:'Материнские платы',product:{name:'Плата AM5'},component:{facts:{motherboardSpecifications:{value:{m2Interfaces:['M2_1 PCIe 4.0 x4; SSD sizes 2280']}}}}};
 return {rows:[spec(standard,'2280'),spec(short,'2230'),board],current:{parts:[{skuOver:board.skuOver,category:board.category,name:board.product.name}]}};
}
test('an exact SSD article with 2048 GB matches a request for 2 TB and a catalog button SKU',()=>{
 const {rows,current}=mountFixture();
 const drive=rows[0];
 drive.product={...drive.product,name:'AMD Radeon R3 SSD 2048GB',article:'R3MP32048G8'};
 drive.component.facts.solidStateDriveSpecifications.value.capacityGB=2048;
 for(const request of ['Поставь SSD на 2 ТБ (R3MP32048G8)','Заменить на '+drive.skuOver])
  assert.equal(resolvePartChange(request,rows,null,current).skus[category],drive.skuOver);
 assert.throws(()=>resolvePartChange('Поставь SSD на 4 ТБ (R3MP32048G8)',rows,null,current),/part_request_not_found/);
});
test('larger SSD requests pick the next confirmed capacity tier on the current board',()=>{
 const {rows,current}=mountFixture();
 const old=rows[0];
 current.parts.push({skuOver:old.skuOver,category});
 const drive=(skuOver,capacityGB,formFactor='M.2 2280')=>({...old,skuOver,component:{facts:{
  solidStateDriveSpecifications:{value:{...old.component.facts.solidStateDriveSpecifications.value,capacityGB,formFactor}}
 }}});
 rows.push(drive('3001',1024),drive('3002',2000,'M.2 2230'),drive('3003',4000),drive('3004',2048));
 assert.equal(resolvePartChange('Ссд больше объем',rows,null,current).skus[category],'3004');
});
test('show confirmed mounts first, without offering a different platform for an SSD change',()=>{
 const f=mountFixture();let error;
 try{resolvePartChange('Kingston NV3 1 ТБ',f.rows,null,f.current);}catch(e){error=e;}
 assert.equal(error?.message,'part_request_options');
 assert.deepEqual(error.candidates.map(c=>c.skuOver),['1001']);
 assert.match(error.reasons.join(' '),/подтверждённым креплением/);
});
test('explicit 2230 choice gets an immediate explanation and suitable alternative before any paid planning',async()=>{
 const f=mountFixture();
 const r=await calculateAiBuildResponse({city:'Алматы',budget:890900,cpu:'AMD',purpose:'Для игр',changeRequest:'Заменить SSD на SNV3SM3/1T0'},
  {organizationId:1,referenceBuild:f.current,loadData:async()=>({getBranches:()=>[{code:'A'}],getBuildCandidates:()=>f.rows}),providerFactory:()=>{throw Error('must not call AI');}});
 assert.equal(r.status,422);assert.equal(r.payload.error,'part_request_incompatible');
 assert.match(r.payload.reasons[0],/2230/);assert.match(r.payload.reasons[0],/не поддерживается/);
 assert.equal(r.payload.candidates[0].article,'SNV3S/1000G');
});
test('unknown mount is a missing confirmation, never a claim of incompatibility',()=>{
 const f=mountFixture();f.rows[2].component.facts.motherboardSpecifications.value.m2Interfaces=['M2_1 PCIe 4.0 x4'];
 assert.throws(()=>resolvePartChange('SNV3SM3/1T0',f.rows,null,f.current),e=>e.message==='part_request_needs_review'&&e.candidates.length===0);
});
test('the customer can confirm the suitable article and proceed with normal independent selection',()=>{
 const f=mountFixture();assert.equal(resolvePartChange('SNV3S/1000G',f.rows,null,f.current).skus[category],'1001');
});
