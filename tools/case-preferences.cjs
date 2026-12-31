'use strict';

// Preferences guide generation. Only the exact validator can approve the
// resulting parts (including any fan kit, its quantity, power and connectors).
function preferences(request){
  const text=(request.customerWishes||request.tasks||'').split('\nОбязательные условия, нарушенные')[0];
  const clauses=text.toLowerCase().split(/[.!?;\n]+/u);
  const box=clauses.filter(s=>/корпус|панорам|аквариум|стекл|подсвет|(?:a?rgb|case)\b/iu.test(s)&&
    (!/(?:памят|клавиатур|мыш[ьи]|видеокарт|кулер|монитор)/iu.test(s)||/корпус|панорам|аквариум/iu.test(s))).join(' ');
  const glass=/стекл|\bglass\b/iu.test(box)&&!/(?:без|не (?:нуж\p{L}*|хочу))\s+стекл|стекл\p{L}* не/iu.test(box);
  const light=/подсвет|(?:a[ -]?)?rgb\b|аргб/iu.test(box)&&
    !/(?:без|не (?:нуж\p{L}*|хочу))\s+(?:\S+\s+)?(?:подсвет|a?rgb|аргб)|(?:подсвет\p{L}*|a?rgb|аргб)\s+не/iu.test(box);
  const lighting=(light||/внутри (?:вс[её] )?светил/iu.test(text)&&!/не светил/iu.test(text))?(/a[ -]?rgb\b|аргб|адресн\p{L}*\s+подсвет/iu.test(box)?'argb':'rgb'):null;
  const quiet=/(?:^|\s)(?:потише|тих(?:ий|ая|ое|ую|о)|малошумн\p{L}*|тиши[нт]\p{L}*)(?!\p{L})/iu.test(text);
  const rules=require('./lighting-policy.cjs').policy(request);
  const casing=[...rules].find(([scope])=>scope?.test('Корпуса'))?.[1]||rules.get(null);
  return {glass,lighting,quiet,...(casing==='off'?{noLighting:true}:{})};
}

// External fan *support*, a header on the board, a photo or an illuminated
// CPU cooler alone are not evidence of an illuminated enclosure.
function lights(text){
  if(!text||/опцион|поддерж|без подсвет|(?:no|without|optional|support\w*)\s+(?:a?rgb|led)|(?:a?rgb|led)\s+(?:support|ready|optional)|non[- ]?a?rgb/iu.test(text))return null;
  if(/\ba[ -]?rgb\b|аргб|адресн\p{L}* подсвет/iu.test(text))return 'argb';
  if(/\b(?:rgb|frgb|led)\b|подсвет|радужн/iu.test(text))return 'rgb';
  return null;
}
function enclosure(spec,name,fanName){
  const panel=spec?.sidePanel;
  const glass=panel?/стекл|glass/iu.test(panel):/\bTG\b|tempered glass/iu.test(name||'')?true:null;
  const installed=lights(spec?.preinstalledFans);
  const bundled=installed||lights(name);
  const extra=lights(fanName);
  const useExtra=extra&&(!bundled||extra==='argb'&&bundled!=='argb');
  return {glass,lighting:useExtra?extra:bundled,source:useExtra?'fans':bundled?'case':null,
    ...(installed?{installedFanLighting:installed}:{}),...(spec?.color?{color:spec.color}:{})};
}
function matches(facts,prefs){
  if(prefs.noLighting&&facts.lighting)return false;
  return (!prefs.glass||facts.glass===true)&&(!prefs.lighting||facts.lighting==='argb'||
    prefs.lighting==='rgb'&&facts.lighting==='rgb');
}
function fromParts(parts,index){
  let row,fan;
  for(const p of parts){
    const item=index.get(p.skuOver);
    if(item?.category==='Корпуса')row=item;
    if(item?.category==='Охлаждение для корпусов ПК')fan=item;
  }
  return enclosure(row?.component?.facts?.caseSpecifications?.value,row?.product?.name,fan?.product?.name);
}
module.exports={preferences,lights,enclosure,matches,fromParts};
