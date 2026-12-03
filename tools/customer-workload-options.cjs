'use strict';
const {resourceSummary}=require('./ai-comparison-facts.cjs');
const {cpuModel,normalizeModel}=require('./model-identity.cjs');
const cpuNames=new Map();
function workloadProfile(parts,cards){
  const r=resourceSummary(parts,cards);
  if(r.cpu&&!cpuNames.has(r.cpu))cpuNames.set(r.cpu,cpuModel(r.cpu)||normalizeModel(r.cpu).replace(/\b(?:oem|box|tray)\b/g,'').trim());
  const hasGpu=parts.some(p=>cards.get(p.skuOver)?.category==='Видеокарты');
  const storage=r.ssdInterface||'';
  return {cpu:cpuNames.get(r.cpu),gpu:r.gpu?normalizeModel(r.gpu):hasGpu?null:'integrated',
    vram:r.vramGB,ram:r.ramTotalGB,ssd:r.ssdGB,interface:/nvme|pci.?e/i.test(storage)?'nvme':/sata/i.test(storage)?'sata':null};
}
// Unknown specifications cannot establish a distinct benefit. Ignore nominal
// 1000/1024 GB units, board partners, and accessory substitutions.
function differences(a,b){
  return Object.keys(a).filter(k=>a[k]!=null&&b[k]!=null&&a[k]!==b[k]&&
    (k!=='ssd'||Math.max(a.ssd,b.ssd)>Math.min(a.ssd,b.ssd)*1.025));
}
function accessoryProfile(parts,cards){
  const {air,liquid,caseFeatures,coolingLabel}=require('./cooling-case-options.cjs');
  const items=parts.map(p=>cards.get(p.skuOver)).filter(Boolean);
  const cooler=items.find(c=>c.category===air||c.category===liquid);
  return {cooling:coolingLabel(cooler?.category,cooler?.specifications),...caseFeatures(items.find(c=>c.category==='Корпуса')?.specifications)};
}
function representatives(selected,options,cards,ceiling){
  const main=workloadProfile(selected.parts,cards),accessories=accessoryProfile(selected.parts,cards),groups=[];
  for(const option of options){
    if(!Number.isFinite(option.total)||option.total>ceiling)continue;
    const profile=workloadProfile(option.parts,cards),axes=differences(main,profile);
    if(!axes.length){
      const features=accessoryProfile(option.parts,cards);
      axes.push(...differences(accessories,features));
      if(!axes.length)continue;
      Object.assign(profile,features);
    }
    const item={option,profile,axes},group=groups.findIndex(g=>g.axes.join()===axes.join()&&!differences(g.profile,profile).length);
    if(group<0)groups.push(item);
    else{
      const old=groups[group].option,warningDelta=(option.warnings||[]).length-(old.warnings||[]).length;
      if(warningDelta<0||(!warningDelta&&option.total<old.total))groups[group]=item;
    }
  }
  return groups;
}
module.exports={accessoryProfile,workloadProfile,differences,representatives};
