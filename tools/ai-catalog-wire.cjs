'use strict';
// Compact repeated field names, never products or recorded values. The internal
// catalogue and nomination enums remain normal objects; only transport changes.
function packCatalogInput(input){
 if(!input?.length)return input;
 let first;try{first=JSON.parse(input[0].content);}catch{return input;}
 const hasGroups=Array.isArray(first.directCatalog?.groups),hasCards=Array.isArray(first.poolCards);
 if(!hasGroups&&!hasCards)return input;
 const groups=first.directCatalog?.groups?.map(group=>{
  if(!Array.isArray(group.items))return group;
  const {items,...metadata}=group,columns=[...new Set(items.flatMap(item=>Object.keys(item)))];
  return {...metadata,columns,rows:items.map(item=>columns.map(key=>item[key]??null))};
 });
 const bySku=new Map((first.poolCards||[]).map(c=>[c.skuOver,c]));
 const read=(card,path)=>path.split('.').reduce((v,k)=>v?.[k],card);
 const referenceChanges=changes=>(changes||[]).map(change=>({...change,recordedDifferences:(change.recordedDifferences||[]).map(d=>{
  const a=read(bySku.get(change.selected?.skuOver),d.field),b=read(bySku.get(change.alternative?.skuOver),d.field);
  return a!==undefined&&b!==undefined&&JSON.stringify(a)===JSON.stringify(d.selected)&&JSON.stringify(b)===JSON.stringify(d.alternative)?
   {field:d.field,valuesInPoolCards:true}:d;
 })}));
 if(Array.isArray(first.warningRepairComparisons?.rows)&&!first.warningRepairComparisons.columns){
  const warningTexts=[];
  const rows=first.warningRepairComparisons.rows.map(r=>({...r,removedWarnings:(r.removedWarnings||[]).map(text=>{let i=warningTexts.indexOf(text);if(i<0){i=warningTexts.length;warningTexts.push(text);}return i;}),changes:referenceChanges(r.changes).map(c=>({...c,recordedDifferences:c.recordedDifferences.map(d=>d.valuesInPoolCards===true?d.field:d)}))}));
  const columns=[...new Set(rows.flatMap(r=>Object.keys(r)))];
  first.warningRepairComparisons={...first.warningRepairComparisons,columns,warningTexts,rows:rows.map(r=>columns.map(c=>r[c]??null))};
 }
 if(first.finalComparisonFacts?.alternatives&&!first.finalComparisonFacts.changeTable)first.finalComparisonFacts.alternatives=first.finalComparisonFacts.alternatives.map(a=>({...a,changes:referenceChanges(a.changes)}));
 // The same exact SKU-to-SKU comparison appears in many full alternatives.
 // Share it within this request only. Order and non-identical values survive.
 const comparison=first.finalComparisonFacts;
 if(Array.isArray(comparison?.alternatives)&&!comparison.changeTable){
  const counts=new Map(),ids=new Map(),changeTable=[];
  const keys=comparison.alternatives.map(a=>(a.changes||[]).map(change=>{
   const key=JSON.stringify(change);counts.set(key,(counts.get(key)||0)+1);return key;
  }));
  const alternatives=comparison.alternatives.map((a,i)=>({...a,changes:a.changes.map((change,j)=>{
   const key=keys[i][j];if(counts.get(key)<2)return change;
   if(!ids.has(key)){ids.set(key,changeTable.length);changeTable.push(change);}
   return ids.get(key);
  })}));
  if(changeTable.length){
   const encoded={...comparison,alternatives,changeTable,changeEncoding:'An integer in alternatives[].changes indexes changeTable (zero-based); inline changes use the same format.'};
   if(Buffer.byteLength(JSON.stringify(encoded))<Buffer.byteLength(JSON.stringify(comparison)))first.finalComparisonFacts=encoded;
  }
 }
 if(first.priceResourceComparisons?.columns&&!first.priceResourceComparisons.categoryNames){
  const table=first.priceResourceComparisons,index=table.columns.indexOf('changedCategories'),names=[];
  if(index>=0){table.rows=table.rows.map(row=>row.map((cell,i)=>i===index?cell.map(name=>{let n=names.indexOf(name);if(n<0){n=names.length;names.push(name);}return n;}):cell));table.categoryNames=names;}
 }
 const compactDerived=value=>{
  if(Array.isArray(value))return value.map(compactDerived);
  if(!value||typeof value!=='object')return value;
  const result={...value};
  if(typeof result.profile==='string'&&Array.isArray(result.parts)&&result.parts.every(p=>bySku.has(p.skuOver))&&
   result.profile===require('./ai-allocation-comparison.cjs').optionProfile(result.parts,[...bySku.values()])){
   delete result.profile;result.profileFromParts=true;
  }
  for(const [key,child]of Object.entries(result)){
   if(key==='parts'&&Array.isArray(child)&&child.length&&child.every(p=>p&&typeof p.skuOver==='string'&&Number.isInteger(p.quantity)&&Object.keys(p).every(k=>['skuOver','quantity'].includes(k))))result[key]=child.map(p=>[p.skuOver,p.quantity]);
   else result[key]=compactDerived(child);
  }
  return result;
 };
 const known=new Map((first.poolCards||[]).map(c=>[c.skuOver,JSON.stringify(c)]));
 const tail=input.slice(1).map(turn=>{
  if(turn.role!=='user')return turn;
  let data;try{data=JSON.parse(turn.content);}catch{return turn;}
  if(data.tool!=='details'||!Array.isArray(data.result?.items))return turn;
  const reused=[],items=data.result.items.filter(c=>{
   if(c.detailsUnavailable||known.get(c.skuOver)!==JSON.stringify(c))return true;
   reused.push(c.skuOver);return false;
  });
  return reused.length?{...turn,content:JSON.stringify({...data,result:{...data.result,items,reusedCardSkus:reused}})}:turn;
 });
 const directCatalog=hasGroups?{...first.directCatalog,groups,
  encoding:'Each group uses columns and rows; cells match columns. Null is unknown. All products, exact SKU identities, prices, quantities, names and recorded facts are retained.'}:first.directCatalog;
 const packedFirst={...first,...(directCatalog?{directCatalog}:{}),...(hasCards?{
  transportEncoding:'details.result.reusedCardSkus references EXACT unchanged full cards in poolCards. These are inspected cards, not missing facts. warningRepairComparisons uses columns/rows; removedWarnings cells index warningTexts. String recordedDifferences entries refer to the exact field path in the selected/alternative poolCards. A recordedDifferences entry with valuesInPoolCards:true means its selected/alternative values are at that exact field path in the full poolCards for the change selected/alternative SKU; quantities stay in the change. All values and metadata remain. parts may use [skuOver,quantity] tuples. profileFromParts marks only an exactly recomputable profile: read the full poolCards and quantities; no recorded spec was removed. priceResourceComparisons.changedCategories cells index its categoryNames array.'}:{})};
 return [{...input[0],content:JSON.stringify(compactDerived(packedFirst))},...tail.map(turn=>{try{const content=JSON.stringify(compactDerived(JSON.parse(turn.content)));return content===turn.content?turn:{...turn,content};}catch{return turn;}})];
}
module.exports={packCatalogInput};
