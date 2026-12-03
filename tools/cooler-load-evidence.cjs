'use strict';

const {cpuCoolingPower}=require('./cpu-cooling-power.cjs');
const air='Кулеры для процессоров';
const liquid='Системы водяного / жидкостного охлаждения (СЖО)';
const isCooler=category=>category===air||category===liquid;

// Use exact catalogue manufacturer/model pairs. Fan, radiator and mounting revisions matter.
const pairedTest={cpu:'i5-12600K',method:'Prime95 Small FFTs, no AVX, 2 × 13–14 min',watts:193,
  cyclesMinutes:13,source:'https://3dnews.ru/1076988/obzor-id-cooling-se224xts-black'};
const tests=new Map([
  ['deepcool|r-le360pro-bkammc-g-1',{cpu:'i7-11700',method:'OCCT, custom pump/fan curve; duration unspecified',watts:184,peakC:75,
    source:'https://club.dns-shop.ru/review/t-106-sistemyi-jidkostnogo-ohlajdeniya-sjo/156818-obzor-sistemyi-ohlajdeniya-deepcool-le360-pro/'}],
  ['id-cooling|se-224-xts black',{...pairedTest,atMaxFanDba:48.6,coolerAtSameLoadThan:'SE-224-XT Basic',comparison:'At ~160 W similar temperatures to SE-224-XT Basic. At >193 W and maximum fan speeds up to 4 C cooler and 3.8 dBA quieter than Basic.'}],
  ['id-cooling|se-224-xt basic',{...pairedTest,atMaxFanDba:52.4,model:'SE-224-XT Basic'}],
  ['ocypus|delta-a40-bk1aawn00s-gl',{cpu:'i5-11400',method:'Prime95',watts:127,peakC:95,
    source:'https://club.dns-shop.ru/review/t-105-kuleryi-dlya-protsessorov/161575-obzor-protsessornogo-kulera-ocypus-delta-a40-se-argb/'}],
  ['deepcool|r-ag300-bkammg2',{cpu:'i5-14600K',method:'Prime95',watts:110,peakC:96,
    source:'https://club.dns-shop.ru/review/t-105-kuleryi-dlya-protsessorov/174079-obzor-protsessornogo-kulera-deepcool-ag300-g2/'}]
]);
function loadTest(brand,model){
  const key=[brand,model].map(s=>String(s||'').trim().toLowerCase()).join('|');
  const result=tests.get(key);
  return result&&{...result};
}
function prolongedLoad(request){
  return request?.partPreferences?.workloadProfile?.tasks?.some(t=>t.operation==='cpu_render'||t.application==='premiere')||
    /premiere|видеомонтаж|cpu[ -]render|рендеринг на процессоре/iu.test(request?.tasks||'');
}
function coversLoad(cooler,power){
  const test=cooler?.specifications?.loadTest;
  return power>0&&test?.cyclesMinutes>0&&test.watts>=power;
}
function evidenceChoice(basic,other,power,seekLoadCoverage=true){
  if(!coversLoad(other,power))return false;
  const a=basic.specifications.loadTest,b=other.specifications.loadTest;
  if(!coversLoad(basic,power))return seekLoadCoverage;
  // Only compare noise at this tested operating point, on the same rig.
  return a.source===b.source&&a.watts===b.watts&&power===a.watts&&b.coolerAtSameLoadThan===a.model&&a.model&&
    Number.isFinite(a.atMaxFanDba)&&Number.isFinite(b.atMaxFanDba)&&b.atMaxFanDba<a.atMaxFanDba;
}
// Every candidate keeps the rest of the build fixed, including its existing case fans.
function coolingChoices({start,cpu,current,candidates,cat,budget,request}){
  if(!cpu||!current||!request||Object.keys(request.partPreferences?.skus||{}).some(isCooler))return [];
  const power=cpuCoolingPower(cpu.specifications,cpu.name);
  let basic=null;
  const choices=[];
  for(const candidate of candidates.slice().sort((a,b)=>a.price-b.price||a.skuOver.localeCompare(b.skuOver))){
    if(start.total-current.price+candidate.price>budget)break;
    if(basic&&!evidenceChoice(basic,candidate,power,prolongedLoad(request)))continue;
    const parts=start.parts.map(p=>({skuOver:p.skuOver===current.skuOver?candidate.skuOver:p.skuOver,quantity:p.quantity||1}));
    const result=cat.validate({snapshotId:cat.snapshotId,parts});
    if(!result.ok||result.total>budget||result.warnings?.some(w=>!(start.warnings||[]).includes(w)))continue;
    const reason=basic?'independent_load_test':'lowest_compatible_price';
    choices.push({reason,skuOver:candidate.skuOver,parts,total:result.total,warnings:result.warnings||[]});
    if(basic)break;
    basic=candidate;
  }
  return choices;
}
module.exports={air,liquid,isCooler,loadTest,prolongedLoad,coversLoad,evidenceChoice,coolingChoices};
