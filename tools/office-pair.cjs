'use strict';
const {casePriority}=require('./candidate-priorities.cjs');
const {caseFanOptions,fanCategory}=require('./case-fan-options.cjs');
const {profileFor}=require('./workload-profile.cjs');
const {socketName,chipsetSocket}=require('./pc-builder.cjs');
const {allowedCpuChipsets}=require('./cpu-chipset-policy.cjs');
const BOARD='Материнские платы',CASE='Корпуса';

function officePolicy(request){
  const prefs=request.partPreferences||{},pins=prefs.skus||{};
  if(request.purpose!=='Для офиса'||request.manualEdit||
    profileFor(request.purpose,prefs,request.tasks).tasks.some(t=>t.application==='gaming'))return null;
  // Protect each requested category independently, including older free-text sessions.
  const text=[request.tasks,request.customerWishes].join(' ').toLowerCase();
  const changeBoard=!pins[BOARD]&&!/(?:материнск|матплат|материнк|мать(?!\p{L})|motherboard|чипсет|\b[abhxz][1-9]\d{2}|wi[ -]?fi|вай[ -]?фай|bluetooth|блютуз|usb|слот|разъ[её]м|(?:^|\s)порт(?!атив)|hdmi|displayport|type[ -]?c|raid|thunderbolt|ethernet|сетев[а-я]+ карт)/u.test(text);
  const changeCase=!pins[CASE]&&!pins[fanCategory]&&!prefs.includeCaseFans&&prefs.maxFanNoiseDba===undefined&&
    !prefs.colorPreference&&!casePriority(request)&&!request.rankBy?.includes('noiseDba')&&
    !/корпус|аквариум|панорам|компакт|подсвет|rgb|стекл|тих[а-я]|шум|сетчат|вентилятор|дизайн|цвет|стил[ьяе]|киберпанк|аниме|маленьк|миниатюр|без света|низкопрофильн|бел[а-я]+ (?:пк|сборк)|mini.itx|\bsff\b|\bcase\b/u.test(text);
  return changeBoard||changeCase?{changeBoard,changeCase}:null;
}

function cheapestPair({build,request,policy,source,board,boardPart,main,cooler,fanRows,check,appearance}){
  const cpuSku=build.parts.find(p=>p.category==='Процессоры')?.skuOver;
  const cpu=source.find(r=>r.skuOver===cpuSku);
  if(!cpu)return null;
  const sorted=(category,change,current)=>source.filter(r=>r.category===category&&(change||r.skuOver===current.skuOver))
    .sort((a,b)=>a.offer.price-b.offer.price||Number(b.skuOver===current.skuOver)-Number(a.skuOver===current.skuOver));
  const boards=sorted(BOARD,policy.changeBoard,boardPart);
  const cases=sorted(CASE,policy.changeCase,main);
  const pick=({skuOver,quantity})=>({skuOver,quantity});
  const fixed=build.parts.filter(p=>p.category!==BOARD&&p.category!==CASE&&p.category!==fanCategory);
  const rest=fixed.map(pick),base=fixed.reduce((sum,p)=>sum+p.price,0);
  const fans=build.parts.filter(p=>p.category===fanCategory);
  const unchanged={parts:fans.map(pick),cost:fans.reduce((sum,p)=>sum+p.price,0)};
  // Sorted lower bounds prune the cross product. Only the exact validator can approve a pair.
  let best=null,limit=build.total;
  for(const row of boards){
    const spec=row.component?.facts?.motherboardSpecifications?.value;
    if(!spec||socketName(spec.socket)!==socketName(board.socket)||spec.memoryType!==board.memoryType||
      chipsetSocket(spec.chipset)!==socketName(board.socket)||!allowedCpuChipsets(cpu,spec.chipset))continue;
    const subtotal=base+row.offer.price;
    if(!cases.length||subtotal+cases[0].offer.price>=limit)break;
    for(const box of cases){
      const floor=subtotal+box.offer.price;
      if(floor>=limit)break;
      const meta=appearance(box);
      if(!meta)continue;
      const options=policy.changeCase?caseFanOptions(request,fanRows,box.component.facts.caseSpecifications.value,spec,cooler):[];
      if(box.skuOver===main.skuOver)options.push(unchanged);
      for(const fan of options){
        if(floor+fan.cost>=limit)continue;
        const candidate=[...rest,{skuOver:row.skuOver,quantity:1},{skuOver:box.skuOver,quantity:1},...fan.parts];
        const checked=check(candidate);
        if(!checked.ok||checked.total>=limit||!checked.schedule?.readyDate||checked.schedule.readyDate>build.readyDate||
          !checked.warnings.every(w=>build.warnings?.includes(w)))continue;
        limit=checked.total;
        best={meta,kind:meta.kind||'other',checked,candidate};
      }
    }
  }
  return best;
}
module.exports={officePolicy,cheapestPair};
