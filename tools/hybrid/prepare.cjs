'use strict';
// Production adapter for the offline hybrid. Only validated alternatives, never a published quote.
const {caseFanOptions,fanCategory}=require('../case-fan-options.cjs');
const {graphicsPool,boardPool,enclosureSearch,workloadGraphicsOption}=require('./hardware-pool.cjs');
const {timingPool,timingStarts}=require('../ram-timing-options.cjs');
const {isDesktopRamFormFactor,socketName}=require('../pc-builder.cjs');
const {resolveRequirements}=require('../requirement-profile.cjs');
const {frequentWrites}=require('../storage-power-quality.cjs');
const {gpuRankingValue,gpuResolutionReferenceFps,cpuUpgradeEvidence}=require('../performance-evidence.cjs');
const {cpuModel}=require('../model-identity.cjs');
const {cpuStorageOptions}=require('./cpu-storage-options.cjs');
const {offerForQuantity}=require('../urgent-build.cjs');
const {choose,measuredGamingPlatform}=require('./platform-choice.cjs');
const tool=n=>require('../'+n+'.cjs');
function prepare({cat,localData,scope,platformProbe}){
const {city,organizationId,pickupBranch,request}=scope,budget=Math.min(request.budget,request.partPreferences?.maxTotal||Infinity);
const policy=resolveRequirements(request);
const office=policy.useOfficePool,work=policy.creative,gaming=policy.gaming&&!policy.integrated;
const {workload,hw:{recommendedVramGB}}=policy;
const primaryTasks=workload.tasks.filter(task=>task.priority==='primary');
const premiere=primaryTasks.length===1&&primaryTasks[0].application==='premiere'&&primaryTasks[0].operation==='interactive';
const prioritizeMeasuredGpu=premiere&&(primaryTasks[0].complexity==='heavy'||
 /(?:^|[^\p{L}\p{N}])(?:4\s*[kк]|2160p|uhd)(?![\p{L}\p{N}])/iu.test(request.tasks||''));
const v={rows:localData.getBuildCandidates(city,pickupBranch),branches:[localData.getBranches(city).find(b=>b.code===pickupBranch)]};
const db={rules:localData.getRules(),rulesVersion:localData.getRulesVersion(),operations:localData.getOperations()};
const ctx={tool,v,db,request,organizationId};let seed=17311;const rnd=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296),pick=a=>a[Math.floor(rnd()*a.length)];
const cards=[];
for(let i=0;i<v.rows.length;i+=8){
 for(const card of cat.details({skus:v.rows.slice(i,i+8).map(r=>r.skuOver)}).items){
  if(!card.specifications)continue;
  const spec={...card.specifications};
  if(spec.socket)spec.socket=socketName(spec.socket)||spec.socket;
  if(spec.mountingSockets)spec.mountingSockets=spec.mountingSockets.map(s=>socketName(s)||s);
  cards.push({...card,specifications:spec});
 }
}
cards.sort((a,b)=>a.price-b.price||a.skuOver.localeCompare(b.skuOver));const group=(p,fn=()=>true)=>cards.filter(c=>c.category.startsWith(p)&&fn(c.specifications,c)),uniq=(a,f)=>[...new Map(a.slice().reverse().map(x=>[f(x),x])).values()].reverse();
const pins=request.partPreferences?.skus||{};
const cp=uniq(group('Процессоры',(s,c)=>(!pins[c.category]||pins[c.category]===c.skuOver)&&
 (!['AMD','Intel'].includes(request.cpu)||c.manufacturer===request.cpu)&&s.cores>=6&&c.price<(gaming?budget:budget*.32)),
 c=>c.name.replace(/ (OEM|BOX).*$/i,'')),byCpu=new Map();
