'use strict';

// The rank list orders recommendations. A pairwise approval can also establish
// a customer choice, but only with recorded benefits on both sides.
function priorityGain(key,c,request,decision){
  if(key==='price')return decision.selectedTotal-c.validation.total;
  if(key==='gpuRoom'||key==='driveBays'){
    const row=c.changes?.find(change=>change.category==='Корпуса');
    const field=key==='gpuRoom'?'maxGpuLengthMm':'driveBays35';
    const before=row?.selectedResources?.[field],after=row?.alternativeResources?.[field];
    return Number.isFinite(before)&&Number.isFinite(after)?after-before:null;
  }
  const category={ram:'Оперативная память',storage:'Твердотельные диски (SSD)',vram:'Видеокарты'}[key];
  if(category){
    const r=c.changes?.find(row=>row.category===category);
    if(!r)return null;
    const field=key==='vram'?'memoryGB':'capacityGB';
    const a=r.selectedResources?.[field],b=r.alternativeResources?.[field];
    if(!(a>0&&b>0))return null;
    const before=a*(key==='vram'?1:r.selectedQuantity),after=b*(key==='vram'?1:r.alternativeQuantity);
    if(key==='storage'&&Math.max(before,after)<=1.025*Math.min(before,after))return 0;
    return after-before;
  }
  const r=c.changes?.find(row=>row.category===key);
  if(!r)return null;
  const fields=request.purpose==='Для игр'?['performance.gaming.rankingFps','performance.workload.score']:['performance.workload.score'];
  const e=fields.map(field=>c.evidence?.find(x=>x.selectedSku===r.selectedSku&&x.alternativeSku===r.alternativeSku&&x.field===field&&
    Number.isFinite(x.selectedValue)&&Number.isFinite(x.alternativeValue))).find(Boolean);
  return e?e.alternativeValue-e.selectedValue:null;
}

function customerOfferOrder({request,decision,eligible,schema,result,issues,includeReserves=false}){
  const candidates=[];
  for(const {id,index} of issues){
    const axes=eligible.get(id),v=result[id],c=decision.comparisons[index];
    if(!axes||!c?.validation.ok||c.validation.warnings?.length||v?.verdict!=='justified'||v.customerDisposition==='exclude'||(v.customerExclusion?.trim()&&v.customerExclusion.trim().toLowerCase()!=='null'))continue;
    const keys=schema.properties[id].properties.mainPriority.enum;
    if(!v.mainPriority||!v.alternativePriority||!keys.includes(v.mainPriority)||!keys.includes(v.alternativePriority))continue;
    const rank=(result.customerOffers||[]).indexOf(id);
    const nominated=(rank>=0||v.customerDisposition==='offer')&&Boolean(v.workloadValue?.trim())&&v.workloadValue.trim().toLowerCase()!=='null';
    const main=priorityGain(v.mainPriority,c,request,decision),alt=priorityGain(v.alternativePriority,c,request,decision);
    if((main!=null&&main>=0)||(alt!=null&&alt<=0))continue;
    // A cheaper downgrade alone does not establish suitability for the task.
    if(!nominated&&(v.alternativePriority==='price'||!(main<0&&alt>0&&v.reason?.trim())))continue;
    candidates.push({id,rank:nominated&&rank>=0?rank:Infinity,axes:axes.length,total:c.validation.total,focus:v.alternativePriority,concession:v.mainPriority,gain:alt});
  }
  candidates.sort((a,b)=>a.rank-b.rank||a.axes-b.axes||a.total-b.total);
  const ranked=[];
  for(const c of candidates){
    const key=x=>x.focus===c.focus&&(c.focus!=='price'||x.concession===c.concession);
    const i=ranked.findIndex(key);
    if(i<0){ranked.push(c);continue;}
    const prior=ranked[i];
    // Same useful upgrade (including nominal 2000/2048 GB): prefer the
    // lower price when it requires no additional resource changes.
    if(c.concession===prior.concession&&c.gain>0&&prior.gain>0&&c.gain>=prior.gain*0.95&&c.axes<=prior.axes&&c.total<prior.total)
      ranked[i]=c;
  }
  return (includeReserves?ranked:ranked.slice(0,request.variantCount-1)).map(c=>c.id);
}
module.exports={customerOfferOrder};
