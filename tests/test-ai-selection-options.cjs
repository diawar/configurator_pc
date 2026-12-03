'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createAiCatalogSession}=require('../tools/ai-catalog-session.cjs');
const {selectionOptions}=require('../tools/ai-selection-options.cjs');
const {selectionWire}=require('../tools/ai-selection-wire.cjs');
const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
function setup(budget=500000){
 const rows=createBuildFixture().getBuildCandidates().filter(r=>r.category!=='Видеокарты');
 const catalog=createAiCatalogSession({organizationId:1,city:'Алматы',request:{budget,cpu:'AMD',purpose:'Для офиса'},localData:{getBuildCandidates:()=>rows}});
 const cards=catalog.details({skus:rows.map(r=>r.skuOver)}).items;return {catalog,cards};
}
test('constraint options use only AI-nominated SKUs and actual kit arithmetic, never assign a final choice',()=>{
 const {catalog,cards}=setup(),result=selectionOptions(catalog,cards);
 assert.ok(result.options.length>=2);assert.equal(result.selected,undefined);
 for(const row of result.options){assert.ok(row.total<=500000);assert.ok(catalog.validate({snapshotId:catalog.snapshotId,parts:row.parts}).ok);
  assert.equal(row.total,row.parts.reduce((sum,p)=>sum+cards.find(c=>c.skuOver===p.skuOver).price*p.quantity,0));
  assert.ok(row.parts.every(p=>cards.some(c=>c.skuOver===p.skuOver)));
 }
 const incomplete=selectionOptions(catalog,cards.filter(c=>c.category!=='Блоки питания'));
 assert.equal(incomplete.options.length,0);assert.ok(incomplete.missing.includes('Блоки питания'));
 const tight=setup(100000);assert.equal(selectionOptions(tight.catalog,tight.cards).options.length,0);
});

test('bounded enumeration samples later CPUs instead of spending every check on the first CPU auxiliary variants',()=>{
 const rows=createBuildFixture().getBuildCandidates().filter(r=>r.category!=='Видеокарты'),cpu=rows.find(r=>r.category==='Процессоры'),enclosure=rows.find(r=>r.category==='Корпуса');
 for(const [i,name]of ['AMD Ryzen 7 7700','AMD Ryzen 9 7900X'].entries()){
  const c=structuredClone(cpu);c.skuOver='cpu-'+i;c.product.name=name;c.component.officialModel=name;c.offer.price+=10000*(i+1);rows.push(c);
 }
 const topBoard=structuredClone(rows.find(r=>r.category==='Материнские платы'));
 topBoard.skuOver='top-board';topBoard.component.facts.motherboardSpecifications.value.chipset='AMD X670';rows.push(topBoard);
 for(let i=0;i<8;i++){const c=structuredClone(enclosure);c.skuOver='case-'+i;c.offer.price+=1000*(i+1);rows.push(c);}
 const catalog=createAiCatalogSession({organizationId:1,city:'Алматы',request:{budget:500000,cpu:'AMD',purpose:'Для офиса'},localData:{getBuildCandidates:()=>rows}}),cards=[];
 for(let i=0;i<rows.length;i+=8)cards.push(...catalog.details({skus:rows.slice(i,i+8).map(r=>r.skuOver)}).items);
 const r=selectionOptions(catalog,cards,{maxChecks:6});assert.equal(r.checks,6);assert.equal(r.truncated,true);
 assert.equal(new Set(r.options.map(o=>o.parts.find(p=>cards.find(c=>c.skuOver===p.skuOver).category==='Процессоры').skuOver)).size,3);
 for(const o of r.options)assert.equal(catalog.validate({snapshotId:catalog.snapshotId,parts:o.parts}).ok,true);
 assert.ok(r.attempts<=48);assert.equal(r.selected,undefined);
});
test('choice wire accepts only an existing calculated option and preserves AI selection and comparisons',()=>{
 const {catalog,cards}=setup(),result=selectionOptions(catalog,cards);
 const chosen=result.options.at(-1),other=result.options[0],wire=selectionWire({request:{budget:500000},selectionOptions:result,finalReview:{parts:chosen.parts}});
 const decoded=wire.decode({action:'choose',optionId:chosen.id,summary:'Выбор ИИ.',comparisons:[{optionId:other.id,reason:'Альтернатива.'}],limitations:[]});
 const data=JSON.parse(decoded.arguments);assert.deepEqual(data.parts,chosen.parts);assert.deepEqual(data.review.comparisons[0].parts,other.parts);
 assert.throws(()=>wire.decode({action:'choose',optionId:'invented',comparisons:[]}),/ai_invalid_response/);
});

