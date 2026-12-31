'use strict';

const budgetNumber=String.raw`(?:\d{1,3}(?:\.\d{3}){2,}|\d{1,3}(?:,\d{3}){2,}|(?:\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)(?:[.,]\d+)?)`;
const budgetScale=String.raw`млн\.?|миллион(?:а|ов)?|тыс(?:яч(?:а|и|у)?)?\.?|тыщ(?:а|и)?|[kк]`;
const budgetCurrency=String.raw`тенге|тг\.?|kzt|₸`;
const budgetCeiling=String.raw`до|не (?:более|больше|выше)|максимум|около|примерно`;
const budgetLabel=String.raw`бюджет(?:\s+(?:на\s+)?(?:пк|сборк[аиу]|компьютер[а]?))?|лимит`;
const budgetPrefix=String.raw`(?:(?<label>${budgetLabel})\s*[:=–—-]?\s*(?:${budgetCeiling})?|(?<ceiling>${budgetCeiling}))\s*`;
const budgetUnits=String.raw`(?:(?<scale>${budgetScale})(?:\s*(?<scaledCurrency>${budgetCurrency}))?|(?<currency>${budgetCurrency}))`;
const budgetRange=new RegExp(String.raw`(?<![\p{L}\p{N}])(?:(?<label>${budgetLabel})\s*[:=]?\s*)?(?:от\s+)?(?<low>${budgetNumber})(?:\s*(?<lowScale>${budgetScale}))?(?:\s*(?:${budgetCurrency}))?\s*(?:[-–—]|до)\s*(?<high>${budgetNumber})(?:\s*(?<highScale>${budgetScale}))?(?:\s*(?<currency>${budgetCurrency}))?(?![\p{L}\p{N}])`,'giu');
// «Тысяч до 700», «тысяч за 500» — единица относится к следующему числу.
const leadingScale=new RegExp(String.raw`(?<![\p{L}\p{N}])(?:(?<label>${budgetLabel})\s*[:=–—-]?\s*)?(?<scale>тыс(?:яч)?\.?|тыщ|млн\.?)\s+(?:(?<ceiling>${budgetCeiling}|за|в|на)\s+)?(?<amount>\d{1,4}(?:[.,]\d{1,2})?)(?:\s*(?<currency>${budgetCurrency}))?(?![\p{L}\p{N}]|[.,]\d|\s*(?:тыс|тыщ|млн|кадр|fps|фпс|гц|гб|мб|тб|вт|gb|tb|[0-9]))`,'giu');
const budgetPatterns=[
  new RegExp(String.raw`(?<![\p{L}\p{N}])${budgetPrefix}(?<amount>${budgetNumber})\s*${budgetUnits}?(?![\p{L}\p{N}])`,'giu'),
  new RegExp(String.raw`(?<![\p{L}\p{N}+\-])(?<amount>${budgetNumber})\s*${budgetUnits}(?![\p{L}\p{N}])`,'giu'),
  new RegExp(String.raw`(?<![\p{L}\p{N}])за\s+(?<amount>\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d{5,9})(?![\p{L}\p{N}])`,'giu'),
  new RegExp(String.raw`^\s*(?<amount>${budgetNumber})[.!?]?\s*$`,'giu'),
];

function budgetValue(amount,scale){
  let digits=amount.replace(/\s/g,'');
  if(!scale&&/^\d{1,3}(?:[.,]\d{3})+$/u.test(digits))digits=digits.replace(/[.,]/gu,'');
  const multiplier=!scale?1:/^млн|^миллион/iu.test(scale)?1000000:1000;
  return Number(digits.replace(',','.'))*multiplier;
}

const priceContext=text=>text.split(/[,;.!?\n]|\s+и\s+/iu).at(-1);
const partPriceContext=context=>componentTypes(context).length>0&&
  !/(?<!\p{L})(?:пк|компьютер|системник|сборк[ауи])(?!\p{L})/iu.test(context);
