'use strict';
const {normalizeModel,cpuModel,identifyGpu}=require('./model-identity.cjs');
const {analyzeGames}=require('./game-context.cjs');
const cs2=require('./toms-hardware-cs2.json');
const gameAuditBenchmarks=require('./game-audit-benchmarks.json');
const tomsHierarchy=require('./toms-hardware-gpu-hierarchy.json');
const supplementalGpuBenchmarks=require('./supplemental-gpu-benchmarks.json');

function tomsRasterCohorts(data){
  const anchors=[['GeForce RTX 5060',8,32],['GeForce RTX 5060',8,32],['GeForce RTX 5070 Ti',16,65]];
  const resolutions=Object.fromEntries(data.resolutions.map((resolution,column)=>{
    const [model,vram,baseScore]=anchors[column];
    const observations=data.observations.map(([gpu,memoryGB,...fps])=>({gpu,memoryGB,fps:fps[column]}));
    const baseFps=observations.find(row=>row.gpu===model&&row.memoryGB===vram).fps;
    return [resolution,{baseFps,baseScore,observations}];
  }));
  return {source:data.source,url:data.url,checkedAt:data.checkedAt,metric:data.metric,resolutions};
}

// Model names identify observations; they are not eligibility rules.
const gameCohorts=new WeakMap();
const gpuCohortRows=new WeakMap();
const gpuKey=row=>normalizeModel(identifyGpu(row).model)+'|'+row.memoryGB;
const tomsHardware=tomsRasterCohorts(tomsHierarchy);
let GPU_DATA={...require('./benchmark-observations.json'),tomsHardware,
  supplementalGpu:anchoredGpuCohorts(supplementalGpuBenchmarks,tomsHardware),gameBenchmarks:{[cs2.title]:cs2}};
function getBenchmarkData(){return GPU_DATA;}
function setBenchmarkData(data){
  if(!data?.computerbase?.resolutions?.['1440p']?.observations?.length||
     !data?.computerbase?.resolutions?.['4K']?.observations?.length)
    throw Error('invalid_benchmark_data');
  GPU_DATA=data;
}
const CPU_GAMING = require('./performance-models.json').cpuGamingLegacy;
const supplementalCpuGaming = require('./performance-models.json').supplementalCpuGaming;

function requests1440p(tasks,resolution){
  return resolution==='1440p'||(resolution==null||resolution==='unknown')&&
    /\b1440p\b|\b(?:wqhd|qhd|2k)\b|2560\s*[x×]\s*1440|1440\s*[рp]/iu.test(String(tasks||''));
}

function gameResolution(tasks,resolution){
  if(['1080p','1440p','4K'].includes(resolution))return resolution;
  if(/(?:^|[^\p{L}\p{N}])(?:4[kк]|uhd|2160p)(?![\p{L}\p{N}])|3840\s*[x×х]\s*2160/iu.test(tasks))return '4K';
  return requests1440p(tasks,resolution)?'1440p':'1080p';
}

function gameCohort(title,resolution){
  let cohorts=gameCohorts.get(GPU_DATA);
  if(!cohorts){cohorts=new Map();gameCohorts.set(GPU_DATA,cohorts);}
  const key=JSON.stringify([title,resolution]);
  if(cohorts.has(key))return cohorts.get(key);
  const data=GPU_DATA.gameBenchmarks?.[title];
  const column=data?.resolutions?.indexOf(resolution)??-1;
  if(column<0)return null;
  const rows=new Map(data.observations.map(([gpu,memoryGB,...values])=>[gpuKey({gpu,memoryGB}),values[column]]));
  const cohort={data,rows};
  cohorts.set(key,cohort);
  return cohort;
}

function gpuGameBenchmark(spec,tasks,resolution){
  if(!GPU_DATA.gameBenchmarks||!spec?.gpu||!Number.isFinite(spec.memoryGB)||!tasks)return null;
  const {singleTitle:title}=analyzeGames(tasks);
  if(!title)return null;
  return gameBenchmarkForTitle(spec,title,gameResolution(tasks,resolution));
}

