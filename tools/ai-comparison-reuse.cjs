'use strict';
// One immutable catalogue/request per planner run. A previously approved
// relative argument may survive a common auxiliary change only if the auditor
// explicitly certified that independence. Full builds are still validated.
const auxiliaries=new Set(['Корпуса','Блоки питания','Кулеры для процессоров','Системы водяного / жидкостного охлаждения (СЖО)']);
function comparisonKeys(selected,alternative,cards){
 const list=parts=>parts.map(p=>[p.skuOver,p.quantity??1]).sort(([a],[b])=>a.localeCompare(b));
 const a=list(selected.parts),b=list(alternative.parts);
 const warnings=[...(selected.warnings||[])].sort(),otherWarnings=[...(alternative.warnings||[])].sort();
 const delta=alternative.total-selected.total;
 const exact=JSON.stringify([a,b,selected.total,alternative.total,warnings,otherWarnings]);
 const shared=new Set(a.filter(([sku,n])=>auxiliaries.has(cards.get(sku)?.category)&&b.some(([other,m])=>sku===other&&m===n)).map(([sku])=>sku));
 const normalized=parts=>parts.map(([sku,n])=>shared.has(sku)?['shared:'+cards.get(sku).category,n]:[sku,n]).sort(([x],[y])=>x.localeCompare(y));
 return [exact,JSON.stringify([normalized(a),normalized(b),delta,warnings,otherWarnings])];
}
module.exports={comparisonKeys};
