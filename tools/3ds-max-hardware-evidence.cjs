'use strict';

const {cpuModel,identifyGpu}=require('./model-identity.cjs');

const maxName=/(?<![\p{L}\p{N}])3\s*(?:ds?|дс?)\s*[- ]?\s*(?:max|макс)(?![\p{L}\p{N}])/iu;
const gpuRendering=/\bgpu[\s-]*(?:render|рендер)|(?:render|рендер)[^,.!;\n]{0,40}(?:\bgpu\b|на\s+видеокарт|через\s+видеокарт)/iu;

function maxGpuHardwareEvidence(build,index,request){
  const tasks=request.tasks||'';
  const hasGpuRender=request.partPreferences?.workloadProfile?.tasks.some(
    task=>task.application==='other'&&task.operation==='gpu_render');
  if(!maxName.test(tasks)||!(gpuRendering.test(tasks)||hasGpuRender))return null;

  const partIn=category=>build.parts.filter(part=>index.get(part.skuOver)?.category===category);
  const specs=(part,key)=>index.get(part?.skuOver)?.component?.facts?.[key]?.value;
  const cpuRow=index.get(partIn('Процессоры')[0]?.skuOver);
  const cpu=cpuModel(cpuRow?.component?.officialModel)||cpuModel(cpuRow?.product?.name);
  // Known multi-core x64 families with SSE4.2 support.
  const supportedCpu=/^(?:AMD Ryzen\b|Intel Core (?:i[3579] (?:[2-9]\d{3}|\d{5})\w*\b|Ultra\b))/i.test(cpu||'');
  const ramModules=partIn('Оперативная память').map(part=>specs(part,'memorySpecifications')?.capacityGB*(part.quantity??1));
  const ramGB=ramModules.length&&ramModules.every(capacity=>Number.isFinite(capacity)&&capacity>0)
    ?ramModules.reduce((total,capacity)=>total+capacity,0):null;
  const gpu=identifyGpu(specs(partIn('Видеокарты')[0],'graphicsCardSpecifications'));
  const supportedGpu=/^GeForce RTX [2345]\d{3}(?: (?:Ti|SUPER)){0,2}$/i.test(gpu.model);
  if(!supportedCpu||ramGB===null||!supportedGpu||!Number.isFinite(gpu.memoryGB)||gpu.memoryGB<=0)return null;

  return {application:'3ds Max 2026',referenceRenderer:'Arnold GPU',
    cpu,ramGB,gpu:gpu.model,vramGB:gpu.memoryGB,baselineSupported:ramGB>=4,
    sources:['https://help.autodesk.com/view/3dsmax/2026/enu/?caas=caas%2Fsfdcarticles%2Fsfdcarticles%2FSystem-requirements-for-Autodesk-3ds-Max-2026.html',
      'https://help.autodesk.com/cloudhelp/2026/ENU/3DSMax-What-s-New/files/GUID-D4C937EF-3E4F-401F-918E-93B32CFB6A02.htm'],
    scope:'Hardware baseline. Scene must fit VRAM. OS, driver, free storage, scene size and render time are unverified.'};
}

module.exports={maxGpuHardwareEvidence};