test('all selection and repair phases remain inside the backend instruction limit',()=>{
 const {catalog,cards}=setup(),options=selectionOptions(catalog,cards);
 const parts=[{skuOver:"base",quantity:1}], replacement={id:"swap",parts:[{skuOver:"replacement",quantity:1}]};
 const swapBoard={options:[{id:"base",parts},replacement]};
 for(const hybrid of [false,true])for(const board of [options,swapBoard])for(const budgetPolicy of ['budget_target','minimum_required'])for(const correcting of [false,true])for(const reviewing of [false,true])for(const choosing of [false,true]){
  const first={hybrid,comparisonRequirements:board===swapBoard?[{key:"swap",kind:"single_part",optionIds:["swap"]}]:[],request:{budget:1900000,budgetPolicy},...(choosing?{selectionOptions:board}:{}),
   ...(reviewing?{finalReview:{parts:board.options[0].parts}}:{}),...(correcting?{auditCorrection:{findings:[]}}:{})};
  const wire=selectionWire(first);assert.ok(wire.instructions.length<=12000,`${budgetPolicy}/${correcting}/${reviewing}/${choosing}: ${wire.instructions.length}`);
 }
});
test('infeasible nomination prices yield exact deficit and only genuinely cheaper concessions',()=>{
 const rows=createBuildFixture().getBuildCandidates().filter(r=>r.category!=='Видеокарты');
 const cpu=rows.find(r=>r.category==='Процессоры'),cheaper=structuredClone(cpu);cheaper.skuOver='cheaper-cpu';cheaper.offer.price=10000;
 const originalSkus=rows.map(r=>r.skuOver);rows.push(cheaper);
 const catalog=createAiCatalogSession({organizationId:1,city:'Алматы',request:{budget:200000,cpu:'AMD',purpose:'Для офиса'},localData:{getBuildCandidates:()=>rows}});
 const cards=catalog.details({skus:originalSkus}).items,failed=selectionOptions(catalog,cards);
 assert.equal(failed.optimisticTotal,240000);assert.equal(failed.budgetShortfall,40000);assert.equal(failed.options.length,0);
 assert.ok(failed.cheaperCandidates.some(c=>c.skuOver==='cheaper-cpu'));
 for(const c of failed.cheaperCandidates)assert.ok(c.price<c.currentNominatedMinimum);
 const wire=selectionWire({request:{budget:200000},nominatedSkus:originalSkus,selectionOptions:failed});
 assert.ok(wire.schema.properties.skus.items.enum.includes('cheaper-cpu'));
 assert.ok(!wire.schema.properties.skus.items.enum.includes(cpu.skuOver));
 const added=catalog.details({skus:['cheaper-cpu']}).items;
 assert.ok(selectionOptions(catalog,[...cards,...added]).options.some(o=>o.total===200000));
});
test('an incompatible cooler cannot consume the entire combination search before other platforms',()=>{
 const {catalog,cards}=setup();const bad=structuredClone(cards);bad.find(c=>c.category==='Кулеры для процессоров').specifications.mountingSockets=['LGA1700'];
 const failed=selectionOptions(catalog,bad);
 assert.equal(failed.options.length,0);assert.equal(failed.checks,0);assert.ok(failed.rejections.cooling_mismatch>0);
 assert.ok(selectionOptions(catalog,cards).options.length>0);
});
test('native comparison form requires every finite research group and decodes them into whole alternatives',()=>{
 const {catalog,cards}=setup(),result=selectionOptions(catalog,cards),first=result.options[0],last=result.options.at(-1);
 const wire=selectionWire({request:{budget:500000},selectionOptions:result,finalReview:{parts:first.parts},comparisonRequirements:[{key:'r0',optionIds:[first.id]},{key:'r1',optionIds:[last.id]}]});
 assert.deepEqual(wire.schema.properties.requiredComparisons.required,['r0','r1']);
 assert.deepEqual(wire.schema.properties.requiredComparisons.properties.r1.properties.optionId.enum,[last.id]);
 const resultCommand=wire.decode({action:'choose',optionId:first.id,summary:'Выбор после полного сравнения.',comparisons:[],
  requiredComparisons:{r0:{optionId:first.id,reason:'Причина выбора.'},r1:{optionId:last.id,reason:'Реальная альтернатива с другим объёмом памяти.'}},limitations:[]});
 const args=JSON.parse(resultCommand.arguments);assert.equal(args.review.comparisons.length,1);assert.deepEqual(args.review.comparisons[0].parts,last.parts);
});
test('an audit repair chooses a replacement once and then reviews its refreshed comparisons',()=>{
 const {catalog,cards}=setup(),options=selectionOptions(catalog,cards);
 const old=options.options[0],replacement=options.options.at(-1);
 const state={selectionOptions:options,finalReview:{parts:old.parts},auditCorrection:{},
  comparisonRequirements:[{key:'alternative',optionIds:[replacement.id]}]};
 const repair=selectionWire(state);
 const revise={action:'revise',revisionOptionId:replacement.id,requiredComparisons:{}};
 assert.ok(repair.schema.properties.requiredComparisons.anyOf);
 assert.deepEqual(JSON.parse(repair.decode(revise).arguments).parts,replacement.parts);
 assert.throws(()=>repair.decode({action:'choose',optionId:old.id,comparisons:[],requiredComparisons:{}}),/ai_invalid_response/);
 const review=selectionWire({...state,finalReview:{parts:replacement.parts},auditCorrection:{reviewChosenRepair:true},
  comparisonRequirements:[{key:'alternative',optionIds:[old.id]}]});
 assert.deepEqual(review.schema.properties.action.enum,['choose']);
 assert.throws(()=>review.decode({...revise,revisionOptionId:old.id}),/ai_invalid_response/);
 const result=review.decode({action:'choose',optionId:replacement.id,comparisons:[],
  requiredComparisons:{alternative:{optionId:old.id,reason:'Сравнение с прежним составом.'}}});
 assert.equal(result.action,'review');
 assert.deepEqual(JSON.parse(result.arguments).review.comparisons[0].parts,old.parts);
});

