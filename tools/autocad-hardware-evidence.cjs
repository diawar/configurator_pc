'use strict';

const requirementsSource='https://www.autodesk.com/support/technical/article/caas/sfdcarticles/sfdcarticles/System-requirements-for-AutoCAD-2026-including-Specialized-Toolsets.html';
const graphicsReferences={
  OCVARX580G8XE:{
    directX:12,memoryBusBits:256,memoryGbps:8,
    source:'https://www.ocpcgaming.com/ms/product-page/rx-580-8gb-xe',
    corroboration:'https://forcecom.kz/catalog/graphics-cards/model/505862/',
    note:'The manufacturer lists 24 GB/s separately, inconsistent with its bus and effective memory rate. The theoretical 256 GB/s calculation agrees with the exact-article retailer specification.'
  },
  'AFRX580-8192D5H3-V3':{
    directX:12,memoryBusBits:256,memoryGbps:8,
    source:'https://e-catalog.com/AFOX-RADEON-RX-580-AFRX580-8192D5H3-V3.htm'
  }
};

function autocadHardwareEvidence(build,index){
  const byCategory=category=>build.parts.filter(part=>index.get(part.skuOver)?.category===category);
  const specs=(part,key)=>index.get(part?.skuOver)?.component?.facts?.[key]?.value;
  const [cpuPart]=byCategory('Процессоры');
  const cpu=specs(cpuPart,'processorSpecifications');
  const cpuRow=index.get(cpuPart?.skuOver);
  const ryzen4500=/^AMD Ryzen 5 4500$/i.test(cpuRow?.component?.officialModel||'')||
    /\bRyzen 5 4500\b(?![-\w])/i.test(cpuRow?.product?.name||'');
  const baseGHz=cpu?.baseClockGHz??(ryzen4500?3.6:null);
  const threads=cpu?.threads??(ryzen4500?12:null);
  const memory=byCategory('Оперативная память');
  const modules=memory.map(part=>specs(part,'memorySpecifications')?.capacityGB*(part.quantity||1));
  const ramGB=modules.length&&modules.every(Number.isFinite)?modules.reduce((sum,capacity)=>sum+capacity,0):null;
  const [gpuPart]=byCategory('Видеокарты');
  const gpu=specs(gpuPart,'graphicsCardSpecifications');
  const article=index.get(gpuPart?.skuOver)?.product?.article?.trim().toUpperCase()||'';
  const graphics=Object.hasOwn(graphicsReferences,article)?graphicsReferences[article]:null;
  const bandwidth=graphics?graphics.memoryBusBits*graphics.memoryGbps/8:null;
  if(!graphics||!Number.isFinite(baseGHz)||!Number.isFinite(threads)||!ramGB||!Number.isFinite(gpu?.memoryGB))return null;
  return {application:'AutoCAD 2026 for Windows',requirementsSource,
    cpu:{baseGHz,threads,...(ryzen4500?{source:'https://www.amd.com/en/support/downloads/drivers.html/processors/ryzen/ryzen-4000-series/amd-ryzen-5-4500.html'}:{})},
    ramGB,graphics:{article,vramGB:gpu.memoryGB,theoreticalBandwidthGBs:bandwidth,...graphics},
    meetsBasicCpuRamGraphics:baseGHz>=2.5&&threads>=8&&ramGB>=8&&gpu.memoryGB>=2&&bandwidth>=29&&graphics.directX>=11,
    recommendedRamGB:32,
    scope:'Published hardware specifications for base AutoCAD 2026, not benchmarks, certification, operating system, or large 3D models.'};
}

module.exports={autocadHardwareEvidence};