function gameBenchmarkForTitle(spec,title,selectedResolution){
  const cohort=gameCohort(title,selectedResolution);
  const measured=cohort?.rows.get(gpuKey(spec));
  if(!(measured?.[0]>0))return null;
  const {source,url,charts,preset,testCpu,publishedAt}=cohort.data;
  return {title,source,url,chartUrl:charts[selectedResolution],preset,testCpu,resolution:selectedResolution,
    reviewedAt:publishedAt,cohortId:[title,selectedResolution,preset,testCpu].join(' / '),
    metric:[title,selectedResolution,preset].join(', '),averageFps:measured[0],onePercentLow:measured[1],
    scope:'Замер видеокарты на стенде источника. FPS конкретной сборки не измерен.'};
}

function gameAuditEvidence(parts,index,tasks,resolution){
  const card=parts.find(part=>part.category==='Видеокарты'||index.get(part.skuOver)?.category==='Видеокарты');
  const spec=index.get(card?.skuOver)?.component?.facts?.graphicsCardSpecifications?.value;
  if(!spec?.gpu||!Number.isFinite(spec.memoryGB))return [];
  const identity=gpuKey(spec);
  const {titles}=analyzeGames(tasks);
  const evidence=gameAuditBenchmarks.filter(game=>titles.includes(game.title)).flatMap(game=>{
    const observation=game.observations.find(([gpu,memoryGB])=>gpuKey({gpu,memoryGB})===identity);
    return observation?[{title:game.title,gpu:observation[0],memoryGB:observation[1],averageFps:observation[2],
      source:game.source,url:game.url,conditions:game.conditions}]:[];
  });
  if(titles.includes(cs2.title)){
    const benchmark=gameBenchmarkForTitle(spec,cs2.title,gameResolution(tasks,resolution));
    if(benchmark){
      const {title,source,url,preset,testCpu,resolution,averageFps,onePercentLow,scope}=benchmark;
      evidence.push({title,gpu:identifyGpu(spec).model,memoryGB:spec.memoryGB,source,url,preset,testCpu,resolution,averageFps,onePercentLow,scope});
    }
  }
  return evidence;
}

function buildGameBenchmark(parts,rows,request){
  if(request.purpose!=='Для игр')return null;
  const gpu=parts.find(part=>part.category==='Видеокарты');
  const spec=rows.find(row=>row.skuOver===gpu?.skuOver)?.component?.facts?.graphicsCardSpecifications?.value;
  return gpuGameBenchmark(spec,request.tasks,request.partPreferences?.gamingResolution);
}

function gpuObservation(cohort,identity){
  const rows=cohort?.observations;
  if(!rows)return null;
  if(!gpuCohortRows.has(rows))gpuCohortRows.set(rows,new Map(rows.map(row=>[gpuKey(row),row])));
  return gpuCohortRows.get(rows).get(identity);
}

function anchoredGpuCohorts(sources,primary){
  const calibrated=[primary];
  for(const source of sources){
    const resolutions={};
    for(const [resolution,{anchor,observations}] of Object.entries(source.resolutions)){
      const anchorKey=gpuKey(anchor);
      for(const previous of calibrated){
        const cohort=previous.resolutions[resolution];
        const measured=gpuObservation(cohort,anchorKey);
        if(!measured)continue;
        resolutions[resolution]={baseFps:anchor.fps,
          baseScore:cohort.baseScore*measured.fps/cohort.baseFps,observations};
        break;
      }
    }
    calibrated.push({...source,resolutions});
  }
  return calibrated.slice(1);
}

function gpuRating(resolution,find){
  const computerbase=GPU_DATA.computerbase;
  const cohorts=[GPU_DATA.tomsHardware,computerbase,...(GPU_DATA.supplementalGpu||[])].map(source=>[source,resolution]);
  // ComputerBase provides a WQHD fallback for cards without a Full HD result.
  if(resolution==='1080p')cohorts.push([computerbase,'1440p']);
  for(const [source,selectedResolution] of cohorts){
    const reference=source?.resolutions[selectedResolution];
    const observation=reference&&find(reference);
    if(observation)return {selectedResolution,source,reference,observation};
  }
  return null;
}

