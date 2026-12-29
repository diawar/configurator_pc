'use strict';

const {cpuModel,identifyGpu}=require('./model-identity.cjs');
const {cpuEvidence,cpuUpgradeEvidence,gpuEvidence,gpuRankingValue}=require('./performance-evidence.cjs');
const {ssdCapacityFloor}=require('./storage-power-quality.cjs');
const minimumGpuGain=0.15;
const {preferences,fromParts,matches}=require('./case-preferences.cjs');

function components(parts,index){
  const values={ramGB:0,ssdGB:0,modules:0};
  for(const part of parts){
    const row=index.get(part.skuOver);
    const facts=row?.component?.facts;
    if(!facts)continue;
    const quantity=part.quantity??1;
    if(facts.processorSpecifications)values.cpu=row;
    if(facts.graphicsCardSpecifications)values.gpu=row;
    const memory=facts.memorySpecifications?.value;
    if(memory){
      values.ramGB+=(memory.capacityGB||0)*quantity;
      values.modules+=(memory.moduleCount||0)*quantity;
    }
    const ssd=facts.solidStateDriveSpecifications?.value;
    if(ssd){
      values.ssdGB+=(ssd.capacityGB||0)*quantity;
      if(/nvme/i.test(ssd.interface))values.nvmeGB=(values.nvmeGB||0)+(ssd.capacityGB||0)*quantity;
    }
    if(facts.cpuCoolerSpecifications)values.coolerDba=facts.cpuCoolerSpecifications.value?.noiseDba;
  }
  return values;
}
const processor=row=>row?.component?.facts?.processorSpecifications?.value;
const graphics=row=>row?.component?.facts?.graphicsCardSpecifications?.value;
const cpuIdentity=row=>cpuModel(row?.component?.officialModel,row?.product?.manufacturer)||
  cpuModel(row?.product?.name,row?.product?.manufacturer);
// Only rank a single, affirmative GPU preference. A CPU manufacturer,
// a comparison, or a negation must not lock the catalogue to one vendor.
function gpuBrand(text){
  const nvidia=/\b(?:geforce|nvidia|quadro|rtx|gtx)\b|нвидиа/iu.test(text);
  const amd=/\b(?:radeon|rx\s*\d{3,4})\b|радеон|(?:видеокарт\p{L}*|\bgpu\b)(?:\s+(?:желательно|от|лучше)){0,2}\s+amd\b/iu.test(text);
  const intel=/\b(?:intel\s+arc|arc\s+[ab]\d{3})\b/iu.test(text);
  if(Number(nvidia)+Number(amd)+Number(intel)!==1)return null;
  return nvidia?'nvidia':amd?'amd':'intel';
}
function desiredGpu(request){
  const text=(request.customerWishes||request.tasks||'').split('\nОбязательные условия, нарушенные')[0];
  const brands=new Set();
  for(const clause of text.split(/[,;.!?\n]+/u)){
    const vendor=gpuBrand(clause);
    if(!vendor)continue;
    if(/(?:^|\s)(?:не|без|кроме|любо\p{L}*|сравн\p{L}*|вместо|уровн\p{L}*|аналог\p{L}*|сейчас|старая|была)(?!\p{L})/iu.test(clause))continue;
    brands.add(vendor);
  }
  return brands.size===1?[...brands][0]:null;
}
const hasBrand=(option,index,brand)=>Boolean(brand)&&option.parts.some(part=>{
  const gpu=graphics(index.get(part.skuOver));
  return gpu&&gpuBrand(gpu.gpu)===brand;
});

// Only resource headroom for ranking, never an FPS estimate or a minimum.
// Saturate useful cores instead of buying more at the expense of everything
// else. Apply a published relative result only to its identified CPU.
function cpuHeadroom(spec,evidence,profile){
  const goal=profile.cpuHeavy||profile.creative?8:6;
  const cores=Math.min(1,(spec?.cores||goal)/goal);
  const threads=spec?.threads?Math.min(1,spec.threads/(goal*2)):cores;
  const relative=profile.gaming&&evidence?.relativePerformancePct>0?
    Math.min(1,evidence.relativePerformancePct/100):1;
  return (cores+threads)/2*relative;
}

