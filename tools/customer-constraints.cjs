'use strict';
// Derived by the existing dialogue call. Never accept predicates or regexps from the model.
const categories={cpu:'Процессоры',gpu:'Видеокарты',board:'Материнские платы',ram:'Оперативная память',
  ssd:'Твердотельные диски (SSD)',psu:'Блоки питания',case:'Корпуса',cooler:'Кулеры для процессоров',
  hdd:'Жесткие диски 3.5" (для ПК)',aio:'Системы водяного / жидкостного охлаждения (СЖО)',fan:'Охлаждение для корпусов ПК'};
const fields={part:{type:'string',enum:Object.keys(categories)},model:{type:'string',maxLength:72},
  minimum:{type:'integer',minimum:0,maximum:65536}};
const schema={type:'array',maxItems:10,items:{type:'object',additionalProperties:false,properties:fields,required:Object.keys(fields)}};
const norm=s=>String(s||'').toLowerCase().replace(/[^a-zа-яё0-9]+/gu,'');
// One numeric dimension per category. Other wishes remain in the dialogue for audit.
const units={
  cpu:['ядер','яд(?:ер|ра|ро|р)?|cores?'],ram:['ГБ','гб|gb'],gpu:['ГБ видеопамяти','гб|gb'],
  ssd:['ГБ','гб|gb|тб|tb'],hdd:['ГБ','гб|gb|тб|tb'],psu:['Вт','вт|w|ватт(?:а|ов)?'],
  cooler:['Вт TDP','вт|w|ватт(?:а|ов)?'],aio:['мм радиатора','мм|mm'],fan:['мм','мм|mm'],
  board:['слотов ОЗУ','(?:слот(?:а|ов)?|разъ[её]м(?:а|ов)?)\\s+(?:озу|dimm|памяти|ram)'],
  case:['мм для видеокарты','(?:мм|mm)\\s+(?:для |под )?(?:видеокарт[уы]|gpu)']
};
const generic={cpu:'процессор|cpu',gpu:'видеокарта|gpu',ram:'озу|оперативная память|ram',ssd:'ssd|ссд',
  hdd:'hdd|ж[её]сткий диск',psu:'бп|блок питания|psu',board:'материнская плата|матплата',
  case:'корпус',cooler:'кулер для процессора|кулер',aio:'сжо',fan:'вентилятор'};
