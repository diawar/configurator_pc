'use strict';

const {analyzeGames,requiresFrameRate}=require('./game-context.cjs');
const {editingSsdFloor}=require('./storage-power-quality.cjs');
const {profileFor,workloadRequirements}=require('./workload-profile.cjs');

// Evidence augments the estimates in the dialogue, it does not define the
// vocabulary a customer can use. Legacy/offline requests can lack estimates.
// https://store.steampowered.com/app/730/  https://store.steampowered.com/app/570/
// https://www.fmscout.com/q-15079-Football-Manager-2016-System-Requirements.html
const evidence=[
  {match:/(?<![\p{L}\d])(?:football\s*manager|fm|фм|футбольный менеджер)\s*2016(?![\p{L}\d])/giu,spaceGB:3,graphics:'integrated'},
  {match:/(?<![\p{L}\d])(?:counter[ -]?strike|cs|кс)\s*2(?![\p{L}\d])/giu,spaceGB:85,graphics:'dedicated'},
  {match:/(?<![\p{L}\d])(?:dota|дота)\s*2(?![\p{L}\d])/giu,spaceGB:60,graphics:'dedicated'}
];
const office=/(?<![\p{L}\d])(?:1[сc]|офис\p{L}*|excel|word|браузер\p{L}*|office)(?![\p{L}\d])/giu;
const has=(text,re)=>text.search(re)>=0;
const namedCard=/(?:дискретн\p{L}*\s+(?:видеокарт|график)|\b(?:rtx|gtx|radeon|geforce|cuda|optix)\b)/iu;
const noGames=/без игр|не играю|не для игр/iu;

function loadSummary(profile,text){
  const estimates=profile.needs||[];
  const games=estimates.filter(t=>t.application==='gaming');
  const known=evidence.filter(e=>has(text,e.match)||games.some(g=>has(g.name,e.match)));
  // Count distinct installs once, even if the same game is listed under two aliases.
  const unmatched=games.filter(g=>!known.some(e=>has(g.name,e.match)));
  const rest=known.reduce((s,e)=>s.replace(e.match,' '),text);
  const otherTitles=analyzeGames(rest).titles;
  const incomplete=otherTitles.some(title=>!unmatched.some(g=>
    analyzeGames(g.name).titles.includes(title)))||
    (!games.length&&known.length>0&&/\b[a-z][a-z0-9-]{2,}\b/i.test(
      rest.replace(office,' ').replace(/\b(?:full\s*hd|fhd|1080p)\b/gi,' ')));
  const installs=[...known,...unmatched];
  const spaceGB=[...installs,...estimates.filter(n=>n.application!=='gaming')].reduce((s,n)=>s+n.spaceGB,0);
  return {estimates,spaceGB,hasGame:!!(installs.length||otherTitles.length),
    light:!incomplete&&installs.length>0&&installs.every(g=>g.graphics==='integrated'),
    sized:!incomplete&&installs.length>0&&installs.every(g=>g.spaceGB>0)};
}