test('audit-rejected complete selections cannot be chosen again under another option ID',()=>{
 const {catalog,cards}=setup(),result=selectionOptions(catalog,cards),bad=result.options[0];
 const key=JSON.stringify(bad.parts.map(p=>[p.skuOver,p.quantity]).sort(([a],[b])=>a.localeCompare(b)));
 const wire=selectionWire({request:{budget:500000},selectionOptions:{options:[bad,{...bad,id:'alias'}]},auditCorrection:{blockedSelections:[key]}});
 assert.deepEqual(wire.schema.properties.optionId.enum,[null]);
 assert.throws(()=>wire.decode({action:'choose',optionId:'alias',comparisons:[]}),/ai_invalid_response/);
});

test('option profiles calculate free RAM slots after quantities and modules are installed',()=>{
 const {optionProfile}=require('../tools/ai-allocation-comparison.cjs');
 const cards=[{skuOver:'ram',category:'Оперативная память',specifications:{capacityGB:16,moduleCount:2,speedMTs:3200}},
  {skuOver:'board',category:'Материнские платы',specifications:{memorySlots:4}}];
 const profile=quantity=>optionProfile([{skuOver:'ram',quantity},{skuOver:'board',quantity:1}],cards);
 assert.match(profile(1),/RAMslots=2\/4 occupied, 2 free/);
 assert.match(profile(2),/RAMslots=4\/4 occupied, 0 free/);
});

test('a factual-text repair cannot change the AI-selected parts or replace its comparison compositions',()=>{
 const parts=[{skuOver:'chosen-ram',quantity:2}],alternative=[{skuOver:'alternative-ram',quantity:1}];
 const wire=selectionWire({auditCorrection:{findings:[{code:'unsupported_claim',detail:'Количество памяти неверно.'}],
  narrativeRepair:{parts,summary:'old',comparisons:[{parts:alternative,reason:'old reason'}],limitations:[]}}});
 assert.equal(wire.schema.properties.optionId,undefined);
 assert.equal(wire.schema.properties.parts,undefined);
 assert.deepEqual(wire.schema.properties.comparisonReasons.required,['c0']);
 const decoded=JSON.parse(wire.decode({summary:'Выбрано 64 ГБ.',comparisonReasons:{c0:'В альтернативе 32 ГБ.'},limitations:[]}).arguments);
 assert.deepEqual(decoded.parts,parts);assert.deepEqual(decoded.review.comparisons[0].parts,alternative);
 assert.equal(decoded.review.comparisons[0].reason,'В альтернативе 32 ГБ.');
 assert.throws(()=>wire.decode({summary:'x',comparisonReasons:{},limitations:[]}),/ai_invalid_response/);
});

