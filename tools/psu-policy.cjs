'use strict';

// Store policy for discrete graphics. Watts for other parts are planning
// allowances, not measured consumption. The GPU recommendation is a system
// minimum, never added to the CPU as if it were the GPU board draw.
function requirements(gpu,cpuW=0,ssdCount=1,hddCount=0){
  const recommendation=gpu?gpu.recommendedPsuW:0;
  if(gpu&&(!Number.isFinite(recommendation)||recommendation<=0))return null;
  const draw=gpu&&Number.isFinite(gpu.boardPowerW)&&gpu.boardPowerW>0?gpu.boardPowerW:0;
  const gpuW=draw||recommendation/2;
  const floor=!gpu?400:recommendation>=850||draw>=350?850:
    recommendation>=700||draw>=250?750:recommendation>500||draw>150?600:500;
  const otherW=75+10*Math.max(0,ssdCount-1)+20*hddCount;
  const watts=Math.max(floor,recommendation,Math.ceil((cpuW+gpuW+otherW)*1.25));
  return {watts,grade:!gpu?0:floor>=750?3:floor===600?2:1};
}

function grade(psu){
  const label=String(psu?.efficiencyCertification||'').trim();
  const match=/^(?:80\s*(?:PLUS|\+)\s*(?:230V\s*EU\s*)?)?(Bronze|Silver|Gold|Platinum|Titanium)(?:\s+230V(?:\s+EU)?)?$/i.exec(label);
  if(match)return /^(bronze|silver)$/i.test(match[1])?2:3;
  return /^(?:80\s*(?:PLUS|\+)(?:\s*230V\s*EU)?(?:\s*(?:Standard|White))?|Standard|White)$/i.test(label)?1:0;
}

function meets(psu,rule){
  return !!rule&&Number.isFinite(psu?.ratedPowerW)&&psu.ratedPowerW>=rule.watts&&grade(psu)>=rule.grade;
}

function eligible(gpu,psu,cpuW=0){
  return meets(psu,requirements(gpu,cpuW));
}

module.exports={requirements,grade,meets,eligible};
