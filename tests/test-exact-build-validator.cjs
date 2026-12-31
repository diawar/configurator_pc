'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createExactBuildValidator}=require('../tools/exact-build-validator.cjs');
const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
const defaultRequest={budget:1000000,cpu:'На усмотрение специалиста',purpose:'Для офиса'};
test('M.2 mounting length must be documented and match the selected SSD',()=>{
 for(const [mount,kind] of [['PCIe NVMe 2230','violations'],['PCIe NVMe','unknowns']]){
  const {validator,proposal}=setup(rows=>{
   rows.find(r=>r.category==='Материнские платы').component.facts.motherboardSpecifications.value.m2Interface=mount;
  });
  const report=validator.validate(proposal);
  assert.equal(report.ok,false);assert.ok(report[kind].some(x=>x.code==='m2_mount'));
 }
});
test('M.2 mounting sizes from another interface cannot certify an SSD',()=>{
 const {m2MountFit}=require('../tools/pc-builder.cjs');
 const board={m2Interfaces:['M2_1 PCIe NVMe 2280','M2_2 SATA 2230']};
 assert.equal(m2MountFit(board,{formFactor:'M.2 2230',interface:'PCIe NVMe'}),'no');
 assert.equal(m2MountFit(board,{formFactor:'M.2 2230',interface:'SATA'}),'yes');
 assert.equal(m2MountFit({m2Interfaces:['Key E PCIe WiFi 2230']},{formFactor:'M.2 2230',interface:'PCIe NVMe'}),'review');
});
test('gaming storage and memory minimums also apply to exact confirmations',()=>{
 const {validator,proposal}=setup(rows=>{
  rows.find(r=>r.category==='Твердотельные диски (SSD)').component.facts.solidStateDriveSpecifications.value.capacityGB=512;
  rows.find(r=>r.category==='Оперативная память').component.facts.memorySpecifications.value.capacityGB=8;
 },1,{...defaultRequest,purpose:'Для игр'});
 const report=validator.validate(proposal);
 assert.ok(report.violations.some(x=>x.code==='gaming_storage_insufficient'));
 assert.ok(report.violations.some(x=>x.code==='gaming_memory_insufficient'));
});
test('unknown GPU cable count gives AI exact missing connection evidence',()=>{
 const gpu=structuredClone(createBuildFixture().getBuildCandidates().find(r=>r.category==='Видеокарты'));
 gpu.component.facts.graphicsCardSpecifications.value.powerConnectors=[{kind:'pcie_8',count:2}];
 const {validator,proposal}=setup(rows=>{
  rows.push(gpu);rows.find(r=>r.category==='Блоки питания').component.facts.powerSupplySpecifications.value.pcieConnectors=[{kind:'pcie_8',count:4,cables:null}];
 });
 const report=validator.validate(proposal),finding=report.unknowns.find(v=>v.code==='gpu_power_connectors');
 assert.ok(finding);assert.equal(finding.context.psuPcieConnectors[0].cables,null);
 assert.equal(finding.context.gpuPowerConnectors[0].count,2);assert.match(finding.context.hint,/cables:null/);assert.equal(report.ok,false);
});
function setup(mutate=()=>{},org=1,request=defaultRequest){
  const rows=createBuildFixture().getBuildCandidates().filter(r=>r.category!=='Видеокарты');mutate(rows);
  const data={getBuildCandidates:()=>rows};
  const validator=createExactBuildValidator({localData:data,organizationId:org,city:'Алматы',request});
  const proposal={snapshotId:validator.snapshotId,parts:rows.map(r=>({skuOver:r.skuOver,quantity:1}))};
  return {rows,data,validator,proposal};
}
test('exact validation keeps SKU and quantity, uses server prices and does not require benchmarks',()=>{
  const {validator,proposal}=setup();proposal.parts[0].price=1;
  const report=validator.validate(proposal);
  assert.equal(report.ok,true,JSON.stringify(report));
  assert.equal(report.total,240000);
  assert.deepEqual(report.parts.map(p=>({skuOver:p.skuOver,quantity:p.quantity})),proposal.parts.map(({skuOver,quantity})=>({skuOver,quantity})));
});
test('manual SSD quantity is limited by confirmed mounts and available stock',()=>{
  const {rows,validator,proposal}=setup(rows=>{
    const board=rows.find(row=>row.category==='Материнские платы').component.facts.motherboardSpecifications.value;
    board.m2Slots=3;
    board.m2Interfaces=['M2_1 PCIe NVMe 2280','M2_2 PCIe NVMe 2280','M2_3 PCIe NVMe 2280'];
    const ssd=rows.find(row=>row.category==='Твердотельные диски (SSD)');
    ssd.offer.quantity=4;
  },1,{...defaultRequest,manualEdit:true});
  const sku=rows.find(row=>row.category==='Твердотельные диски (SSD)').skuOver;
  const target=proposal.parts.find(part=>part.skuOver===sku);
  target.quantity=3;
  const allowed=validator.validate(proposal);
  assert.equal(allowed.ok,true,JSON.stringify(allowed));
  assert.equal(allowed.parts.find(part=>part.skuOver===sku).quantity,3);
  target.quantity=4;
  assert.ok(validator.validate(proposal).violations.some(issue=>issue.code==='two_m2_mounts'));
  target.quantity=5;
  assert.ok(validator.validate(proposal).violations.some(issue=>issue.code==='offer_unavailable'));
});

