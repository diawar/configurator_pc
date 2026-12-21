// An offline search lane, independent of task names and expected product models.
const {gpuRankingValue}=require('../performance-evidence.cjs');
module.exports=function search({anchors,cards,index,budget,brand,work,add,tool}){
 const {isCooler}=require('../cooler-load-evidence.cjs');
 const desktop=tool('pc-builder').isDesktopRamFormFactor,power=tool('cpu-cooling-power').cpuCoolingPower;
 const sorted=cards.slice().sort((a,b)=>a.price-b.price||a.skuOver.localeCompare(b.skuOver));
 const cat=(prefix)=>sorted.filter(c=>c.category.startsWith(prefix));
 const cpus=cat('Процессоры'),gpus=cat('Видеокарты'),mem=cat('Оперативная'),air=cat('Кулеры'),used=new Set();
 let attempts=0;
 for(const row of anchors){
 const b=row.parts.map(p=>index.get(p.skuOver)),id=(n)=>b.findIndex(c=>c.category.startsWith(n));
 const ci=id('Процессоры'),gi=id('Видеокарты'),mi=id('Оперативная'),ki=b.findIndex(c=>isCooler(c.category)),board=b[id('Материнские')].specifications;
 if(ki<0)continue;
 // Keep affordable GPU alternatives per measured chip/VRAM, including the original card.
 const gg=new Map();for(const g of gpus)if(gpuRankingValue(g.performance?.gaming)>0&&g.specifications.memoryGB>=(work?row.vram:8)){
 const key=g.specifications.gpu+'/'+g.specifications.memoryGB;if(!gg.has(key))gg.set(key,g);}
 const graphics=work?[b[gi]]:[...new Set([b[gi],...gg.values()])];
 const target=work?row.ram:Math.max(32,row.ram),kits=mem.filter(m=>desktop(m.specifications.formFactor)&&m.specifications.memoryType===board.memoryType).flatMap(m=>[1,2].filter(q=>q<=m.stock&&m.specifications.capacityGB*q>=target).map(q=>({m,q,cost:m.price*q}))).sort((x,y)=>x.cost-y.cost).slice(0,4);
 const orig=b[ci].specifications;
 const candidates=cpus.filter(c=>c.specifications.socket===board.socket&&(!['AMD','Intel'].includes(brand)||c.manufacturer===brand)&&c.specifications.cores>=6&&
 (['cores','threads','totalCacheMB'].some(k=>Number.isFinite(c.specifications[k])&&Number.isFinite(orig[k])&&c.specifications[k]>orig[k])||c.skuOver===b[ci].skuOver));
 const pi=id('Блоки питания'),supplies=cat('Блоки питания'),fit=tool('pc-builder').gpuPowerFit;
 const powerChoices=new Map(graphics.map(g=>{const accepts=p=>require('../psu-policy.cjs').eligible(g.specifications,p.specifications)&&fit(g.specifications.powerConnectors,p.specifications)==='yes';
 return [g,accepts(b[pi])?[b[pi]]:supplies.filter(accepts).slice(0,3)];}));
 const fixed=b.reduce((s,c,i)=>s+([ci,gi,mi,ki].includes(i)?0:c.price*row.parts[i].quantity),0);
 for(const c of candidates){
 const load=power(c.specifications,c.name),coolers=[...new Set([b[ki],...air.filter(k=>k.specifications.mountingSockets?.includes(board.socket)&&k.specifications.tdpW>=load&&k.specifications.fanConnectors?.some(h=>h.current_a>0)).slice(0,6)])];
 for(const g of graphics)for(const {m,q,cost} of kits)for(const cooler of coolers)for(const supply of powerChoices.get(g)){
 if(fixed+supply.price-b[pi].price+c.price+g.price+cost+cooler.price>budget)continue;
 const pp=row.parts.slice();for(const [i,x,n] of [[ci,c,1],[gi,g,1],[mi,m,q],[ki,cooler,1],[pi,supply,1]])pp[i]={skuOver:x.skuOver,quantity:n};
 const key=pp.map(p=>p.skuOver+':'+p.quantity).join('/');if(used.has(key))continue;used.add(key);attempts++;add(pp,'cpu_ram_lane');}
 }
 }
 return attempts;
}