const cases=group('Корпуса',(s,c)=>!pins[c.category]||pins[c.category]===c.skuOver);
const casesFor=enclosureSearch(cases,request.purpose,request);
const style=tool('case-preferences'),pref=style.preferences(request);
const allocation=tool('assembly-balance');
const styled=pref.glass||pref.lighting;
const looks=new Map(cases.map(c=>[c,style.enclosure(c.specifications,c.name)]));
const exactCases=styled?cases.filter(c=>style.matches(looks.get(c),pref)):[];
const preferredCases=exactCases.length?enclosureSearch(exactCases,request.purpose,request):null;
const caseWidthLimits=[...new Set(cases.map(c=>c.specifications.maxMicroAtxBoardWidthMm).filter(width=>width>0))];
const ss=uniq(group('Твердотельные',(s,c)=>s.capacityGB>=(policy.minSsdGB||request.requirements?.minSsdGB||1000)&&c.price<budget*.33),c=>Math.round(c.specifications.capacityGB/1000)+'-'+(/nvme/i.test(c.specifications.interface))).slice(0,9);
const {allowedCpuChipsets}=tool('cpu-chipset-policy');
const cooling=tool('cooler-load-evidence');
const {coolerThermalFit,coolingReserve}=tool('cooler-thermal-fit');
const coolingCards=cards.filter(c=>cooling.isCooler(c.category));
const otherPartsMinimum=gaming?['Процессоры','Материнские','Оперативная','Твердотельные','Блоки питания','Корпуса']
 .reduce((sum,prefix)=>sum+(group(prefix)[0]?.price??0),coolingCards[0]?.price??0):0;
const gp=graphicsPool(group('Видеокарты'),request,budget,otherPartsMinimum);
const coolerModels=new Map(v.rows.map(r=>[r.skuOver,r.component?.officialModel]));
const catalogRows=new Map(v.rows.map(r=>[r.skuOver,r]));
const lineCost=(card,quantity)=>quantity===1?card.price:
 (offerForQuantity(catalogRows.get(card.skuOver),quantity)?.price??Infinity)*quantity;
for(const c of cp){
 const s=c.specifications,cpuRow=catalogRows.get(c.skuOver);
 const boards=boardPool(group('Материнские',(x,card)=>x.socket===s.socket&&allowedCpuChipsets(cpuRow,x.chipset)&&tool('platform-cpu-fit').platformCpuFit(c.name,x)&&
   card.searchMetadata?.hasRecordedCpuFanHeader!==false&&(!pins[card.category]||pins[card.category]===card.skuOver)),caseWidthLimits);
 const matching=coolingCards.filter(card=>{
   if(!card.specifications.mountingSockets?.includes(s.socket))return false;
   const thermal=coolerThermalFit(card.specifications,s,{cpuModel:cpuRow?.component?.officialModel||c.name,
     coolerModel:coolerModels.get(card.skuOver),coolerManufacturer:card.manufacturer});
   return thermal.fit==='yes'&&(!request.coolingReserve||coolingReserve(card.specifications,thermal)?.basis);
 });
 const coolers=[...new Set([...matching.slice(0,10),...matching.filter(card=>card.specifications.loadTest),
   ...matching.filter(card=>card.category===cooling.liquid).slice(0,3)])];
 byCpu.set(c,[boards,coolers,new Set(matching)]);
}
const rams={};for(let t of ['DDR4','DDR5'])rams[t]=timingPool(group('Оперативная',s=>s.memoryType===t&&isDesktopRamFormFactor(s.formFactor)&&[16,32,64].includes(s.capacityGB)),14);
const ps=group('Блоки питания'),pool=new Map();
let preferGamingCpu=row=>row;
const minimum=()=>require('./budget-routing.cjs').minimum(ctx);
const pack=(list,min=null)=>{
 if(min){
   // The minimum itself remains immutable. Supply a real second complete option for review.
   const minCat=cat.forMinimumEstimate(),by=new Map(cards.map(c=>[c.skuOver,c])),variants=[];
   for(const [i,p] of min.parts.entries()){
     const base=by.get(p.skuOver);if(!base||!['Оперативная память','Твердотельные диски (SSD)'].includes(base.category))continue;
     for(const c of cards.filter(c=>c.category===base.category&&c.specifications.capacityGB>=base.specifications.capacityGB)){
       for(const quantity of (base.category==='Оперативная память'?[1,2]:[1])){
         if(quantity*c.specifications.capacityGB<=p.quantity*base.specifications.capacityGB)continue;
         const parts=min.parts.map((old,j)=>j===i?{skuOver:c.skuOver,quantity}:old);
         const total=min.total-base.price*p.quantity+c.price*quantity;
         if(total<=min.total)continue;
         variants.push({parts,total});}}}
   const next=variants.sort((a,b)=>a.total-b.total).find(o=>minCat.validate({snapshotId:minCat.snapshotId,parts:o.parts}).ok);
   if(next)list=[...list,next];
 }
 const found=new Set(),options=[];for(const candidate of list){if(!candidate)continue;const r=gaming&&!min?preferGamingCpu(candidate):candidate;const key=JSON.stringify(r.parts.map(p=>[p.skuOver,p.quantity]).sort());if(found.has(key))continue;found.add(key);options.push({id:'h'+(options.length+1),parts:r.parts,total:r.total,warnings:r.warnings||[],source:'hybrid_catalogue',profile:tool('ai-allocation-comparison').optionProfile(r.parts,cards)});if(options.length===10)break;}return {options,minimum:min};};