function gpuEvidence(spec,tasks,resolution){
  if(!spec?.gpu||!Number.isFinite(spec.memoryGB))return null;
  const requestedResolution=gameResolution(tasks,resolution);
  const identity=gpuKey(spec);
  const rating=gpuRating(requestedResolution,cohort=>gpuObservation(cohort,identity));
  if(!rating)return null;
  const {selectedResolution,source,reference,observation}=rating;
  const gameBenchmark=gpuGameBenchmark(spec,tasks,requestedResolution);
  // Use the shared reference card for ranking across charts. Keep measured FPS
  // attached to the original test for evidence and direct FPS comparisons.
  const comparisonScore=reference.baseScore*observation.fps/reference.baseFps;
  return {gpu:spec.gpu,memoryGB:spec.memoryGB,...(observation.memoryType?{memoryType:observation.memoryType}:{}),
    baseFps:reference.baseFps,baseScore:reference.baseScore,
    comparisonScore,...(gameBenchmark?{gameBenchmark}:{}),source:source.source||'ComputerBase',url:source.url,
    metric:selectedResolution+' '+source.metric,reviewedAt:source.checkedAt,
    referenceFps:observation.fps,rankingFps:observation.fps,
    scope:'Сравнение видеокарт на тестовой системе источника; не прогноз FPS этой сборки.'};
}

function gpuReferenceEvidence(graphicsPreference,resolution,tasks){
  const requestedResolution=gameResolution(tasks,resolution);
  const model=normalizeModel(`GeForce ${graphicsPreference}`);
  const rating=gpuRating(requestedResolution,cohort=>cohort.observations.find(row=>normalizeModel(row.gpu)===model));
  return rating?gpuEvidence(rating.observation,'',requestedResolution):null;
}

function gpuResolutionReferenceFps(evidence,resolution){
  if(!evidence?.metric?.startsWith(resolution+' '))return null;
  const cohort=GPU_DATA.computerbase.resolutions[resolution];
  const original=gpuObservation(cohort,gpuKey(evidence));
  if(original)return original.fps;
  // The minimum requirements use the ComputerBase scale. Convert an additional
  // measurement through the common reference GPU for that same resolution.
  return cohort&&Number.isFinite(evidence.comparisonScore)?
    cohort.baseFps*evidence.comparisonScore/cohort.baseScore:null;
}

function gpuRankingValue(evidence){
  return evidence?.comparisonScore??evidence?.rankingFps??null;
}

function gpuUtilityFromEvidence(evidence){
  const score=gpuRankingValue(evidence);
  return Number.isFinite(score)?Math.round(score*10)/10:null;
}

function gpuAssessment(spec, evidence=null){
  return {...identifyGpu(spec),
    status:evidence?'measured':'not_evaluated',
    label:evidence?'Производительность оценена':'Производительность не оценена',
    score:gpuUtilityFromEvidence(evidence)};
}

function cpuEvidence(product,spec,officialModel=''){
  if(typeof product?.name!=='string')return null;
  const identity=cpuModel(officialModel?.trim()||product.name,product.manufacturer);
  if(!identity)return null;
  const cpuData=GPU_DATA.computerbase.cpu;
  const match=cpuData?.observations?.find(row=>normalizeModel(row.model)===normalizeModel(identity));
  if(match){
    const brand=match.model.split(' ')[0];
    if(String(product.manufacturer).toLowerCase()===brand.toLowerCase())
      return {source:'ComputerBase',url:cpuData.url,metric:cpuData.metric,
        reviewedAt:GPU_DATA.computerbase.checkedAt,model:match.model,
        referenceFps:match.fps,baseFps:cpuData.baseFps,baseScore:cpuData.baseScore,
        scope:'CPU comparison on the source test system; not a predicted frame rate for this build.'};
  }
  if(product.manufacturer!=='AMD')return null;
  const model=Object.keys(CPU_GAMING.observations).find(value=>normalizeModel(value)===normalizeModel(identity));
  if(!model){
    const observation=supplementalCpuGaming.find(row=>normalizeModel(row.model)===normalizeModel(identity)&&
      row.socket===spec?.socket&&row.cores===spec?.cores);
    if(!observation)return null;
    const {cores,socket,...evidence}=observation;
    return evidence;
  }
  const observation=CPU_GAMING.observations[model];
  if(spec?.socket!==observation.socket||spec?.cores!==observation.cores)return null;
  return {source:CPU_GAMING.source,url:CPU_GAMING.url,metric:CPU_GAMING.metric,
    reviewedAt:CPU_GAMING.reviewedAt,model,referenceFps:observation.average,
    referenceOnePercentLow:observation.onePercentLow,
    scope:'Тест процессоров с RTX 4090 при 720p; не прогноз FPS выбранной сборки.'};
}