function buildBudgetMentions(text){
  const mentions=[];
  // Match the whole range before single amounts so its lower bound cannot win.
  const ranges=[];
  for(const match of text.matchAll(budgetRange)){
    const {label,low,lowScale,high,highScale,currency}=match.groups;
    const start=match.index,end=start+match[0].trimEnd().length;
    if(!label&&/^[24]$/u.test(low)&&/^[kк]$/iu.test(lowScale||''))continue;
    const scale=highScale||lowScale;
    // Do not treat a resolution, FPS or a component's own price as a PC budget.
    if(!label&&!currency&&!scale)continue;
    if(!label&&!currency&&/^[24]$/u.test(high)&&/^[kк]$/iu.test(scale||''))continue;
    ranges.push({start,end});
    const context=priceContext(text.slice(0,start));
    if(!label&&partPriceContext(context))continue;
    const upper=budgetValue(high,highScale||(budgetValue(high)<1000?lowScale:null));
    const lower=budgetValue(low,lowScale||(budgetValue(low)<1000?highScale:null));
    if(Number.isSafeInteger(lower)&&Number.isSafeInteger(upper)&&lower>0&&lower<=upper)
      mentions.push({start,end,value:upper,label});
  }
  for(const match of text.matchAll(leadingScale)){
    const {label,scale,amount}=match.groups;
    const start=match.index,end=start+match[0].length;
    const context=priceContext(text.slice(0,start));
    if(ranges.some(r=>start<r.end&&end>r.start)||(/\d\s*$/u.test(context)&&!/^за$/iu.test(match.groups.ceiling)))continue;
    if(!label&&partPriceContext(context)){ranges.push({start,end});continue;}
    const value=budgetValue(amount,scale);
    if(Number.isSafeInteger(value)&&value>0)mentions.push({start,end,value,label,ceiling:match.groups.ceiling,leading:true});
  }
  for(const pattern of budgetPatterns)for(const match of text.matchAll(pattern)){
    const {amount,scale,label,ceiling,currency,scaledCurrency}=match.groups;
    const start=match.index,end=start+match[0].trimEnd().length;
    if(ranges.some(range=>start<range.end&&end>range.start))continue;
    if(mentions.some(mention=>start<mention.end&&end>mention.start))continue;
    if(!label&&!ceiling&&!currency&&!scaledCurrency&&/^[24]$/u.test(amount)&&/^[kк]$/iu.test(scale||''))continue;
    const value=budgetValue(amount,scale);
    if(!label){
      const context=priceContext(text.slice(0,start));
      if((ceiling||/за\s*$/iu.test(context)||/^за\s/iu.test(match[0]))&&partPriceContext(context)){
        ranges.push({start,end});
        continue;
      }
    }
    // An unlabeled number followed by words may be FPS, capacity or a date.
    if(ceiling&&!label&&!scale&&!currency&&!scaledCurrency&&!/^\s*(?:[,;.!?]|$)/u.test(text.slice(end)))continue;
    if(Number.isSafeInteger(value)&&value>0)mentions.push({start,end,value,label,ceiling});
  }
  return mentions.sort((a,b)=>a.start-b.start);
}

// undefined = no stated amounts, null = a price was mentioned but the limit
// is unclear. In the latter case a model must not guess the customer's budget.
function resolveBuildBudget(text,{confirmedOnly=false}={}){
  const mentions=buildBudgetMentions(text);
  if(!mentions.length)return undefined;
  const explicit=new Set(),requested=new Set(),other=new Set();
  for(const [i,{start,end,value,label,ceiling}] of mentions.entries()){
    const prefix=text.slice(mentions[i-1]?.end||0,start);
    const before=prefix.split(/[,;.!?\n]|\s+(?:но|а|зато)\s+/iu).at(-1);
    const after=text.slice(end,mentions[i+1]?.start).split(/[,;.!?\n]/u)[0];
    if(/^\s*(?:в\s+месяц|ежемесячно|\/\s*мес)/iu.test(after)||/(?:^|\s)не\s+(?:за\s+)?$/iu.test(before))continue;
    // «500 или 850 тысяч» gives two options, not a confirmed maximum.
    if(/^\s*(?:или|либо)\s*(?:за\s+)?\d/iu.test(text.slice(end))||
       /(?:^|\d\s+)(?:или|либо)(?:\s+за)?$/iu.test(prefix.trim()))continue;
    if(label){explicit.add(value);continue;}
    if(/(?<!\p{L})(?:скинул|прислал|показал|предложил|предлагают|посоветовал|наш[её]л|видел|смотрел|стоит|стоил|купил)\p{L}*/iu.test(before)||
       /^\s*(?:[-–—]\s*)?(?:это\s+)?(?:слишком\s+)?(?:дорого|много|дороговато)/iu.test(after))continue;
    if(ceiling||/(?:уложиться|мне бы|могу (?:потратить|только|выделить)|готов отдать|хочу|рассчитываю|можно|реально)/iu.test(before)||
       /^\s*(?:реально|можно|получится|сможете|хватит)/iu.test(after))requested.add(value);
    else other.add(value);
  }
  if(!explicit.size&&!requested.size&&(confirmedOnly||/половин|вдвое|в\s+\d+\s+раз[а]?\s+(?:дешевле|меньше)/iu.test(text)))return null;
  const amounts=explicit.size?explicit:requested.size?requested:other;
  return amounts.size===1?[...amounts][0]:null;
}

