'use strict';
const {cpuCoolingPower}=require('./cpu-cooling-power.cjs');
const identity=s=>String(s||'').replace(/^(?:Intel|AMD|Noctua)\s+/i,'').replace(/\s+(?:OEM|BOX|TRAY)\s*$/i,'').toLowerCase().replace(/[^a-z0-9]/g,'');
const positive=n=>typeof n==='number'&&Number.isFinite(n)&&n>0;
const reservePercent=15;
const official=(url,brand)=>{
 try {const u=new URL(url),root=u.hostname.toLowerCase().split('.').slice(-2)[0];
  return u.protocol==='https:'&&!u.username&&!u.password&&identity(root)===identity(brand);
 } catch {return false;}
};
function coolerThermalFit(cooler,cpu,{cpuModel='',coolerModel='',coolerManufacturer='',now=Date.now()}={}){
 const power=cpuCoolingPower(cpu,cpuModel);
 if(!positive(power))return {fit:'review',reason:'cpu_power_unknown'};
 const peak=positive(cpu?.pptW)?cpu.pptW:positive(cpu?.maxTurboPowerW)?cpu.maxTurboPowerW:null;
 const kind=positive(cpu?.pptW)?'ppt':'mtp';
 const rows=Array.isArray(cooler?.officialCpuSupport)?cooler.officialCpuSupport:[];
 const matches=rows.filter(r=>r&&identity(r.cpu)===identity(cpuModel)&&identity(r.cooler)===identity(coolerModel)&&
  identity(r.manufacturer)===identity(coolerManufacturer)&&String(r.socket).toUpperCase().replace(/\s/g,'')===String(cpu.socket).toUpperCase().replace(/\s/g,''));
 if(matches.length!==1){
  if(positive(cooler?.tdpW))return {fit:cooler.tdpW>=power?'yes':'no',basis:'watts',cpuPowerW:power};
  return {fit:'review',reason:peak?'exact_manufacturer_pair_missing':'cpu_mtp_ppt_unknown',cpuPowerW:power};
 }
 const r=matches[0],age=(now-Date.parse(r.checkedAt+'T00:00:00Z'))/86400000;
 if(!identity(cpuModel)||!identity(coolerModel)||!identity(coolerManufacturer)||!official(r.sourceUrl,coolerManufacturer)||
    !official(r.powerSourceUrl,kind==='mtp'?'Intel':'AMD')||!Number.isFinite(age)||age<0||age>365||
    r.powerKind!==kind||!positive(r.cpuPowerW)||(peak&&peak>r.cpuPowerW))
  return {fit:'review',reason:'manufacturer_pair_power_or_source_changed',cpuPowerW:power};
 if(r.performance==='unsupported'||r.mounting==='unsupported')return {fit:'no',basis:'official_pair',cpuPowerW:power};
 if(positive(cooler?.tdpW))return {fit:cooler.tdpW>=power?'yes':'no',basis:'watts',cpuPowerW:power};
 if(!peak)return {fit:'review',reason:'cpu_mtp_ppt_unknown',cpuPowerW:power};
 if(r.mounting!=='included'||!['best','medium','low'].includes(r.performance))
  return {fit:'review',reason:'manufacturer_pair_restrictions',cpuPowerW:power};
 return {fit:'yes',basis:'official_pair',cpuPowerW:power,performance:r.performance,sourceUrl:r.sourceUrl,
  limitation:'Manufacturer CPU-specific assessment at factory MTP/PPT limits; not a watt rating or a guarantee of maximum Turbo frequency.'};
}
function supportSummary(rows){
 if(!Array.isArray(rows))return null;
 return {pairCount:rows.length,sample:rows.slice(0,8).map(r=>({cpu:r.cpu,socket:r.socket,performance:r.performance,powerKind:r.powerKind,cpuPowerW:r.cpuPowerW})),omittedPairs:Math.max(0,rows.length-8),note:'Summary only. Inspect full card and validate the exact CPU/cooler pair; unlisted CPUs are not declared unsupported.'};
}
function coolingReserve(cooler,thermal,test=cooler.loadTest){
 const cpuPowerW=thermal.cpuPowerW;
 if(thermal.fit!=='yes'||!positive(cpuPowerW))return null;
 const requiredW=cpuPowerW+Math.ceil(cpuPowerW*reservePercent/100);
 const ratingW=positive(cooler.tdpW)?cooler.tdpW:null;
 const testedW=test?.cyclesMinutes>0&&test.watts>=requiredW?test.watts:null;
 const officialHeadroom=thermal.basis==='official_pair'&&thermal.performance==='best';
 const basis=testedW?'load_test':officialHeadroom?'official_headroom':ratingW>=requiredW?'rated_capacity':null;
 return {basis,cpuPowerW,requiredW,ratingW,testedW,...(testedW?{test}:{}),
  ...(officialHeadroom?{sourceUrl:thermal.sourceUrl}:{})};
}
module.exports={coolerThermalFit,coolingReserve,reservePercent,supportSummary};