test('existing broad AI nominations satisfy whole-build breadth without forcing a later full catalogue pass',()=>{
 const {hasWholeBuildBreadth}=require('../tools/ai-selection-wire.cjs');
 const names=['Процессоры','Материнские платы','Оперативная память','Кулеры для процессоров','Твердотельные диски (SSD)','Блоки питания','Корпуса','Видеокарты'];
 const groups=names.map((category,i)=>({category,items:[{skuOver:i+'a'},{skuOver:i+'b'}]}));
 const cards=groups.flatMap(g=>g.items.map(c=>({...c,category:g.category})));
 assert.equal(hasWholeBuildBreadth({groups},cards,{purpose:'Для игр'}),true);
 assert.equal(hasWholeBuildBreadth({groups},cards.filter(c=>c.skuOver!=='7b'),{purpose:'Для игр'}),false);
 assert.equal(hasWholeBuildBreadth({groups},cards.filter(c=>c.category!=='Видеокарты'),{purpose:'Для офиса'}),true);
 assert.equal(hasWholeBuildBreadth({groups},cards.filter(c=>c.skuOver!=='6b'),{purpose:'Для игр'}),false);
 groups[6].items.pop();
 assert.equal(hasWholeBuildBreadth({groups},cards.filter(c=>c.skuOver!=='6b'),{purpose:'Для игр'}),true);
});

test('infeasible nominations retain exact M.2 and cooling evidence contexts instead of only aggregate counters',()=>{
 const rows=createBuildFixture().getBuildCandidates().filter(r=>r.category!=='Видеокарты');
 const board=rows.find(r=>r.category==='Материнские платы'),key=require('../tools/pc-builder.cjs').CATEGORY_FACT[board.category];
 const s=board.component.facts[key].value;delete s.coolingHeaders;s.m2Interface='PCIe Gen3 x4';s.m2Interfaces=['PCIe Gen3 x4'];
 const catalog=createAiCatalogSession({organizationId:1,city:'Алматы',request:{budget:500000,cpu:'AMD',purpose:'Для офиса'},localData:{getBuildCandidates:()=>rows}});
 const cards=catalog.details({skus:rows.map(r=>r.skuOver)}).items,result=selectionOptions(catalog,cards);
 assert.equal(result.options.length,0);assert.ok(result.rejectionExamples.length<=10);
 const mount=result.rejectionExamples.find(e=>e.code==='m2_mount'),wiring=result.rejectionExamples.find(e=>e.code==='cooling_wiring');
 assert.equal(mount.kind,'unknown');assert.equal(mount.context.boardSku,board.skuOver);assert.ok(mount.context.ssdSku);assert.match(mount.context.hint,/recordedM2NvmeSizes/);
 assert.equal(wiring.context.boardSku,board.skuOver);assert.ok(wiring.context.missingEvidence.includes('board.coolingHeaders'));
 assert.ok(result.rejections.m2_mount>=1);assert.ok(result.rejections.cooling_wiring>=1);
});

test('GPU render workloads require GPU nominations and never enumerate the already forbidden no-GPU branch',()=>{
 const rows=createBuildFixture().getBuildCandidates();
 const request={budget:900000,cpu:'AMD',purpose:'Для работы и творчества',partPreferences:{coolerType:null,skus:{},workloadProfile:{version:1,tasks:[{application:'blender',operation:'gpu_render',priority:'primary',complexity:'heavy'}]}}};
 const catalog=createAiCatalogSession({organizationId:1,city:'Алматы',request,localData:{getBuildCandidates:()=>rows}}),cards=[];
 for(let i=0;i<rows.length;i+=8)cards.push(...catalog.details({skus:rows.slice(i,i+8).map(r=>r.skuOver)}).items);
 const result=selectionOptions(catalog,cards);
 assert.ok(result.options.length>0);assert.ok(result.options.every(o=>o.parts.some(p=>cards.find(c=>c.skuOver===p.skuOver).category==='Видеокарты')));
 assert.equal(result.rejections.workload_gpu_required,undefined);
 const missing=selectionOptions(catalog,cards.filter(c=>c.category!=='Видеокарты'));
 assert.ok(missing.missing.includes('Видеокарты'));assert.equal(missing.checks,0);
 const wire=selectionWire({request,directCatalog:catalog.overview()});assert.ok(wire.schema.properties.nominations.properties.gpu.minItems>0);
});

