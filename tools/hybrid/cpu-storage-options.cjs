'use strict';
const {isDesktopRamFormFactor,frontUsbWarnings,socketName,chipsetSocket}=require('../pc-builder.cjs');
const {ramPlatformFit}=require('../ram-platform-fit.cjs');
const {isCooler,liquid}=require('../cooler-load-evidence.cjs');
const {ssdCategory}=require('../storage-power-quality.cjs');
const {offerForQuantity}=require('../urgent-build.cjs');

// Build complete comparisons around the same graphics card. Price only
// selects a feasible witness for each CPU and SSD capacity band.
function cpuStorageOptions({anchor,cat,request,budget,cards,index,catalogRows,platforms,
  supplies,casesFor,seedFans,canPowerBoard,canMountDrive,coolerConnection,gamingGpu,platformProbe}){
  const prefs=request.partPreferences||{},pins=prefs.skus||{};
  const anchorParts=anchor?.parts||[];
  const base=new Map(anchorParts.map(part=>[index.get(part.skuOver).category,index.get(part.skuOver)]));
  const gpu=gamingGpu||base.get('Видеокарты'),cpu=base.get('Процессоры');
  if(!gpu||!gamingGpu&&(!cpu||!base.has(ssdCategory)))return [];
  const targetRam=Math.max(gamingGpu?32:anchor.ram,prefs.minMemoryGB||0,request.requirements?.minMemoryGB||0);
  const targetSsd=gamingGpu?(request.requirements?.minSsdGB||1000):anchor.ssd;
  const largerCapacity=Math.max(2000,Math.ceil(targetSsd*1.025));
  const allowed=c=>!pins[c.category]||pins[c.category]===c.skuOver;
  const drives=cards.filter(c=>c.category===ssdCategory&&allowed(c)&&c.specifications.capacityGB>=targetSsd&&
    /nvme/i.test(c.specifications.interface));
  const bands=gamingGpu
    ?['DDR4','DDR5'].map(memoryType=>({drives,memoryType,largerSsd:false}))
    :[true,false].map(largerSsd=>({drives:drives.filter(c=>(c.specifications.capacityGB>=largerCapacity)===largerSsd),largerSsd}));
  const ram=cards.filter(c=>c.category==='Оперативная память'&&allowed(c)&&isDesktopRamFormFactor(c.specifications.formFactor))
    .flatMap(card=>{
      const {capacityGB,moduleCount}=card.specifications,quantity=targetRam/capacityGB;
      if(!Number.isInteger(quantity)||quantity<1||quantity>32||!Number.isInteger(moduleCount)||moduleCount<1)return [];
      const offer=offerForQuantity(catalogRows.get(card.skuOver),quantity);
      return offer?[{card,quantity,cost:offer.price*quantity,modules:moduleCount*quantity}]:[];
    }).sort((a,b)=>a.cost-b.cost);
  const hdd='Жесткие диски 3.5" (для ПК)';
  const retained=anchorParts.filter(p=>index.get(p.skuOver).category===hdd);
  if(gamingGpu&&pins[hdd]&&index.get(pins[hdd])?.category===hdd)retained.push({skuOver:pins[hdd],quantity:1});
  const fixedCost=gpu.price+retained.reduce((total,p)=>total+index.get(p.skuOver).price*p.quantity,0);
  const power=supplies.filter(allowed);
  if(!ram.length||!power.length)return [];

  const kitCache=new Map();
  function memoryFor(board,brand){
    const {memoryType,memorySlots,maxMemoryGB}=board.specifications;
    if(!(maxMemoryGB>=targetRam))return [];
    const key=JSON.stringify([memoryType,memorySlots,brand]);
    if(!kitCache.has(key))kitCache.set(key,ram.filter(k=>
      k.card.specifications.memoryType===memoryType&&k.modules<=memorySlots&&
      ramPlatformFit(catalogRows.get(k.card.skuOver),brand)==='yes'));
    return kitCache.get(key);
  }
  function coolerAllowed(c){
    if(!allowed(c)||Object.keys(pins).some(k=>isCooler(k)&&k!==c.category))return false;
    return !prefs.coolerType||(c.category===liquid)===(prefs.coolerType==='aio');
  }
  const part=(c,quantity=1)=>({skuOver:c.skuOver,quantity});
  const usbWarnings=new Map();
  function caseUsbWarnings(board,box,coolingUsb2){
    if(coolingUsb2)return frontUsbWarnings(box.specifications.frontUsbHeaders,board.specifications.internalUsbHeaders,coolingUsb2).length;
    let cache=usbWarnings.get(board);
    if(!cache){cache=new Map();usbWarnings.set(board,cache);}
    if(!cache.has(box))cache.set(box,frontUsbWarnings(box.specifications.frontUsbHeaders,board.specifications.internalUsbHeaders).length);
    return cache.get(box);
  }
  const warningCount=anchor?.w??Infinity;
  const output=[];
  // This optional comparison shares a window across GPUs. Keep only complete,
  // validated candidates when handing back to the regular sampling pass.
  let checks=0;
  const exhausted=()=>platformProbe&&(checks++&63)===0&&platformProbe.expired();
  for(const [candidate,pool] of platforms){
    if(platformProbe?.expired())return output;
    if(!allowed(candidate)||!(candidate.specifications.maxMemoryGB>=targetRam))continue;
    const after=candidate.specifications;
    const socket=socketName(after.socket);
    if(!socket)continue;
    // A core/thread gain admits a comparison. It does not predict editing performance.
    const sameCpu=candidate.skuOver===cpu?.skuOver;
    if(!gamingGpu&&!sameCpu&&!['cores','threads'].some(k=>
      Number.isFinite(cpu.specifications[k])&&Number.isFinite(after[k])&&after[k]>cpu.specifications[k]))continue;
    const coolers=[...pool[2]].filter(coolerAllowed);
    if(!coolers.length)continue;
    for(const {drives,memoryType,largerSsd} of bands){
      if(!drives.length||sameCpu&&!largerSsd)continue;
      let best=null;
      const tooExpensive=(price,minWarnings=0)=>price>budget||
        best&&minWarnings>=best.warnings.length&&price>=best.total;
      const tooManyWarnings=count=>count>Math.min(warningCount,best?.warnings.length??Infinity);
      boards: for(const board of pool[0].all){
        const spec=board.specifications;
        if(socketName(spec.socket)!==socket||chipsetSocket(spec.chipset)!==socket||
          memoryType&&spec.memoryType!==memoryType||!after.memoryTypes?.includes(spec.memoryType)||
          !spec.pcieX16||!Number.isInteger(spec.m2Slots))continue;
        const initial=fixedCost+candidate.price+board.price;
        const minimum=drives[0].price+coolers[0].price+power[0].price;
        if(tooExpensive(initial+ram[0].cost+minimum))break;
        const kits=memoryFor(board,candidate.manufacturer);
        if(!kits.length||tooExpensive(initial+kits[0].cost+minimum))continue;
        const storage=drives.filter(d=>canMountDrive(board,d));
        const boardPower=power.filter(p=>canPowerBoard(board,p));
        if(!storage.length||!boardPower.length)continue;
        const boardMinimum=kits[0].cost+storage[0].price;
        let failures=0;
        for(const cooler of coolers){
          if(exhausted())break boards;
          const baseCost=initial+boardMinimum+cooler.price+boardPower[0].price;
          if(tooExpensive(baseCost))break;
          const wiring=coolerConnection(board,cooler);
          if(wiring.fit!=='yes')continue;
          // Optional case fans can add lighting warnings. They cannot resolve
          // a warning already present for the CPU cooler on this board.
          const sameCoolingType=Boolean(cooler.specifications.radiatorSizeMm)===(cooler.category===liquid);
          const coolerWarnings=sameCoolingType?wiring.warnings.length:0;
          if(tooManyWarnings(coolerWarnings)||tooExpensive(baseCost,coolerWarnings))continue;
          for(const supply of boardPower){
            const subtotal=initial+cooler.price+supply.price;
            if(tooExpensive(subtotal+boardMinimum,coolerWarnings))break;
            boxes: for(const box of casesFor(board,cooler,gpu,supply).all){
              if(exhausted())break boards;
              if(tooExpensive(subtotal+box.price+boardMinimum,coolerWarnings))break;
              const usb=caseUsbWarnings(board,box,wiring.usb2);
              if(tooManyWarnings(coolerWarnings+usb))continue;
              const airflow=seedFans(box,board,cooler);
              if(!airflow)continue;
              const minWarnings=usb+Math.max(coolerWarnings,sameCoolingType?airflow.warnings.length:0);
              const caseCost=subtotal+box.price+airflow.cost;
              if(tooManyWarnings(minWarnings)||tooExpensive(caseCost+boardMinimum,minWarnings))continue;
              for(const ssd of storage){
                if(tooExpensive(caseCost+ssd.price+kits[0].cost,minWarnings))break;
                for(const kit of kits){
                  if(exhausted())break boards;
                  if(tooExpensive(caseCost+ssd.price+kit.cost,minWarnings))break;
                  const parts=[part(candidate),part(board),part(kit.card,kit.quantity),part(cooler),part(gpu),
                    part(ssd),part(supply),part(box),...airflow.parts,...retained];
                  const checked=cat.validate({snapshotId:cat.snapshotId,parts});
                  if(!checked.ok||checked.total>budget){
                    // Leave budget for the other boards if catalog rules reject several
                    // provisionally compatible configurations on this platform.
                    if(++failures===24)continue boards;
                    continue;
                  }
                  // A different RAM kit or drive does not change this enclosure's warnings.
                  if(checked.warnings.length>warningCount)continue;
                  if(!best||checked.warnings.length<best.warnings.length||
                    checked.warnings.length===best.warnings.length&&checked.total<best.total)
                    best={parts,total:checked.total,warnings:checked.warnings};
                  if(!checked.warnings.length)break;
                }
              }
            }
          }
        }
      }
      if(best)output.push({build:best,cpu:candidate,largerSsd,memoryType});
      if(platformProbe?.expired())return output;
    }
  }
  return output;
}
module.exports={cpuStorageOptions};
