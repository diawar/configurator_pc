'use strict';

const lengths=/\b(?:2230|2242|2260|2280|2580|22110)\b/g;
const ratePerLane=[0,250,500,984.6,1969.2,3938.5,7563];

function pcieLinks(text){
  return [...String(text||'').matchAll(/(?:PCI[\s-]*(?:Express|e)\s*(?:®\s*)?(?:Gen(?:eration)?\s*)?|Gen(?:eration)?\s*)([1-6])(?:\.0)?(?:\s*[- ]*[x×х]\s*(1|2|4|8|16)\b|\b)/gi)]
    .map(([,gen,lanes])=>({generation:Number(gen),...(lanes?{lanes:Number(lanes)}:{})}));
}

const cpuGen3=/\bRyzen\s+[3579]\s+(?:PRO\s+)?(?:3400G|5500|5500GT|5600G|5600GT)\b/i;
// The AMD product sheets for these exact models list PCIe 3.0.
function cpuStorageGeneration(cpuName){
  return cpuGen3.test(String(cpuName||'').replace(/[®™]/g,''))?3:null;
}

function storageSlots(board){
  if(Array.isArray(board?.m2SlotDetails))return board.m2SlotDetails;
  const summaryRows=[board?.m2Interface,...(board?.m2Interfaces||[])].filter(row=>typeof row==='string');
  const sataConflicts=new Map();
  for(const [,port,name] of summaryRows.join('\n').matchAll(/\b(SATA\d+(?:_\d+)?)\s+will be unavailable when installing M\.2 SATA SSD in the (M\.?2[_-]\d+)\s+slot\b/gi)){
    const key=name.toUpperCase().replace('.','').replace('-','_');
    const ports=sataConflicts.get(key)||new Set();
    ports.add(port.toUpperCase());
    sataConflicts.set(key,ports);
  }
  const parse=rows=>{
    const slots=[];
    for(const row of rows){
      if(typeof row!=='string')continue;
      // Some feeds put several socket descriptions and cabled SATA ports in one field.
      for(let description of row.replace(/M\.2(?=M\.2[_-]\d)/gi,'').split(/\n|[;,]\s*(?=\d+\s*x\s)|[;,\s]+(?=M\.?2_\d+(?:\s*:|\s+(?:Source|slot|PCIe|SATA)))/i)){
        description=description.split(/(?:[;,]\s*|\s+)(?=(?:if\b|(?:\d+\s*x\s*)?SATA\s+(?:ports?|connectors?)\b|\d+\s*x\s*SATA\s*\d+G\b|(?:will be )?disabled\b|shares bandwidth\b|SATA\w*\s+(?:unavailable|disabled|will be)\b))/i)[0];
        if(/^\s*(?:\*|if\b|total supports|rapid storage|\d+\s*x\s*SATA\b)/i.test(description)||/key\s*e\b|wi-?fi|bluetooth/i.test(description))continue;
        const sata=/\bSATA(?:3|III)?\b/i.test(description)&&!/(?:no|without|not support(?:ed)?)\s+(?:M\.2\s+)?SATA|SATA(?:\s+mode)?\s+is\s+not supported/i.test(description);
        const links=pcieLinks(description).filter(link=>link.lanes);
        const nvme=/PCI[\s-]*(?:e|Express)|NVMe/i.test(description)||links.length>0;
        if(!sata&&!nvme)continue;
        // Conditional link descriptions give a safe upper estimate only for
        // throughput common to the recorded CPU/platform variants.
        links.sort((a,b)=>ratePerLane[a.generation]*a.lanes-ratePerLane[b.generation]*b.lanes);
        const link=links[0];
        const name=description.match(/\bM\.?2[_-]\d+\b/i)?.[0]?.toUpperCase().replace('.','').replace('-','_');
        const disabledWhenSata=sataConflicts.get(name)?.size||0;
        slots.push({sata,nvme,sizes:description.match(lengths)||[],...link,...(name?{name}:{}),disabledWhenSata,
          cpuAttached:/\bCPU\b/i.test(description)&&!/\b(?:chipset|PCH)\b/i.test(description)});
      }
    }
    return slots;
  };
  const details=parse(Array.isArray(board?.m2Interfaces)?board.m2Interfaces:[]);
  const summary=parse([board?.m2Interface]);
  return summary.length>details.length?summary:details;
}

function requirement(ssd){
  return {size:String(ssd?.formFactor||'').match(lengths)?.[0],
    bus:/sata/i.test(ssd?.interface)?'sata':/pci[\s-]*(?:e|express)|nvme/i.test(ssd?.interface)?'nvme':null};
}