test('exact validation applies a confirmed case width only to microATX',()=>{
  for(const [format,width,limit,expected] of [
    ['mATX',185,185,'ok'],['Micro-ATX',193,185,'violations'],['Micro ATX',undefined,185,'unknowns'],
    ['mATX',244,undefined,'ok'],['ATX',244,185,'ok'],['Mini-ITX',170,160,'ok']
  ]){
    const {validator,proposal}=setup(rows=>{
      Object.assign(rows.find(r=>r.category==='Материнские платы').component.facts.motherboardSpecifications.value,
        {formFactor:format,boardWidthMm:width});
      Object.assign(rows.find(r=>r.category==='Корпуса').component.facts.caseSpecifications.value,
        {motherboardFormFactors:['Micro-ATX','ATX','Mini-ITX'],maxMicroAtxBoardWidthMm:limit});
    });
    const report=validator.validate(proposal);
    if(expected==='ok'){
      assert.equal(report.ok,true,JSON.stringify(report));
      assert.equal(validator.rejectCandidate(proposal),null);
    }else{
      assert.equal(report.ok,false);
      const fit=report[expected].find(row=>row.code==='board_case_fit');
      assert.deepEqual(fit?.context,{boardFormFactor:format,boardWidthMm:width??null,maxMicroAtxBoardWidthMm:limit});
      assert.equal(validator.rejectCandidate(proposal)?.ok,false);
    }
  }
});
test('speculative rejection uses exact slot limits and retains the price for a funding comparison',()=>{
  const {validator,proposal}=setup();
  assert.equal(validator.rejectCandidate(proposal),null);
  const ram=proposal.parts.find(p=>p.skuOver==='3');
  ram.quantity=5;
  const exact=validator.validate(proposal);
  assert.ok(exact.violations.some(v=>v.code==='memory_capacity_exceeded'));
  assert.deepEqual(validator.rejectCandidate(proposal),{ok:false,total:exact.total});
  ram.quantity=4;
  assert.equal(validator.rejectCandidate(proposal),null);
  assert.ok(validator.validate(proposal).ok);
});
test('a memory kit consumes its module count for each purchased unit',()=>{
  const {rows,validator,proposal}=setup(rows=>{
    const board=rows.find(row=>row.category==='Материнские платы').component.facts.motherboardSpecifications.value;
    board.memorySlots=2;
    const memory=rows.find(row=>row.category==='Оперативная память');
    Object.assign(memory.component.facts.memorySpecifications.value,{capacityGB:32,moduleCount:2});
    memory.offer.quantity=3;
  });
  const sku=rows.find(row=>row.category==='Оперативная память').skuOver;
  assert.ok(validator.validate(proposal).ok);
  proposal.parts.find(part=>part.skuOver===sku).quantity=2;
  assert.ok(validator.validate(proposal).violations.some(issue=>issue.code==='memory_capacity_exceeded'));
});
test('unknown and duplicate SKU, invalid quantities and missing parts are rejected without substitution',()=>{
  for(const mutate of [p=>p.parts[0].skuOver='foreign',p=>p.parts.push({...p.parts[0]}),p=>p.parts[0].quantity=0,p=>p.parts.pop()]){
    const {validator,proposal}=setup();mutate(proposal);assert.equal(validator.validate(proposal).ok,false);
  }
});
test('snapshot is scoped and detached from mutable catalog; new price needs new snapshot',()=>{
  const a=setup(),b=setup(()=>{},2);
  assert.equal(b.validator.validate(a.proposal).violations[0].code,'snapshot_mismatch');
  a.rows[0].offer.price+=50000;
  assert.equal(a.validator.validate(a.proposal).total,240000);
  const fresh=createExactBuildValidator({localData:a.data,organizationId:1,city:'Алматы',request:defaultRequest});
  assert.equal(fresh.validate(a.proposal).violations[0].code,'snapshot_mismatch');
});
test('budget and quantity stock are mandatory constraints',()=>{
  const {validator,proposal}=setup(()=>{},1,{...defaultRequest,budget:1000});
  assert.ok(validator.validate(proposal).violations.some(x=>x.code==='budget_exceeded'));
  proposal.parts[2].quantity=11;
  assert.ok(validator.validate(proposal).violations.some(x=>x.code==='offer_unavailable'));
});
test('reused cooling checks still count the fans in each proposal',()=>{
  const {validator,proposal}=setup(rows=>{
    rows.find(r=>r.category==='Материнские платы').component.facts.motherboardSpecifications.value.fanHeaders=3;
    rows.find(r=>r.category==='Корпуса').component.facts.caseSpecifications.value.fanMounts=['front 3 x 120 mm'];
    rows.push({skuOver:'10',category:'Охлаждение для корпусов ПК',product:{name:'120 mm fan'},
      offer:{price:1500,quantity:4,days:0,supplier:'OVER PAV'},
      component:{facts:{caseFanSpecifications:{value:{size:'120 mm',
        connector:[{kind:'fan_pwm_4pin',count:1,current_a:0.2}]}}}}});
  });
  const fan=proposal.parts.at(-1);
  fan.quantity=2;
  assert.ok(validator.validate(proposal).ok);
  fan.quantity=3;
  assert.ok(validator.validate(proposal).violations.some(v=>v.code==='cooling_wiring'));
  fan.quantity=2;
  assert.ok(validator.validate(proposal).ok);
});
test('exact validation reserves USB 2.0 for the AIO display and checks front USB against the remainder',()=>{
  for(const available of [2,1,0,undefined]){
    const {validator,proposal}=setup(rows=>{
      const board=rows.find(row=>row.category==='Материнские платы').component.facts.motherboardSpecifications.value;
      board.internalUsbHeaders=available===undefined?undefined:[{kind:'usb2_9pin',count:available}];
      const enclosure=rows.find(row=>row.category==='Корпуса').component.facts.caseSpecifications.value;
      enclosure.radiatorSupport=['top: 360 mm'];
      enclosure.frontUsbHeaders=[{kind:'usb2_9pin',count:1,ports:2}];
      const cooling=rows.find(row=>row.category==='Кулеры для процессоров');
      cooling.category='Системы водяного / жидкостного охлаждения (СЖО)';
      Object.assign(cooling.component.facts.cpuCoolerSpecifications.value,{
        type:'aio',radiatorSizeMm:360,pumpConnectors:[{kind:'fan_pwm_4pin',count:1,current_a:0.36},{kind:'usb2_9pin',count:1}]
      });
    });
    const result=validator.validate(proposal);
    if(available>0){
      assert.equal(result.ok,true,JSON.stringify(result));
      assert.equal(validator.rejectCandidate(proposal),null);
      assert.equal(result.warnings.filter(warning=>warning.includes('USB 2.0')).length,available===1?1:0);
    } else {
      const finding=result[available===0?'violations':'unknowns'].find(row=>row.code==='cooling_wiring');
      assert.equal(result.ok,false);
      assert.equal(validator.rejectCandidate(proposal)?.ok,false);
      assert.deepEqual(finding.context.displayUsb2,{required:1,available:available??null,fit:available===0?'no':'review'});
      assert.deepEqual(finding.context.missingEvidence,available===0?[]:['board.internalUsbHeaders.usb2_9pin']);
    }
  }
});
test('socket mismatch differs from unknown socket',()=>{
  for(const [value,key] of [['AM4','violations'],[null,'unknowns']]){
    const {validator,proposal}=setup(rows=>rows[0].component.facts.processorSpecifications.value.socket=value);
    const result=validator.validate(proposal);assert.equal(result.ok,false);
    assert.ok(result[key].some(x=>x.code.startsWith('platform_')));
  }
});
test('underpowered cooler and excessive RAM are rejected without selecting alternatives',()=>{
  const {validator,proposal}=setup(rows=>rows.at(-1).component.facts.cpuCoolerSpecifications.value.tdpW=10);
  proposal.parts[2].quantity=5;
  const report=validator.validate(proposal);
  assert.ok(report.violations.some(x=>x.code==='cooling_mismatch'));
  assert.ok(report.violations.some(x=>x.code==='memory_capacity_exceeded'));
});
test('multi-branch catalogs require an exact destination and preserve scoped inventory',()=>{
  const {data}=setup();data.getBranches=()=>[{code:'A'},{code:'B'}];
  assert.throws(()=>createExactBuildValidator({localData:data,organizationId:1,city:'Алматы',request:defaultRequest}),/exact_destination/);
  data.getBuildCandidates=(city,branch)=>{assert.equal(branch,'B');return [];};
  const validator=createExactBuildValidator({localData:data,organizationId:1,city:'Алматы',pickupBranch:'B',request:defaultRequest});
  assert.equal(validator.pickupBranch,'B');
});