function splitConstraint(part,model,minimum){
  model=model.trim().replace(/[‑–−]/gu,'-');
  const bound='(?:не\\s+(?:менее|меньше|ниже)|минимум|от|>=|≥|at least|min\\.?)';
  const pattern=new RegExp('(^|[\\s,;:(])(?:(?:с|на|объ[её]мом|мощностью|tdp|vram)\\s+)?('+bound+')?\\s*(\\d{1,5})\\s*\\+?\\s*('+units[part][1]+')(?![\\p{L}\\d/])(?:\\s+(?:видеопамяти|и более|и выше))?','iu');
  const m=model.match(pattern);
  if(m&&(m[2]||!/(?:не более|не больше|до|ровно|максимум|не выше|[<>≤]|\d\s*[xх×]|\d[.,])\s*$/iu.test(model.slice(0,m.index).trim()))){
    const value=Number(m[3])*(/^(тб|tb)$/iu.test(m[4])?1000:1);
    if(value>0&&value<=65536){
      minimum=Math.max(minimum,value);
      model=(model.slice(0,m.index+m[1].length)+' '+model.slice(m.index+m[0].length)).replace(/\(\s*\)/g,' ')
        .replace(/^[\s,;:]+|[\s,;:]+$/g,'').trim();
    }
  }
  model=model.replace(new RegExp('^(?:'+generic[part]+')(?:\\s+|$)','iu'),'').trim();
  return {part,model,minimum};
}
function normalize(items){
  if(!Array.isArray(items))return [];
  return items.slice(0,10).filter(Boolean).flatMap(({part,model,minimum}={})=>{
    if(!Object.hasOwn(categories,part)||typeof model!=='string'||model.length>72||
      !Number.isInteger(minimum)||minimum<0||minimum>65536)return [];
    ({model,minimum}=splitConstraint(part,model,minimum));
    return norm(model)||minimum?[{part,model,minimum}]:[];
  });
}
function fromRequest(body){
  const extracted=normalize(body.constraints);
  // Older sessions have only the confirmed task summary. Also handle a model
  // returning just "10 cores" despite explicitly confirming the i7 family.
  const text=body.tasks||'';
  if(/или|либо|желательно|например|не нужен|не обязател|кроме|вместо|можно|сравн|предпоч|без |не core|ryzen|аналог|уровн|эквивалент|альтернатив|отказ|не ниже/i.test(text))return extracted;
  const cpu=[...text.matchAll(/\bcore\s+(i[3579](?:-\d{4,5}[a-z]{0,3})?)\b/ig)];
  if(cpu.length!==1)return extracted;
  const n=re=>Number(text.match(re)?.[1]||0);
  const implied=normalize([{part:'cpu',model:cpu[0][1],minimum:n(/(\d+)\s*яд/i)},
    {part:'ram',model:'',minimum:n(/озу\s*(\d+)\s*гб/i)},
    {part:'ssd',model:'',minimum:n(/(?:ssd|ссд)\s*(\d+)\s*гб/i)}]);
  if(!extracted.length)return implied;
  if(!extracted.some(rule=>rule.part==='cpu'&&rule.model))extracted.push(implied[0]);
  return extracted;
}
function memoryFits(spec,quantity,layout){
  if(!layout)return true;
  return (!layout.type||spec.memoryType===layout.type)&&spec.moduleCount*quantity===layout.modules&&
    spec.capacityGB*quantity===layout.modules*layout.eachGB;
}
function match(row,rule,quantity){
  const facts=row.component?.facts||{};
  const spec=facts[require('./pc-builder.cjs').CATEGORY_FACT[row.category]]?.value||{};
  const model=norm(rule.model);
  const names=[row.product.name,row.component?.officialModel,row.product.article,spec.gpu,rule.part==='ram'?spec.memoryType:null];
  if(rule.part==='gpu'&&/^(?:geforce)?rtx\d{4}$/.test(model)&&/\d{4}\s*(?:ti|super)/i.test(spec.gpu||row.product.name))return false;
  if(model&&!names.some(name=>norm(name).includes(model)))return false;
  // A requested exact Intel SKU must not silently become the F/K/KF variant.
  if(rule.part==='cpu'&&/^(?:intel)?(?:core)?i[3579]\d{4,5}[a-z]{0,3}$/.test(model)){
    const sku=model.replace(/^(?:intel)?(?:core)?/,'');
    if(!names.some(name=>String(name||'').toLowerCase().match(/\bi[3579][-\s]*\d{4,5}[a-z]{0,3}\b/g)?.some(s=>norm(s)===sku)))return false;
  }
  if(!rule.minimum)return true;
  switch(rule.part){
    case 'cpu':return spec.cores>=rule.minimum;
    case 'ram':return quantity==null||spec.capacityGB*quantity>=rule.minimum;
    case 'hdd':case 'ssd':return spec.capacityGB>=rule.minimum;
    case 'gpu':return spec.memoryGB>=rule.minimum;
    case 'board':return spec.memorySlots>=rule.minimum;
    case 'case':return spec.maxGpuLengthMm>=rule.minimum;
    case 'cooler':return spec.tdpW>=rule.minimum;
    case 'aio':return spec.radiatorSizeMm>=rule.minimum;
    case 'fan':return Number(String(spec.size||'').match(/\d{2,3}/)?.[0])>=rule.minimum;
    case 'psu':return spec.ratedPowerW>=rule.minimum;
    default:return true;
  }
}
function restrict(data,rules){
  return {...data,getBuildCandidates(...args){
    return data.getBuildCandidates(...args).filter(row=>rules.every(rule=>
      row.category!==categories[rule.part]||match(row,rule)));
  }};
}
function satisfies(build,index,rules){
  return rules.every(rule=>build.parts.some(p=>{
    const row=index.get(p.skuOver);
    return row?.category===categories[rule.part]&&match(row,rule,p.quantity||1);
  }));
}
function describe({part,model,minimum}){
  const unit=units[part][0];
  return [categories[part],model,minimum?'от '+minimum+' '+unit:''].filter(Boolean).join(' ');
}
module.exports={memoryFits,schema,normalize,fromRequest,restrict,satisfies,describe};