function accepts(slot,drive){
  return slot[drive.bus]&&slot.sizes.includes(drive.size);
}

function m2MountFit(board,ssd){
  if(board?.m2Slots===0)return 'no';
  const drive=requirement(ssd);
  if(!drive.size||!drive.bus)return 'review';
  const slots=storageSlots(board),matching=slots.filter(slot=>slot[drive.bus]);
  if(matching.some(slot=>accepts(slot,drive)))return 'yes';
  if(matching.length)return matching.some(slot=>!slot.sizes.length)?'review':'no';
  return board?.m2Slots===1&&slots.length?'no':'review';
}

function linkPerformance(ssd,slot,cpuName){
  if(requirement(ssd).bus!=='nvme')return null;
  const ssdInterface=pcieLinks(ssd.interface)[0];
  if(!slot.generation||!slot.lanes)return null;
  const cpuGen=slot.cpuAttached?cpuStorageGeneration(cpuName):null;
  const cpuLanes=slot.athlonLanes&&/\bAthlon\b/i.test(cpuName||'')?slot.athlonLanes:null;
  const boardGeneration=Math.min(slot.generation,cpuGen||Infinity);
  const boardLanes=Math.min(slot.lanes,cpuLanes||Infinity);
  const generation=Math.min(boardGeneration,ssdInterface?.generation||Infinity);
  const lanes=Math.min(boardLanes,ssdInterface?.lanes||Infinity);
  const ceiling=Math.floor(ratePerLane[generation]*lanes);
  const measured=Math.min(ssd.sequentialReadMBs||0,ssd.sequentialWriteMBs||0);
  const advertised=Math.max(ssd.sequentialReadMBs||0,ssd.sequentialWriteMBs||0);
  const constrained=ssdInterface?generation<ssdInterface.generation||lanes<ssdInterface.lanes:advertised>ceiling;
  return {generation,lanes,ceiling,measured:Math.min(measured,ceiling),constrained,slot:slot.name};
}

function assignM2Drives(board,drives,{cpuName,sataDevices=0}={}){
  const mounts=drives.map(requirement);
  if(mounts.some(drive=>!drive.size||!drive.bus)||!Number.isInteger(board?.m2Slots))return {fit:'review'};
  if(mounts.length>board.m2Slots)return {fit:'no'};
  const slots=storageSlots(board);
  let best=null,blockedSata=false;
  function assign(index,used,performance,lostSata){
    if(index===mounts.length){
      if(lostSata&&sataDevices>Math.max(0,board.sataPorts-lostSata)){blockedSata=true;return;}
      const score=performance.reduce((sum,link)=>sum+(link?.measured||0),0);
      const bandwidth=performance.reduce((sum,link)=>sum+(link?.ceiling||0),0);
      if(!best||score>best.score||score===best.score&&(bandwidth>best.bandwidth||bandwidth===best.bandwidth&&lostSata<best.lostSata))
        best={fit:'yes',performance,score,bandwidth,lostSata};
      return;
    }
    slots.forEach((slot,i)=>{
      if(!used.includes(i)&&accepts(slot,mounts[index]))
        assign(index+1,[...used,i],[...performance,linkPerformance(drives[index],slot,cpuName)],
          lostSata+(slot.disabledSataPorts||0)+(mounts[index].bus==='sata'?slot.disabledWhenSata||0:0));
    });
  }
  assign(0,[],[],0);
  if(best)return best;
  return {fit:blockedSata||slots.length>=board.m2Slots&&slots.every(slot=>slot.sizes.length)?'no':'review',blockedSata};
}

function twoM2MountFit(board,drives){return assignM2Drives(board,drives).fit;}

function storageWarnings(board,drives,cpuName,sataDevices){
  if(!drives.length)return [];
  const result=assignM2Drives(board,drives,{cpuName,sataDevices});
  return [...new Set((result.performance||[]).flatMap((link,index)=>{
    if(requirement(drives[index]).bus!=='nvme')return [];
    if(!link)return ['Для выбранного SSD не подтверждена пропускная способность слота M.2.'];
    if(!link.constrained)return [];
    const slot=link.slot?' на '+link.slot:'';
    return ['Скорость NVMe SSD'+slot+' ограничена режимом PCIe '+link.generation+'.0 ×'+link.lanes+'.'];
  }))];
}

module.exports={storageSlots,m2MountFit,twoM2MountFit,assignM2Drives,pcieLinks,cpuStorageGeneration,storageWarnings};