const timingPack=(list,min=null)=>{
 const starts=pack(list,min);
 if(min)return starts;
 const options=timingStarts(starts.options,{cards,index:new Map(cards.map(c=>[c.skuOver,c])),request,budget,cat,preferBetterValue:prioritizeMeasuredGpu});
 const first=options[0];
 if(!first||!request.coolingReserve||office)return options===starts.options?starts:pack(options);
 const base=cat.validate({snapshotId:cat.snapshotId,parts:first.parts});
 if(!base.ok)return pack(options);
 const joint=tool('cooling-case-options').coolingCaseOptions(cat,base,budget,{onlyCooling:true})
   .filter(g=>g.coolingComparison).map(g=>g.candidates[0]);
 // Keep the RAM value comparison next to the anchor, plus a full cooling
 // comparison before the ten-slot list is packed again.
 return pack([...options.slice(0,3),...joint,...options.slice(3)]);
};
if(office){
 const {officeWithinBudget}=require('./budget-routing.cjs');
 const base=officeWithinBudget(ctx)||minimum();
 const more=base.total<budget?[{cores:policy.cpuHeavy?6:4,mem:policy.targetMemoryGB,ssd:policy.targetSsdGB},{cores:6,mem:32,ssd:1000}]
   .map(target=>officeWithinBudget(ctx,target)).filter(Boolean):[];
 const alternatives=base.total<=budget?require('./target-offer.cjs').expandOffice({seeds:[base,...more],cards,cat,budget}):[];
 const primary=require('./target-offer.cjs').primary(alternatives,budget,true)||base;
 return timingPack([primary,base,...more.filter(r=>r.total<=budget),...alternatives.sort((a,b)=>b.total-a.total)],base.total>budget?base:null);}
const noStart=()=>{if(work)return pack([]);const r=minimum();return timingPack([r],r.total>budget?r:null);};
if(!cp.length||!gp.length||!ss.length)return noStart();
const {gpuPowerFit,cpuPowerConnectorFit,m2MountFit}=tool('pc-builder');
const {coolingConnectionFit}=tool('cooling-connectors');
// These pairs recur across many complete configurations in the same immutable snapshot.
function cachedFit(check){
 const cache=new Map();
 return (a,b)=>{
   let others=cache.get(a);
   if(!others){others=new Map();cache.set(a,others);}
   if(!others.has(b))others.set(b,check(a.specifications,b.specifications));
   return others.get(b);
 };
}
const canPowerBoard=cachedFit((board,psu)=>cpuPowerConnectorFit(board.cpuPowerConnectors,psu.cpuConnectors)==='yes');
const canMountDrive=cachedFit((board,drive)=>!/m\.2/i.test(drive.formFactor)||m2MountFit(board,drive)==='yes');
const coolerConnection=cachedFit((board,cooler)=>coolingConnectionFit(board,cooler,{liquid:Boolean(cooler.radiatorSizeMm)}));
const canWireCooler=(board,cooler)=>coolerConnection(board,cooler).fit==='yes';
const validateCandidate=proposal=>cat.rejectCandidate?.(proposal)||cat.validate(proposal);
const eligiblePsus=new Map();
function suppliesFor(gpu){
 if(!eligiblePsus.has(gpu))eligiblePsus.set(gpu,ps.filter(p=>require('../psu-policy.cjs').eligible(gpu.specifications,p.specifications) &&
   gpuPowerFit(gpu.specifications.powerConnectors,p.specifications)==='yes'));
 return eligiblePsus.get(gpu);
}
const fans=cards.filter(c=>c.category===fanCategory).map(c=>({...c,largerOffers:catalogRows.get(c.skuOver)?.largerOffers})),fanCache=new Map();
function seedFans(box,board,cooler){
 let boards=fanCache.get(box);
 if(!boards)fanCache.set(box,boards=new Map());
 let coolers=boards.get(board);
 if(!coolers)boards.set(board,coolers=new Map());
 if(!coolers.has(cooler)){
   const kits=light=>caseFanOptions(request,fans,box.specifications,board.specifications,cooler.specifications,light);
   const needLight=pref.lighting&&!style.matches(looks.get(box),{lighting:pref.lighting});
   coolers.set(cooler,(needLight?kits(pref.lighting)[0]:null)||kits(null)[0]);
 }
 return coolers.get(cooler);
}
const resolution=request.partPreferences?.gamingResolution;
const floor=gaming&&tool('pc-builder').resolutionRequirements(resolution);
const unsuitableGpus=new Set(floor?gp.filter(g=>g.specifications.memoryGB<floor.memoryGB||
 (gpuResolutionReferenceFps(g.performance.gaming,resolution)??0)<floor.referenceFps):[]);
