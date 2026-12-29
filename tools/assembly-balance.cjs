'use strict';

const {cpuModel,identifyGpu}=require('./model-identity.cjs');
const {cpuEvidence,gpuEvidence,gpuRankingValue}=require('./performance-evidence.cjs');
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
    if(ssd)values.ssdGB+=(ssd.capacityGB||0)*quantity;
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
  const choices=options.map(option=>{
    const {cpu,gpu,ramGB,modules,ssdGB,coolerDba}=components(option.parts,index);
    const spec=processor(cpu),video=graphics(gpu);
    if(!cpus.has(cpu))cpus.set(cpu,cpuHeadroom(spec,profile.gaming&&cpu&&
      cpuEvidence(cpu.product,spec,cpu.component.officialModel),profile));
    if(!gpus.has(gpu))gpus.set(gpu,profile.gaming&&video?
      gpuRankingValue(gpuEvidence(video,request.tasks,request.partPreferences?.gamingResolution)):null);
    const capacity=Math.min(ramGB/profile.targetMemoryGB,1)+Math.min(ssdGB/profile.targetSsdGB,1);
    const fit=matches(fromParts(option.parts,index),pref);
    return {option,fit,capacity,cpu:cpus.get(cpu),gpu:gpus.get(gpu),processor:cpu?.skuOver,video:video?.gpu,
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
    (a.joint&&b.joint?b.joint-a.joint:profile.creative?b.cpu-a.cpu:0)||
    (pref.quiet&&a.noise>0&&b.noise>0?a.noise-b.noise:0)||
    (a.processor===b.processor&&a.video===b.video&&a.vram===b.vram?a.option.total-b.option.total:0));
  return sorted.map(c=>c.option);
}

// Preserve alternatives trading GPU for platform resources before the
// bounded shortlist fills up with timings or coolers on the same CPU.
function allocations(options,index,profile,request,limit){
  const sorted=balance(options,index,profile,request);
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
module.exports={balance,allocations,evidence,cpuHeadroom,desiredGpu,gpuBrand,hasBrand};
