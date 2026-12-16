'use strict';
// These applications support non-CUDA paths. Unknown plug-ins/engines remain
// outside this rule; do not extrapolate from a program name to every workload.
const portableApplications=new Set(['gaming','office','photoshop','lightroom','blender','twinmotion','premiere']);
function applyWorkloadPolicy(action,userMessages){
  const tasks=action.workloadProfile?.tasks;
  if(!tasks?.length||tasks.some(t=>!portableApplications.has(t.application)))return false;
  const text=userMessages.join('\n');
  if(/octane|redshift|v[- ]?ray|плагин|plugin/iu.test(text))return false;
  if(action.workloadGpu?.technology==='cuda'&&!/\b(?:cuda|optix)\b/iu.test(text)){
    action.workloadGpu={...action.workloadGpu,technology:null};return true;
  }
  return false;
}
function redundantTaskQuestion(reply,workload){
  if(!workload?.tasks?.length||workload.tasks.some(t=>t.application==='other'))return false;
  const questions=reply.match(/[^.!?\n]*[?？]/gu)||[];
  return questions.length>0&&questions.every(q=>
    /бюджет/iu.test(q)||/ещ[её][^?？]{0,60}(?:программ|задач|игр)/iu.test(q));
}
function taskAcknowledgement(tasks,gpu,purpose,reply=''){
  const description=String(tasks||'').replace(/[.!?\s]+$/u,'');
  if(purpose==='Для игр'){
    if(/^Подберу\s/iu.test(reply)&&reply.length<=320&&!/[?？₸₽<>]|https?:|гарантир|\d+\s*fps|в наличии/iu.test(reply))return reply;
    return description?'При подборе игрового ПК учту Ваши пожелания: '+description+'.':'Подберу игровой ПК с учётом Ваших пожеланий.';
  }
  const graphics=gpu?.mode==='required'?'Для подбора нужна дискретная видеокарта.':
    gpu?.mode==='preferred'?'При подборе сравним варианты со встроенной и дискретной графикой.':
    gpu?.mode==='not_required'?'Дискретная видеокарта не является обязательным условием подбора.':'';
  return `Учёл Ваши задачи: ${description}.${graphics?' '+graphics:''}`;
}
function taskClarification(reply,tasks,gpu,workload,purpose){
  const questions=reply.match(/[^.!?\n]*[?？]/gu)||[];
  const question=questions.find(q=>!redundantTaskQuestion(q,workload));
  if(question&&(!tasks.trim()||question.trim()===reply.trim()))return question.trim();
  return question?taskAcknowledgement(tasks,gpu,purpose)+' '+question.trim():reply;
}
function smallFineTuningAssumption(messages){
  const last=String(messages.at(-1)||'').trim();
  if(!/^(?:(?:пока\s+)?не\s*знаю|не определил(?:ся|ась)|без разницы|небольшие|маленькие)[.!]*$/iu.test(last))return null;
  const text=messages.slice(0,-1).join('\n');
  if(!/локальн|на (?:этом|сво[её]м) (?:пк|компьютере)/iu.test(text)||!/(?:до|пере)обуч|fine[- ]?tun|qlora|\blora\b/iu.test(text))return null;
  return 'Локальные эксперименты с дообучением небольших моделей';
}
module.exports={applyWorkloadPolicy,redundantTaskQuestion,taskAcknowledgement,taskClarification,smallFineTuningAssumption};