const index=new Map(cards.map(c=>[c.skuOver,c]));
const platformSearch={cat,request,budget,cards,index,catalogRows,platforms:byCpu,platformProbe,casesFor,seedFans,canPowerBoard,canMountDrive,coolerConnection};
// Check the strongest near-budget graphics candidates even if the sampled
// whole builds did not produce any compatible platform for them.
const checkedPlatforms=new Map();
if(gaming||work&&styled){
 // Compare complete platforms with money set aside for the requested case
 // and its fans. Keep the unrestricted, validated search as a second path.
 const desired=allocation.desiredGpu(request);
 const brand=c=>Number(Boolean(desired)&&allocation.gpuBrand(c.specifications.gpu)===desired);
 const ranked=gp.filter(g=>!unsuitableGpus.has(g)).sort((a,b)=>brand(b)-brand(a)||
   (gaming?gpuRankingValue(b.performance.gaming)-gpuRankingValue(a.performance.gaming):0)||a.price-b.price);
 for(const gpu of ranked){
  if(platformProbe?.expired())break;
  const options=cpuStorageOptions({...platformSearch,casesFor:preferredCases||casesFor,
    gamingGpu:gpu,supplies:suppliesFor(gpu)});
  if(options.length)checkedPlatforms.set(gpu,options);
  if(checkedPlatforms.size===(styled||policy.mixed?3:2))break;
 }
}
// Preserve sample count, random draws, group keys and first-winner tie breaks.
const gpuKeys=new Map(gp.map(g=>[g,[g.specifications.gpu,g.specifications.memoryGB].join('|')]));
const driveKeys=new Map(ss.map(d=>[d,[d.specifications.capacityGB,/nvme/i.test(d.specifications.interface)].join('|')]));
const quantities=[1,2];
for(let i=0;i<200000;i++){
 const c=pick(cp),g=pick(gp),[bs,cls]=byCpu.get(c),b=pick(i%3===0?bs.all:bs.features),cl=pick(cls);
 const m=pick(rams[b?.specifications.memoryType]||[]),ssd=pick(ss),p=i%2===0?suppliesFor(g)[0]:pick(suppliesFor(g));
 if(!b||!cl||!m||!ssd||!p)continue;
if(unsuitableGpus.has(g)||!canPowerBoard(b,p)||!canMountDrive(b,ssd)||!canWireCooler(b,cl))continue;
const fits=casesFor(b,cl,g,p),box=pick(i%3===1?fits.all:fits.features);if(!box)continue;
const q=pick(quantities),ram=m.specifications.capacityGB*q;if(ram<(work?32:16))continue;
const baseCost=c.price+b.price+lineCost(m,q)+cl.price+g.price+ssd.price+p.price+box.price;
if(baseCost>budget)continue;
const airflow=seedFans(box,b,cl);
if(!airflow)continue;
const total=baseCost+airflow.cost;
if(total>budget)continue;
const key=(c.name??'')+'|'+gpuKeys.get(g)+'|'+ram+'|'+driveKeys.get(ssd);
// The pool retains the first cheapest validated member of each group.
if(pool.get(key)?.total<=total)continue;
const items=[c,b,m,cl,g,ssd,p,box];
let parts=items.map(x=>({skuOver:x.skuOver,quantity:x===m?q:1})).concat(airflow.parts);let val=validateCandidate({snapshotId:cat.snapshotId,parts});if(!val.ok)continue;
let row={cpu:c.name,gpu:g.specifications.gpu,vram:g.specifications.memoryGB,cores:c.specifications.cores,cache:c.specifications.totalCacheMB??null,g:work?null:gpuRankingValue(g.performance.gaming),ram,ssd:ssd.specifications.capacityGB,nvme:/nvme/i.test(ssd.specifications.interface),total:val.total,w:val.warnings.length,parts};pool.set(key,row);}
const origins=[...pool.values()].sort((a,b)=>a.total-b.total).slice(0,36);
for(const start of origins){const base=start.parts.map(p=>index.get(p.skuOver));const samePlatform=cp.filter(c=>byCpu.get(c)[0].all.includes(base[1])&&byCpu.get(c)[2].has(base[3]));
const compatibleGraphics=gp.filter(g=>suppliesFor(g).includes(base[6])&&g.specifications.dimensions?.lengthMm<=base[7].specifications.maxGpuLengthMm);
const drives=new Set([base[5],...ss.filter(d=>work&&/nvme/i.test(d.specifications.interface)&&canMountDrive(base[1],d))]);
for(const c of samePlatform)for(const g of compatibleGraphics)for(const d of drives){
let cost=start.total+c.price-base[0].price+g.price-base[4].price+d.price-base[5].price;if(cost>budget)continue;
const key=[c.name,g.specifications.gpu,g.specifications.memoryGB,start.ram,d.specifications.capacityGB,/nvme/i.test(d.specifications.interface)].join('|');
if(pool.has(key)&&pool.get(key).total<=cost)continue;
let pp=start.parts.map((p,i)=>({...p,skuOver:({0:c,4:g,5:d}[i]||base[i]).skuOver}));let val=validateCandidate({snapshotId:cat.snapshotId,parts:pp});if(!val.ok)continue;
let row={...start,cpu:c.name,gpu:g.specifications.gpu,vram:g.specifications.memoryGB,cores:c.specifications.cores,cache:c.specifications.totalCacheMB??null,g:work?null:gpuRankingValue(g.performance.gaming),ssd:d.specifications.capacityGB,nvme:/nvme/i.test(d.specifications.interface),total:val.total,w:val.warnings.length,parts:pp};pool.set(key,row);}}
const all=[...pool.values()],rank=r=>work?[+(r.vram>=recommendedVramGB),+(r.ram>=64),+r.nvme,Math.min(4,Math.round(r.ssd/1000)),r.cores,r.vram,-r.w,-r.total]:[+(r.ram>=32),r.g,r.cache,r.cores,-r.w,-r.total],cmp=(x,y)=>{for(let i=0;i<x.length;i++)if(x[i]!==y[i])return y[i]-x[i];return 0},best=a=>a.slice().sort((x,y)=>cmp(rank(x),rank(y)));
const diverse=(a,n)=>{let out=[],used=new Set();for(const get of [rank,r=>[r.cores,...rank(r)],r=>[r.vram,...rank(r)],r=>[r.ram,...rank(r)],r=>[r.ssd,+r.nvme,...rank(r)],r=>[-r.total],rank]){for(const x of a.slice().sort((x,y)=>cmp(get(x),get(y)))){let k=[x.cpu,x.gpu,x.ram,Math.round(x.ssd/1000),x.nvme].join('|');if(used.has(k))continue;used.add(k);out.push(x);if(out.length===n)return out;if(get!==rank||out.length===1)break;}}return out;};
const initial=diverse(all,10);
if(!initial.length){
 const verified=[...checkedPlatforms.values()].flat().map(o=>o.build);
 return verified.length?timingPack([...allocation.allocations(verified,catalogRows,policy,request,4),...verified]):noStart();
}
const locks=request.partPreferences?.skus||{},fitsLocks=(pp)=>Object.entries(locks).every(([cat,sku])=>pp.some(p=>p.skuOver===sku&&index.get(sku)?.category===cat));
const seen=new Map();
const sig=p=>JSON.stringify(p.map(x=>[x.skuOver,x.quantity]).sort());
function add(pp,why,checked){
 let key=sig(pp);if(!fitsLocks(pp)||seen.has(key))return;
 const items=pp.map(p=>index.get(p.skuOver));if(items.some(x=>!x))return;
 if(!checked){
   if(items.reduce((t,c,i)=>t+lineCost(c,pp[i].quantity),0)>budget)return;
   const validation=validateCandidate({snapshotId:cat.snapshotId,parts:pp});
   if(!validation.ok)return;
   checked={total:validation.total,w:validation.warnings.length};
 }
 const at=n=>items.findIndex(c=>c.category.startsWith(n)), c=items[at('Процессоры')],g=items[at('Видеокарты')],m=at('Оперативная'),s=items[at('Твердотельные')].specifications;
 seen.set(key,{cpu:c.name,cpuSku:c.skuOver,coolerSku:items.find(card=>cooling.isCooler(card.category))?.skuOver,socket:c.specifications.socket,threads:c.specifications.threads??null,cpuEvidence:c.performance?.gaming??null,gEvidence:g.performance?.gaming??null,workloadGpu:work?g.performance?.workload:null,bus:/nvme/i.test(s.interface)?'nvme':/sata/i.test(s.interface)?'sata':'unknown',drive:items[at('Твердотельные')].name,gpu:g.specifications.gpu,vram:g.specifications.memoryGB,cores:c.specifications.cores,cache:c.specifications.totalCacheMB??null,g:work?null:gpuRankingValue(g.performance?.gaming),ram:items[m].specifications.capacityGB*pp[m].quantity,ssd:s.capacityGB,nvme:/nvme/i.test(s.interface),total:checked.total,w:checked.w,parts:pp,why});
}
initial.forEach(x=>add(x.parts,'start',x));
let first=initial[0]; const base=cat.validate({snapshotId:cat.snapshotId,parts:first.parts});
let independent=tool('ai-platform-alternative').platformAlternative(cat,base);
if(independent)add(independent.parts,'fresh platform');
// Cross combinations of stock CPU/graphics/memory with a complete compatible foundation, including the independently generated platform.
for(const anchor of [...seen.values()]){
 const ps=anchor.parts.map(p=>({...p})),items=ps.map(p=>index.get(p.skuOver)),at=n=>items.findIndex(x=>x.category.startsWith(n)),ci=at('Процессоры'),gi=at('Видеокарты'),mi=at('Оперативная'), board=items[at('Материнские')].specifications;
 const memory=group('Оперативная',(s,c)=>s.memoryType===board.memoryType&&isDesktopRamFormFactor(s.formFactor)&&!/Intel Only/i.test(c.name)&&s.capacityGB>=16);
 const kits=[{m:items[mi],q:ps[mi].quantity}];
 for(const n of [32,64])kits.push(...memory.flatMap(m=>[1,2]
   .filter(q=>q*m.specifications.capacityGB===n).map(q=>({m,q,cost:lineCost(m,q)})))
   .filter(k=>Number.isFinite(k.cost)).sort((a,b)=>a.cost-b.cost).slice(0,2));
 const cpuPool=cp.filter(c=>c.specifications.socket===board.socket),gpuPool=work?[items[gi]]:gp;
 for(const c of cpuPool)for(const g of gpuPool)for(const {m,q} of kits){const pp=ps.slice();pp[mi]={skuOver:m.skuOver,quantity:q};pp[ci]={skuOver:c.skuOver,quantity:1};pp[gi]={skuOver:g.skuOver,quantity:1};add(pp,'catalogue combination');}
}
// For work too, seek independent socket/board/RAM candidates using stock choices, never lock original socket.
if(work){for(const anchor of initial.slice(0,2)){const val=cat.validate({snapshotId:cat.snapshotId,parts:anchor.parts});const inv=tool('ai-review-investigation').reviewInvestigation({...cat,validate:validateCandidate},val,{joint:true});for(const g of inv.groups)for(const x of g.candidates)if(x.parts)add(x.parts,'workload research');
const foundations=initial.filter(x=>index.get(x.parts[0].skuOver).specifications.socket!==index.get(anchor.parts[0].skuOver).specifications.socket);for(const f of foundations){let pp=f.parts.map(p=>({...p}));for(let i of [4,5,6,7])pp[i]=anchor.parts[i];add(pp,'platform transplant');}}}
require('./cpu-ram-known-facts.cjs')({anchors:independent?[...initial,seen.get(sig(independent.parts))].filter(Boolean):initial,cards,index,budget,brand:request.cpu,work,add,tool});
// Cold search already samples complete platforms without keeping any seed SKU.
// Feed those validated combinations back into the final comparison. In addition,
// recombine all eight slots freely between validated and catalog-generated builds.
const fresh=[...pool.values()];for(const x of fresh)add(x.parts,'independent whole build',x);
const donors=[...initial,...fresh],slotKeys=initial[0].parts.map(p=>index.get(p.skuOver).category);
const bags=slotKeys.map(k=>[...new Map(donors.flatMap(x=>x.parts.filter(p=>index.get(p.skuOver).category===k)).map(p=>[p.skuOver+':'+p.quantity,p])).values()]);
for(let i=0;i<16000;i++){const pp=bags.map((bag,j)=>locks[slotKeys[j]]?{skuOver:locks[slotKeys[j]],quantity:1}:pick(bag));add(pp,'all slots open');}
const gamingChoices=[],checkedGamingRows=[];
for(const options of checkedPlatforms.values()){
 const groups=new Map();
 for(const {build,cpu,memoryType} of options){
  add(build.parts,'verified gaming platform',{total:build.total,w:build.warnings.length});
  const row=seen.get(sig(build.parts));
  if(!row)continue;
  checkedGamingRows.push(row);
  const key=[cpu.manufacturer,row.socket,memoryType].join('|');
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(row);
 }
 gamingChoices.push([...groups.values()].map(rows=>choose(rows,{work:false}).row));
}
const originalRows=[...seen.values()];
const targetOffer=require('./target-offer.cjs');
const decision=choose(originalRows,{work,recommendedVramGB,prioritizeMeasuredGpu});
const primaryCandidate=(!work&&targetOffer.primary(originalRows,budget,false))||decision?.row;
if(gaming&&primaryCandidate?.cpuSku){
 // Only change the cooler when necessary to verify the faster processor. Keep
 // the rest of the candidate intact so the comparison has a clear baseline.
 const cpu=index.get(primaryCandidate.cpuSku);
 const currentCooler=index.get(primaryCandidate.coolerSku);
 const comparison=card=>({model:cpuModel(card.name,card.manufacturer),gaming:card.performance?.gaming});
 const baselineCpu=comparison(cpu);
 if(currentCooler)for(const candidate of cp){
   if(candidate.specifications.socket!==cpu.specifications.socket||candidate.skuOver===cpu.skuOver||
      !cpuUpgradeEvidence(baselineCpu,comparison(candidate),{gaming:true}))continue;
   const fixed=primaryCandidate.parts.filter(p=>p.skuOver!==cpu.skuOver&&p.skuOver!==currentCooler.skuOver);
   const remaining=primaryCandidate.total-fixed.reduce((sum,p)=>sum+index.get(p.skuOver).price*p.quantity,0)-candidate.price;
   const coolers=byCpu.get(candidate)[2];
   const eligible=[...(coolers.has(currentCooler)?[currentCooler]:[]),
     ...[...coolers].filter(card=>card!==currentCooler&&(!pins[card.category]||pins[card.category]===card.skuOver))];
   for(const cooler of eligible){
     if(cooler.price>remaining)continue;
     const parts=[...fixed,{skuOver:candidate.skuOver,quantity:1},{skuOver:cooler.skuOver,quantity:1}];
     const checked=validateCandidate({snapshotId:cat.snapshotId,parts});
     if(!checked.ok||checked.warnings.length>primaryCandidate.w)continue;
     add(parts,'verified faster CPU',{total:checked.total,w:checked.warnings.length});
     break;
   }
 }
}
if(gaming){
 const prefer=targetOffer.preferFasterCpu([...seen.values()]);
 preferGamingCpu=row=>prefer(seen.get(sig(row.parts))||row);
}
const anchor=primaryCandidate&&preferGamingCpu(primaryCandidate);
if(!anchor)return noStart();
// Interleave platforms across graphics models before filling the ten slots.
let chosen=anchor,platformChoices=Array.from({length:Math.max(0,...gamingChoices.map(rows=>rows.length))},
 (_,i)=>gamingChoices.map(rows=>rows[i]).filter(Boolean)).flat();
