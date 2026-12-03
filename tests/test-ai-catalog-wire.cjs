'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {packCatalogInput}=require('../tools/ai-catalog-wire.cjs');
test('transport keeps all recorded facts including sparse, nested, zero, false and Unicode values',()=>{
 const items=[{skuOver:'1',price:0,stock:1,name:'Kingston «NV3» — 1 ТБ',feature:false,profiles:['EXPO','XMP'],nested:{value:'Казахстан'}},
  {skuOver:'2',price:120000,stock:0,name:'別のモデル',optional:'',another:true}];
 const original=[{role:'user',content:JSON.stringify({request:{budget:1690000},directCatalog:{total:2,groups:[{category:'SSD',minimumOtherRequiredCategories:123,items}]}})},
  {role:'user',content:'{"state":"unchanged"}'}];
 const before=JSON.stringify(original),packed=packCatalogInput(original),d=JSON.parse(packed[0].content);
 assert.equal(JSON.stringify(original),before);assert.equal(packed[1],original[1]);
 const g=d.directCatalog.groups[0];assert.equal(g.rows.length,2);assert.equal(g.minimumOtherRequiredCategories,123);
 items.forEach((item,i)=>Object.entries(item).forEach(([key,value])=>assert.deepEqual(g.rows[i][g.columns.indexOf(key)],value)));
 assert.equal(g.rows[1][g.columns.indexOf('feature')],null);
});
test('repeated catalogue keys compress without removing rows or technical values',()=>{
 const items=Array.from({length:1000},(_,i)=>({skuOver:String(i),price:10000+i,stock:1,name:'Каталожная модель '+i,memoryType:'DDR5',capacityGB:32,moduleCount:2,speedMTs:6000,timings:'30-38-38',profiles:['EXPO','XMP']}));
 const input=[{role:'user',content:JSON.stringify({directCatalog:{groups:[{category:'ОЗУ',items}]}})}];
 const packed=packCatalogInput(input);assert.ok(Buffer.byteLength(packed[0].content)<Buffer.byteLength(input[0].content)*0.65);
 assert.equal(JSON.parse(packed[0].content).directCatalog.groups[0].rows.length,1000);
});
test('non-catalogue and already packed inputs are left intact',()=>{
 for(const input of [[{role:'user',content:'ordinary text'}],[{role:'user',content:'{"request":{}}'}]])assert.equal(packCatalogInput(input),input);
 const once=packCatalogInput([{role:'user',content:'{"directCatalog":{"groups":[{"category":"CPU","items":[{"skuOver":"1","price":100}]}]}}'}]);
 assert.deepEqual(packCatalogInput(once),once);
});

test('transport reuses only identical full inspected cards and retains changed cards, unknowns and result metadata',()=>{
 const card={skuOver:'1',name:'NV3',price:0,specifications:{enabled:false,ports:[1,2],raw:'x'}};
 const input=[{role:'user',content:JSON.stringify({poolCards:[card],directCatalog:{total:1}})},
  {role:'user',content:JSON.stringify({tool:'details',result:{snapshotId:'snap',items:[card,{...card,price:100},{skuOver:'2',detailsUnavailable:true}]}})}];
 const before=JSON.stringify(input),wire=packCatalogInput(input),first=JSON.parse(wire[0].content),detail=JSON.parse(wire[1].content);
 assert.equal(JSON.stringify(input),before);assert.deepEqual(first.poolCards,[card]);
 assert.deepEqual(detail.result.reusedCardSkus,['1']);assert.equal(detail.result.snapshotId,'snap');
 assert.deepEqual(detail.result.items,[{...card,price:100},{skuOver:'2',detailsUnavailable:true}]);
 assert.deepEqual(packCatalogInput(wire),wire);
});

test('compact transport reconstructs parts, profiles, category names and warning differences without losing values',()=>{
 const {optionProfile}=require('../tools/ai-allocation-comparison.cjs');
 const cards=[{skuOver:'cpu',name:'CPU',category:'Процессоры',specifications:{cores:6,threads:12}},
 {skuOver:'old',category:'Кулеры для процессоров',specifications:{tdpW:220,noiseDba:29}},
 {skuOver:'new',category:'Кулеры для процессоров',specifications:{tdpW:160,noiseDba:24.59}}];
 const parts=[{skuOver:'cpu',quantity:1},{skuOver:'old',quantity:1}],profile=optionProfile(parts,cards);
 const input=[{role:'user',content:JSON.stringify({poolCards:cards,selectionOptions:{options:[{id:'a',parts,profile}]},
  priceResourceComparisons:{columns:['changedCategories'],rows:[[['Кулеры для процессоров','Процессоры']]]},
  warningRepairComparisons:{rows:[{optionId:'a',alternativeId:'b',changes:[{category:'Кулеры для процессоров',selected:{skuOver:'old',quantity:1},alternative:{skuOver:'new',quantity:1},
   recordedDifferences:[{field:'specifications.noiseDba',selected:29,alternative:24.59},{field:'specifications.tdpW',selected:999,alternative:160}]}]}]}})}];
 const before=JSON.stringify(input),packed=packCatalogInput(input),d=JSON.parse(packed[0].content);
 assert.equal(JSON.stringify(input),before);assert.deepEqual(d.poolCards,cards);
 const o=d.selectionOptions.options[0];assert.deepEqual(o.parts.map(([skuOver,quantity])=>({skuOver,quantity})),parts);
 assert.equal(o.profileFromParts,true);assert.equal(o.profile,undefined);
 assert.equal(optionProfile(o.parts.map(([skuOver,quantity])=>({skuOver,quantity})),d.poolCards),profile);
 const table=d.priceResourceComparisons;assert.deepEqual(table.rows[0][0].map(i=>table.categoryNames[i]),['Кулеры для процессоров','Процессоры']);
 const warnings=d.warningRepairComparisons,row=Object.fromEntries(warnings.columns.map((c,i)=>[c,warnings.rows[0][i]]));
 assert.equal(row.changes[0].recordedDifferences[0],'specifications.noiseDba');
 assert.equal(d.poolCards.find(c=>c.skuOver===row.changes[0].selected.skuOver).specifications.noiseDba,29);
 assert.deepEqual(row.changes[0].recordedDifferences[1],{field:'specifications.tdpW',selected:999,alternative:160},'non-identical values cannot be replaced by references');
 assert.deepEqual(packCatalogInput(packed),packed);
});

test('shared comparison records expand to the same ordered alternatives, including distinct quantities',()=>{
 const change={category:'test',selected:{skuOver:'source',quantity:1},alternative:{skuOver:'target',quantity:1},recordedDifferences:[{field:'specifications.capacityGB',selected:16,alternative:32}]};
 const different={...change,alternative:{skuOver:'target',quantity:2}};
 const alternatives=Array.from({length:6},(_,i)=>({optionId:'o'+i,changes:i===2?[different,change]:[change]}));
 const packed=packCatalogInput([{role:'user',content:JSON.stringify({poolCards:[],finalComparisonFacts:{alternatives}})}]);
 const facts=JSON.parse(packed[0].content).finalComparisonFacts;
 assert.equal(facts.changeTable.length,1);
 assert.deepEqual(facts.alternatives.map(a=>({...a,changes:a.changes.map(c=>Number.isInteger(c)?facts.changeTable[c]:c)})),alternatives);
 assert.deepEqual(packCatalogInput(packed),packed);
});
