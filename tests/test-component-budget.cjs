'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const {timings,balanceBonus,memoryProfileSupport}=require('../tools/component-budget.cjs');
const {buildAdvantages,memoryTradeoff}=require('../tools/build-advantages.cjs');
const {uniqueBenefitPoints}=require('../app/quote-part-order.js');

test('memory explanation prices the cheapest verified faster replacement at the same total capacity',()=>{
  const category='Оперативная память';
  const row=(skuOver,speedMTs,timings,capacityGB,price,quantity=4)=>({
    category,skuOver,offer:{price,quantity},
    component:{facts:{memorySpecifications:{value:{memoryType:'DDR4',speedMTs,timings,capacityGB,moduleCount:capacityGB===32?2:1}}}},
  });
  const parts=[{category,skuOver:'base',quantity:2,price:59316},{skuOver:'gpu',quantity:1}];
  const inventory=[
    row('base',2400,'15-15-15-35',16,29658),
    row('single-in-stock',3200,'CL16',16,27000,1),
    row('incompatible',3200,'CL16',32,42000),
    row('cheapest-compatible',3200,'CL22',32,100736),
    row('costlier-cl16',3200,'CL16',32,133000),
  ];
  const calls=[];
  const result=memoryTradeoff(parts,inventory,proposal=>{
    calls.push(proposal);
    const ok=proposal[0].skuOver!=='incompatible';
    return {ok:false,violations:[{code:ok?'budget_exceeded':'memory_type_mismatch'}],unknowns:[],warnings:[]};
  });
  assert.deepEqual(calls.map(proposal=>proposal[0]),[
    {skuOver:'incompatible',quantity:1},{skuOver:'cheapest-compatible',quantity:1},
  ]);
  assert.match(result,/Память в сборке — DDR4.2400 CL15, задержка чтения 12,5 нс/);
  assert.match(result,/Вариант замены — DDR4.3200 CL22, задержка чтения 13,75 нс/);
  assert.match(result,/2\s400 MT\/s у памяти в сборке и 3\s200 MT\/s у замены.*Замена дороже на 41\s420 ₸ \(\+70% от цены памяти в сборке\)/);
  assert.doesNotMatch(result,/\d+\s*ГБ/);
});
const {buildPc}=require('../tools/pc-builder.cjs');
const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
const run=rows=>buildPc({localData:{getBuildCandidates:()=>structuredClone(rows)},city:'Алматы',purpose:'Для игр',tasks:'CS2',cpu:'AMD',budget:1000000});
test('timings use nanoseconds and reject ambiguous or missing profiles',()=>{
  assert.equal(timings({speedMTs:6000,timings:'30-36-36-76'}).ns[0],10);
  assert.equal(timings({speedMTs:3200,timings:'CL16'}).ns[0],10);
  assert.equal(timings({speedMTs:3200,timings:'16-18-18'}).ns[0],10);
  assert.ok(timings({speedMTs:6000,timings:'CL30'}).utility>timings({speedMTs:6000,timings:'CL40'}).utility);
  for(const t of ['','CL30 / CL40','0-36-36-76','30-36','CL30 XMP'])assert.equal(timings({speedMTs:6000,timings:t}).utility,0);
  assert.equal(timings({timings:'CL30'}).utility,0);
});
test('gaming and editing benefits omit generic roles and a lone CAS timing',()=>{
  const rows=createBuildFixture().getBuildCandidates();
  const ram=rows.find(row=>row.category==='Оперативная память').component.facts.memorySpecifications.value;
  Object.assign(ram,{memoryType:'DDR5',speedMTs:6000,timings:'30-36-36-76'});
  const parts=rows.filter(row=>['Процессоры','Оперативная память'].includes(row.category)||row.product.name==='GeForce RTX 5060')
    .map(({skuOver,category})=>({skuOver,category,quantity:1}));
  assert.deepEqual(buildAdvantages(parts,rows,{purpose:'Для игр',tasks:'CS2',partPreferences:{gamingResolution:'1080p'}}),[]);
  assert.deepEqual(buildAdvantages(parts,rows,{purpose:'Для работы и творчества',tasks:'Монтаж в Premiere Pro'}),[]);
});

