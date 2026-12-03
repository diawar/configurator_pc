'use strict';
const {comparableFactFields,valueAt}=require('./ai-build-decision.cjs');
function resourceSummary(parts,bySku){
    const find=category=>{const p=(parts||[]).find(p=>bySku.get(p.skuOver)?.category===category),c=bySku.get(p?.skuOver);return {p,c,s:c?.specifications||{}};};
    const cpu=find('Процессоры'),gpu=find('Видеокарты'),ram=find('Оперативная память'),ssd=find('Твердотельные диски (SSD)'),board=find('Материнские платы');
    return {board:board.c?.name||null,chipset:board.s.chipset??null,memorySlots:board.s.memorySlots??null,
      freeMemorySlots:Number.isInteger(board.s.memorySlots)&&Number.isInteger(ram.s.moduleCount)?board.s.memorySlots-ram.s.moduleCount*(ram.p.quantity||1):null,
      maxMemoryGB:board.s.maxMemoryGB??null,lan:board.s.lan??null,cpuSku:cpu.p?.skuOver??null,cpu:cpu.c?.name||null,gpu:gpu.s.gpu||null,vramGB:gpu.s.memoryGB??null,
      ramTotalGB:Number.isFinite(ram.s.capacityGB)?ram.s.capacityGB*(ram.p.quantity||1):null,
      ramModules:Number.isFinite(ram.s.moduleCount)?ram.s.moduleCount*(ram.p.quantity||1):null,
      ramMTs:ram.s.speedMTs??null,ramTimings:ram.s.timings??null,ramCasLatencyNs:require('./component-budget.cjs').timings(ram.s).ns?.[0]??null,
      ssdGB:ssd.s.capacityGB??null,ssdInterface:ssd.s.interface??null,ssdTBW:ssd.s.tbw??null};
}

const composition=parts=>JSON.stringify(parts.map(p=>[p.skuOver,p.quantity??1]).sort(([a],[b])=>a.localeCompare(b)));
function changedParts(a,b,map){
 const categories=new Set([...a,...b].map(p=>map.get(p.skuOver)?.category).filter(Boolean));
 return [...categories].flatMap(category=>{
  const x=a.find(p=>map.get(p.skuOver)?.category===category),y=b.find(p=>map.get(p.skuOver)?.category===category);
  if(x?.skuOver===y?.skuOver&&(x?.quantity??1)===(y?.quantity??1))return [];
  const ca=map.get(x?.skuOver),cb=map.get(y?.skuOver);
  return [{category,selected:x||null,alternative:y||null,recordedDifferences:comparableFactFields(ca,cb).map(field=>({field,
   selected:valueAt(ca,field),alternative:valueAt(cb,field)}))}];
 });
}
function selectionComparisonFacts(options,cards,{selectedParts=null,requirements=[]}={}){
 const map=new Map(cards.map(c=>[c.skuOver,c]));
 const current=selectedParts&&options.find(o=>composition(o.parts)===composition(selectedParts));
 const required=new Set(requirements.flatMap(r=>r.optionIds));
 return current?{optionId:current.id,parts:current.parts,total:current.total,warnings:current.warnings||[],resources:resourceSummary(current.parts,map),
  alternatives:options.filter(o=>required.has(o.id)&&o.id!==current.id).map(o=>({optionId:o.id,total:o.total,
   alternativeMinusSelected:o.total-current.total,resources:resourceSummary(o.parts,map),warnings:o.warnings||[],changes:changedParts(current.parts,o.parts,map)})),
  scope:'Facts of the CURRENT final choice and required whole alternatives only. Summary describes this selection. Comparative claims must identify an actually included alternative and match these facts. No inferred quality or speed ranking.'}:null;
}
function warningRepairComparisons(options,cards,{selectedParts=null}={}){
 const map=new Map(cards.map(c=>[c.skuOver,c])),subjects=selectedParts?options.filter(o=>composition(o.parts)===composition(selectedParts)):options;
 const rows=[];
 for(const a of subjects){
  if(!a.warnings?.length)continue;
  const repairs=options.filter(b=>b.id!==a.id&&(b.warnings||[]).every(w=>a.warnings.includes(w))&&a.warnings.some(w=>!(b.warnings||[]).includes(w)))
   .map(b=>({b,changes:changedParts(a.parts,b.parts,map)})).filter(r=>r.changes.length===1).sort((x,y)=>x.b.total-y.b.total);
  const seen=new Set();
  for(const {b,changes} of repairs){
   const removed=a.warnings.filter(w=>!(b.warnings||[]).includes(w)),key=JSON.stringify([removed,changes[0].category]);
   if(seen.has(key))continue;seen.add(key);
   rows.push({optionId:a.id,alternativeId:b.id,alternativeMinusSelected:b.total-a.total,removedWarnings:removed,changes});
  }
 }
 return {rows,scope:'Validated complete options removing warnings without adding any, changing only one category. Price orders examples, not quality. Compare recorded cooling/connector facts and actual task needs; declared TDP/noise from different products are not a shared measurement. AI chooses any retained option or explains a documented competing benefit. No automatic replacements.'};
}
function resourceAllocationMatrix(options,cards){
 const map=new Map(cards.map(c=>[c.skuOver,c]));
 return {columns:['optionId','totalKzt','cpuSku','ramGB','vramGB','ssdGB','ssdInterface','ssdTBW'],rows:options.map(o=>{
  const r=resourceSummary(o.parts,map);return [o.id,o.total,r.cpuSku,r.ramTotalGB,r.vramGB,r.ssdGB,r.ssdInterface,r.ssdTBW];
 }),scope:'All offered complete validated compositions BEFORE choice, not a performance ranking. Compare storage-heavy, memory-heavy and combined RAM/VRAM allocations, including CPU/platform changes. Capacity losses can fund useful gains. Unknown source volume/usage is not a customer requirement.'};
}
module.exports={resourceSummary,changedParts,selectionComparisonFacts,warningRepairComparisons,resourceAllocationMatrix};
