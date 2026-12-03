'use strict';
const {resourceSummary}=require('./ai-comparison-facts.cjs');

// Compare complete, validated allocations. Price proximity is a search target;
// duplicate platforms with equivalent core resources compete on cost.
function budgetAlternatives(options,selectedTotal,ceiling,cards){
  if(!Number.isFinite(ceiling)||selectedTotal>=ceiling*0.95)return [];
  const bySku=cards instanceof Map?cards:new Map(cards.map(c=>[c.skuOver,c]));
  const representatives=new Map();
  for(const option of options){
    if(!(option.total>selectedTotal&&option.total<=ceiling)||!option.parts?.length)continue;
    const r=resourceSummary(option.parts,bySku);
    const cpu=r.cpu?.replace(/\b(?:BOX|OEM)\b/gi,'').trim()||r.cpuSku;
    const key=JSON.stringify([cpu,r.gpu,r.vramGB,r.ramTotalGB,r.ramMTs,r.ssdGB,r.ssdInterface,option.warnings||[]]);
    if(!representatives.has(key)||representatives.get(key).total>option.total)representatives.set(key,option);
  }
  return [...representatives.values()].sort((a,b)=>b.total-a.total).slice(0,2);
}
// Build witnesses from the live catalogue even when the cold hybrid found no
// starting board. Each intermediate/final combination passes the exact validator.
function expandBudgetOptions(catalog,items,base,ceiling){
  if(base.total>=ceiling*.95)return [];
  const cards=new Map();
  for(let i=0;i<items.length;i+=8){
    for(const c of catalog.details({skus:items.slice(i,i+8).map(r=>r.skuOver)}).items)if(c.specifications)cards.set(c.skuOver,c);
  }
  const all=[base];
  let pool=[base];
  for(const category of ['Процессоры','Видеокарты','Твердотельные диски (SSD)','Оперативная память']){
    const slot=base.parts.findIndex(p=>cards.get(p.skuOver)?.category===category);
    if(slot<0)continue;
    const old=cards.get(base.parts[slot].skuOver),q=base.parts[slot].quantity||1;
    const representatives=new Map();
    for(const c of cards.values()){
      if(c.category!==category||c.skuOver===old.skuOver)continue;
      const s=c.specifications,o=old.specifications;
      let key;
      if(category==='Процессоры'){
        if(s.socket!==o.socket||s.cores<o.cores)continue;
        key=c.name.replace(/\b(?:BOX|OEM)\b/gi,'').trim();
      }else if(category==='Видеокарты'){
        if(!s.gpu||s.gpu===o.gpu||s.memoryGB<o.memoryGB)continue;
        key=[s.gpu,s.memoryGB].join('/');
      }else if(category==='Оперативная память'){
        if(s.memoryType!==o.memoryType||!(s.capacityGB>o.capacityGB||s.capacityGB===o.capacityGB&&s.speedMTs>o.speedMTs))continue;
        key=[s.capacityGB,s.speedMTs,s.moduleCount].join('/');
      }else{
        if(!(s.capacityGB>o.capacityGB*1.024)||!/nvme/i.test(s.interface))continue;
        key=Math.round(s.capacityGB/1000);
      }
      if(!representatives.has(key)||representatives.get(key).price>c.price)representatives.set(key,c);
    }
    const next=[];
    for(const row of pool)for(const c of representatives.values()){
      const price=row.total+(c.price-old.price)*q;
      if(price>ceiling)continue;
      const parts=row.parts.map((p,i)=>i===slot?{skuOver:c.skuOver,quantity:q}:p);
      const checked=catalog.validate({snapshotId:catalog.snapshotId,parts});
      if(checked.ok)next.push({parts,total:checked.total,warnings:checked.warnings,source:'budget_catalogue'});
    }
    next.sort((a,b)=>a.total-b.total);
    all.push(...next);
    const combined=[...pool,...next];
    if(combined.length>12){
      combined.sort((a,b)=>a.total-b.total);
      pool=[base,...Array.from({length:11},(_,i)=>combined[Math.round(i*(combined.length-1)/10)])];
    }else pool=combined;
  }
  const selected=resourceSummary(base.parts,cards);
  const near=budgetAlternatives(all,base.total,ceiling,cards);
  // Include an allocation improving the CPU while retaining GPU, RAM and
  // storage. Extra cores/cache are evidence for comparison, not a game ranking.
  const cpu=cards.get(selected.cpuSku)?.specifications;
  const balanced=all.filter(o=>{
    if(!cpu||o.total<ceiling*.85||o.total<=base.total)return false;
    const r=resourceSummary(o.parts,cards),c=cards.get(r.cpuSku)?.specifications;
    return c&&r.cpuSku!==selected.cpuSku&&r.gpu===selected.gpu&&r.vramGB>=selected.vramGB&&
      r.ramTotalGB>=selected.ramTotalGB&&r.ssdGB>=selected.ssdGB&&
      ((Number.isFinite(cpu.totalCacheMB)&&c.totalCacheMB>cpu.totalCacheMB)||(Number.isFinite(cpu.cores)&&c.cores>cpu.cores));
  });
  const cpuAlternative=budgetAlternatives(balanced,base.total,ceiling,cards)[0];
  if(cpuAlternative&&!near.includes(cpuAlternative))near.push(cpuAlternative);
  return near.map((o,i)=>({...o,id:'target'+i,
    profile:require('./ai-allocation-comparison.cjs').optionProfile(o.parts,cards)}));
}
function wrongWholeBuildDelta(reason,delta){
  // Only match an explicit price difference attributed to the whole alternative.
  // A unit price or a component-level premium can legitimately differ.
  const match=/(?:^|[.!?]\s+)(?:альтернатива|вариант|альтернативная сборка)\s+(?:с [^.!?;]{1,125}?\s+)?(?:стоит\s+)?на\s+([\d][\d\s]*)\s*(?:₸|тенге)\s+(дороже|дешевле)/iu.exec(reason);
  if(!match)return false;
  const claimed=Number(match[1].replace(/\s/g,''))*(match[2].toLowerCase()==='дороже'?1:-1);
  return claimed!==delta;
}
module.exports={budgetAlternatives,expandBudgetOptions,wrongWholeBuildDelta};
