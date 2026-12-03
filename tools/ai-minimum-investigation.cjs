'use strict';
// Generic price-ordered feasibility research. No final component choice or
// performance scores. Every offered complete composition must pass validation.
const {coolingConnectionFit}=require('./cooling-connectors.cjs');
const {motherboardCaseFit,isDesktopRamFormFactor}=require('./pc-builder.cjs');
const {platformCpuFit}=require('./platform-cpu-fit.cjs');
const {caseFanOptions,fanCategory}=require('./case-fan-options.cjs');
const {optionProfile}=require('./ai-allocation-comparison.cjs');
const {requiresDiscreteGpu}=require('./workload-profile.cjs');
function minimumInvestigation(catalog,{maxChecks=3000,maxNodes=100000,limit=3,maxPrice=Infinity,allowPlatform}={}){
 const request=catalog.customerRequest(),cards=[];
 for(const {category} of catalog.summary().categories){
  for(let offset=0;;offset+=40){const page=catalog.search({category,limit:40,offset,sort:'price_asc'});
   for(let i=0;i<page.items.length;i+=8)cards.push(...catalog.details({skus:page.items.slice(i,i+8).map(c=>c.skuOver)}).items.filter(c=>c.specifications));
   if(page.nextOffset==null)break;
  }
 }
 const group=cat=>cards.filter(c=>cat.includes(c.category)).sort((a,b)=>a.price-b.price||a.skuOver.localeCompare(b.skuOver));
 const cpus=group(['Процессоры']),boards=group(['Материнские платы']),ram=group(['Оперативная память']),coolers=group(['Кулеры для процессоров','Системы водяного / жидкостного охлаждения (СЖО)']);
 const ssds=group(['Твердотельные диски (SSD)']),psus=group(['Блоки питания']),cases=group(['Корпуса']),gpus=group(['Видеокарты']);
 const fans=group([fanCategory]);
 const unit=(c,quantity=1)=>({skuOver:c.skuOver,quantity,cost:c.price*quantity});
 const heap=[];let nodes=0,checks=0,platforms=0,excludedHeaders=0;const rejections={},rejectionExamples={},bounds=[],found=[],seenCpu=new Set();
 const push=n=>{
  if(n.cost>maxPrice)return;
  heap.push(n);let i=heap.length-1;while(i){let p=(i-1)>>1;if(heap[p].cost<=n.cost)break;heap[i]=heap[p];i=p;}heap[i]=n;
 };
 const pop=()=>{const first=heap[0],last=heap.pop();if(heap.length){let i=0;while(i*2+1<heap.length){let c=i*2+1;if(c+1<heap.length&&heap[c+1].cost<heap[c].cost)c++;if(heap[c].cost>=last.cost)break;heap[i]=heap[c];i=c;}heap[i]=last;}return first;};
 const requiredGpu=requiresDiscreteGpu(request.purpose,request.partPreferences,request.tasks);
 // All enumerated builds omit optional case fans. These pair checks use the
 // same specifications and wiring rules as the final validator.
 const boardChoices=new Map();
 function auxiliaries(board){
  if(!boardChoices.has(board)){
   const b=board.specifications;
   const cooling=coolers.filter(r=>coolingConnectionFit(b,r.specifications,{
    liquid:r.category==='Системы водяного / жидкостного охлаждения (СЖО)'
   }).fit==='yes');
   const enclosures=cases.filter(r=>motherboardCaseFit(b,r.specifications)==='yes').flatMap(r=>
     caseFanOptions(request,fans,r.specifications,b,null).map(f=>({...unit(r),cost:r.price+f.cost,fans:f.parts}))
   ).sort((a,b)=>a.cost-b.cost);
   boardChoices.set(board,{cooling,enclosures});
  }
  return boardChoices.get(board);
 }
 for(const cpu of cpus)for(const board of boards){
  const c=cpu.specifications,b=board.specifications;
  if(!c.socket||c.socket!==b.socket||!platformCpuFit(cpu.name,b)||allowPlatform&&!allowPlatform(cpu,board))continue;
  // Every accepted cooler needs recorded pins/control/current on a CPU header.
  // Missing evidence is not incompatibility; such platforms cannot form a
  // documented quote under the existing exact validator and are disclosed.
  if(board.searchMetadata?.hasRecordedCpuFanHeader===false){excludedHeaders++;continue;}
  const memory=ram.filter(r=>isDesktopRamFormFactor(r.specifications.formFactor)&&r.specifications.memoryType===b.memoryType&&c.memoryTypes?.includes(b.memoryType)).flatMap(r=>[1,2].filter(q=>q<=r.stock&&r.specifications.moduleCount*q<=b.memorySlots&&r.specifications.capacityGB*q<=Math.min(b.maxMemoryGB,c.maxMemoryGB)&&r.specifications.capacityGB*q>=(request.requirements?.minMemoryGB||request.partPreferences?.minMemoryGB||0)).map(q=>unit(r,q))).sort((a,b)=>a.cost-b.cost);
  const compatible=auxiliaries(board);
  const cooling=compatible.cooling.filter(r=>r.specifications.mountingSockets?.includes(c.socket)).map(r=>unit(r));
  const gpu=(requiredGpu||c.integratedGraphics!==true?[]:[null]).concat(gpus.map(r=>unit(r)));
  const choices=[memory,cooling,ssds.map(r=>unit(r)),psus.map(r=>unit(r)),compatible.enclosures,gpu];
  if(choices.some(x=>!x.length))continue;
  const fixed=[unit(cpu),unit(board)],fixedCost=cpu.price+board.price;
  const state={choices,fixed,fixedCost,visited:new Set(['0,0,0,0,0,0'])};
  const indices=choices.map(()=>0),cost=fixedCost+choices.reduce((s,x)=>s+(x[0]?.cost||0),0);
  platforms++;bounds.push({cpu:cpu.skuOver,board:board.skuOver,lowerBound:cost});push({state,indices,cost});
 }
 while(heap.length&&checks<maxChecks&&nodes<maxNodes){
  const n=pop();nodes++;const {state,indices,cost}=n;
  if(seenCpu.has(state.fixed[0].skuOver))continue;
  const parts=[...state.fixed,...state.choices.map((a,i)=>a[indices[i]])].filter(Boolean).flatMap(({skuOver,quantity,fans=[]})=>[{skuOver,quantity},...fans]);
  checks++;const v=catalog.validate({snapshotId:catalog.snapshotId,parts});
  if(v.ok&&!seenCpu.has(parts[0].skuOver)){
   found.push({parts,total:v.total,warnings:v.warnings||[],profile:optionProfile(parts,cards)});seenCpu.add(parts[0].skuOver);
   if(found.length>=limit)break;
   continue; // Cheapest valid auxiliary allocation for this CPU was reached in price order.
  }else if(!v.ok)for(const x of [...(v.violations||[]),...(v.unknowns||[])]){rejections[x.code]=(rejections[x.code]||0)+1;if(!rejectionExamples[x.code])rejectionExamples[x.code]={parts,total:cost,violation:x,unknown:(v.unknowns||[]).some(y=>y.code===x.code)};}
  for(let i=0;i<indices.length;i++){
   if(indices[i]+1>=state.choices[i].length)continue;
   const next=[...indices];next[i]++;const k=next.join(',');if(state.visited.has(k))continue;state.visited.add(k);
   push({state,indices:next,cost:cost-(state.choices[i][indices[i]]?.cost||0)+(state.choices[i][next[i]]?.cost||0)});
  }
 }
 return {candidates:found,scope:{catalogueCards:cards.length,platforms,checks,nodes,truncated:heap.length>0,excludedUndocumentedHeaderPairs:excludedHeaders,
  cheapestUnvisitedLowerBound:heap[0]?.cost??null,lowestFeasibleTotal:found[0]?.total??null,cheapestPlatformLowerBound:Math.min(...bounds.map(b=>b.lowerBound)),rejectionExamples,platformLowerBounds:bounds.sort((a,b)=>a.lowerBound-b.lowerBound).slice(0,12),rejections,
  note:'Price-ordered complete catalogue combinations. Limits and missing connector evidence are disclosed. No performance ranking; only the AI can select a researched composition. RAM quantities are 1..2 whole catalogue kits; required case fans included in complete prices; no optional HDD enumeration. Platform header exclusions are missing evidence, not proof of physical incompatibility. Minimum is relative to documented catalogue facts and stated requirements, not all market products.'}};
}
module.exports={minimumInvestigation};
