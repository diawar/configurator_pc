'use strict';

// Only recorded product properties participate. The model cannot supply code,
// relax compatibility constraints or change prices through a preference.
const metrics={
  deskArea:s=>s.widthMm>0&&s.depthMm>0?s.widthMm*s.depthMm:null,
  volume:s=>metrics.deskArea(s)&&s.heightMm>0?metrics.deskArea(s)*s.heightMm:null,
  widthMm:s=>s.widthMm,depthMm:s=>s.depthMm,heightMm:s=>s.heightMm,
  panoramic:s=>s.frontPanel&&s.sidePanel?Number(!(s.frontPanel==='Стекло'&&s.sidePanel==='Стекло')):null,
  mesh:s=>s.frontPanel?Number(s.frontPanel!=='Сетка'):null,
  argb:s=>s.preinstalledFans?Number(!/a[ -]?rgb|аргб/iu.test(s.preinstalledFans)):null,
  noiseDba:s=>s.noiseDba??s.cybeneticsNoise230VDba,
  capacityGB:s=>-s.capacityGB,memoryGB:s=>-s.memoryGB,tbw:s=>-s.tbw,
  ratedPowerW:s=>-s.ratedPowerW,maxGpuLengthMm:s=>-s.maxGpuLengthMm
};
const schema={type:'array',maxItems:5,items:{type:'string',enum:Object.keys(metrics)}};
function normalize(keys){
  return [...new Set(Array.isArray(keys)?keys.filter(k=>typeof k==='string'&&Object.hasOwn(metrics,k)):[])].slice(0,5);
}
function priorities(request){
  const keys=normalize(request.rankBy);
  const text=String(request.tasks||'').toLowerCase();
  if(keys.includes('volume')&&!keys.includes('deskArea')&&/места на столе/u.test(text))
    keys.splice(keys.indexOf('volume'),0,'deskArea');
  // Also handle existing sessions and local builds without structured dialogue.
  if(!keys.some(k=>['deskArea','volume','widthMm','depthMm','heightMm'].includes(k))&&
    !/(?:не нужен|не нужна|не важн|не требу|без ограничений|не обязательно|не хочу|не нужны|не принципиал)|компактн\S* (?:не|больше не)/u.test(text)){
    if(/(?:мало|меньше|немного|минимум|не занимает много|не занимал много)\s+места\s+на\s+столе|маленьк\S* стол|компактн\S* на столе/u.test(text))keys.unshift('deskArea');
    else if(/(?:маленьк|небольш|компактн|миниатюрн)\S*\s+(?:компьютер|корпус|пк|системн|сборк)|компактност/u.test(text))keys.unshift('volume');
  }
  return keys;
}
function rank(keys,spec){
  return keys.map(k=>{
    const value=metrics[k](spec);
    return Number.isFinite(value)&&(value!==0||['panoramic','mesh','argb'].includes(k))?value:Infinity;
  });
}
function compare(a,b){
  for(let i=0;i<a.length;i++)if(a[i]!==b[i])return a[i]-b[i];
  return 0;
}
function casePriority(request){
  const keys=priorities(request).filter(k=>['deskArea','volume','widthMm','depthMm','heightMm','panoramic','mesh','argb','maxGpuLengthMm'].includes(k));
  if(!keys.length)return null;
  if(keys.includes('deskArea')&&!keys.includes('volume'))keys.push('volume');
  return {keys,measure:s=>rank(keys,s),compare};
}
module.exports={schema,normalize,priorities,casePriority,rank,compare};
