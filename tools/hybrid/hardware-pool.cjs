'use strict';
const {motherboardCaseFit,caseSupportsRadiator}=require('../pc-builder.cjs');
const {requiredCaseFans}=require('../case-airflow.cjs');
const {profileFor,workloadRequirements,workloadGpuIssue}=require('../workload-profile.cjs');
const {gpuRankingValue}=require('../performance-evidence.cjs');

// Inputs are catalogue cards in ascending unit-price order.
function graphicsPool(cards,request,budget,otherPartsMinimum=0){
  const work=request.purpose==='Для работы и творчества',prefs=request.partPreferences||{};
  const requirements=workloadRequirements(profileFor(request.purpose,prefs,request.tasks));
  const floor=requirements.recommendedVramGB?requirements.minVramGB:8;
  const models=new Map();
  for(const c of cards){
    const s=c.specifications;
    if(prefs.skus?.[c.category]&&prefs.skus[c.category]!==c.skuOver)continue;
    if(!s.gpu||!(s.memoryGB>0)||s.memoryGB<floor||c.price+otherPartsMinimum>budget)continue;
    if(work&&workloadGpuIssue(s,requirements,prefs.workloadGpu?.minVramGB))continue;
    if(!work&&!(gpuRankingValue(c.performance?.gaming)>0))continue;
    if(work&&prefs.workloadGpu?.technology==='cuda'&&!/\b(?:GeForce|Quadro|NVIDIA)\b/i.test(s.gpu))continue;
    const key=[s.gpu,s.memoryGB].join('|');
    if(!models.has(key))models.set(key,c);
  }
  return [...models.values()];
}

// Preserve the affordable base and the cheapest witnesses for recorded features.
// Regular samples from the entire eligible list can also combine those features.
function boardPool(cards,caseWidthLimits=[]){
  const features=new Map();
  for(const c of cards){
    const s=c.specifications;
    const keys=[['layout',s.memoryType,s.formFactor,s.rearConnector],['chipset',s.chipset,s.memoryType],
      ['m2',s.m2Slots],['memory',s.memorySlots,s.maxMemoryGB],['wifi',s.wifiBuiltIn??s.wifi],['lan',s.lan]];
    for(const limit of caseWidthLimits){
      if(s.boardWidthMm>0&&s.boardWidthMm<=limit)keys.push(['board-width-limit',limit,s.memoryType,s.formFactor,s.rearConnector]);
    }
    for(const fields of keys){
      if(fields.slice(1).some(v=>v==null))continue;
      const key=JSON.stringify(fields);
      if(!features.has(key))features.set(key,c);
    }
  }
  return {all:cards,features:[...new Set([cards[0],...features.values()].filter(Boolean))]};
}

function enclosureSearch(cards,purpose,request={}){
  const priority=require('../candidate-priorities.cjs').casePriority(request);
  const known=cards.filter(c=>requiredCaseFans(c.specifications.preinstalledFans,purpose)!==null);
  const widthLimited=known.some(c=>c.specifications.maxMicroAtxBoardWidthMm>0);
  // Cards are immutable for one search. Share results across equal geometries
  // without rebuilding composite strings for every sampled configuration.
  const boardCache=new Map(),boardKeys=new Map(),coolerKeys=new Map(),psuKeys=new Map();
  function cached(cache,key,build){
    if(!cache.has(key))cache.set(key,build());
    return cache.get(key);
  }
  return (board,cooler,gpu,psu)=>{
    const b=board.specifications,k=cooler.specifications,p=psu.specifications;
    const boardKey=cached(boardKeys,b,()=>[b.formFactor,b.rearConnector,widthLimited?b.boardWidthMm:null].join('|'));
    const boards=cached(boardCache,boardKey,()=>({
      items:known.filter(c=>motherboardCaseFit(b,c.specifications)==='yes'),coolers:new Map()
    }));
    const radiator=k.radiatorSizeMm,height=k.dimensionsMm?.heightMm;
    const thermalKey=cached(coolerKeys,k,()=>[radiator||0,radiator?0:height].join('|'));
    const compatible=cached(boards.coolers,thermalKey,()=>({
      items:boards.items.filter(c=>radiator?
        caseSupportsRadiator(c.specifications.radiatorSupport,radiator)==='yes':height>0&&c.specifications.maxCpuCoolerHeightMm>=height),
      lengths:new Map()
    }));
    const length=gpu.specifications.dimensions?.lengthMm;
    const bySupply=cached(compatible.lengths,length,()=>new Map());
    const {key,format}=cached(psuKeys,p,()=>{
      const format=String(p.formFactor||'').toUpperCase().match(/ATX|SFX-L|SFX/)?.[0];
      return {format,key:[format,p.lengthMm].join('|')};
    });
    return cached(bySupply,key,()=>{
      const thermal=compatible.items;
      const all=thermal.filter(c=>{
        const s=c.specifications,formats=[s.psuFormFactors].flat();
        return length>0&&s.maxGpuLengthMm>=length&&p.lengthMm>0&&s.maxPsuLengthMm>=p.lengthMm&&
          format&&formats.some(f=>String(f).toUpperCase().startsWith(format));
      });
      const equipped=all.find(c=>requiredCaseFans(c.specifications.preinstalledFans,purpose)===0);
      // Leave all in ascending price order: the minimum-cost scan uses early exits.
      const preferred=priority?all.map(card=>({card,rank:priority.measure(card.specifications)}))
        .filter(x=>Number.isFinite(x.rank[0])).sort((a,b)=>priority.compare(a.rank,b.rank))
        .slice(0,3).map(x=>x.card):[];
      return {all,features:[...new Set([...preferred,all[0],equipped].filter(Boolean))]};
    });
  };
}

// Compare only complete measurements for the same primary application, operation
// and benchmark cohort. Keep other validated GPUs available for the planner.
function workloadGraphicsOption(rows){
  const cohorts=new Map();
  for(const row of rows){
    const evidence=row.workloadGpu;
    if(evidence?.status!=='measured'||!Number.isFinite(evidence.score))continue;
    const primary=evidence.tasks.filter(t=>t.priority==='primary');
    if(!primary.length||primary.some(t=>!t.evidence?.cohort))continue;
    const key=JSON.stringify(primary.map(t=>[t.application,t.operation,t.evidence.cohort,t.evidence.version]));
    const old=cohorts.get(key);
    if(!old||evidence.score>old.workloadGpu.score||evidence.score===old.workloadGpu.score&&row.total<old.total)
      cohorts.set(key,row);
  }
  return [...cohorts.values()].sort((a,b)=>a.total-b.total)[0];
}

module.exports={graphicsPool,boardPool,enclosureSearch,workloadGraphicsOption};
