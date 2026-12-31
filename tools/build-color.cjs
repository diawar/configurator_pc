'use strict';

const visible=['Корпуса','Материнские платы','Оперативная память','Видеокарты','Кулеры для процессоров',
  'Системы водяного / жидкостного охлаждения (СЖО)','Охлаждение для корпусов ПК'];
const categories={case:['Корпуса'],visible,strict:[...visible,'Блоки питания']};
function colorCategories(preferences,tasks){
  // A pre-scope white preference meant every category with a catalog color.
  const scope=preferences?.colorPreference==='white'?preferences.colorScope||'strict':requestedColorScope(tasks);
  return categories[scope]||[];
}
const isWhite=value=>/^(белый|white)$/iu.test(String(value??'').trim());
function namedColor(row){
  const name=String(row?.product?.name||'');
  if(/\b(?:white|snow)\b|(?<![а-яё])бел(?:ый|ая|ое|ые)(?![а-яё])/iu.test(name))return 'white';
  if(row?.category==='Корпуса'){
    const article=String(row.product?.article||'');
    const label=name+' '+article;
    if(/\b(?:white|snow)\b|(?<![\p{L}\p{N}])(?:WH|WHT)(?![\p{L}\p{N}])/iu.test(label)||
      /\bGamma-[A-Z0-9]+-WH[A-Z]\d[A-Z0-9]*-/iu.test(label))return 'white';
  }
  if(/\bblack\b|(?<![а-яё])(?:чёрн|черн)(?:ый|ая|ое|ые)(?![а-яё])/iu.test(name))return 'black';
  return null;
}
function colorIssue(row,spec,requiredColors,preferences,tasks=''){
  // Price-only requests may mix colours unless the customer specified a finish.
  if(preferences?.minimumCost&&!preferences.colorPreference&&!requiredColors.length&&
    !/(?:бел(?:ый|ая|ое|ые|ого|ую|ым|ом|ых|ыми|ой)|ч[её]рн|графитов|серебрист|розов|цвет[аеу]|\b(?:white|black|pink|silver|snow)\b)/iu.test(tasks))return null;
  const verifiedWhite=isWhite(spec?.color);
  if(requiredColors.includes(row.category))
    return !spec?.color?'color_unknown':verifiedWhite?null:'color_mismatch';
  if(requiredColors.includes('Корпуса'))return null;
  if(verifiedWhite||namedColor(row)==='white')return 'white_not_requested';
  return null;
}
function requestedColorScope(message,interpreted){
  const text=String(message||'').toLowerCase();
  if(!/(?<![а-яёa-z])(?:бел(?:ый|ая|ое|ые|ого|ую|ым|ом|ых|ыми|ой)|white)(?![а-яёa-z])/u.test(text))return null;
  if(/не\s+(?:хочу\s+)?бел|не\s+нуж\S*\s+бел|\bnot white\b/u.test(text))return null;
  if(/(?:желательно|по возможности|если (?:позволит бюджет|получится))[^.!?]{0,45}(?:видим|детал|комплектующ)/u.test(text)&&/бел\S*\s+(?:корпус|компьютер|пк|сборк)/u.test(text))return 'case';
  if(/(?:все|всё|вся|all)\s+(?:видим|visible)|бел\S*\s+видим|видим\S*\s+(?:детал|комплект)|на виду|visible parts/u.test(text))return 'visible';
  if(/(?:строго|полностью|целиком|абсолютно)\s+бел\S*\s+корпус/u.test(text))return 'case';
  if(/(?:(?:строго|полностью|целиком|абсолютно)\s+бел|все детали|все комплектующие|включая (?:бп|блок питания)|including the psu|all.white)/u.test(text))return 'strict';
  if(/бел\S*\s+корпус|корпус\S*\s+(?:(?:хочу|нужен|желательно|предпочитаю)\s+)?(?:в\s+)?бел|white case|case in white/u.test(text))return 'case';
  if(/сборк|компьютер|системн|(?<![а-я])пк(?![а-я])|\bpc\b/u.test(text))return 'case';
  return ['case','visible','strict'].includes(interpreted)?interpreted:null;
}
module.exports={requestedColorScope,colorCategories,colorIssue,namedColor,isWhite};
