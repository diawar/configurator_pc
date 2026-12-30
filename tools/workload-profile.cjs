'use strict';
const {normalizeModel}=require('./model-identity.cjs');
const APPLICATIONS=['gaming','office','photoshop','lightroom','blender','twinmotion','premiere','other'];
const OPERATIONS=['interactive','cpu_render','gpu_render'];
const needsFields={
  name:{type:'string',minLength:1,maxLength:64},
  application:{type:'string',enum:APPLICATIONS},
  cpu:{type:'string',enum:['basic','balanced','heavy','unknown']},
  graphics:{type:'string',enum:['integrated','dedicated','unknown']},
  memoryGB:{type:'integer',enum:[0,8,16,32,64,128]},
  spaceGB:{type:'integer',minimum:0,maximum:4000}
};
const needsSchema={type:'array',maxItems:12,items:{type:'object',additionalProperties:false,
  properties:needsFields,required:Object.keys(needsFields)}};
function validateNeeds(values){
  if(!Array.isArray(values)||values.length>12)throw Error('invalid_workload_profile');
  const distinct=new Map();
  for(const item of values){
    if(typeof item?.name!=='string'||!item.name.trim()||item.name.length>64||/[\x00-\x1f]/.test(item.name)||
      !Number.isInteger(item.spaceGB)||item.spaceGB<0||item.spaceGB>4000||
      Object.entries(needsFields).some(([field,rule])=>rule.enum&&!rule.enum.includes(item[field])))
      throw Error('invalid_workload_profile');
    const name=item.name.trim();
    const key=item.application+':'+name.toLowerCase();
    const prev=distinct.get(key);
    const maxLevel=(field,values)=>values[Math.max(values.indexOf(prev?.[field]),values.indexOf(item[field]))];
    distinct.set(key,{name,application:item.application,cpu:maxLevel('cpu',['unknown','basic','balanced','heavy']),
      graphics:maxLevel('graphics',['integrated','unknown','dedicated']),
      memoryGB:Math.max(prev?.memoryGB||0,item.memoryGB),spaceGB:Math.max(prev?.spaceGB||0,item.spaceGB)});
  }
  return [...distinct.values()];
}
// Sizing advice is distinct from hard constraints/pinned SKUs.
const resourceFields={memoryGB:[0,8,16,32,64,128],cores:[0,4,6,8,12,16],
  vramGB:[0,4,6,8,10,12,16,20,24,32],ssdGB:[0,240,480,1000,2000,4000]};
const resourceSchema={type:['object','null'],additionalProperties:false,required:Object.keys(resourceFields),
  properties:Object.fromEntries(Object.entries(resourceFields).map(([k,values])=>[k,{type:'integer',enum:values}]))};
