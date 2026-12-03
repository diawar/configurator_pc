'use strict';
const {cpuModel}=require('../model-identity.cjs');
const {cpuUpgradeEvidence}=require('../performance-evidence.cjs');

function preferFasterCpu(rows){
 const groups=new Map(),models=new Map();
 const model=row=>{
  if(!models.has(row.cpuSku))models.set(row.cpuSku,cpuModel(row.cpu));
  return models.get(row.cpuSku);
 };
 const fixed=r=>JSON.stringify(r.parts.filter(p=>p.skuOver!==r.cpuSku&&p.skuOver!==r.coolerSku).map(p=>[p.skuOver,p.quantity]).sort());
 for(const row of rows){
  if(!row.cpuSku)continue;
  const key=fixed(row), group=groups.get(key)||[];
  group.push({row,model:model(row),gaming:row.cpuEvidence});
  groups.set(key,group);
 }
 return row=>{
  if(!row.cpuSku)return row;
  const baseline={model:model(row),gaming:row.cpuEvidence};
  let best=row,gain=0;
  for(const option of groups.get(fixed(row))||[]){
   if(option.row.total>row.total||option.row.w>row.w||row.cpuSku===option.row.cpuSku)continue;
   const comparison=cpuUpgradeEvidence(baseline,option,{gaming:true});
   if(comparison&&(comparison.gain>gain||comparison.gain===gain&&option.row.total<best.total)){
    best=option.row; gain=comparison.gain;
   }
  }
  return best;
 };
}
// Quotations with identical CPU/GPU and reported core resources compete on price.
// Budget proximity applies to the primary offer, never to feasibility/minimum search.
function primary(rows,budget,office){
 const groups=new Map;
 for(const r of rows){if(r.total>budget||(!office&&r.bus!=='nvme')||(office&&r.gpu))continue;
 const k=JSON.stringify([r.cpu,r.gpu,r.vram,r.ram,r.ssd,r.bus,r.w]);
 if(!groups.has(k)||groups.get(k).total>r.total)groups.set(k,r);}
 const options=[...groups.values()];if(!options.length)return null;
 const clean=options.filter(r=>!r.w),pool=clean.length?clean:options;
 const maxPrice=Math.max(...pool.map(r=>r.total)),band=pool.filter(r=>r.total>=Math.min(.95*budget,maxPrice));
 if(!office)return require('./platform-choice.cjs').choose(band,{work:false})?.row||null;
 const compare=(a,b)=>{const pairs=office?[[a.cores,b.cores],[a.ram,b.ram],[a.ssd,b.ssd]]:[[a.g,b.g],[a.vram,b.vram],[a.cores,b.cores],[a.ram,b.ram],[a.ssd,b.ssd]];
 for(const [x,y] of pairs)if(Number.isFinite(x)&&Number.isFinite(y)&&x!==y)return y-x;
 return a.total-b.total;};
 return band.sort(compare)[0];}
function expandOffice({seeds,cards,cat,budget}){
 const index=new Map(cards.map(c=>[c.skuOver,c])),group=n=>cards.filter(c=>c.category.startsWith(n)),map=new Map;
 for(const seed of seeds){if(!seed||seed.total>budget)continue;
 const parts=seed.parts,original=parts.map(p=>index.get(p.skuOver)),pos=n=>original.findIndex(c=>c.category.startsWith(n)),cpu=pos('Процессоры'),ram=pos('Оперативная'),ssd=pos('Твердотельные'),board=original[pos('Материнские')].specifications;
 const fixed=parts.filter((p,i)=>![cpu,ram,ssd].includes(i)&&!original[i].category.startsWith('Видеокарты'));
 const fixedPrice=fixed.reduce((t,p)=>t+index.get(p.skuOver).price*p.quantity,0);
 const cheapest=(a,key)=>[...new Map(a.slice().sort((a,b)=>b.price-a.price).map(c=>[key(c),c])).values()];
 const drives=cheapest(group('Твердотельные').filter(c=>/nvme/i.test(c.specifications.interface)&&c.specifications.capacityGB>=500),c=>c.specifications.capacityGB);
 const kits=require('../ram-timing-options.cjs').timingPool(group('Оперативная').filter(c=>c.specifications.memoryType===board.memoryType&&/^(U?DIMM)$/i.test(c.specifications.formFactor)&&c.specifications.capacityGB>=8).sort((a,b)=>a.price-b.price));
 for(const c of group('Процессоры').filter(c=>c.specifications.integratedGraphics===true&&c.specifications.socket===board.socket&&c.specifications.cores>=4))
 for(const m of kits)for(const q of [1,2])for(const d of drives){const total=fixedPrice+c.price+m.price*q+d.price;if(total>budget||q>m.stock)continue;
 const pp=[...fixed,{skuOver:c.skuOver,quantity:1},{skuOver:m.skuOver,quantity:q},{skuOver:d.skuOver,quantity:1}];
 const k=[c.skuOver,m.specifications.capacityGB*q,d.specifications.capacityGB].join('/'),old=map.get(k);if(old&&!old.w&&old.total<=total)continue;
 const v=cat.validate({snapshotId:cat.snapshotId,parts:pp});if(!v.ok||old&&old.w<=v.warnings.length&&old.total<=total)continue;
 map.set(k,{total:v.total,parts:pp,w:v.warnings.length,cores:c.specifications.cores,cpu:c.name,gpu:null,ram:m.specifications.capacityGB*q,ssd:d.specifications.capacityGB,bus:'nvme',drive:d.name});}}
 return [...map.values()];}
module.exports={primary,expandOffice,preferFasterCpu};