// Single source of truth. No prices, quantities, customer constraints or
// hardware compatibility rules can be supplied by a model-generated estimate.
function resolveRequirements(request){
  const {purpose,graphicsPreference}=request;
  const prefs=request.partPreferences||{};
  const text=String(request.tasks||'');
  const profile=profileFor(purpose,prefs,text);
  const {estimates,spaceGB,hasGame,light,sized}=loadSummary(profile,text);
  const roles=new Set(profile.tasks.map(t=>t.application));
  for(const need of estimates)roles.add(need.application);
  // A structured task list has priority over the intake button. Category
  // labels are hints for old sessions and local calculations only.
  const inferred=!estimates.length;
  const hasOffice=roles.has('office')||inferred&&(purpose==='Для офиса'||has(text,office));
  const gaming=roles.has('gaming')||inferred&&(purpose==='Для игр'||!noGames.test(text)&&
    (hasGame||/(?<!\p{L})(?:игр|игры|играть|играю)(?!\p{L})/iu.test(text)));
  const creative=inferred&&purpose==='Для работы и творчества'||[...roles].some(a=>!['gaming','office'].includes(a));
  const mixed=roles.size>1||gaming&&creative||hasOffice&&(creative||gaming&&
    (hasGame||roles.has('office')||purpose==='Для офиса'||/игр/iu.test(text)));
  const tasks=[...profile.tasks];
  if(mixed||estimates.length)for(const application of [...roles,...(gaming?['gaming']:[]),...(hasOffice?['office']:[])]){
    if(tasks.length<8&&!tasks.some(t=>t.application===application))
      tasks.push({application,operation:'interactive',priority:'secondary',complexity:'unknown'});
  }
  const workload={...profile,tasks};
  const hw=workloadRequirements(workload);
  const rules=Array.isArray(request.constraints)?request.constraints:[];
  const minimum=part=>Math.max(0,...rules.filter(r=>r.part===part).map(r=>r.minimum||0));
  const heavy=tasks.some(t=>t.complexity==='heavy'||t.operation!=='interactive');
  const gamingFloor=gaming&&(!light||heavy||prefs.gamingResolution&&prefs.gamingResolution!=='1080p'||
    requiresFrameRate(text));
  const required=!!(hw.requiresGpu||prefs.includeGpu||prefs.skus?.['Видеокарты']||graphicsPreference||
    rules.some(r=>r.part==='gpu')||prefs.workloadGpu?.mode==='required'||prefs.workloadGpu?.technology||
    tasks.some(t=>t.operation==='gpu_render')||estimates.some(n=>n.graphics==='dedicated')||gamingFloor||
    gaming&&namedCard.test(text)&&!/(?:без|не нужна?)\s+дискретн/iu.test(text));
  const officeOnly=hasOffice&&!creative&&!gaming;
  const cpuHeavy=estimates.some(n=>n.cpu==='heavy');
  const integrated=gaming&&!required;
  const compact=sized&&!heavy&&(!creative||estimates.length>0)&&spaceGB+200<=480;
  const minMemoryGB=Math.max(officeOnly?8:16,hw.minMemoryGB,prefs.minMemoryGB||0,minimum('ram'));
  const resources=profile.resources||{};
  const concurrent=/(?:одновременно|параллельно|многозадач|одновременн\p{L}* работ|(?:много|множеств\p{L}*|куч\p{L}*|десят\p{L}*) (?:открытых )?вклад)/iu.test(text)&&
    !/(?:не |не нужно |не буду )(?:одновременно|параллельно)|по очереди/iu.test(text);
  // Stable recommendations for a workload, independent of the titles and
  // whether the model split simultaneous work into one or several tasks.
  // Explicit hardware constraints remain separate from these search targets.
  const broadcast=require('./graphics-workload.cjs').intent(request).encode;
  const render=tasks.some(t=>t.operation==='cpu_render'||t.operation==='gpu_render');
  const simultaneous=broadcast&&(gaming||render)||concurrent&&(gaming||render||cpuHeavy);
  const sustained=simultaneous||render&&heavy&&cpuHeavy;
  // High-resolution editing needs space for source media, proxies and cache.
  // A soft target, never a reason to reject an affordable build.
  const mediaText=[text,...estimates.map(n=>n.name),...(request.conversation||[]).filter(t=>t.role==='user').map(t=>t.text)].join(' ');
  const editingVideo=roles.has('premiere')||/давинчи|da\s*vinci|монтаж.{0,15}видео|монтирую|видеомонтаж|видео.{0,40}монтаж/iu.test(mediaText);
  const largeMedia=editingVideo&&/(?:[48]\s*[кk]|uhd|мультикам|нескольк\p{L}* камер)/iu.test(mediaText)&&!prefs.ssdCapacityGB&&!prefs.skus?.['Твердотельные диски (SSD)'];
  const resourceTargets={
    memoryGB:Math.max(resources.memoryGB||0,...estimates.map(n=>n.memoryGB),
      sustained?32:concurrent||heavy||broadcast?16:0),
    cores:Math.max(resources.cores||0,cpuHeavy||sustained?6:0),
    vramGB:required?Math.max(resources.vramGB||0,broadcast&&gaming?8:0):0,
    ssdGB:Math.max(resources.ssdGB||0,sustained?1000:0,largeMedia?2000:0)
  };
  const targetMemoryGB=Math.max(minMemoryGB,16,resourceTargets.memoryGB);
  const explicitDisk=minimum('ssd');
  const selectedDisk=prefs.ssdCapacityGB;
  const editing=editingSsdFloor(request);
  const diskClass=spaceGB+200>1000?2000:spaceGB+200>480?1000:480;
  const minSsdGB=Math.max(explicitDisk,editing,gaming?(compact||selectedDisk>=480&&selectedDisk<1000?480:1000):0);
  const targetSsdGB=Math.max(minSsdGB,selectedDisk||diskClass,creative&&!estimates.length?1000:0,resourceTargets.ssdGB);
  const useOfficePool=!required;
  return {version:1,workload,hw,officeOnly,gaming,mixed,creative,integrated,requiresGpu:required,
    useOfficePool,cpuHeavy,minMemoryGB,targetMemoryGB,minSsdGB,targetSsdGB,resourceTargets,
    minVramGB:Math.max(hw.minVramGB,prefs.workloadGpu?.minVramGB||0),technology:prefs.workloadGpu?.technology||null,
    estimatedSpaceGB:spaceGB||null,hasEstimates:estimates.length>0,sized};
}