const gamingPlatform=gaming&&measuredGamingPlatform([...checkedGamingRows,anchor],anchor);
if(gamingPlatform&&gamingPlatform!==anchor){
 if(gamingPlatform.total<=anchor.total){chosen=gamingPlatform;platformChoices.unshift(anchor);}
 else platformChoices.unshift(gamingPlatform);
}
if(work&&frequentWrites(request)&&!platformProbe?.expired()){
 const gpu=anchor.parts.map(p=>index.get(p.skuOver)).find(c=>c.category==='Видеокарты');
 const alternatives=cpuStorageOptions({...platformSearch,anchor,supplies:suppliesFor(gpu)});
 const cpu=anchor.parts.map(p=>index.get(p.skuOver)).find(c=>c.category==='Процессоры');
 const preservesCpuResources=o=>['cores','threads'].every(k=>{
   const before=cpu.specifications[k],after=o.cpu.specifications[k];
   return !Number.isFinite(before)||!Number.isFinite(after)||after>=before;
 });
 const sorted=alternatives.slice().sort((a,b)=>a.build.warnings.length-b.build.warnings.length||
   Number(preservesCpuResources(b))-Number(preservesCpuResources(a))||
   b.cpu.specifications.cores-a.cpu.specifications.cores||a.build.total-b.build.total);
 const jointOptions=sorted.filter(o=>o.largerSsd&&o.cpu.skuOver!==cpu.skuOver);
 const joint=jointOptions.find(preservesCpuResources);
 const storage=sorted.find(o=>o.largerSsd&&o.cpu.skuOver===cpu.skuOver);
 const cpuOnly=sorted.find(o=>!o.largerSsd&&preservesCpuResources(o));
 const crossPlatform=jointOptions.find(o=>o.cpu.manufacturer!==(joint?.cpu||cpu).manufacturer)||
   jointOptions.find(o=>o.cpu.specifications.socket!==(joint?.cpu||cpu).specifications.socket);
 for(const {build} of new Set([joint,storage,cpuOnly,crossPlatform].filter(Boolean)))
   add(build.parts,'cpu and storage search',{total:build.total,w:build.warnings.length});
 if(joint)chosen=seen.get(sig(joint.build.parts))||anchor;
 platformChoices=[chosen===anchor?null:anchor,storage?.build,crossPlatform?.build,cpuOnly?.build];
}
const rows=[...seen.values()];
const eligible=rows.filter(r=>r.bus==='nvme');
 const sameRest=r=>chosen.parts.filter(p=>!r.parts.some(q=>q.skuOver===p.skuOver&&q.quantity===p.quantity));
 const peers=eligible.filter(r=>r.total>chosen.total&&r.cpu!==chosen.cpu&&sameRest(r).length===1).sort((a,b)=>a.total-b.total);
 const byCpuPeer=uniq(peers,r=>r.cpu);
