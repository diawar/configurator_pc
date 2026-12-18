'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {memoryTradeoff}=require('../tools/build-advantages.cjs');
const {consultantPoints,storageUpgrade}=require('../tools/customer-advice.cjs');
const readyDate='2026-12-18';
const category='Оперативная память';
const ram=(skuOver,timings,price,capacityGB,moduleCount)=>({skuOver,category,product:{article:skuOver},
  offer:{price,quantity:3},component:{facts:{memorySpecifications:{value:{timings,memoryType:'DDR4',speedMTs:3200,capacityGB,moduleCount}}}}});
test('same capacity and module count, verified delta and readiness for the Pavlodar example',()=>{
 const inventory=[ram('Hiksemi','CL22',59048,16,1),ram('Netac','CL16',122280,32,2)];
 const parts=[{skuOver:'Hiksemi',price:118096,quantity:2,category}];
 const base={total:772232,budget:790000,parts,purpose:'Для игр',readyDate};
 const suggest=overrides=>memoryTradeoff(parts,inventory,()=>({ok:true,parts:[{skuOver:'Netac',price:122280,name:'Netac'}],
   total:776416,violations:[],unknowns:[],warnings:[],schedule:{readyDate},...overrides}),[],readyDate,base);
 const u=suggest();
 assert.equal(u.quantity,1);
 assert.equal(u.total,776416);
 assert.match(u.reason,/13,75 до 10 нс/);
 assert.equal(suggest({total:799000}),null);
 assert.equal(suggest({warnings:['new']}),null);
 assert.equal(suggest({schedule:{readyDate:'2026-12-19'}}),null);
 assert.equal(suggest({ok:false,violations:[{code:'budget_exceeded'}]}),null);
 const result=consultantPoints({...base,suggestedUpgrade:u,parts:[...parts,{category:'Видеокарты',name:'RTX 5060 Ti',price:354014}],
   caseAppearance:{kind:'panoramic',installedFans:'сбоку: 2 × 120 мм ARGB, сверху: 3 × 120 мм'}},{},()=>5,inventory);
 assert.match(result.map(p=>p.text).join(' '),/46%/);
 assert.match(result.map(p=>p.text).join(' '),/ARGB/);
 assert.match(result.map(p=>p.text).join(' '),/4\s184/);
});
test('storage upgrade requires sufficient capacity, read speed, compatibility, budget and delivery',()=>{
 const category='Твердотельные диски (SSD)';
 const row=(skuOver,capacityGB,sequentialReadMBs)=>({skuOver,category,offer:{price:90,quantity:1},
   component:{facts:{solidStateDriveSpecifications:{value:{capacityGB,sequentialReadMBs,interface:'NVMe'}}}}});
 const inventory=[row('one',512,3000),row('slow',1024,2500),row('two',1024,3200)];
 const build={parts:[{category,skuOver:'one',quantity:1,price:60}],total:600,budget:650,readyDate};
 const validate=parts=>({ok:true,parts:[{...parts[0],name:'Disk',price:90}],total:630,schedule:{readyDate},warnings:[]});
 assert.equal(storageUpgrade(build,inventory,validate).skuOver,'two');
 assert.equal(storageUpgrade({...build,budget:629},inventory,validate),null);
 assert.equal(storageUpgrade(build,inventory,()=>({ok:false})),null);
});