test('GPU dimensions and power connectors use the existing compatibility checks',()=>{
  const fixture=createBuildFixture().getBuildCandidates().find(r=>r.category==='Видеокарты');
  const {validator,proposal}=setup(rows=>{
    const gpu=structuredClone(fixture);gpu.component.facts.graphicsCardSpecifications.value.dimensions.lengthMm=900;
    gpu.component.facts.graphicsCardSpecifications.value.powerConnectors='3 x 8-pin';rows.push(gpu);
  });
  const report=validator.validate(proposal);
  assert.ok(report.violations.some(x=>x.code==='gpu_too_long'));
  assert.ok(report.violations.some(x=>x.code==='gpu_power_connectors'));
});

test('missing critical headers and unsupported mandatory attributes are unknown, not certified',()=>{
  const {rows,proposal}=setup(rows=>delete rows[1].component.facts.motherboardSpecifications.value.coolingHeaders);
  const validator=createExactBuildValidator({organizationId:1,city:'Алматы',request:defaultRequest,localData:{getBuildCandidates:()=>rows,
    getRules:()=>[{category:'Процессоры',attributes:['unimplemented_requirement']}]}});
  const report=validator.validate({...proposal,snapshotId:validator.snapshotId});
  assert.equal(report.ok,false);
  assert.ok(report.unknowns.some(x=>x.code==='cooling_wiring'));
  assert.ok(report.unknowns.some(x=>x.code==='unchecked_required_rule'));
});

