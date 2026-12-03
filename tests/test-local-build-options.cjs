'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {assignM2Drives,storageWarnings}=require('../tools/m2-storage.cjs');
const {biosStatus,biosWarning}=require('../tools/board-bios-evidence.cjs');
const {buildPc}=require('../tools/pc-builder.cjs');
const {paymentPricedBuild}=require('../app/quote-part-order.js');
const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');

test('local M.2 performance uses both endpoints and assigns each SSD to a separate slot',()=>{
  const board={m2Slots:2,sataPorts:2,m2SlotDetails:[
    {name:'M2_1',nvme:true,sizes:['2280'],generation:4,lanes:4,cpuAttached:true},
    {name:'M2_2',nvme:true,sizes:['2280'],generation:3,lanes:2,disabledSataPorts:2}
  ]};
  const ssd={interface:'PCIe 4.0 x4 NVMe',formFactor:'M.2 2280',sequentialReadMBs:7000,sequentialWriteMBs:6000};
  const slower={...ssd,interface:'PCIe 3.0 x4',sequentialReadMBs:3000,sequentialWriteMBs:2500};
  const result=assignM2Drives(board,[ssd,slower],{cpuName:'AMD Ryzen 5 5500'});
  assert.equal(result.fit,'yes');
  assert.equal(result.performance[0].generation,3);
  assert.equal(result.performance[0].lanes,4);
  assert.equal(result.performance[1].lanes,2);
  assert.notEqual(result.performance[0].slot,result.performance[1].slot);
  assert.match(storageWarnings(board,[ssd],'AMD Ryzen 5 5500',1).join(' '),/PCIe 3\.0 ×4/);
  assert.equal(assignM2Drives(board,[ssd,slower],{sataDevices:1}).blockedSata,true);
});

test('manufacturer M.2 notation Gen4x4 activates the faster slot for a PCIe 4.0 SSD',()=>{
  const board={m2Slots:2,m2Interfaces:[
    '1 x Hyper M.2 Socket (M2_1, Key M), supports type 2260/2280 PCIe Gen4x4 (64 Gb/s) mode',
    '1 x Ultra M.2 Socket (M2_2, Key M), supports type 2260/2280 SATA3 6.0 Gb/s & PCIe Gen3x4 (32 Gb/s) modes'
  ]};
  const ssd={formFactor:'M.2 2280',interface:'PCIe 4.0 x4 NVMe',sequentialReadMBs:6000,sequentialWriteMBs:4000};
  const result=assignM2Drives(board,[ssd],{cpuName:'Intel Core i7-14700'});
  assert.equal(result.fit,'yes');
  assert.deepEqual(result.performance.map(({slot,generation,lanes,measured})=>[slot,generation,lanes,measured]),[['M2_1',4,4,4000]]);
  assert.deepEqual(storageWarnings(board,[ssd],'Intel Core i7-14700',0),[]);
});

test('localized lane notation and the 2580 socket format are understood',()=>{
  const board={m2Slots:1,m2Interfaces:['CPU M.2: 2580/2280 PCIe Gen4х4']};
  const ssd={formFactor:'M.2 2580',interface:'PCI Express 4.0 ×4',sequentialReadMBs:6000,sequentialWriteMBs:4000};
  const result=assignM2Drives(board,[ssd],{cpuName:'AMD Ryzen 5 7600'});
  assert.equal(result.fit,'yes');
  assert.deepEqual(result.performance.map(({generation,lanes})=>[generation,lanes]),[[4,4]]);
});

test('two SSDs are included only with two mounts and sufficient stock',()=>{
  const rows=createBuildFixture().getBuildCandidates('Алматы');
  const board=rows.find(r=>r.category==='Материнские платы').component.facts.motherboardSpecifications.value;
  board.m2Slots=2;
  board.m2Interfaces=['M2_1: PCIe 4.0 x4 NVMe 2280','M2_2: PCIe 3.0 x4 NVMe 2280'];
  const row=rows.find(r=>r.category==='Твердотельные диски (SSD)');
  const ssd=row.component.facts.solidStateDriveSpecifications.value;
  Object.assign(ssd,{capacityGB:1000,formFactor:'M.2 2280',interface:'PCIe 3.0 x4',connection:'M.2'});
  const otherBoards=rows.filter(r=>r.category==='Материнские платы').slice(1);
  const inventory=rows.filter(r=>!otherBoards.includes(r));
  const request={localData:{getBuildCandidates:()=>inventory},buildEngine:'local',city:'Алматы',budget:700000,
    cpu:'AMD',purpose:'Для офиса',partPreferences:{skus:{},ssdCount:2,ssdCapacityGB:1000,secondSsdCapacityGB:1000}};
  row.offer.quantity=2;
  const result=buildPc(request);
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.deepEqual(result.build.parts.filter(p=>p.category===row.category).map(p=>[p.skuOver,p.quantity]),[[row.skuOver,2]]);
  row.offer.quantity=1;
  assert.equal(buildPc(request).ok,false);
  row.offer.quantity=2;
  board.m2Slots=1;
  board.m2Interfaces=board.m2Interfaces.slice(0,1);
  assert.equal(buildPc(request).ok,false);
});

test('BIOS evidence matches exact board model and preserves uncertainty for other revisions',()=>{
  const cpu={product:{name:'AMD Ryzen 5 5500GT'}};
  const board={product:{name:'Материнская плата ASUS PRIME A520M-K',manufacturer:'ASUS'}};
  const known=biosStatus(cpu,board);
  assert.equal(known.minimum,'2803');
  assert.match(biosWarning(known),/2803/);
  board.product.name+=' II';
  assert.equal(biosStatus(cpu,board).status,'unknown');
});

test('an installment checkout replaces bonus budget prices with the retained loan prices',()=>{
  const build={budgetPayment:'full',paymentPricing:'p1',total:249.99,pickupBranch:{total:249.99},
    parts:[{price:100.01,bonusPrice:100.01,loanPrice:110},{price:149.98,bonusPrice:149.98,loanPrice:165}]};
  assert.equal(paymentPricedBuild(build,'Полная оплата').total,249.99);
  const loan=paymentPricedBuild(build,'В рассрочку');
  assert.equal(loan.total,275);
  assert.equal(loan.pickupBranch.total,275);
  assert.deepEqual(loan.parts.map(p=>p.price),[110,165]);
});
