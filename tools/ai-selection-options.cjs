'use strict';
// Constraint enumeration ONLY over SKUs explicitly nominated by the AI.
// No catalogue discovery, component scores, automatic publication or defaults.
const {m2MountFit,motherboardCaseFit,isDesktopRamFormFactor}=require('./pc-builder.cjs');
const {platformCpuFit}=require('./platform-cpu-fit.cjs');
const {requiresDiscreteGpu}=require('./workload-profile.cjs');
function selectionOptions(catalog,cards,{minimumEstimate=false,maxChecks=12000,limit=96}={}){
 const request=catalog.customerRequest(),ceiling=Math.min(request.budget,request.partPreferences?.maxTotal||Infinity);
 const groups=new Map();
 for(const card of cards){if(!card?.specifications||!Number.isFinite(card.price))continue;
  if(request.partPreferences?.skus?.[card.category]&&request.partPreferences.skus[card.category]!==card.skuOver)continue;
  const category=['Кулеры для процессоров','Системы водяного / жидкостного охлаждения (СЖО)'].includes(card.category)?'CPU cooling':card.category;
  if(!groups.has(category))groups.set(category,[]);groups.get(category).push(card);
 }
 const required=['Процессоры','Материнские платы','Оперативная память','CPU cooling','Видеокарты','Твердотельные диски (SSD)','Блоки питания','Корпуса'];
 if(!requiresDiscreteGpu(request.purpose,request.partPreferences,request.tasks))required.splice(required.indexOf('Видеокарты'),1);
 const missing=required.filter(c=>!groups.get(c)?.length);if(missing.length)return {options:[],missing,checks:0,truncated:false};
 const categories=[...required,...['Видеокарты','Жесткие диски 3.5" (для ПК)','Охлаждение для корпусов ПК'].filter(c=>!required.includes(c)&&groups.has(c))];
 const choices=categories.map(category=>{
  const options=[];if(!required.includes(category))options.push(null);
  for(const card of groups.get(category)||[]){
   const max=category==='Оперативная память'?2:category==='Охлаждение для корпусов ПК'?4:1;
   for(let quantity=1;quantity<=Math.min(max,card.stock||1);quantity++)options.push({card,quantity,cost:card.price*quantity});
  }
  return options;
 });
 const floor=choices.map(rows=>Math.min(...rows.map(r=>r?.cost||0)));
 const categoryMinimums=Object.fromEntries(categories.map((c,i)=>[c,floor[i]]));
 const optimisticTotal=floor.reduce((a,b)=>a+b,0),cheaperCandidates=[];
 if(!minimumEstimate&&optimisticTotal>ceiling)for(const category of required){
  const cap=categoryMinimums[category];
  for(const actual of category==='CPU cooling'?['Кулеры для процессоров','Системы водяного / жидкостного охлаждения (СЖО)']:[category]){
   for(let offset=0;offset<240;offset+=40){const page=catalog.search({category:actual,maxPrice:Math.max(0,cap-0.01),limit:40,offset,sort:'price_asc'});
    cheaperCandidates.push(...page.items.map(c=>({skuOver:c.skuOver,category:actual,price:c.price,currentNominatedMinimum:cap})));if(page.nextOffset===null)break;
   }
  }
 }
 let checks=0,truncated=false,assigned=null;const feasible=[],rejections=new Map(),rejectionExamples=[],exampleKeys=new Set(),exampleCounts=new Map();
 function visit(index,selected,cost){
  if(checks>=maxChecks){truncated=true;return;}
  if(!minimumEstimate&&cost+floor.slice(index).reduce((a,b)=>a+b,0)>ceiling)return;
  if(index===categories.length){
   checks++;const parts=selected.map(({card,quantity})=>({skuOver:card.skuOver,quantity}));
   const report=catalog.validate({snapshotId:catalog.snapshotId,parts});
   if(report.ok)feasible.push({parts,total:report.total,warnings:report.warnings||[]});
   else for(const [kind,rows]of [['violation',report.violations||[]],['unknown',report.unknowns||[]]])for(const row of rows){
    rejections.set(row.code,(rejections.get(row.code)||0)+1);
    const context=row.context||{parts};
    const key=JSON.stringify([kind,row.code,context]);
    if(rejectionExamples.length<10&&(exampleCounts.get(row.code)||0)<2&&!exampleKeys.has(key)){
      exampleKeys.add(key);exampleCounts.set(row.code,(exampleCounts.get(row.code)||0)+1);
      rejectionExamples.push({kind,code:row.code,detail:row.detail,parts,context});
    }
   }
   return;
  }
  for(const option of assigned?[assigned[index]]:choices[index]){
   if(!option){visit(index+1,selected,cost);continue;}
   const {card,quantity}=option,s=card.specifications;
   const cpuCard=selected.find(r=>r.card.category==='Процессоры')?.card;
   const cpu=cpuCard?.specifications;
   const board=selected.find(r=>r.card.category==='Материнские платы')?.card.specifications;
   if(card.category==='Материнские платы'&&cpu?.socket&&s.socket&&cpu.socket!==s.socket)continue;
   if(card.category==='Материнские платы'&&cpuCard&&!platformCpuFit(cpuCard.name,s)){rejections.set('cpu_chipset_unsupported',(rejections.get('cpu_chipset_unsupported')||0)+1);continue;}
   if(categories[index]==='CPU cooling'&&cpu?.socket&&Array.isArray(s.mountingSockets)&&s.mountingSockets.length&&!s.mountingSockets.includes(cpu.socket)){
    rejections.set('cooling_mismatch',(rejections.get('cooling_mismatch')||0)+1);continue;
   }
   if(card.category==='Оперативная память'&&board){
    if(s.memoryType&&board.memoryType&&s.memoryType!==board.memoryType)continue;
    if(s.formFactor&&!isDesktopRamFormFactor(s.formFactor))continue;
    if(Number.isInteger(s.moduleCount)&&Number.isInteger(board.memorySlots)&&s.moduleCount*quantity>board.memorySlots)continue;
    if(Number.isFinite(s.capacityGB)&&Number.isFinite(board.maxMemoryGB)&&s.capacityGB*quantity>board.maxMemoryGB)continue;
    if(Number.isFinite(s.capacityGB)&&s.capacityGB*quantity<(request.requirements?.minMemoryGB||(request.purpose==='Для игр'?16:0)))continue;
   }
   if(card.category==='Твердотельные диски (SSD)'&&Number.isFinite(s.capacityGB)&&s.capacityGB<(request.requirements?.minSsdGB||(request.purpose==='Для игр'?1000:0)))continue;
   if(card.category==='Твердотельные диски (SSD)'&&board&&/m[.]2/i.test(s.formFactor||'')&&m2MountFit(board,s)==='no'){rejections.set('m2_mount',(rejections.get('m2_mount')||0)+1);continue;}
   if(card.category==='Корпуса'&&board&&motherboardCaseFit(board,s)==='no')continue;
   visit(index+1,[...selected,option],cost+option.cost);
   if(truncated)break;
  }
 }
 // Spread a bounded sample across the entire Cartesian pool. A depth-first
 // prefix could spend every check on the first CPU/board and hide other builds.
 const combinations=choices.reduce((n,rows)=>n*rows.length,1);
 const gcd=(a,b)=>{while(b){const r=a%b;a=b;b=r;}return a;};
 let stride=Math.max(1,Math.floor(combinations*0.61803398875));
 while(gcd(stride,combinations)!==1)stride++;
 let cursor=0,attempts=0;const attemptLimit=Math.min(combinations,maxChecks*8);
 for(;attempts<attemptLimit&&checks<maxChecks;attempts++){
  let value=cursor;assigned=new Array(choices.length);
  for(let i=choices.length-1;i>=0;i--){assigned[i]=choices[i][value%choices[i].length];value=Math.floor(value/choices[i].length);}
  visit(0,[],0);cursor=(cursor+stride)%combinations;
 }
 truncated ||=attempts<combinations;
 feasible.sort((a,b)=>(minimumEstimate?a.total-b.total:b.total-a.total)||JSON.stringify(a.parts).localeCompare(JSON.stringify(b.parts)));
 // Retain varied CPU/GPU/RAM allocations before filling additional cases/PSUs.
 const byCore=new Map(),picked=[],rest=[];
 for(const row of feasible){const signature=row.parts.filter(p=>cards.some(c=>c.skuOver===p.skuOver&&['Процессоры','Видеокарты','Оперативная память'].includes(c.category))).map(p=>[p.skuOver,p.quantity]);
  const key=JSON.stringify(signature);if(!byCore.has(key))byCore.set(key,[]);byCore.get(key).push(row);}
 for(const rows of byCore.values()){
  const retained=new Set([rows[0],rows.at(-1)]);
  const warnings=new Set([...retained].map(r=>JSON.stringify(r.warnings)));
  for(const row of rows)if(!warnings.has(JSON.stringify(row.warnings))){retained.add(row);warnings.add(JSON.stringify(row.warnings));}
  picked.push(...retained);rest.push(...rows.filter(r=>!retained.has(r)));
 }
 // Preserve cross-resource witnesses BEFORE auxiliary price variants can fill
 // the transport limit. Maxima are sampling boundaries, never quality scores.
 const {resources}=require('./ai-joint-investigation.cjs'),map=new Map(cards.map(c=>[c.skuOver,c]));
 const values=row=>{const r=resources(row.parts,map);return [r.ram.capacityGB,r.gpu.memoryGB??0,r.ssd.capacityGB];};
 const bands=[new Map(),new Map(),new Map()];
 for(const row of feasible){const v=values(row);if(!v.every(Number.isFinite))continue;
  for(let target=0;target<3;target++){
   const key=JSON.stringify(v.filter((_,i)=>i!==target)),old=bands[target].get(key),ov=old&&values(old);
   if(!old||v[target]>ov[target]||v[target]===ov[target]&&row.total<old.total)bands[target].set(key,row);
  }
 }
 const witnesses=minimumEstimate?[]:[...new Set(bands.flatMap(b=>[...b.values()]))],ordered=[...new Set([...witnesses,...picked,...rest])];
 const options=ordered.slice(0,limit).map((r,i)=>({id:'b'+(i+1),...r,profile:require('./ai-allocation-comparison.cjs').optionProfile(r.parts,cards)}));
 return {options,missing,checks,attempts,combinations,categoryMinimums,optimisticTotal,budgetShortfall:Math.max(0,optimisticTotal-ceiling),cheaperCandidates,feasibleCount:feasible.length,truncated,rejections:Object.fromEntries(rejections),...(!options.length?{rejectionExamples}:{}),
  scope:'Only AI-nominated SKUs, RAM quantities 1..2 whole kits and optional fans 1..4. Deterministic distributed sample across all category choices, bounded exact checks and at most eight sampled tuples per check budget. No quality ranking. Retain RAM/VRAM/SSD pair-capacity witnesses before auxiliary variants, then varied CPU/GPU/RAM prices and warning sets. Boundary capacities are sampling axes, never performance scores. Price order is not quality order; AI chooses, nothing is selected or published automatically.'};
}
module.exports={selectionOptions};