function balance(options,index,profile,request){
  if(options.length<2||request.manualEdit||request.partPreferences?.minimumCost)return options;
  const pref=preferences(request),brand=desiredGpu(request);
  if(profile.useOfficePool&&!pref.glass&&!pref.lighting&&!pref.quiet)return options;
  const cpus=new Map(),gpus=new Map();
  const editing4k=profile.creative&&/(?:^|[^\p{L}\p{N}])(?:4\s*[kк]|2160p|uhd)(?![\p{L}\p{N}])/iu.test(request.tasks)&&
    (profile.workload.tasks.some(t=>t.application==='premiere')||/premiere|премьер[а]?\s+про/iu.test(request.tasks));
  const choices=options.map(option=>{
    const {cpu,gpu,ramGB,modules,ssdGB,coolerDba}=components(option.parts,index);
    const spec=processor(cpu),video=graphics(gpu);
    if(!cpus.has(cpu))cpus.set(cpu,cpuHeadroom(spec,profile.gaming&&cpu&&
      cpuEvidence(cpu.product,spec,cpu.component.officialModel),profile));
    if(!gpus.has(gpu))gpus.set(gpu,profile.gaming&&video?
      gpuRankingValue(gpuEvidence(video,request.tasks,request.partPreferences?.gamingResolution)):null);
    const capacity=Math.min(ramGB/profile.targetMemoryGB,1)+Math.min(ssdGB/profile.targetSsdGB,1);
    const fit=matches(fromParts(option.parts,index),pref);
    const recommended=editing4k&&premiereFacts(cpu,cpuIdentity(cpu),video,ramGB)?.recommended4kResources===true;
    return {option,fit,capacity,recommended,cpu:cpus.get(cpu),gpu:gpus.get(gpu),processor:cpu?.skuOver,video:video?.gpu,
      vram:video?.memoryGB,brand:gpuBrand(video?.gpu),paired:modules>=2,noise:coolerDba};
  });
  const peak=Math.max(...[...gpus.values()].filter(Number.isFinite),0);
  for(const c of choices){
    const gpu=peak&&c.gpu>0?c.gpu/peak:null;
    const cpuWeight=profile.creative||profile.cpuHeavy?0.58:0.38;
    // The weighted harmonic mean rewards improving the weaker resource.
    // Unknown measurements stay out of performance comparisons.
    c.joint=gpu&&c.cpu?1/(cpuWeight/c.cpu+(1-cpuWeight)/gpu):null;
    c.resources=profile.creative&&profile.hw.recommendedVramGB?
      Math.min(1,(c.vram||0)/profile.hw.recommendedVramGB):0;
  }
  const sorted=choices.sort((a,b)=>Number(b.fit)-Number(a.fit)||
    b.capacity-a.capacity||b.resources-a.resources||
    (brand?Number(b.brand===brand)-Number(a.brand===brand):0)||
    (profile.gaming||profile.creative?Number(b.paired)-Number(a.paired):0)||
    Number(b.recommended)-Number(a.recommended)||
    (a.joint&&b.joint?b.joint-a.joint:profile.creative?b.cpu-a.cpu:0)||
    (pref.quiet&&a.noise>0&&b.noise>0?a.noise-b.noise:0)||
    (a.processor===b.processor&&a.video===b.video&&a.vram===b.vram?a.option.total-b.option.total:0));
  return sorted.map(c=>c.option);
}

// Preserve alternatives trading GPU for platform resources before the
// bounded shortlist fills up with timings or coolers on the same CPU.
function allocations(options,index,profile,request,limit){
  const sorted=balance(options,index,profile,request);
  reserveGraphicsChoice(sorted,index,profile,request);
  const seen=new Set(),top=[];
  for(const option of sorted){
    const {cpu,gpu,ramGB,ssdGB}=components(option.parts,index);
    const key=[cpu?.skuOver,graphics(gpu)?.gpu,graphics(gpu)?.memoryGB,ramGB,ssdGB].join('|');
    if(seen.has(key))continue;
    seen.add(key);top.push(option);
    if(top.length===limit)break;
  }
  return top;
}