test('memory comparison discloses the premium for lower CAS and different transfer rates separately',()=>{
  const category='Оперативная память';
  const row=(skuOver,speedMTs,timings,price,moduleCount=2)=>({category,skuOver,offer:{price,quantity:2},
    component:{facts:{memorySpecifications:{value:{memoryType:'DDR4',speedMTs,timings,capacityGB:16,moduleCount}}}}});
  const base={...row('base',3200,'CL22',50000),product:{manufacturer:'Hiksemi',article:'HSC416U32Z1'}};
  const speed=row('fast-transfer',3600,'CL28',45000);
  const latency={...row('fast-cas',3200,'CL16',72000),product:{manufacturer:'Kingston',article:'KF432C16BB/16'}};
  const validate=parts=>({ok:true,violations:[],unknowns:[],warnings:[],
    schedule:{readyDate:parts[0].skuOver==='fast-transfer'?'2026-12-09':'2026-12-04'}});
  const parts=[{category,skuOver:'base',quantity:1,price:50000}];
  const same=memoryTradeoff(parts,[base,speed,latency],validate,[],'2026-12-04');
  assert.match(same,/Память в сборке — Hiksemi HSC416U32Z1 \(DDR4.3200 CL22, задержка чтения 13,75 нс\)/);
  assert.match(same,/Вариант замены — Kingston KF432C16BB\/16 \(DDR4.3200 CL16, задержка чтения 10 нс\)/);
  assert.match(same,/у обоих вариантов — 3\s200 MT\/s.*Замена дороже на 22\s000 ₸ \(\+44% от цены памяти в сборке\)/);
  assert.deepEqual(uniqueBenefitPoints([same]),[same]);
  const transfer=memoryTradeoff(parts,[base,speed],validate);
  assert.match(transfer,/Вариант замены — DDR4.3600 CL28, задержка чтения 15,56 нс/);
  assert.match(transfer,/3\s200 MT\/s у памяти в сборке и 3\s600 MT\/s у замены.*Замена дешевле на 5\s000 ₸ \(−10% от цены памяти в сборке\)/);
  assert.equal(memoryTradeoff(parts,[base,row('wrong-layout',3200,'CL16',45000,1)],validate),null);
});

test('the SSD point explains large files and respects the actual motherboard link',()=>{
  const rows=createBuildFixture().getBuildCandidates();
  const board=rows.find(row=>row.category==='Материнские платы').component.facts.motherboardSpecifications.value;
  const drive=rows.find(row=>row.category==='Твердотельные диски (SSD)').component.facts.solidStateDriveSpecifications.value;
  Object.assign(drive,{interface:'PCIe 4.0 x4 NVMe',sequentialReadMBs:6000});
  const parts=rows.filter(row=>row.category!=='Видеокарты').map(({skuOver,category})=>({skuOver,category,quantity:1}));
  const request={purpose:'Для игр',tasks:'CS2'};
  board.m2Interface='M2_1: PCIe 3.0 x4 NVMe 2280';
  const limited=buildAdvantages(parts,rows,request).join(' ');
  assert.match(limited,/крупных игровых файлов.*разъём платы.*3\s900 МБ\/с.*6\s000 МБ\/с/);
  assert.doesNotMatch(limited,/Вентиляторы уже в комплекте/);
  board.m2Interface='M2_1: PCIe 4.0 x4 NVMe 2280';
  assert.match(buildAdvantages(parts,rows,request).join(' '),/крупных игровых файлов.*до 6\s000 МБ\/с.*Разъём платы поддерживает такую скорость/);
  board.m2Interface='M2_1: PCIe NVMe 2280';
  assert.doesNotMatch(buildAdvantages(parts,rows,request).join(' '),/МБ\/с/);
});