test('customer budget and pinned requirements cannot be overridden by an AI proposal',()=>{
  const {validator,proposal}=setup();proposal.budget=2000000;
  assert.equal(validator.validate(proposal).violations[0].code,'customer_budget_mismatch');
  const pinned=setup(()=>{},1,{...defaultRequest,cpu:'Intel',partPreferences:{skus:{Процессоры:'unavailable'},minMemoryGB:32,includeHdd:true,coolerType:'aio'}});
  const codes=pinned.validator.validate(pinned.proposal).violations.map(v=>v.code);
  for(const code of ['cpu_brand_mismatch','pinned_part_mismatch','requested_memory_insufficient','required_optional_part','cooler_preference_mismatch'])assert.ok(codes.includes(code),code);
});

test('HDD checks distinguish SATA, unsupported SAS and missing data; no hidden substitution',()=>{
  for(const [connection,expected] of [['SATA',true],['SAS',false],[null,false]]){
    const {validator,proposal}=setup(rows=>rows.push({skuOver:'hdd',category:'Жесткие диски 3.5" (для ПК)',
      product:{skuOver:'hdd',name:'HDD'},offer:{price:10000,quantity:1,days:0,supplier:'OVER PAV'},
      component:{facts:{hardDriveSpecifications:{value:{capacityGB:1000,formFactor:'3.5',interface:connection,connection}}}}}));
    const report=validator.validate(proposal);assert.equal(report.ok,expected,JSON.stringify(report));
    if(expected)assert.ok(report.parts.some(p=>p.skuOver==='hdd'));
    else assert.ok((connection?report.violations:report.unknowns).some(v=>v.code.startsWith('hdd_')));
  }
});