// Retain a different budget allocation before truncating the pool. Only
// whole systems that pass the exact validator are eligible for a quote.
function reserveGraphicsChoice(options,index,profile,request){
  if(options.length<2||!profile.gaming||!profile.requiresGpu||request.manualEdit||
     request.partPreferences?.minimumCost||request.partPreferences?.skus?.['Видеокарты'])return options;
  const goals=preferences(request),brand=desiredGpu(request);
  const first=components(options[0].parts,index);
  const scores=new Map();
  const score=c=>{
    if(!scores.has(c.gpu))scores.set(c.gpu,gpuRankingValue(gpuEvidence(graphics(c.gpu),request.tasks,
      request.partPreferences?.gamingResolution)));
    return scores.get(c.gpu);
  };
  const baseline=score(first);
  if(!(baseline>0))return options;
  let best=0,rating=0;
  for(let i=1;i<options.length;i++){
    const o=options[i],c=components(o.parts,index),value=score(c);
    if(!(value>=baseline*(1+minimumGpuGain))||value<=rating||
       brand&&!hasBrand(o,index,brand)||!matches(fromParts(o.parts,index),goals)||
       !keepsResources(first,c,profile))continue;
    best=i;rating=value;
  }
  if(best>1)options.splice(1,0,options.splice(best,1)[0]);
  return options;
}

// A faster GPU may free up less money for the processor. Protect the
// workload, memory layout and storage class, not the original CPU SKU.
function keepsResources(a,b,profile){
  const from=processor(a.cpu),to=processor(b.cpu);
  if(!from||!to||!b.gpu)return false;
  // Keep the six-core gaming floor. A compute-heavy mixed workload
  // must also keep at least three quarters of the CPU resources.
  const heavy=profile.cpuHeavy||profile.creative;
  return to.cores>=Math.max(6,heavy?Math.ceil(from.cores*0.75):0)&&
    to.threads>=Math.max(Math.min(12,from.threads),heavy?Math.ceil(from.threads*0.75):0)&&
    b.ramGB>=Math.max(profile.minMemoryGB,a.ramGB)&&b.modules>=Math.min(2,a.modules)&&
    b.ssdGB>=Math.max(profile.minSsdGB,ssdCapacityFloor(a.ssdGB)||0)&&
    (b.nvmeGB||0)>=(ssdCapacityFloor(a.nvmeGB)||0)&&
    graphics(b.gpu)?.memoryGB>=Math.max(profile.minVramGB,
      Math.min(profile.hw.recommendedVramGB||0,graphics(a.gpu)?.memoryGB||0));
}

// Different SKUs or a more expensive board/PSU alone do not justify an
// extra offer. Unrecorded benchmarks and unknown noise are not gains.
function usefulAlternative(main,other,index,request,profile){
  if(!other||other.total>Math.min(request.budget??Infinity,request.partPreferences?.maxTotal??Infinity))return false;
  if(other.total<main.total||(other.readyDate||other.schedule?.readyDate)<(main.readyDate||main.schedule?.readyDate))return true;
  const a=components(main.parts,index),b=components(other.parts,index);
  if(!a.cpu||!b.cpu)return true; // Incomplete legacy quotes are handled by their own audit.
  const goals=preferences(request),brand=desiredGpu(request);
  if(brand&&hasBrand(other,index,brand)&&!hasBrand(main,index,brand)||
     matches(fromParts(other.parts,index),goals)&&!matches(fromParts(main.parts,index),goals)||
     goals.quiet&&b.coolerDba>0&&b.coolerDba<a.coolerDba)return true;
  if(b.ramGB>a.ramGB||b.ramGB===a.ramGB&&b.modules>=2&&a.modules===1||
     ssdCapacityFloor(b.ssdGB)>ssdCapacityFloor(a.ssdGB)||
     b.nvmeGB>0&&!a.nvmeGB&&b.ssdGB>=a.ssdGB)return true;
  const video=c=>graphics(c.gpu);
  if(profile.creative&&video(b)?.memoryGB>(video(a)?.memoryGB||0))return true;
  if(profile.gaming){
    const score=c=>gpuRankingValue(gpuEvidence(video(c),request.tasks,request.partPreferences?.gamingResolution));
    const base=score(a);
    if(base>0&&score(b)>=base*(1+minimumGpuGain))return true;
  }
  const cpu=c=>({model:cpuIdentity(c.cpu),gaming:cpuEvidence(c.cpu.product,processor(c.cpu),c.cpu.component.officialModel)});
  const gain=cpuUpgradeEvidence(cpu(a),cpu(b),{gaming:profile.gaming});
  if(gain?.gain>=0.15)return true;
  const before=processor(a.cpu),after=processor(b.cpu);
  return (profile.creative||profile.cpuHeavy)&&after.cores>before.cores&&after.threads>before.threads;
}

