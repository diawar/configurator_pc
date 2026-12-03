'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {coolerThermalFit}=require('../tools/cooler-thermal-fit.cjs');
const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
const {createExactBuildValidator}=require('../tools/exact-build-validator.cjs');
const {buildPc}=require('../tools/pc-builder.cjs');
const row=()=>({cpu:'Ryzen 5 7600',cooler:'NH-D15',manufacturer:'Noctua',socket:'AM5',cpuPowerW:88,powerKind:'ppt',
 powerSourceUrl:'https://www.amd.com/en/products/processors/desktops/ryzen/7000-series/amd-ryzen-5-7600.html',
 performance:'best',mounting:'included',sourceUrl:'https://www.noctua.at/en/compatibility/by-components/cpus/amd-ryzen-5-7600',checkedAt:new Date().toISOString().slice(0,10)});
const context={cpuModel:'AMD Ryzen 5 7600 OEM',coolerModel:'Noctua NH-D15',coolerManufacturer:'Noctua'};
const cpu={socket:'AM5',tdpW:65,pptW:88};
test('manufacturer pair substitutes missing watts, never NSPR',()=>{
 const r=coolerThermalFit({officialCpuSupport:[row()],nspr:183},cpu,context);
 assert.equal(r.fit,'yes');assert.equal(r.basis,'official_pair');assert.equal(r.cpuPowerW,88);
 assert.equal(coolerThermalFit({nspr:500},cpu,context).fit,'review');
 assert.equal(coolerThermalFit({tdpW:70,officialCpuSupport:[row()]},cpu,context).fit,'no');
});
test('pair identity, stock MTP/PPT, source, freshness and supplied mounting stay mandatory',()=>{
 for(const change of [{cpu:'Ryzen 5 7600X'},{cooler:'NH-D15 G2'},{manufacturer:'Other'},
  {socket:'AM4'},{cpuPowerW:65},{powerKind:'mtp'},{mounting:'upgrade_required'},
  {performance:'base_only'},{performance:'restricted'},{checkedAt:'2020-01-01'},
  {sourceUrl:'https://noctua.at.evil.example/test'},{powerSourceUrl:'https://shop.kz/cpu'}])
  assert.notEqual(coolerThermalFit({officialCpuSupport:[{...row(),...change}]},cpu,context).fit,'yes',JSON.stringify(change));
 assert.equal(coolerThermalFit({officialCpuSupport:[row()]},{socket:'AM5',tdpW:65},context).fit,'review');
 assert.equal(coolerThermalFit({officialCpuSupport:[row()]},{...cpu,pptW:142},context).fit,'review');
 assert.equal(coolerThermalFit({officialCpuSupport:[row(),row()]},cpu,context).fit,'review');
 assert.equal(coolerThermalFit({tdpW:250,officialCpuSupport:[{...row(),performance:'unsupported'}]},cpu,context).fit,'no');
});
function fixture(){
 const rows=createBuildFixture().getBuildCandidates().filter(r=>r.category!=='Видеокарты');
 rows[0].component.facts.processorSpecifications.value.pptW=88;
 const air=rows.find(r=>r.category==='Кулеры для процессоров');air.component.officialModel='NH-D15';air.product.manufacturer='Noctua';
 delete air.component.facts.cpuCoolerSpecifications.value.tdpW;
 air.component.facts.cpuCoolerSpecifications.value.officialCpuSupport=[row()];
 return {rows,air,data:{getBuildCandidates:()=>structuredClone(rows)}};
}
test('exact proposals and selection share support check; socket, clearance and wiring still block',()=>{
 for(const fault of ['none','socket','height','wiring','cpu']){
  const {rows,air,data}=fixture(),s=air.component.facts.cpuCoolerSpecifications.value;
  if(fault==='socket')s.mountingSockets=['LGA1700'];
  if(fault==='height')s.dimensionsMm.heightMm=200;
  if(fault==='wiring')s.fanConnectors=[{kind:'unresolved',count:1,raw:'unknown'}];
  if(fault==='cpu')rows[0].component.officialModel='Ryzen 5 7600X';
  const request={budget:1000000,cpu:'На усмотрение специалиста',purpose:'Для офиса'};
  const validator=createExactBuildValidator({localData:data,organizationId:1,city:'Алматы',request});
  const result=validator.validate({snapshotId:validator.snapshotId,parts:rows.map(r=>({skuOver:r.skuOver,quantity:1}))});
  assert.equal(result.ok,fault==='none',JSON.stringify({fault,result}));
 }
});

test('automatic candidate selection accepts a confirmed exact pair without fake cooler watts',()=>{
 const {data,air}=fixture();
 const result=buildPc({localData:data,city:'Алматы',budget:1000000,cpu:'AMD',purpose:'Для офиса'});
 assert.equal(result.ok,true,JSON.stringify(result));
 assert.equal(result.build.parts.find(p=>p.category==='Кулеры для процессоров').skuOver,air.skuOver);
});

test('catalog summaries bound growing support tables while full validation retains exact evidence',()=>{
 const {supportSummary}=require('../tools/cooler-thermal-fit.cjs');
 const rows=Array.from({length:100},(_,i)=>({...row(),cpu:'CPU '+i}));
 const summary=supportSummary(rows);
 assert.equal(summary.pairCount,100);assert.equal(summary.sample.length,8);assert.equal(summary.omittedPairs,92);
 assert.equal(rows.length,100);assert.equal(summary.sample[0].sourceUrl,undefined);
});