// An optional ceiling is not permission to increase the starting budget.
function conditionalCeiling(text,primary){
  if(!primary)return;
  const first=buildBudgetMentions(text).find(m=>m.value===primary);
  if(!first)return;
  const tail=text.slice(first.end,first.end+180);
  // Incremental amounts follow the units of a confirmed PC budget.
  const extra=tail.match(/^[^.!?;\d]{0,110}?(?:могу|можно|готов[аы]?|если|добавить|доплатить)[^.!?;\d]{0,55}?(?:ещ[её]|плюс|добавить|доплатить|накинуть)\s*(сотню|полтинник|\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)\s*(тыс(?:яч)?|тыщ|к|k)?(?![\p{L}\d]|[.,]\d)/iu);
  if(extra&&!/не (?:готов|хочу|могу|буду)|не доплач|в месяц|ежемесячно|\d\s*(?:гц|вт|fps|гб|тб)|кредит на/iu.test(tail)&&
     /добав|доплат|накину|плюс/iu.test(tail)){
    const amount=({сотню:'100',полтинник:'50'})[extra[1].toLowerCase()]||extra[1];
    const delta=budgetValue(amount,extra[2]||(+amount<1000&&primary>=100000?'тыс':null));
    if(delta>0&&Number.isSafeInteger(primary+delta))return primary+delta;
  }
  const match=tail.match(/^[^.!?;\d]{0,100}?(?:если|при необходимости|готов[аы]? доплатить|могу доплатить)[^.!?;\d]{0,75}?(?<!\p{L})до\s+(\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)\s*(тыс(?:яч)?|тыщ|к|k)?(?![\p{L}\d]|[.,]\d)/iu);
  if(!match||/не (?:готов|хочу|могу|буду)|не доплач|в месяц|ежемесячно|\d\s*(?:гц|вт|fps|гб|тб)/iu.test(tail))return;
  if(!/доплат|потяну|расширить бюджет|увеличить бюджет/iu.test(tail))return;
  const value=budgetValue(match[1],match[2]||(+match[1]<1000&&primary>=100000?'тыс':null));
  if(Number.isSafeInteger(value)&&value>primary)return value;
}

function stripBuildBudgets(text,confirmedBudget){
  const mentions=buildBudgetMentions(text).filter(({value})=>confirmedBudget===undefined||value===confirmedBudget);
  for(const {start,end} of mentions.sort((a,b)=>b.start-a.start))text=text.slice(0,start)+' '+text.slice(end);
  return text;
}