test('higher price alone cannot upgrade a case with identical recorded specifications',()=>{
  const rows=createBuildFixture().getBuildCandidates(),original=rows.find(r=>r.category==='Корпуса');
  original.offer.price=5000;
  const higher=structuredClone(original);higher.skuOver=higher.product.skuOver='999';higher.offer.price=15000;rows.unshift(higher);
  const build=run(rows).build;
  assert.equal(build.parts.find(p=>p.category==='Корпуса').skuOver,original.skuOver);
});
test('budget balance can prefer a better equipped case rather than the cheapest one',()=>{
  const rows=createBuildFixture().getBuildCandidates(),original=rows.find(r=>r.category==='Корпуса');
  original.offer.price=5000;original.component.facts.caseSpecifications.value.preinstalledFans='rear';
  original.component.facts.caseSpecifications.value.maxGpuLengthMm=270;
  const better=structuredClone(original);better.skuOver=better.product.skuOver='998';better.offer.price=30000;
  Object.assign(better.component.facts.caseSpecifications.value,{preinstalledFans:'front and rear',maxGpuLengthMm:350});rows.push(better);
  assert.equal(run(rows).build.parts.find(p=>p.category==='Корпуса').skuOver,better.skuOver);
  assert.equal(balanceBonus(30000,1000000,0.03,1),balanceBonus(90000,1000000,0.03,1));
});
test('same-speed lower-timing RAM survives candidate grouping and earns a bounded upgrade',()=>{
  const rows=createBuildFixture().getBuildCandidates(),ram=rows.find(r=>r.category==='Оперативная память');
  Object.assign(ram.component.facts.memorySpecifications.value,{speedMTs:6000,timings:'CL40',profiles:['EXPO']});
  rows.find(r=>r.category==='Материнские платы').component.facts.motherboardSpecifications.value.memoryProfiles=['EXPO'];
  const better=structuredClone(ram);better.skuOver=better.product.skuOver='997';better.offer.price+=1000;
  better.component.facts.memorySpecifications.value.timings='CL30';rows.push(better);
  assert.equal(run(rows).build.parts.find(p=>p.category==='Оперативная память').skuOver,better.skuOver);
});
test('EXPO and XMP need explicit matching motherboard support, not a CPU-brand assumption',()=>{
  assert.equal(memoryProfileSupport({profiles:['EXPO']},{socket:'AM5'}).utility,0);
  assert.equal(memoryProfileSupport({profiles:['XMP 3.0']},{memoryProfiles:['XMP 2.0']}).utility,0);
  assert.equal(memoryProfileSupport({profiles:['EXPO','XMP 3.0']},{memoryProfiles:['EXPO']}).utility,0.5);
});
test('unversioned XMP matches a versioned profile on either component',()=>{
  for(const [profiles,memoryProfiles,common] of [
    [['XMP'],['XMP 3.0'],['XMP 3.0']],
    [['XMP 3.0'],['XMP'],['XMP 3.0']],
    [['XMP'],['XMP'],['XMP']],
    [['XMP','XMP 2.0'],['XMP 3.0'],[]],
    [['XMP 2.0'],['XMP','XMP 3.0'],[]],
    [['XMP'],['EXPO'],[]],
  ]){
    const support=memoryProfileSupport({profiles},{memoryProfiles});
    assert.deepEqual(support.common,common);
    assert.equal(support.tuningAllowed,Boolean(common.length));
  }
});
test('catalog selection scores 6400 CL32 RAM recorded as XMP for a board with XMP 3.0',()=>{
  const rows=createBuildFixture().getBuildCandidates();
  const spec=row=>row.component.facts.memorySpecifications.value;
  const base=rows.find(row=>row.category==='Оперативная память');
  Object.assign(spec(base),{speedMTs:5200,timings:'CL40',profiles:['XMP 3.0']});
  const faster=structuredClone(base);
  faster.skuOver=faster.product.skuOver='997';
  faster.offer.price+=1000;
  Object.assign(spec(faster),{speedMTs:6400,timings:'CL32',profiles:['XMP']});
  rows.push(faster);
  rows.find(row=>row.category==='Материнские платы').component.facts.motherboardSpecifications.value.memoryProfiles=['XMP 3.0'];
  const build=run(rows).build;
  assert.equal(build.parts.find(p=>p.category==='Оперативная память').skuOver,faster.skuOver);
  assert.match(build.advantages.join(' '),/поддерживают XMP 3.0/);
  assert.ok(build.warnings.some(w=>w.includes('проверки стабильности')));
});
test('advantages describe recorded features without inventing Wi-Fi or profile support',()=>{
  const rows=createBuildFixture().getBuildCandidates();
  const basic=run(rows).build.advantages.join(' ');
  assert.doesNotMatch(basic,/Несколько задач одновременно|Место для программ и файлов|SSD \d+|ГБ оперативной памяти|Встроенный Wi-Fi|поддерживают EXPO/);
  const board=rows.find(r=>r.category==='Материнские платы').component.facts.motherboardSpecifications.value;
  const ram=rows.find(r=>r.category==='Оперативная память').component.facts.memorySpecifications.value;
  board.wifiBuiltIn=true;board.memoryProfiles=['EXPO'];ram.profiles=['EXPO'];
  const updated=run(rows).build;
  assert.match(updated.advantages.join(' '),/Встроенный Wi-Fi/);
  assert.match(updated.advantages.join(' '),/поддерживают EXPO/);
  assert.ok(updated.warnings.some(w=>w.includes('проверки стабильности')));
});
