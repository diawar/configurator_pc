'use strict';
const {gpuPowerFit,m2MountFit,isDesktopRamFormFactor}=require('./pc-builder.cjs');
const {gpuMeasurementGain,resources}=require('./ai-joint-investigation.cjs');
const {enclosureSearch,boardPool}=require('./hybrid/hardware-pool.cjs');
const {caseFanOptions,fanCategory}=require('./case-fan-options.cjs');
const {selectionOptions}=require('./ai-selection-options.cjs');

// Search a fresh socket/board/RAM platform around a measured graphics improvement.
// Only a fully validated witness is exposed. It never becomes the customer's choice here.
function platformAlternative(catalog,baseline){
 const request=catalog.customerRequest();
 if(request.purpose!=='Для игр'||!catalog.overview)return null;
 const groups=new Map(catalog.overview().groups.map(g=>[g.category,g.items]));
 const rows=cat=>(groups.get(cat)||[]).filter(r=>!request.partPreferences?.skus?.[cat]||r.skuOver===request.partPreferences.skus[cat]);
 const cache=new Map();
 function details(rows){
  const missing=rows.filter(r=>!cache.has(r.skuOver));
  for(let i=0;i<missing.length;i+=8)for(const c of catalog.details({skus:missing.slice(i,i+8).map(r=>r.skuOver)}).items)cache.set(c.skuOver,c);
  return rows.map(r=>cache.get(r.skuOver)).filter(c=>c?.specifications);
 }
 const selected=cat=>baseline.parts.filter(p=>p.category===cat);
 const [oldGpu]=details(selected('Видеокарты')),[oldCpu]=details(selected('Процессоры'));
 if(!oldGpu?.performance?.gaming||!oldCpu)return null;
 const baselineResources=resources(baseline.parts,details(baseline.parts));
 const boards=rows('Материнские платы').filter(b=>b.hasRecordedCpuFanHeader!==false&&b.socket!==oldCpu.specifications.socket);
 const eligibleCpus=details(rows('Процессоры')).filter(c=>!['AMD','Intel'].includes(request.cpu)||c.manufacturer?.toLowerCase()===request.cpu.toLowerCase());
 const sockets=[...new Set(eligibleCpus.map(c=>c.specifications.socket).filter(s=>s&&s!==oldCpu.specifications.socket))];
 if(!sockets.length)return null;
 const ceiling=Math.min(request.budget,request.partPreferences?.maxTotal||Infinity);
 const upgrades=details(rows('Видеокарты')).filter(c=>gpuMeasurementGain(oldGpu,c)>0)
  .sort((a,b)=>gpuMeasurementGain(oldGpu,b)-gpuMeasurementGain(oldGpu,a)||a.price-b.price||a.skuOver.localeCompare(b.skuOver));
 if(!upgrades.length)return null;
 const memoryFloor=request.requirements?.minMemoryGB||16,ssdFloor=request.requirements?.minSsdGB||1000;
 const drives=details(rows('Твердотельные диски (SSD)').filter(r=>r.capacityGB>=ssdFloor));
 const casesFor=enclosureSearch(details(rows('Корпуса')),request.purpose),fans=details(rows(fanCategory));
 const supplies=details(rows('Блоки питания')),coolers=details(rows('Кулеры для процессоров'));
 const platforms=[];
 for(const socket of sockets){
  // Sample CPUs of comparable core count first, retaining lower-core options
  // if the stronger GPU requires a less expensive platform.
  const socketCpus=eligibleCpus.filter(c=>c.specifications.socket===socket);
  const cpus=[...new Set([...socketCpus.filter(c=>c.specifications.cores>=oldCpu.specifications.cores).slice(0,4),...socketCpus.slice(0,2)])].sort((a,b)=>a.price-b.price);
  const cooling=coolers.filter(c=>c.specifications.mountingSockets?.includes(socket)&&c.specifications.fanConnectors?.some(h=>h.current_a>0)&&c.specifications.dimensionsMm?.heightMm).slice(0,6);
  for(const board of boards.filter(b=>b.socket===socket)){
   const boardSpec=details([board])[0]?.specifications;
   if(!boardSpec)continue;
   const storage=drives.filter(c=>!/m\.2/i.test(c.specifications.formFactor)||m2MountFit(boardSpec,c.specifications)==='yes').slice(0,2);
   const memory=rows('Оперативная память').filter(r=>r.memoryType===board.memoryType&&isDesktopRamFormFactor(r.formFactor)&&r.capacityGB>=memoryFloor).slice(0,3);
   const choices=[cpus,[board],memory,cooling,storage];
   if(choices.some(a=>!a.length))continue;
   platforms.push({choices,boardSpec,minimum:choices.reduce((s,a)=>s+a[0].price,0)});
  }
 }
 if(!platforms.length)return null;
 const oldDrive=selected('Твердотельные диски (SSD)')[0]?.skuOver;
 platforms.sort((a,b)=>Number(b.choices[4].some(d=>d.skuOver===oldDrive))-Number(a.choices[4].some(d=>d.skuOver===oldDrive))||a.minimum-b.minimum);
 let pools=0;
 for(const gpu of upgrades){
  const g=gpu.specifications;
  const power=supplies.filter(c=>require('./psu-policy.cjs').eligible(g,c.specifications)&&gpuPowerFit(g.powerConnectors,c.specifications)==='yes').slice(0,3);
  if(!power.length)continue;
  for(const platform of platforms){
    if(platform.minimum+power[0].price+gpu.price>ceiling)continue;
    // Price the enclosure together with the fans needed for this exact cooler and board.
    const boxes=new Set(),fanSkus=new Set(),board=details(platform.choices[1])[0];
    for(const cooler of platform.choices[3])for(const psu of power){
      let lowest=Infinity,best=null;
      for(const box of casesFor(board,cooler,gpu,psu).all){
        if(box.price>=lowest||platform.minimum+psu.price+gpu.price+box.price>ceiling)break;
        const airflow=caseFanOptions(request,fans,box.specifications,board.specifications,cooler.specifications)[0];
        if(airflow&&box.price+airflow.cost<lowest){
          lowest=box.price+airflow.cost;best={box,airflow};
        }
      }
      if(best){boxes.add(best.box);for(const p of best.airflow.parts)fanSkus.add(p.skuOver);}
    }
    if(!boxes.size)continue;
    const categories=[...platform.choices,[...boxes],power,[gpu],fans.filter(c=>fanSkus.has(c.skuOver))];
    if(++pools>12)return null;
    const cards=details(categories.flat());
    const result=selectionOptions(catalog,cards,{maxChecks:768,limit:48});
    // Represent the measured GPU gain with the smallest documented concessions.
    // Price proximity alone would favour an expensive PSU over more usable RAM.
    const witnesses=result.options.map(option=>{
     const value=resources(option.parts,cache);
     return {option,ramLoss:Math.max(0,baselineResources.ram.capacityGB-value.ram.capacityGB),
      sameDrive:option.parts.some(p=>p.skuOver===oldDrive),cores:value.cpu.cores||0};
    });
    witnesses.sort((a,b)=>a.option.warnings.length-b.option.warnings.length||a.ramLoss-b.ramLoss||
      Number(b.sameDrive)-Number(a.sameDrive)||b.cores-a.cores||a.option.total-b.option.total);
    const witness=witnesses[0]?.option;
    if(witness)return {...witness,source:'catalogue_platform_research'};
  }
 }
 return null;
}
// Keep the graphics card and non-platform parts fixed when a named CPU needs
// a different motherboard or RAM. Only expose a fully validated comparison.
function requestedCpuAlternative(catalog,baseline,model){
 if(!catalog.overview||!model)return null;
 const {cpuModel}=require('./model-identity.cjs');
 const groups=catalog.overview().groups,rows=cat=>groups.find(g=>g.category===cat)?.items||[];
 const cpu=rows('Процессоры').find(r=>cpuModel(r.name)===model);
 if(!cpu)return null;
 const original=new Set(baseline.parts.map(p=>p.skuOver));
 if(original.has(cpu.skuOver))return null;
 const fixed=baseline.parts.filter(p=>!['Процессоры','Материнские платы','Оперативная память'].includes(p.category));
 const skus=new Set([cpu.skuOver,...fixed.map(p=>p.skuOver)]);
 const boards=rows('Материнские платы').filter(r=>r.socket===cpu.socket);
 const coolers=rows('Кулеры для процессоров').filter(r=>r.mountingSockets?.includes(cpu.socket));
 const boardCards=boards.map(r=>({skuOver:r.skuOver,specifications:r}));
 const pool=boardPool(boardCards);
 for(const row of [...pool.features,...pool.all,...coolers.slice(0,4)])skus.add(row.skuOver);
 for(const type of new Set(boards.map(r=>r.memoryType))){
  const ram=rows('Оперативная память').filter(r=>r.memoryType===type&&isDesktopRamFormFactor(r.formFactor));
  for(const size of [8,16,32])for(const row of ram.filter(r=>r.capacityGB>=size).slice(0,2))skus.add(row.skuOver);
 }
 const ids=[...skus],cards=[];
 for(let i=0;i<ids.length;i+=8)cards.push(...catalog.details({skus:ids.slice(i,i+8)}).items);
 const options=selectionOptions(catalog,cards,{maxChecks:1024,limit:32}).options;
 const changes=o=>o.parts.filter(p=>!original.has(p.skuOver)).length;
 return options.sort((a,b)=>a.warnings.length-b.warnings.length||changes(a)-changes(b)||a.total-b.total)[0]||null;
}
module.exports={platformAlternative,requestedCpuAlternative};