function auditProfile(p){
  const {workload,requiresGpu,minMemoryGB,targetMemoryGB,minSsdGB,targetSsdGB,estimatedSpaceGB,
    minVramGB,technology,cpuHeavy}=p;
  return {tasks:workload.tasks,estimates:workload.needs,resourceTargets:p.resourceTargets,requiresGpu,minMemoryGB,targetMemoryGB,minSsdGB,
    targetSsdGB,estimatedSpaceGB,minVramGB,technology,cpuHeavy};
}
// Rank only complete prevalidated candidates. Keep the original hardware
// ranking for ties; capacity beyond the target is not a reason to pay more.
function rankCandidates(options,rows,profile,request){
  const index=new Map(rows.map(r=>[r.skuOver,r]));
  function score(o){
    let ram=0,ssd=0,cores=0;
    for(const part of o.parts){
      const facts=index.get(part.skuOver)?.component?.facts;
      if(!facts)continue;
      ram+=(facts.memorySpecifications?.value?.capacityGB||0)*part.quantity;
      ssd+=(facts.solidStateDriveSpecifications?.value?.capacityGB||0)*part.quantity;
      cores+=facts.processorSpecifications?.value?.cores||0;
    }
    return Math.min(ram/profile.targetMemoryGB,1)+Math.min(ssd/profile.targetSsdGB,1)+
      (profile.cpuHeavy?Math.min(cores/8,1):0);
  }
  const ranked=request?require('./assembly-balance.cjs').balance(options,index,profile,request):options;
  const flexible=request&&require('./urgent-build.cjs').canWaitForFit(request);
  if(flexible&&!profile.officeOnly)return ranked;
  return ranked.map(o=>({o,score:score(o)})).sort((a,b)=>
    a.o.schedule.readyDate.localeCompare(b.o.schedule.readyDate)||b.score-a.score||
    (profile.useOfficePool?a.o.total-b.o.total:0)).map(x=>x.o);
}
function resourceGaps(build,index,targets){
  const actual={memoryGB:0,cores:0,vramGB:0,ssdGB:0};
  for(const part of build.parts){
    const facts=index.get(part.skuOver)?.component?.facts;
    if(!facts)continue;
    actual.memoryGB+=(facts.memorySpecifications?.value?.capacityGB||0)*(part.quantity||1);
    actual.ssdGB+=(facts.solidStateDriveSpecifications?.value?.capacityGB||0)*(part.quantity||1);
    actual.cores+=facts.processorSpecifications?.value?.cores||0;
    actual.vramGB+=facts.graphicsCardSpecifications?.value?.memoryGB||0;
  }
  return Object.keys(actual).filter(key=>targets[key]>actual[key]);
}
module.exports={resolveRequirements,auditProfile,rankCandidates,resourceGaps};