const buildResolutionPatterns=[
  ['4K',String.raw`4\s*[kк]|2160p|uhd|3840\s*[хx×]\s*2160`],
  ['1440p',String.raw`2\s*[kк]|1440p|w?qhd|2560\s*[хx×]\s*1440`],
  ['1080p',String.raw`1080p|full\s*hd|фулл?\s*(?:хд|hd)|fhd|1920\s*[хx×]\s*1080`],
].map(([resolution,pattern])=>[resolution,new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${pattern})(?![\p{L}\p{N}])`,'giu')]);

function buildResolutionMentions(text){
  const mentions=buildResolutionPatterns.flatMap(([resolution,pattern])=>[...text.matchAll(pattern)].map(match=>({
    start:match.index,end:match.index+match[0].length,resolution
  })));
  if(!mentions.length)return mentions;
  // Keep editing resolution in the original workload text. When a separate
  // sentence explicitly identifies the monitor, only use display targets
  // for the gaming floor. Ambiguous gaming targets still require a check.
  const sentence=({start,end})=>text.slice(0,start).split(/[.!?;\n]/u).at(-1)+' '+text.slice(end).split(/[.!?;\n]/u)[0];
  const display=/монитор|экран|диспле[йя]|monitor/iu;
  const video=/видеомонтаж|монтаж|монтир|premiere|davinci|видеоролик/iu;
  // No monitor mention is required to identify footage.
  return mentions.filter(m=>{
    const context=sentence(m);
    const local=context.split(/[,;]/u);
    const clause=text.slice(0,m.start).split(/[.!?;,\n]/u).at(-1)+' '+text.slice(m.end).split(/[.!?;,\n]/u)[0];
    const media=/видео|снима|камер|ролик|исходник|рендер|монтаж|монтир|premiere|davinci/iu;
    const before=text.slice(0,m.start).split(/[.!?;,\n]/u).at(-1);
    const after=text.slice(m.end).split(/[.!?;,\n]/u)[0];
    if(media.test(before)&&!display.test(before)&&/^\s*(?:и|а|плюс)\s+(?:игр|гейм)/iu.test(after))return false;
    if(media.test(clause)&&!display.test(clause)&&!/игр|гейм|gaming|fps|фпс/iu.test(clause))return false;
    if(local.length>1&&/игр|гейм|gaming|fps|фпс/iu.test(clause))return true;
    return !video.test(context)||display.test(context)||/игр|гейм|gaming|fps|фпс/iu.test(context);
  });
}

const cpuIndifference=/(?<!\p{L})(?:(?:интел|амд|intel|amd|процессор)(?:\s+(?:или|либо)\s+(?:интел|амд|intel|amd))?\s*[,—–-]?\s*без разницы|без разницы[ ,]+(?:интел|амд|intel|amd|процессор))(?!\p{L})/giu;
function parseBuildIntake(text, cities = []) {
  const message=String(text).toLocaleLowerCase('ru-RU').replace(/ё/g,'е');
  const result={};
  const aliases={'павлодар':/павлодар(?:е|а|у)?/u,'алматы':/алмат[ыае]/u,
    'астана':/астан[аеуы]/u,'караганда':/караганд[аеуы]/u,'экибастуз':/экибастуз(?:е|а|у)?/u};
  const words=message.match(/[\p{L}-]+/gu)||[];
  const locations=cities.filter(city=>{
    const name=city.toLocaleLowerCase('ru-RU').replace(/ё/g,'е');
    const alias=aliases[name];
    return alias?words.some(word=>word.match(alias)?.[0]===word):
      (' '+message.replace(/[^\p{L}\p{N}-]+/gu,' ')+' ').includes(' '+name+' ');
  });
  if(locations.length===1)result.city=locations[0];
  const budget=resolveBuildBudget(message);
  if(budget)result.budget=budget;
  const resolutions=new Set(buildResolutionMentions(stripBuildBudgets(message)).map(({resolution})=>resolution));
  if(resolutions.size===1)result.gamingResolution=[...resolutions][0];
  else if(!resolutions.size&&/разрешени\p{L}*\s*(?:пока\s*)?не\s*знаю/u.test(message))result.gamingResolution='unknown';

  if(message.search(cpuIndifference)>=0||/на усмотрение специалиста|процессор\s+(?:любой|на ваш выбор)/u.test(message))
    result.cpu='На усмотрение специалиста';
  else{
    const amd=/\bryzen\b|(?:процессор\p{L}*|cpu)\s*[:–-]?\s*(?:на\s+|от\s+)?amd\b|(?:^|[,;]\s*)(?:amd)(?=\s*[,;.]|$)|(?:^|[^\p{L}])(?:хочу|предпочитаю|на)\s+amd\b(?!\s+(?:radeon|rx\b|видеокарт))/u.test(message);
    const intel=/\bintel\b(?!\s+(?:arc|видеокарт))|\bcore\s+(?:ultra|i[3579])\b/u.test(message);
    if(amd!==intel)result.cpu=amd?'AMD':'Intel';
  }
  const games=/(?:roblox|роблокс|overwatch|apex legends|elden ring|киберпанк|cyberpunk|forza|форз[ауы]|valorant|валорант|pubg|fortnite|фортнайт|gta|гта|dota|дота|cs\s*2|кс\s*2|minecraft|майнкрафт|warzone|civilization|цивилизаци|football manager|s\.t\.a\.l\.k\.e\.r|сталкер|stalker)/u.test(message);
  const office=/(?:^|[^\p{L}\p{N}])(?:word|excel|1[сc]|документы|бухгалтерия)(?![\p{L}\p{N}])/u.test(message);
  const creative=/(?:premiere|премьер|davinci|photoshop|фотошоп|blender|блендер|after effects|autocad|revit|sketchup|solidworks|компас-?3d|рендер|монтаж|обработк\S*\s+фото|обучени\S*\s+(?:ии|модел))/u.test(message);
  if(games||/для игр|играю в|гейминг|игров(?:ой|ая|ую)|играть/u.test(message))result.purpose='Для игр';
  else if(creative||/для работы и творчества|рабочая станция/u.test(message))result.purpose='Для работы и творчества';
  else if(office||/для офиса|офисн(?:ый|ая|ую)/u.test(message))result.purpose='Для офиса';
  if(/не\s+срочно|могу\s+подождать/u.test(message))result.urgent=false;
  else if(/(?:^|[^\p{L}])(?:срочно|срочный|срочная|срочную)(?!\p{L})/u.test(message))result.urgent=true;
  if(/без\s+межгорода|только\s+из\s+наличия/u.test(message))result.localStock=true;
  const namedTask=/(?:игра(?:ть|ю) в|работаю в|для работы в|(?:игры|программы|задачи)\s*[:–—])\s*\p{L}/u.test(message)
    || /для игр[ \t]+(?!в[ \t]+|и[ \t]+|с[ \t]+|бюджет|full\s*hd|qhd|uhd)\p{L}/u.test(message);
  if(games||office||creative||namedTask)result.tasks=String(text).trim();
  return result;
}

function skipsTaskQuestions(text) {
  // No CPU brand preference is not a refusal to discuss workloads.
  text=text.replace(cpuIndifference,' ');
  if(/(?:игр(?:ы|а)?|программ(?:ы|а)?|задачи)\s+(?:мне\s+)?(?:не\s*важн\p{L}*|не\s+име\p{L}*\s+значени\p{L}*)/iu.test(text))return true;
  if(/(?:^|[^\p{L}])бе[х]?з\s+разницы(?!\p{L})|(?:^|[^\p{L}])(?:давайте|можно)\s+(?:сразу\s+)?(?:к\s+расч[её]ту|считать|посчитаем)|(?:^|[^\p{L}])(?:просто|сразу|уже)\s+(?:считай(?:те)?|посчитай(?:те)?|рассчитай(?:те)?)(?!\p{L})/iu.test(text))return true;
  return /не\s+(?:хочу|буду)\s+(?:отвечать|уточнять|перечислять|проходить\s+опрос|опрос)|(?:^|[^\p{L}])без\s+(?:этого|опроса|уточнений|вопрос(?:а|ов)|подробностей)(?!\p{L})|не\s+(?:спрашивайте|уточняйте)|просто\s+(?:подбери(?:те)?|посчитай(?:те)?|рассчитай(?:те)?)\s+(?:компьютер|сборку|под\s+бюджет|по\s+бюджету)/iu.test(text);
}

function requestsLargerSsd(text) {
  return /^(?:(?:постав(?:ь|ьте)|можно|хочу|нужен)\s+)?(?:(?:ssd|ссд)\s+(?:с\s+)?(?:(?:по)?больше(?:\s+объ[её]м\p{L}*)?|большего\s+объ[её]ма|пообъ[её]мнее)|(?:больше|увелич(?:ь|ьте|ить))\s+(?:объ[её]м\s+)?(?:ssd|ссд))[.!?]?$/iu.test(text.trim());
}

const partWords={ssd:/(?:^|[^\p{L}])(?:ssd|ссд|накопител\p{L}*)(?!\p{L})/iu,
  ram:/оператив\p{L}*|памят\p{L}*|озу|\bram\b/iu, hdd:/\bhdd\b|ж[её]стк\p{L}*\s+диск/iu,
  gpu:/видеокарт|\bgpu\b|\brtx\b|\bradeon\b/iu, psu:/блок\p{L}*\s+питан|(?:^|[^\p{L}])бп(?!\p{L})|\bpsu\b/iu,
  case:/корпус(?!н)/iu, fan:/вентилятор|корпусн\p{L}*\s+кулер/iu, cooling:/кулер|охлажден|сжо|башн/iu,
  cpu:/(?:^|[^\p{L}])проц(?:ессор\p{L}*|а|у)?(?!\p{L})|\bcpu\b|\bryzen\b/iu, board:/материнск|матплат/iu};
const componentTypes=text=>Object.entries(partWords).filter(([type,pattern])=>
  pattern.test(text)&&(type!=='cooling'||!partWords.fan.test(text))).map(([type])=>type);
function componentPriceLimit(text){
  const match=/\s+до\s+(\d+(?:[ \u00a0\u202f]\d{3})*(?:[.,]\d+)?)\s*(тыс(?:яч[аи]?)?\.?|[кk]|₸|тенге|тг)(?![\p{L}\p{N}])/iu.exec(text);
  if(!match)return null;
  const types=componentTypes(text.slice(0,match.index).split(/[,;.!?]|\s+и\s+/iu).at(-1));
  if(types.length!==1)return null;
  const value=Number(match[1].replace(/\s/g,'').replace(',','.'))*(/^(?:тыс|[кk]$)/iu.test(match[2])?1000:1);
  if(!Number.isSafeInteger(value)||value<1)return null;
  return {type:types[0],value,text:text.slice(0,match.index)+text.slice(match.index+match[0].length)};
}
function splitPartChanges(text){
  const fragments=text.trim().split(/\s*(?:[;\n]|,\s+(?:и\s+)?|\s+и\s+)\s*/iu);
  const clauses=[];
  for(const fragment of fragments){
    if(!fragment)continue;
    if(clauses.length&&!componentTypes(fragment).length)clauses[clauses.length-1]+=' '+fragment;
    else clauses.push(fragment);
  }
  return clauses.every(clause=>componentTypes(clause).length===1)?clauses:[text];
}

function catalogBuildChange(text) {
  const request=text.trim().replace(/[.!?]+$/u,'').trim().replace(/\s+/gu,' ');
  const part=request.replace(/^(?:пожалуйста,?\s+)?(?:постав(?:ь|ьте|ить)|замени(?:ть|те)?|поменя(?:й|йте|ть)|установи(?:ть|те)?|подбери(?:те)?|хочу|можно(?:\s+поставить)?|(?:мне\s+)?нуж(?:ен|на|но|ны))\s+/iu,'');
  const processor='(?:проц(?:ессор)?|cpu)';
  const faster='(?:помощнее|мощнее|быстрее|производительнее|(?:более\\s+)?(?:мощный|производительный|быстрый))';
  if(new RegExp(`^(?:${processor}\\s+(?:на\\s+)?(?:чуть\\s+)?${faster}|${faster}\\s+${processor})(?:\\s+для\\s+игр)?$`,'iu').test(part))return {fasterCpu:true};
  const memory=/^(?:(\d{1,3})\s*(?:гб|gb|гиг(?:а|ов)?)\s+(?:озу|ram|оператив\p{L}*(?:\s+памят\p{L}*)?)|(?:озу|ram|оператив\p{L}*(?:\s+памят\p{L}*)?)\s+(?:на\s+)?(\d{1,3})\s*(?:гб|gb|гиг(?:а|ов)?))$/iu.exec(part);
  if(memory)return {minMemoryGB:Number(memory[1]||memory[2])};
  const drive=/^(?:(добав(?:ь|ьте|ить))\s+)?(?:(второй|дополнительный|два|2)\s+)?(?:ssd|ссд|накопител(?:ь|я|ей))(?:\s+(?:на\s+|по\s+)?(\d+(?:[.,]\d+)?)\s*(тб|tb|гб|gb))?$/iu.exec(part);
  if(drive&&(drive[1]||drive[2]||drive[3]))return {ssdCount:drive[1]||drive[2]?2:1,
    ...(drive[3]?{ssdCapacityGB:Number(drive[3].replace(',','.'))*(/^(?:тб|tb)$/iu.test(drive[4])?1000:1)}:{}),
    bothSsds:/^(?:два|2)$/iu.test(drive[2]||'')};
  if(/^(?:накопитель\s+(?:по)?больше|больше\s+объ[её]м\p{L}*\s+накопител\p{L}*)$/iu.test(part))return {largerSsd:true};
  const optional=/^(добав\p{L}*|убер\p{L}*|удал\p{L}*|исключ\p{L}*)\s+(.+)$/iu.exec(request);
  if(optional){
    const label=optional[2];
    const type=/^(?:дискретную\s+)?(?:видеокарт[ау]|gpu)$/iu.test(label)?'gpu':
      /^(?:hdd|ж[её]сткий диск)(?:\s+(?:на\s+)?\d+(?:[.,]\d+)?\s*(?:тб|tb|гб|gb))?$/iu.test(label)?'hdd':
      /^(?:корпусн\p{L}*\s+)?(?:вентилятор\p{L}*|кулер\p{L}*\s+корпуса)$/iu.test(label)?'fan':null;
    if(type)return {optionalPart:type,include:/^добав/iu.test(optional[1])};
  }
  if(/^(?:замен\p{L}*|поменя\p{L}*|подбер\p{L}*)\s+(?:другой\s+)?корпус$/iu.test(request))return {swapCase:true};
  if(componentPriceLimit(request))return {partPrice:true};
  if(/^(?:бел(?:ый|ого) корпус|корпус на белый)$/iu.test(part))return {colorScope:'case'};
  if(/^(?:видеокарт[ау] (?:по)?дешевле|(?:по)?дешевле видеокарт[ау]|(?:кулер|охлаждение) (?:по)?тише|(?:по)?тише (?:кулер|охлаждение))$/iu.test(part))return {};
  if(/^(?:(?:кулер|охлаждение|сжо) на )?(?:воздушн(?:ый(?: кулер)?|ое(?: охлаждение)?)|сжо|жидкостное(?: охлаждение)?)$/iu.test(part))return {cooling:true};
  return null;
}

function deliveryQuestion(text){
  const message=text.trim().toLocaleLowerCase('ru-RU').replace(/ё/g,'е');
  const months=['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
  const date=/(?:^|[^\p{L}])(?:к|до|на)\s+(\d{1,2})(?:\s+(января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)|\.(\d{1,2}))(?:[.\s]+(20\d{2}))?(?![\p{L}\d]|\s+(?:тыс|тенге|тг|₸))/u.exec(message);
  if(date)return `date:${date[4]||''}:${date[3]||months.indexOf(date[2])+1}:${date[1]}`;
  const weekday=/(?:к|до|на|в)\s+(понедельник|вторник|сред[уе]|четверг|пятниц[уе]|суббот[уе]|воскресень[ею])(?!\p{L})/u.exec(message);
  if(weekday&&/готов|собер|собрат|можно|успее|достав|забра|получ/u.test(message))
    return 'weekday:'+['воскрес','понедель','втор','сред','четвер','пятниц','суббот'].findIndex(day=>weekday[1].startsWith(day));
  const days=/(?:за|через|в течение)\s+(\d{1,2})\s+д(?:ень|ня|ней)(?!\p{L})/u.exec(message);
  if(days&&/готов|собер|собрат|можно|успее|достав|забра|получ/u.test(message))return 'days:'+Number(days[1]);
  const deadline=/(?<!\p{L})(сегодня|завтра)(?!\p{L})/u.exec(message)?.[1];
  if(deadline&&(/^(?:а\s+)?(?:(?:можно(?:\s+ли)?|на)\s+)?(?:сегодня|завтра)(?:\s+можно)?[.!?\s]*$/u.test(message)||
      /можно(?:\s+ли)?\s+(?:сегодня|завтра)(?!\p{L})/u.test(message)||
      /забрат|забер|самовывоз|готов|собер|собрат|успее|достав|получ/u.test(message)))
    return deadline==='сегодня'?'today':'tomorrow';
  if(/по\s+срокам|каки[ей]\s+срок|срок\s+(?:готовности|сборки|доставки)|из\s+(?:местного\s+)?наличия|без\s+межгорода|сколько\s+ждать|самовывоз|(?:можно|нужно|нельзя|вариант|сборк\p{L}*)\s+(?:чуть\s+)?(?:быстрее|раньше)|(?:(?:когда|как\s+скоро)|к\s+какому\s+числу).{0,35}(?:забрат|забер|готов|собер|собрат|достав|получ)/u.test(message))
    return 'dates';
  return null;
}

function deliveryChangeRequest(text){
  const clauses=text.split(/\s*(?:[,;]|\s+(?:и\s+)?чтобы\s+)\s*/iu);
  const matched=clauses.filter(clause=>componentTypes(clause).length&&
    (splitPartChanges(clause).some(part=>catalogBuildChange(part)||requestsLargerSsd(part))||/замен|поменя|добав|убер|удал|подбер|постав|установ/iu.test(clause)));
  return matched.length?matched.join('; '):null;
}

function resolveDeliveryDate(requested,today,tomorrow){
  if(requested==='today')return today;
  if(requested==='tomorrow')return tomorrow;
  if(!requested||requested==='dates'||!/^\d{4}-\d{2}-\d{2}$/.test(today||''))return null;
  const base=new Date(today+'T00:00:00Z');
  const [kind,first,month,day]=requested.split(':');
  if(kind==='date'){
    const year=first?Number(first):base.getUTCFullYear();
    const date=new Date(Date.UTC(year,Number(month)-1,Number(day)));
    if(date.getUTCMonth()!==Number(month)-1||date.getUTCDate()!==Number(day))return null;
    if(!first&&date<base)date.setUTCFullYear(year+1);
    return date>=base?date.toISOString().slice(0,10):null;
  }
  const offset=kind==='weekday'?(Number(first)-base.getUTCDay()+7)%7:kind==='days'?Number(first):NaN;
  if(!Number.isSafeInteger(offset)||offset<0)return null;
  base.setUTCDate(base.getUTCDate()+offset);
  return base.toISOString().slice(0,10);
}

// Explicit answers are also understood without a model. Leave ambiguous choices open.
function intakeChoices(text){
  const s=String(text||'').toLowerCase();
  const minimumCost=/(?:максимально|предельно|самый|самую|как можно)\s+(?:бюджетн|дешев|дешёв|недорог)|минимальн\p{L}*\s+(?:цен|стоимост)|по минимуму/iu.test(s)&&!/не\s+(?:максимально|самый|самую|по минимуму)/iu.test(s);
  const full=/полная оплата|при полной оплате|оплат[аиу] сразу|наличными/iu.test(s);
  const loan=/в (?:рассрочк|кредит)/iu.test(s);
  const layout=s.match(/(?:^|[^\d])([1248])\s*[хx×*]\s*(\d{1,3})\s*(?:гб|gb)/iu);
  const ddr=s.match(/\bddr\s*([345])\b/i);
  const memory=layout&&/ddr|озу|оператив|памят|ram\b/iu.test(s)&&!/(?:или|либо|например|вместо|не хочу)/iu.test(s)
    ?{modules:+layout[1],eachGB:+layout[2],type:ddr?'DDR'+ddr[1]:null}:null;
  return {minimumCost,budgetPayment:full===loan?null:full?'full':'installment',memory};
}

function hasBuildBrief(profile,preferences=profile.partPreferences){
  return Boolean(profile.purpose&&profile.tasks?.trim()&&(profile.budget||preferences?.minimumCost));
}
function nextBuildQuestion(profile) {
  if(!profile.city)return 'city';
  if(!profile.purpose)return 'purpose';
  if(profile.skippedTaskQuestions)return profile.budget||profile.partPreferences?.minimumCost?'build':'budget';
  if(!profile.tasks)return 'tasks';
  if((profile.purpose==='Для игр'||profile.partPreferences?.workloadProfile?.tasks?.some(task=>task.application==='gaming'))&&
    !profile.partPreferences?.gamingResolution)return 'resolution';
  if(!profile.budget&&!profile.partPreferences?.minimumCost)return 'budget';
  return 'build';
}

if(typeof module==='object'&&module.exports)module.exports={intakeChoices,parseBuildIntake,nextBuildQuestion,hasBuildBrief,skipsTaskQuestions,requestsLargerSsd,catalogBuildChange,
  componentPriceLimit,componentTypes,splitPartChanges,deliveryQuestion,deliveryChangeRequest,resolveDeliveryDate,
  conditionalCeiling,resolveBuildBudget,buildBudgetMentions,stripBuildBudgets,buildResolutionMentions};