function cpuUtilityFromEvidence(evidence){
  return Number.isFinite(evidence?.referenceFps)?Math.round((evidence.baseScore||24)*evidence.referenceFps/
    (evidence.baseFps||CPU_GAMING.observations['AMD Ryzen 5 7600'].average)*10)/10:null;
}

// PassMark PerformanceTest desktop results are CPU benchmarks, not game FPS.
// https://www.cpubenchmark.net/compare/4814vs3789 (7 May 2026)
// https://www.cpubenchmark.net/compare/4968vs4814vs4323vs3859 (19 Nov 2026)
// https://www.cpubenchmark.net/compare/4323vs3859vs4811 (5 Nov 2026)
// https://www.cpubenchmark.net/compare/3614vs3186vs3497vs3807 (4 May 2026)
// https://www.cpubenchmark.net/compare/3497vs3807vs4325vs4323 (9 October 2026)
const passMarkCpu=new Map(Object.entries({
  'AMD Athlon 3000G':[1950,4440],
  'AMD Ryzen 3 2200G':[2042,6723],
  'AMD Ryzen 3 3200G':[2183,6988],
  'AMD Ryzen 5 4600G':[2649,15963],
  'AMD Ryzen 5 5600G':[3178,19620],
  'AMD Ryzen 7 PRO 4750G':[2708,20223],
  'AMD Ryzen 7 5700X':[3386,26536],
  'AMD Ryzen 7 5700G':[3282,24203],
  'AMD Ryzen 7 5700':[3299,24187],
  'AMD Ryzen 5 5600X':[3366,21820],
  'AMD Ryzen 5 5600':[3254,21487]
}).map(([model,scores])=>[normalizeModel(model),scores]));

function cpuUpgradeEvidence(before,after,{gaming=false}={}){
  const a=before?.gaming,b=after?.gaming;
  if(gaming&&a?.url&&b?.url===a.url&&b.metric===a.metric&&a.referenceFps>0&&b.referenceFps>0){
    const gain=b.referenceFps/a.referenceFps-1;
    return gain>0?{gain,source:a.source,url:a.url}:null;
  }
  // Relative chart values are comparable only within their own test setup.
  // They are not FPS and must never be supplied as measured frame rates.
  if(gaming&&a?.url&&a.url===b?.url&&a.metric&&a.metric===b.metric&&
     a.referenceModel&&a.referenceModel===b.referenceModel&&a.testGpu&&a.testGpu===b.testGpu&&
     a.relativePerformancePct>0&&b.relativePerformancePct>0){
    const gain=b.relativePerformancePct/a.relativePerformancePct-1;
    return gain>0?{gain,source:a.source,url:a.url}:null;
  }
  const baseline=passMarkCpu.get(normalizeModel(before?.model||''));
  const candidate=passMarkCpu.get(normalizeModel(after?.model||''));
  if(!baseline||!candidate)return null;
  const single=candidate[0]/baseline[0]-1,multi=candidate[1]/baseline[1]-1;
  return single>0&&multi>0?{gain:gaming?single:Math.min(single,multi),source:'PassMark',single,multi}:null;
}

module.exports={CPU_GAMING,gpuAssessment,gpuEvidence,gpuReferenceEvidence,gpuRankingValue,gpuResolutionReferenceFps,gpuUtilityFromEvidence,buildGameBenchmark,gameAuditEvidence,cpuEvidence,cpuUtilityFromEvidence,cpuUpgradeEvidence,
  gameResolution,requests1440p,getBenchmarkData,setBenchmarkData};