function validateResources(value){
  if(value==null)return null;
  if(Object.entries(resourceFields).some(([k,values])=>!values.includes(value[k])))throw Error('invalid_workload_profile');
  return Object.fromEntries(Object.keys(resourceFields).map(k=>[k,value[k]]));
}
const workloadSchema={type:['object','null'],additionalProperties:false,properties:{
  resources:resourceSchema,
  graphicsTier:{type:['string','null'],enum:['basic','mainstream','high',null]},
  liveEncoding:{type:['boolean','null']},
  version:{type:'integer',enum:[1]},needs:needsSchema,
  tasks:{type:'array',minItems:1,maxItems:8,items:{type:'object',additionalProperties:false,properties:{
    application:{type:'string',enum:APPLICATIONS},operation:{type:'string',enum:OPERATIONS},
    priority:{type:'string',enum:['primary','secondary']},
    complexity:{type:'string',enum:['unknown','basic','heavy']}
  },required:['application','operation','priority','complexity']}}
},required:['version','tasks','needs','resources','graphicsTier','liveEncoding']};
function validateWorkload(value){
  if(value==null)return null;
  if(value.version!==1||!Array.isArray(value.tasks)||!value.tasks.length||value.tasks.length>8)
    throw Error('invalid_workload_profile');
  const seen=new Map();
  const tasks=value.tasks.map(task=>{
    if(!task||!APPLICATIONS.includes(task.application)||!OPERATIONS.includes(task.operation)||
      !['primary','secondary'].includes(task.priority)||!['unknown','basic','heavy'].includes(task.complexity))
      throw Error('invalid_workload_profile');
    const key=`${task.application}:${task.operation}`;
    if(seen.has(key)){
      const previous=seen.get(key);
      if(previous.priority===task.priority&&previous.complexity===task.complexity)return null;
      throw Error('invalid_workload_profile');
    }
    seen.set(key,task);
    return {application:task.application,operation:task.operation,priority:task.priority,complexity:task.complexity};
  }).filter(Boolean);
  if(!tasks.some(task=>task.priority==='primary'))throw Error('invalid_workload_profile');
  const needs=validateNeeds(value.needs??[]);
  const resources=validateResources(value.resources);
  const {graphicsTier,liveEncoding}=value;
  if(graphicsTier!=null&&!['basic','mainstream','high'].includes(graphicsTier)||
     liveEncoding!=null&&typeof liveEncoding!=='boolean')throw Error('invalid_workload_profile');
  return {version:1,tasks,...(needs.length?{needs}:{}),...(resources?{resources}:{}),
    ...(graphicsTier?{graphicsTier}:{}),...(liveEncoding!=null?{liveEncoding}:{})};
}
function profileFor(purpose,preferences,tasks=''){
  const stored=validateWorkload(preferences.workloadProfile);
  if(stored)return stored;
  const premiere=/\bpremiere\b(?![\s-]+rush\b)|(?:^|[^\p{L}\p{N}])премьер[а]?[\s-]+про(?![\p{L}\p{N}])/iu.test(tasks);
  return {version:1,tasks:[{
    application:premiere?'premiere':purpose==='Для игр'?'gaming':purpose==='Для офиса'?'office':'other',
    operation:'interactive',priority:'primary',complexity:'unknown'
  }]};
}
// An observation is comparable only within one versioned test cohort. Never
// substitute another application, render engine, GPU memory size or operation.
function assessWorkload(profile,kind,model,memoryGB,cohorts=[]){
  const tasks=profile.tasks.filter(task=>task.application!=='gaming').map(task=>{
    const cohort=cohorts.find(c=>!c.referenceOnly&&c.application===task.application&&c.operation===task.operation&&
      c.component===kind&&c.id&&c.version&&c.url&&c.date&&c.metric&&c.baseValue>0&&
      ['higher','lower'].includes(c.direction));
    const row=cohort?.observations?.find(r=>normalizeModel(r.model)===normalizeModel(model)&&
      (kind!=='gpu'||r.memoryGB===memoryGB)&&Number.isFinite(r.value)&&r.value>0);
    return {...task,status:row?'measured':'not_evaluated',score:row?
      100*(cohort.direction==='higher'?row.value/cohort.baseValue:cohort.baseValue/row.value):null,
      evidence:row?{cohort:cohort.id,version:cohort.version,url:cohort.url,date:cohort.date,
        metric:cohort.metric,value:row.value,scope:cohort.scope||null}:null};
  });
  const relevant=tasks.filter(t=>t.priority==='primary');
  // Owner policy: use known primary tests without claiming coverage of unknown
  // workloads. Missing tests remain null, never zero-performance observations.
  const measured=relevant.filter(t=>t.status==='measured');
  const score=measured.length?measured.reduce((sum,t)=>sum+t.score,0)/measured.length:null;
  return {status:score===null?'not_evaluated':measured.length===relevant.length?'measured':'partial',
    score,coverage:{measured:measured.length,total:relevant.length},tasks};
}
function workloadGaps(cpu,gpu){
  const names={photoshop:'Photoshop',lightroom:'Lightroom',blender:'Blender',twinmotion:'Twinmotion',
    premiere:'Premiere Pro',office:'офисные задачи',other:'другие задачи'};
  const operations={interactive:'работа в программе',cpu_render:'CPU-рендеринг',gpu_render:'GPU-рендеринг'};
  const gaps=[];
  for(const [label,assessment] of [['CPU',cpu],['GPU',gpu]]){
    const missing=assessment?.tasks.filter(t=>t.status!=='measured')||[];
    if(missing.length)gaps.push(`${label}: ${missing.map(t=>`${names[t.application]||t.application} (${operations[t.operation]||t.operation})`).join(', ')}`);
  }
  return gaps.length?[`Не оценено по тестам — ${gaps.join('; ')}. Известные результаты других задач не подтверждают производительность в этих программах.`]:[];
}
// Windows requirements. Keep recommended VRAM separate from the admission floor.
// https://dev.epicgames.com/documentation/en-us/twinmotion/hardware-and-software-specifications-for-twinmotion
// https://helpx.adobe.com/premiere/desktop/get-started/technical-requirements/adobe-premiere-26x-technical-requirements.html
function workloadRequirements(profile){
  const twinmotion=profile.tasks.filter(task=>task.application==='twinmotion');
  const heavy=twinmotion.some(task=>task.complexity==='heavy');
  const premiere=profile.tasks.some(task=>task.application==='premiere');
  return {requiresGpu:twinmotion.length>0||premiere,minVramGB:twinmotion.length?(heavy?12:6):premiere?4:0,
    recommendedVramGB:premiere?8:0,requiresMaxwellGeForce:premiere,
    minMemoryGB:twinmotion.length?(heavy?64:16):0};
}
function workloadGpuIssue(gpu,requirements,requestedMinVram=0){
  const minimum=Math.max(requirements.minVramGB,requestedMinVram);
  if(minimum&&!(Number.isFinite(gpu.memoryGB)&&gpu.memoryGB>0))return 'vram_unknown';
  if(gpu.memoryGB<minimum)return 'vram_insufficient';
  // Desktop GeForce before the GTX 900 series is pre-Maxwell apart from GTX 745/750.
  // https://developer.nvidia.com/cuda/gpus/legacy
  const legacy=requirements.requiresMaxwellGeForce&&/\bgefor[cс]e\s+(?:(gtx|gt|gts)\s+)?([2-7]\d{2})\b/i.exec(gpu.gpu||'');
  if(legacy&&!(legacy[1]?.toLowerCase()==='gtx'&&['745','750'].includes(legacy[2])))return 'premiere_gpu_architecture_unsupported';
  return null;
}
function requiresDiscreteGpu(purpose,preferences={},tasks=''){
 return require('./requirement-profile.cjs').resolveRequirements({purpose,partPreferences:preferences,tasks}).requiresGpu;
}
module.exports={workloadSchema,resourceSchema,validateResources,validateWorkload,profileFor,assessWorkload,workloadRequirements,workloadGpuIssue,workloadGaps,requiresDiscreteGpu};