test('workload GPU and known memory floors are enforced without benchmark ranking',()=>{
  const {validator,proposal}=setup(()=>{},1,{...defaultRequest,purpose:'Для работы и творчества',partPreferences:{skus:{},
    workloadProfile:{version:1,tasks:[{application:'twinmotion',operation:'interactive',priority:'primary',complexity:'heavy'}]}}});
  const codes=validator.validate(proposal).violations.map(v=>v.code);
  assert.ok(codes.includes('workload_gpu_required'));assert.ok(codes.includes('requested_memory_insufficient'));
});

test('Premiere requires a documented GPU and excludes subminimum VRAM and pre-Maxwell GeForce',()=>{
  const {createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
  const request={...defaultRequest,purpose:'Для работы и творчества',tasks:'Adobe Premiere Pro 2К',
    partPreferences:{skus:{},workloadGpu:{mode:'not_required',minVramGB:0,technology:null}}};
  const fixtureGpu=createBuildFixture().getBuildCandidates().find(r=>r.category==='Видеокарты');
  const cases=[
    [null,undefined,'workload_gpu_required'],
    ['GeForce GT 240',1,'vram_insufficient'],
    ['GeForce GT 730',4,'premiere_gpu_architecture_unsupported'],
    ['GeForce GTX 1650',undefined,'vram_unknown'],
    ['GeForce GTX 1650',4,null],
  ];
  for(const [model,memoryGB,code] of cases){
    const {validator,proposal,data}=setup(rows=>{
      if(!model)return;
      const gpu=structuredClone(fixtureGpu);
      Object.assign(gpu.component.facts.graphicsCardSpecifications.value,{gpu:model,memoryGB});
      rows.push(gpu);
    },1,request);
    const report=validator.validate(proposal);
    if(code)assert.ok([...report.violations,...report.unknowns].some(v=>v.code===code),JSON.stringify(report));
    else assert.equal(report.ok,true,JSON.stringify(report));
    const catalog=createAiCatalogSession({organizationId:1,city:'Алматы',request,localData:data});
    assert.equal(catalog.search({category:'Видеокарты'}).total,code?0:1);
  }
});

test('unconfirmed white color and noise do not pass explicit preferences',()=>{
  const {validator,proposal}=setup(()=>{},1,{...defaultRequest,partPreferences:{skus:{},colorPreference:'white',maxCoolerNoiseDba:30}});
  const codes=validator.validate(proposal).unknowns.map(v=>v.code);
  assert.ok(codes.includes('color_unknown'));assert.ok(codes.includes('noise_unknown'));
});

test('explicit 4K floor is enforced while ordinary 1080p is not assigned a fabricated floor',()=>{
  const gpu=createBuildFixture().getBuildCandidates().find(r=>r.category==='Видеокарты');
  for(const resolution of ['1080p','4K']){
    const {validator,proposal}=setup(rows=>rows.push(structuredClone(gpu)),1,{...defaultRequest,purpose:'Для игр',
      partPreferences:{skus:{},gamingResolution:resolution}});
    const report=validator.validate(proposal);
    if(resolution==='4K')assert.ok(report.violations.some(v=>v.code==='resolution_requirement_unmet'));
    else assert.equal(report.ok,true,JSON.stringify(report));
  }
});
test('wiring unknown points to missing motherboard control evidence',()=>{const {validator,proposal}=setup(rows=>{const board=rows.find(r=>r.category==='Материнские платы');for(const header of board.component.facts.motherboardSpecifications.value.coolingHeaders)delete header.control;});const result=validator.validate(proposal);assert.equal(result.ok,false);const finding=result.unknowns.find(v=>v.code==='cooling_wiring');assert.ok(finding.context.missingEvidence.some(p=>p.endsWith('.control')));assert.ok(finding.context.boardSku);});

test('incomplete cooler evidence does not direct AI to replace a documented motherboard',()=>{
  const {validator,proposal}=setup(rows=>{
    const cooler=rows.find(r=>r.category==='Кулеры для процессоров');
    cooler.component.facts.cpuCoolerSpecifications.value.fanConnectors=[{kind:'fan_4pin',count:1,raw:'1 x 4-pin fan'}];
  });
  const finding=validator.validate(proposal).unknowns.find(v=>v.code==='cooling_wiring');
  assert.ok(finding);
  assert.ok(finding.context.missingEvidence.includes('cooler.fanConnectors[0].kind'));
  assert.ok(finding.context.missingEvidence.includes('cooler.fanConnectors[0].current_a'));
  assert.equal(finding.context.missingEvidence.some(p=>p.startsWith('board.')),false);
  assert.doesNotMatch(finding.context.hint,/Search motherboards/);
});

test('duplicate category identifies both SKUs so a replacement can be corrected',()=>{
 const {validator,proposal}=setup(rows=>{const other=structuredClone(rows.find(r=>r.category==='Корпуса'));other.skuOver='replacement-case';rows.push(other);});
 const report=validator.validate(proposal),finding=report.violations.find(v=>v.code==='unsupported_composition');
 assert.equal(report.ok,false);assert.match(finding.detail,/replacement-case/);assert.match(finding.detail,/Оставьте один SKU/);
});
test('exact confirmation rejects an unsupported CPU/chipset generation even with matching sockets',()=>{
 const {validator,proposal}=setup(rows=>{
  const cpu=rows.find(r=>r.category==='Процессоры');cpu.component.officialModel='AMD Ryzen 5 3400G';cpu.product.name=cpu.component.officialModel;cpu.component.facts.processorSpecifications.value.socket='AM4';
  const b=rows.find(r=>r.category==='Материнские платы').component.facts.motherboardSpecifications.value;b.socket='AM4';b.chipset='AMD B550';
 });
 assert.ok(validator.validate(proposal).violations.some(v=>v.code==='cpu_chipset_unsupported'));
});
test('explicit RAM vendor restriction applies to the selected CPU regardless of customer preference',()=>{
 const {validator,proposal}=setup(rows=>{
  rows.find(r=>r.category==='Оперативная память').product.name='KingBank DDR4 (Intel Only)';
  rows.find(r=>r.category==='Процессоры').product.manufacturer='AMD';
 });
 assert.ok(validator.validate(proposal).violations.some(v=>v.code==='ram_platform_restriction'));
 const {ramPlatformFit}=require('../tools/ram-platform-fit.cjs');
 for(const [name,brand,expected] of [['Intel XMP 2.0','AMD','yes'],['AMD-only','Intel','no'],['Только для AMD','AMD','yes'],['Intel Only','Intel','yes']])
  assert.equal(ramPlatformFit({product:{name}},brand),expected);
});

test('case PSU notices distinguish a separate wattage token from a white model suffix',()=>{
 for(const [name,expected] of [['Case With PSU 400W',true],['Case 400W Black',true],['Case CST360W White',false],['Case без БП',false]]){
  const {validator,proposal}=setup(rows=>{rows.find(r=>r.category==='Корпуса').product.name=name;});
  assert.equal(validator.validate(proposal).warnings.some(w=>w.includes('отдельный блок питания')),expected,name);
 }
});

test('M.2 storage matches bus and length on one slot independently of cabled SATA ports',()=>{
 const {m2MountFit}=require('../tools/m2-storage.cjs');
 const ssd={formFactor:'M.2 2280',interface:'SATA'};
 const board={m2Slots:1,sataPorts:4,m2Interfaces:['1 x Ultra M.2 Socket (M2_2, Key M), supports type 2242/2260/2280 PCIe Gen3x4 (32 Gb/s) mode']};
 assert.equal(m2MountFit(board,ssd),'no');
 assert.equal(m2MountFit(board,{...ssd,interface:'NVMe'}),'yes');
 assert.equal(m2MountFit({...board,m2Interfaces:['M2_1: 2280 PCIe; disabled if either SATA port is occupied']},ssd),'no');
 assert.equal(m2MountFit({...board,m2Slots:2,m2Interfaces:['chipset: 1 x 2242 (SATA/PCIe), 1 x 2280 (PCIe)']},ssd),'no');
 assert.equal(m2MountFit({...board,m2Interfaces:['CPU: 1 x 2242/2260/2280 (SATA/PCIe 3.0 x4)']},ssd),'yes');
 assert.equal(m2MountFit({...board,m2Interfaces:[]},ssd),'review');
});

test('a refreshed benchmark dataset invalidates a cached missing GPU observation',()=>{
  const {getBenchmarkData,setBenchmarkData}=require('../tools/performance-evidence.cjs');
  const original=getBenchmarkData();
  const gpu=structuredClone(createBuildFixture().getBuildCandidates().find(r=>r.category==='Видеокарты'));
  const spec=gpu.component.facts.graphicsCardSpecifications.value;
  spec.gpu='Offline test GPU';
  const {validator,proposal}=setup(rows=>rows.push(gpu),1,{...defaultRequest,purpose:'Для игр',partPreferences:{skus:{},gamingResolution:'4K'}});
  const missing=()=>validator.validate(proposal).unknowns.some(x=>x.code==='resolution_evidence_unknown');
  try{
    assert.equal(missing(),true);
    const updated=structuredClone(original);
    updated.computerbase.resolutions['4K'].observations.push({gpu:spec.gpu,memoryGB:spec.memoryGB,fps:60});
    setBenchmarkData(updated);
    assert.equal(missing(),false);
  }finally{setBenchmarkData(original);}
  assert.equal(missing(),true);
});

test('white PC permits optional white components alongside a white case',()=>{
 const paint=rows=>{
  rows.find(row=>row.category==='Корпуса').component.facts.caseSpecifications.value.color='Белый';
  rows.find(row=>row.category==='Кулеры для процессоров').product.name+=' White';
 };
 for(const request of [defaultRequest,{...defaultRequest,tasks:'Нужен белый корпус'}]){
  const {validator,proposal}=setup(paint,1,request);
  const blocked=validator.validate(proposal).violations.filter(x=>x.code==='white_not_requested').map(x=>x.detail);
  assert.equal(blocked.includes('Кулеры для процессоров'),request===defaultRequest);
  assert.equal(blocked.includes('Корпуса'),request===defaultRequest);
 }
});

test('manual edits accept mixed colors while still enforcing the GPU power requirement',()=>{
 const paint=rows=>{
  const gpu=createBuildFixture().getBuildCandidates().find(row=>row.category==='Видеокарты');
  gpu.component.facts.graphicsCardSpecifications.value.color='Белый';
  rows.push(gpu);
  rows.find(row=>row.category==='Корпуса').component.facts.caseSpecifications.value.color='Чёрный';
 };
 for(const partPreferences of [{skus:{}},{skus:{},colorPreference:'white',colorScope:'strict'}]){
  const request={...defaultRequest,manualEdit:true,partPreferences};
  const {validator,proposal}=setup(paint,1,request);
  const report=validator.validate(proposal);
  assert.ok(report.ok,JSON.stringify(report));
  const lowerPower=setup(rows=>{
   paint(rows);
   rows.find(row=>row.category==='Блоки питания').component.facts.powerSupplySpecifications.value.ratedPowerW=550;
  },1,request);
  const blocked=lowerPower.validator.validate(lowerPower.proposal);
  assert.equal(blocked.ok,false);
  assert.ok(blocked.violations.some(x=>x.code==='psu_insufficient'));
  assert.ok([...blocked.violations,...blocked.unknowns].every(x=>!x.code.includes('color')&&x.code!=='white_not_requested'));
 }
});

test('the chipset policy distinguishes suffixes and gives tier 9 priority',()=>{
 const {allowedCpuChipsets}=require('../tools/cpu-chipset-policy.cjs');
 const cases=[
  ['Core Ultra 7 270K Plus','H810','B860','Z890','001'],
  ['Core i7-14700KF','H610','B760','Z790','010'],
  ['Core i9-14900KF','H610','B760','Z790','001'],
  ['Core i3-14100F','H610','B760','Z790','100'],
  ['Core i5-14600K','H610','B760','Z790','011'],
  ['Intel Core Ultra 5 250K Plus 4.2 GHz OEM','H810','B860','Z890','010'],
  ['Core i5-14600KF','H610','B760','Z790','011'],
  ['Core Ultra 5 245','H810','B860','Z890','110'],
  ['Ryzen 7 9700X','B840','B850','X870','001'],
  ['Ryzen 7 7800X3D','A620','B650','X670','010'],
  ['Ryzen 7 5800XT','A520','B550','X570','010'],
  ['Ryzen 9 9950X3D','A620','B650','X870E','001'],
  ['Ryzen 5 7600X','A620','B840','B650','B850','X870','00111'],
  ['Ryzen 5 5600X','A520','B550','X570','011'],
  ['Ryzen 5 7600','A620','B650','X670','110'],
 ];
 for(const [name,...expected] of cases){
  const mask=expected.pop();
  assert.equal(expected.map(c=>Number(allowedCpuChipsets({product:{name}},c))).join(''),mask,name);
 }
 const {validator,proposal}=setup(rows=>{
  const cpu=rows.find(r=>r.category==='Процессоры');
  cpu.component.officialModel='AMD Ryzen 9 9950X3D';
 });
 assert.ok(validator.validate(proposal).violations.some(v=>v.code==='cpu_chipset_tier_mismatch'));
});

test('manual edits allow smaller gaming SSD, reduced RAM and lower PSU grade, not unsafe hardware',()=>{
 const change=rows=>{
  rows.push(createBuildFixture().getBuildCandidates().find(r=>r.category==='Видеокарты'));
  for(const {component:{facts}} of rows){
   if(facts.solidStateDriveSpecifications)facts.solidStateDriveSpecifications.value.capacityGB=512;
   if(facts.memorySpecifications)facts.memorySpecifications.value.capacityGB=8;
   if(facts.powerSupplySpecifications)facts.powerSupplySpecifications.value.efficiencyCertification=null;
  }
 };
 const request={...defaultRequest,purpose:'Для игр',tasks:'CS2, Dota 2, Rust, Word, Excel',budget:240000};
 const strict=setup(change,1,request);
 const errors=strict.validator.validate(strict.proposal).violations.map(x=>x.code);
 for(const code of ['gaming_storage_insufficient','gaming_memory_insufficient','psu_insufficient','budget_exceeded'])
   assert.ok(errors.includes(code),code);
 const manual={...request,manualEdit:true};
 const edit=setup(change,1,manual);
 const checked=edit.validator.validate(edit.proposal);
 assert.ok(checked.ok,JSON.stringify(checked));
 for(const text of ['1 ТБ','16 ГБ','80 PLUS','бюджет'])assert.ok(checked.warnings.some(w=>w.includes(text)),text);
 for(const [fact,patch,code] of [
   ['powerSupplySpecifications',{ratedPowerW:300},'psu_insufficient'],
   ['caseSpecifications',{maxGpuLengthMm:80},'gpu_too_long'],
   ['motherboardSpecifications',{socket:'AM4'},'platform_mismatch'],
   ['solidStateDriveSpecifications',{formFactor:'M.2 22110'},'m2_mount']
 ]){
  const invalid=setup(rows=>{
   change(rows);
   Object.assign(rows.find(r=>r.component.facts[fact]).component.facts[fact].value,patch);
  },1,manual);
  const result=invalid.validator.validate(invalid.proposal);
  assert.ok(!result.ok&&result.violations.some(v=>v.code===code),JSON.stringify(result.violations));
 }
});
