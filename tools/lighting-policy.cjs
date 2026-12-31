'use strict';

// Only actual lighting on a part matters. A motherboard header or a case
// compatible with optional RGB fans says nothing about installed lights.
const terms=/(?:цветомузык|подсвет|иллюминац|светящ|светил|светит|свечен|огоньк|радужн|аргб|ргб|\b(?:a[ -]?rgb|frgb|rgb|led)\b)/iu;
const negative=/(?:^|[^\p{L}])(?:без|никак\p{L}*|не хочу|не надо|не нужна?|не должно|исключи\p{L}*|чтобы не|не свет|не мига)|не нуж|не хочу|не должно/iu;
const scopes=[
  [/корпус(?!н)/iu,/^Корпуса$/u],[/вентилятор|вертушк/iu,/охлаждение для корпусов/iu],
  [/кулер|сжо|водян/iu,/кулер|жидкостного охлаждения/iu],[/памят|озу|\bram\b/iu,/оперативная память/iu],
  [/видеокарт|видюх|\bgpu\b/iu,/видеокарт/iu],[/материн|матплат/iu,/материнск/iu],
  [/блок питания|бп\b/iu,/блоки питания/iu],[/накопител|\bssd\b/iu,/диск|накопител/iu],
  [/процессор/iu,/^Процессоры$/u]
];
function policy(request){
  const raw=[request?.tasks,request?.customerWishes,...(Array.isArray(request?.conversation)?request.conversation:[])
    .filter(t=>t?.role==='user').map(t=>t.text),request?.changeRequest].filter(t=>typeof t==='string');
  const rules=new Map();
  for(const text of raw)for(const part of text.split(/[,;.!?\n]|\s+но\s+/iu)){
    if(!terms.test(part)||/не важн|не принципиальн|не обязательн|без разницы|по желанию|клавиатур|мышк/iu.test(part))continue;
    const source=part.split(/(?:без|с)\s+(?:всяких\s+)?(?:подсвет|светящ|[af]?rgb)/iu)[0];
    const targets=scopes.filter(([pattern])=>pattern.test(source)).map(([,category])=>category);
    const mode=negative.test(part)?'off':/подсвет|светил|аргб|\ba?rgb\b/iu.test(part)?'on':null;
    if(!mode)continue;
    if(targets.length)for(const target of targets)rules.set(target,mode);
    else rules.set(null,mode);
  }
  return rules;
}
function lighting(row){
  const facts=row.component?.facts||{};
  const specs=Object.values(facts).map(f=>f?.value).filter(v=>v&&typeof v==='object');
  // 1stPlayer encodes factory F1 (multi-colour) and F7 (ARGB) fans in
  // the part number even when the listing only specifies count and size.
  // https://1stplayer.com/wp-content/uploads/2025/12/Mi2-A-specifications-1.pdf
  const label=[row.product?.manufacturer,row.product?.name,row.product?.article,row.name].join(' ');
  if(row.category==='Корпуса'&&/1st\s*player/iu.test(label)&&
    /(?:^|[-\s])[1-9]FA?[17]R?(?:[-\s]|$)/iu.test(label))return 'on';
  const names=[row.product?.name,row.product?.article,row.name,row.installedFans,...specs.flatMap(s=>[s.preinstalledFans,s.lighting,s.backlight])];
  let off=false;
  for(const value of names){
    if(typeof value!=='string')continue;
    if(/без подсвет|без (?:a?rgb|led)|\b(?:non[- ]?|no |without )(?:a?rgb|led)\b/iu.test(value)){off=true;continue;}
    if(/поддерж|опцион|разъ[её]м|совместим|\b(?:support\w*|optional|headers?|ready)\b/iu.test(value))continue;
    if(terms.test(value))return 'on';
  }
  for(const s of specs){
    const connectors=s.lightingConnectors||(/охлаждение для корпусов/iu.test(row.category)?s.connector:null);
    if([connectors].flat().some(c=>c?.count!==0&&terms.test(String(c?.kind??c??'').replaceAll('_',' ')))||s.lighting===true||s.backlight===true)return 'on';
    if(s.lighting===false||s.backlight===false||/^(?:нет|none)$/iu.test(String(s.lighting??s.backlight??'')))off=true;
  }
  return off?'off':'unknown';
}
function filterData(data,rules){
  if(!rules.size||!data?.getBuildCandidates)return data;
  const explicit=[...rules].filter(([key])=>key);
  const cache=new WeakMap();
  return {...data,getBuildCandidates(...args){
    const rows=data.getBuildCandidates(...args);
    if(cache.has(rows))return cache.get(rows);
    const accepted=rows.filter(row=>{
      const goal=explicit.find(([category])=>category.test(row.category))?.[1]||
        (rules.get(null)==='off'?'off':null);
      if(!goal)return true;
      const actual=lighting(row);
      return actual==='unknown'||actual===goal;
    });
    cache.set(rows,accepted);
    return accepted;
  }};
}
function annotate(build,rules){
  if(!build||!rules.size)return;
  for(const quote of [build,...(build.variants||[])]){
    const notes=new Set(quote.preferenceNotes||[]);
    for(const [scope,mode] of rules){
      const parts=(quote.parts||[]).filter(p=>!scope||scope.test(p.category))
        .map(p=>p.category==='Корпуса'&&quote.caseAppearance?.installedFans?{...p,installedFans:quote.caseAppearance.installedFans}:p);
      if(mode==='off'&&parts.some(p=>lighting(p)==='unknown'))
        notes.add('Для части комплектующих в каталоге нет точных данных о подсветке. Перед заказом уточните её отсутствие у менеджера.');
      if(mode==='on'&&!parts.some(p=>lighting(p)==='on'))
        notes.add('По данным каталога не удалось подтвердить желаемую подсветку.');
    }
    if(notes.size)quote.preferenceNotes=[...notes];
  }
}
module.exports={policy,lighting,filterData,annotate};