// https://helpx.adobe.com/premiere/desktop/get-started/technical-requirements/adobe-premiere-pro-technical-requirements.html
// Windows desktop hardware only. Never certify drivers, media, playback
// speed, a secondary media disk, or a particular project from these checks.
function premiereFacts(cpu,model,video,ramGB){
  if(!model||!cpu||!video||!(ramGB>0)||!(video.memoryGB>0))return;
  const name=model.replace(/-/g,' ');
  const ryzen=/^AMD Ryzen [3579] ([1-9]\d{3})[a-z]*\b/i.exec(name);
  const intel=/^Intel Core i[3579] ([6-9]\d{3}|1\d{4})[a-z]*\b/i.exec(name);
  const ultra=/^Intel Core Ultra [579] \d{3}[a-z]*\b/i.test(name);
  const modern=+ryzen?.[1]>=3000||+intel?.[1]>=11000&&processor(cpu).integratedGraphics===true||ultra;
  if(!ryzen&&!intel&&!ultra)return;
  const chip=identifyGpu(video).model;
  if(!/^(?:GeForce RTX [2345]\d{3}|GeForce GTX (?:9\d\d|1[06]\d\d)|Radeon RX [5679]\d{3})\b/i.test(chip))return;
  return {cpu:model,gpu:chip,vramGB:video.memoryGB,ramGB,
    basicCpuRamGpu:ramGB>=8&&video.memoryGB>=4,
    recommended4kResources:modern&&ramGB>=32&&video.memoryGB>=8};
}
function evidence(parts,index,request){
  const {cpu,gpu,ramGB,modules,ssdGB,coolerDba}=components(parts,index);
  const model=cpuIdentity(cpu),spec=processor(cpu),video=graphics(gpu);
  const prefs=preferences(request);
  const content={ramGB,modules,ssdGB,cores:spec?.cores,threads:spec?.threads};
  if(prefs.glass||prefs.lighting)content.enclosure=fromParts(parts,index);
  if(prefs.quiet&&coolerDba>0)content.cpuCoolerDba=coolerDba;
  if(/\bpremiere\b(?![\s-]+rush\b)|премьер[а]?\s+про/iu.test(request.tasks)||
    request.partPreferences?.workloadProfile?.tasks?.some(t=>t.application==='premiere'))
    content.premiere=premiereFacts(cpu,model,video,ramGB);
  if(cpu&&gpu){
    const test=cpuEvidence(cpu.product,spec,cpu.component.officialModel);
    if(test?.relativePerformancePct>0)content.cpuComparison={percent:test.relativePerformancePct,
      reference:test.referenceModel,testGpu:test.testGpu,source:test.source};
  }
  return content;
}
module.exports={balance,allocations,evidence,cpuHeadroom,desiredGpu,gpuBrand,hasBrand,
  components,minimumGpuGain,reserveGraphicsChoice,keepsResources,usefulAlternative};