test('transport limit retains RAM/SSD allocation witnesses before many auxiliary price variants',()=>{
 const {catalog,cards}=setup(500000),ram=cards.find(c=>c.category==='Оперативная память'),ssd=cards.find(c=>c.category==='Твердотельные диски (SSD)'),enclosure=cards.find(c=>c.category==='Корпуса');
 const nominated=[...cards,{...ram,skuOver:'larger-ram',price:ram.price+10000,specifications:{...ram.specifications,capacityGB:64}},
  {...ssd,skuOver:'larger-ssd',price:ssd.price+20000,specifications:{...ssd.specifications,capacityGB:4000}}];
 for(let i=0;i<16;i++)nominated.push({...enclosure,skuOver:'enclosure-'+i,price:enclosure.price+i*1000});
 const map=new Map(nominated.map(c=>[c.skuOver,c]));
 const fake={customerRequest:()=>({budget:500000,purpose:'Для офиса'}),snapshotId:'facts',validate:({parts})=>({ok:true,total:parts.reduce((n,p)=>n+map.get(p.skuOver).price*p.quantity,0),warnings:[]})};
 const r=selectionOptions(fake,nominated,{limit:8});
 assert.equal(r.options.length,8);assert.equal(r.selected,undefined);
 assert.ok(r.options.some(o=>o.parts.some(p=>p.skuOver==='larger-ram')));
 assert.ok(r.options.some(o=>o.parts.some(p=>p.skuOver==='larger-ssd')));
 for(const o of r.options)assert.ok(o.parts.every(p=>map.has(p.skuOver)));
});

test('a separate measured GPU platform can replace the socket, board and memory below the original capacity',()=>{
 const rows=createBuildFixture().getBuildCandidates();
 const byCategory=c=>rows.find(r=>r.category===c);
 const clone=(category,id)=>{const r=structuredClone(byCategory(category));r.skuOver=id;rows.push(r);return r;};
 const cpu=clone('Процессоры','old-cpu');
 cpu.product.name=cpu.component.officialModel='AMD Ryzen 5 5600';
 Object.assign(cpu.component.facts.processorSpecifications.value,{socket:'AM4',memoryTypes:['DDR4']});
 const board=clone('Материнские платы','old-board');
 Object.assign(board.component.facts.motherboardSpecifications.value,{socket:'AM4',memoryType:'DDR4',chipset:'B550'});
 const ram=clone('Оперативная память','old-ram');
 Object.assign(ram.component.facts.memorySpecifications.value,{memoryType:'DDR4',capacityGB:64});
 byCategory('Оперативная память').component.facts.memorySpecifications.value.formFactor='UDIMM';
 byCategory('Кулеры для процессоров').component.facts.cpuCoolerSpecifications.value.mountingSockets.push('AM4');
 const request={city:'Алматы',purpose:'Для игр',cpu:'AMD',budget:880000,tasks:'GTA 5'};
 const catalog=createAiCatalogSession({organizationId:1,city:request.city,request,localData:{getBuildCandidates:()=>rows}});
 const base=rows.filter(r=>r===cpu||r===board||r===ram||
  !['Процессоры','Материнские платы','Оперативная память'].includes(r.category)&&(r.category!=='Видеокарты'||r===byCategory(r.category)));
 const checked=catalog.validate({snapshotId:catalog.snapshotId,parts:base.map(r=>({skuOver:r.skuOver,quantity:1}))});
 assert.ok(checked.ok,JSON.stringify(checked.violations));
 const alt=require('../tools/ai-platform-alternative.cjs').platformAlternative(catalog,checked);
 const requested=require('../tools/ai-platform-alternative.cjs').requestedCpuAlternative(catalog,checked,'AMD Ryzen 5 7600');
 assert.ok(requested);
 assert.ok(requested.parts.some(p=>p.skuOver===byCategory('Процессоры').skuOver));
 assert.ok(requested.parts.some(p=>p.skuOver===byCategory('Видеокарты').skuOver));
 assert.ok(alt);assert(!alt.parts.some(p=>p.skuOver.startsWith('old-')));
 assert.ok(alt.parts.some(p=>p.skuOver===rows.find(r=>r.product.name==='GeForce RTX 5070').skuOver));
 assert.ok(catalog.validate({snapshotId:catalog.snapshotId,parts:alt.parts}).ok);
});

