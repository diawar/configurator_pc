'use strict';

// Minimum disk space from the Windows requirements, not FPS estimates.
// https://store.steampowered.com/app/730/  https://store.steampowered.com/app/570/
// https://www.fmscout.com/q-15079-Football-Manager-2016-System-Requirements.html
const games=[
  {match:/(?<![\p{L}\d])(?:football\s*manager|fm|фм|футбольный менеджер)\s*2016(?![\p{L}\d])/giu,gb:3,integrated:true},
  {match:/(?<![\p{L}\d])(?:counter[ -]?strike|cs|кс)\s*2(?![\p{L}\d])/giu,gb:85},
  {match:/(?<![\p{L}\d])(?:dota|дота)\s*2(?![\p{L}\d])/giu,gb:60}
];
const office=/(?<![\p{L}\d])(?:1[сc]|офис\p{L}*|excel|word|браузер\p{L}*|office)(?![\p{L}\d])/giu;
const filler=new Set(('компьютер системный блок пк для в и игр игры играю играть типа например включая таких как иногда также нужен '+
  'днём днем работаю вечером работа офисных задач программы программах использование разрешение разрешении с на full hd fhd 1080p 1080р 1920x1080 1920х1080 '+
  'бюджет до тенге рассрочку процессор усмотрение специалиста').split(' '));

function mixedPolicy(purpose,prefs={},tasks=''){
  prefs=prefs||{};
  const profile=prefs.workloadProfile?.tasks;
  const list=Array.isArray(profile)?profile:[];
  const kinds=new Set(list.map(t=>t?.application));
  const text=String(tasks||'').toLowerCase();
  const hits=games.filter(g=>text.search(g.match)>=0);
  const mentionsGames=hits.length>0||/(?<!\p{L})(?:игр|игры|играть|играю)(?!\p{L})/u.test(text);
  const hasOffice=purpose==='Для офиса'||kinds.has('office')||text.search(office)>=0;
  const gaming=purpose==='Для игр'||kinds.has('gaming')||mentionsGames&&!/(?:без игр|не играю|не для игр)/u.test(text);
  const mixed=gaming&&((hasOffice&&(mentionsGames||kinds.has('office')||purpose==='Для офиса'))||purpose==='Для работы и творчества'||list.some(t=>t?.application!=='gaming'))||
    kinds.size>1||purpose==='Для офиса'&&list.some(t=>t?.application!=='office');
  // Unknown titles, explicit GPU/FPS demands and professional workloads retain conservative defaults.
  const rest=hits.reduce((s,g)=>s.replace(g.match,' '),text).replace(office,' ')
    .replace(/(?:бюджет\s*|до\s*)\d[\d\s]*\s*(?:₸|тг|тенге)?/gu,' ');
  const known=mixed&&hasOffice&&hits.length>0&&purpose!=='Для работы и творчества'&&
    list.every(t=>['gaming','office'].includes(t?.application)&&t.operation==='interactive'&&t.complexity!=='heavy')&&
    rest.split(/[^\p{L}\d]+/u).every(w=>!w||filler.has(w));
  const compact=known&&hits.reduce((n,g)=>n+g.gb,0)+200<=480;
  const integrated=known&&hits.every(g=>g.integrated)&&prefs.workloadGpu?.mode!=='required'&&!prefs.includeGpu&&!prefs.skus?.['Видеокарты']&&
    !prefs.workloadGpu?.technology&&!prefs.workloadGpu?.minVramGB&&(!prefs.gamingResolution||prefs.gamingResolution==='1080p');
  return {mixed,gaming,hasOffice,known,integrated,storage:compact?480:1000};
}

// Preserve structured tasks and fill only the missing role in a mixed request.
function normalizeMixed(purpose,prefs,tasks){
  const policy=mixedPolicy(purpose,prefs,tasks);
  if(!policy.mixed||!policy.gaming||!policy.hasOffice)return prefs;
  const list=[...(prefs?.workloadProfile?.tasks||[])];
  for(const application of purpose==='Для игр'?['gaming','office']:['office','gaming']){
    if(list.length<8&&!list.some(t=>t.application===application))
      list.push({application,operation:'interactive',priority:list.length?'secondary':'primary',complexity:'basic'});
  }
  return {...prefs,workloadProfile:{version:1,tasks:list}};
}
module.exports={mixedPolicy,normalizeMixed};