// Keep a documented CPU upgrade for the same rest of the build, so a
// cheaper CPU cannot hide an affordable alternative before AI comparison.
const gamingCpuUpgrade=gaming&&Number.isFinite(chosen.cache)?peers.filter(r=>r.w<=chosen.w&&
 r.cores>=chosen.cores&&r.threads>=chosen.threads&&Number.isFinite(r.cache)&&r.cache>chosen.cache)
 .sort((a,b)=>b.cache-a.cache||a.total-b.total)[0]:null;
 const near=tool('budget-alternatives').budgetAlternatives(eligible,0,budget,index);
 const workGpu=work&&workloadGraphicsOption(eligible.filter(r=>r.w<=chosen.w&&r.ram>=Math.min(chosen.ram,64)&&r.ssd>=Math.min(chosen.ssd,1000)));
 // Bring several different CPU/GPU platforms to the model even when the
 // initial ten entries would otherwise be variations of one expensive GPU.
 const balanced=allocation.allocations(eligible.filter(r=>!r.w&&r.total<=budget),catalogRows,policy,request,4);
 const starts=pack([chosen,...balanced,...platformChoices,gamingCpuUpgrade,workGpu,...near,...byCpuPeer.slice(0,3),...diverse(eligible,9),...initial]);
 const withEndurance=require('./ssd-endurance.cjs').enduranceStarts(starts.options,{request,cards,index,cat,budget});
 const compared=[],covered=new Set();
 for(const start of withEndurance){
   const items=start.parts.map(p=>index.get(p.skuOver)),cpu=items.find(c=>c.category==='Процессоры');
   if(!cpu||covered.has(cpu.skuOver))continue;
   const current=items.find(c=>cooling.isCooler(c.category));
   const choices=cooling.coolingChoices({start,cpu,current,candidates:coolingCards,cat,budget,request});
   if(choices.length>1||choices[0]?.total<start.total){
     covered.add(cpu.skuOver);
     compared.push(...choices);
   }
 }
 // Reserve space for different core allocations, including the endurance alternative.
 // Re-evaluate both cooler choices in full on the final AI-selected platform.
 return timingPack([withEndurance[0],...balanced,...platformChoices,gamingCpuUpgrade,workGpu,...compared.slice(0,2),...withEndurance.slice(1,5),...compared.slice(2),...withEndurance]);
}
module.exports={prepare};