test('AI can explicitly combine independent direct swaps in one revision before validation',()=>{
 const part=skuOver=>({skuOver,quantity:1});
 const original=['cpu','drive','case'].map(part);
 const options=[{id:'base',parts:original},{id:'ssd',parts:['cpu','nvme','case'].map(part)},
  {id:'box',parts:['cpu','drive','plain'].map(part)}];
 const first={hybrid:true,selectionOptions:{options},finalReview:{parts:original},auditCorrection:{},
  comparisonRequirements:['ssd'].map(id=>({key:id,kind:'single_part',optionIds:[id]}))};
 const wire=selectionWire(first);
 const change=ids=>wire.decode({action:'revise',optionId:null,revisionOptionId:null,swapOptionIds:ids});
 assert.deepEqual(JSON.parse(change(['ssd','box']).arguments).parts,['cpu','nvme','plain'].map(part));
 assert.throws(()=>change(['ssd','ssd']),/ai_invalid_response/);
 assert.throws(()=>change(['invented']),/ai_invalid_response/);
 const review=selectionWire({...first,auditCorrection:{reviewChosenRepair:true}});
 assert.deepEqual(review.schema.properties.optionId.enum,['base']);
 assert.equal(review.schema.properties.swapOptionIds,undefined);
 const repair=selectionWire({...first,auditCorrection:{findings:[{code:'unjustified_tradeoff',detail:'Compare both alternatives.'}]}});
 assert.deepEqual(repair.schema.required,['action','optionId','swapOptionIds']);
 const combined=repair.decode({action:'select',optionId:null,swapOptionIds:['ssd','box']});
 assert.deepEqual(JSON.parse(combined.arguments).parts,['cpu','nvme','plain'].map(part));
 assert.throws(()=>repair.decode({action:'select',optionId:'box',swapOptionIds:['ssd']}),/ai_invalid_response/);
 const refreshed=selectionWire({...first,auditCorrection:{reviewChosenRepair:true,newSavingOptions:['box']}});
 assert.deepEqual(refreshed.schema.properties.swapOptionIds.items.enum,['box']);
 assert.throws(()=>refreshed.decode({action:'revise',revisionOptionId:'ssd'}),/ai_invalid_response/);
 const reserved=selectionWire({...first,reservedReview:true,auditCorrection:{reviewChosenRepair:true,newSavingOptions:['box']}});
 assert.deepEqual(reserved.schema.properties.action.enum,['choose']);
});

test('reuse only independently portable comparisons with identical directional differences and warnings',()=>{
 const {comparisonKeys}=require('../tools/ai-comparison-reuse.cjs');
 const cards=new Map(['a','b','p','q','cpu','cpu2'].map(id=>[id,{category:['p','q'].includes(id)?'Блоки питания':'Процессоры'}]));
 const opt=(id,p,total,c='cpu')=>({id,parts:[id,p,c].map(skuOver=>({skuOver,quantity:1})),total,warnings:[]});
 const original=comparisonKeys(opt('a','p',100),opt('b','p',120),cards);
 const revised=comparisonKeys(opt('a','q',95),opt('b','q',115),cards);
 assert.notEqual(original[0],revised[0]);assert.equal(original[1],revised[1]);
 for(const other of [opt('b','q',116),opt('b','p',115),{...opt('b','q',115),warnings:['new']}])
  assert.notEqual(original[1],comparisonKeys(opt('a','q',95),other,cards)[1]);
 assert.notEqual(original[1],comparisonKeys(opt('a','q',95,'cpu2'),opt('b','q',115,'cpu2'),cards)[1]);
 const base=opt('a','q',95),old=opt('b','q',115),fresh=opt('cpu2','q',110);
 const state={selectionOptions:{options:[base,old,fresh]},finalReview:{parts:base.parts},
  comparisonRequirements:[{key:'done',optionIds:['b']},{key:'pending',optionIds:['cpu2']}],approvedReasons:{b:'Earlier approved reason.'}};
 const wire=selectionWire(state);
 const output=wire.decode({action:'choose',optionId:'a',summary:'Final.',limitations:[],comparisons:[],requiredComparisons:{pending:{optionId:'cpu2',reason:'New comparison.'}}});
 const compact=selectionWire(state,{compactReasons:true});
 assert.equal(compact.schema.properties.requiredComparisons.properties.pending.type,'string');
 assert.deepEqual(compact.decode({action:'choose',optionId:'a',summary:'Final.',limitations:[],comparisons:[],requiredComparisons:{pending:'New comparison.'}}),output);
 assert.deepEqual(JSON.parse(output.arguments).review.comparisons.map(c=>c.reason),['Earlier approved reason.','New comparison.']);
});
