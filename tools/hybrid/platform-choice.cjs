'use strict';
const {workloadGraphicsOption}=require('./hardware-pool.cjs');
const {getBenchmarkData}=require('../performance-evidence.cjs');
const generation=new Map([['AM4',['AMD',1]],['AM5',['AMD',2]],['LGA1700',['Intel',1]],['LGA1851',['Intel',2]]]);

function measuredGamingPlatform(rows,anchor){
 const cohort=getBenchmarkData().computerbase.cpu;
 if(!cohort||!anchor?.gpu)return null;
 const comparable=rows.filter(r=>r.gpu===anchor.gpu&&r.vram===anchor.vram&&r.w<=anchor.w&&
  r.cpuEvidence?.url===cohort.url&&r.cpuEvidence.metric===cohort.metric&&r.cpuEvidence.referenceFps>0);
 if(new Set(comparable.map(r=>r.cpuEvidence.model)).size<2)return null;
 return comparable.sort((a,b)=>b.cpuEvidence.referenceFps-a.cpuEvidence.referenceFps||a.total-b.total)[0];
}

function choose(rows,{work,office=false,recommendedVramGB=0,prioritizeMeasuredGpu=false}){
 let group=rows.filter(r=>office||r.bus==='nvme');
 if(!group.length)return null; // No silent SATA fallback in gaming/work.
 const max=fn=>{const values=group.map(fn);if(values.every(Number.isFinite)){const top=Math.max(...values);group=group.filter(r=>fn(r)===top);}};
 if(work&&recommendedVramGB)max(r=>+(r.vram>=recommendedVramGB));
 max(r=>+(r.ram>=(work?64:32)));
 if(work&&prioritizeMeasuredGpu){
  const fewestWarnings=Math.min(...group.map(r=>r.w));
  const comparable=group.filter(r=>r.w===fewestWarnings);
  const measured=workloadGraphicsOption(comparable);
  if(measured)group=comparable.filter(r=>r.gpu===measured.gpu&&r.vram===measured.vram);
 }
 if(work){max(r=>Math.min(4,Math.round(r.ssd/1000)));max(r=>r.cores);}
 else {
  const known=group.map(r=>r.gEvidence);
  if(known.every(e=>e?.url&&e.url===known[0].url&&e.metric===known[0].metric))max(r=>r.g);
  max(r=>Number.isFinite(r.cores)?Math.min(8,r.cores):null);
  max(r=>Number.isFinite(r.threads)?Math.min(16,r.threads):null);
 }
 max(r=>-r.w);
 // Only eliminate a CPU by a recorded CPU comparison when every contender has
 // the same measurement context. Missing fields remain unknown, never zero.
 if(!work){const e=group[0].cpuEvidence;if(e&&group.every(r=>r.cpuEvidence?.url===e.url&&r.cpuEvidence?.metric===e.metric))max(r=>r.cpuEvidence.referenceFps);}
 const min=Math.min(...group.map(r=>r.total));// Price proximity only breaks a tie between comparable socket generations.
 const within=group.length;
 group=group.filter(r=>!group.some(o=>{const a=generation.get(r.socket),b=generation.get(o.socket);return Math.max(r.total,o.total)<=Math.min(r.total,o.total)*1.01&&a&&b&&a[0]===b[0]&&b[1]>a[1]&&o.ram>=r.ram&&o.ssd>=r.ssd&&o.vram>=r.vram&&o.cores>=r.cores&&o.gpu===r.gpu;}));
 return {row:group.sort((a,b)=>a.total-b.total)[0],min,within};
}
module.exports={choose,measuredGamingPlatform};
