'use strict';
const {memoryProfileSupport,timings}=require('./component-budget.cjs');
const {assignM2Drives}=require('./m2-storage.cjs');
const memoryCategory='Оперативная память';

function memoryTradeoff(parts,inventory,validate,warnings=[],readyDate,upgradeFor){
  const selected=parts.find(part=>part.category===memoryCategory);
  const spec=row=>row?.component?.facts?.memorySpecifications?.value;
  const selectedRow=inventory.find(row=>row.skuOver===selected?.skuOver);
  const current=spec(selectedRow);
  const delay=current&&timings(current).ns?.[0];
  const capacity=current?.capacityGB*selected?.quantity,modules=current?.moduleCount*selected?.quantity;
  if(!current?.memoryType||!delay||!(capacity>0)||!Number.isSafeInteger(modules)||modules<1||!(selected.price>0))return null;

  const candidates=inventory.flatMap(row=>{
    if(row.category!==memoryCategory||row.skuOver===selected.skuOver)return [];
    const next=spec(row),quantity=capacity/next?.capacityGB;
    if(next?.memoryType!==current.memoryType||!Number.isSafeInteger(quantity)||quantity<1||
       next.moduleCount*quantity!==modules||!(row.offer?.quantity>=quantity))return [];
    const nextDelay=timings(next).ns?.[0],price=Math.round(row.offer.price*quantity*100)/100;
    if(!nextDelay||!(price>0))return [];
    const faster=next.speedMTs>current.speedMTs;
    const lower=nextDelay<delay,cheaper=price<selected.price;
    if((nextDelay===delay&&next.speedMTs===current.speedMTs)||(!lower&&!faster&&!cheaper))return [];
    const betterValue=cheaper&&nextDelay<=delay&&next.speedMTs>=current.speedMTs;
    return [{skuOver:row.skuOver,product:row.product,quantity,price,next,delay:nextDelay,betterValue}];
  }).sort((a,b)=>Number(b.betterValue)-Number(a.betterValue)||a.price-b.price||a.delay-b.delay);

  let remainingChecks=6;
  for(const alternative of candidates){
    if(upgradeFor){
      // Keep the capacity and module count, improve at least one metric without losing the other.
      if(alternative.delay>delay||alternative.next.speedMTs<current.speedMTs||
        alternative.price-selected.price>upgradeFor.budget-upgradeFor.total)continue;
      if(!remainingChecks--)break;
    }
    const checked=validate(parts.map(part=>part===selected
      ?{skuOver:alternative.skuOver,quantity:alternative.quantity}
      :{skuOver:part.skuOver,quantity:part.quantity}));
    const onlyOverBudget=checked.violations.length===1&&checked.violations[0].code==='budget_exceeded'&&
      !checked.unknowns.length;
    if((!checked.ok&&!onlyOverBudget)||!checked.warnings.every(warning=>warnings.includes(warning))||
       (readyDate&&!(checked.schedule?.readyDate<=readyDate)))continue;
    const price=checked.parts?.find(part=>part.skuOver===alternative.skuOver)?.price??alternative.price;
    const difference=Math.round((price-selected.price)*100)/100;
    const format=value=>value.toLocaleString('ru-RU',{maximumFractionDigits:2});
    const describe=(product,memory,ns)=>{
      const model=[product?.manufacturer,product?.article].filter(Boolean).join(' ');
      const cl=Math.round(ns*memory.speedMTs/2000);
      const spec=`${memory.memoryType}‑${memory.speedMTs} CL${cl}, задержка чтения ${format(ns)} нс`;
      return model?`${model} (${spec})`:spec;
    };
    if(upgradeFor){
      const part=checked.parts?.find(p=>p.skuOver===alternative.skuOver);
      if(!checked.ok||!part?.name||!Number.isFinite(checked.total)||checked.total>upgradeFor.budget||
        !readyDate||!checked.schedule?.readyDate||Math.abs(checked.total-upgradeFor.total-difference)>0.005)continue;
      const reason=alternative.delay<delay
        ?`Память начнёт отдавать данные быстрее. Расчётная задержка CAS снизится с ${format(delay)} до ${format(alternative.delay)} нс при паспортных настройках.`
        :`При той же задержке CAS скорость передачи вырастет с ${format(current.speedMTs)} до ${format(alternative.next.speedMTs)} MT/s по паспорту.`;
      return {from:selected.skuOver,skuOver:alternative.skuOver,quantity:alternative.quantity,name:part.name,
        price,category:memoryCategory,total:checked.total,reason,readyDate:checked.schedule.readyDate,
        comparison:[`Память в сборке — ${describe(selectedRow.product,current,delay)}.`,`Вариант замены — ${describe(alternative.product,alternative.next,alternative.delay)}.`].join(' '),
        equalSpeed:alternative.next.speedMTs===current.speedMTs};
    }
    const currentNote=`Память в сборке — ${describe(selectedRow.product,current,delay)}.`;
    const replacementNote=`Вариант замены — ${describe(alternative.product,alternative.next,alternative.delay)}.`;
    const speedNote=alternative.next.speedMTs===current.speedMTs
      ?`Паспортная скорость у обоих вариантов — ${format(current.speedMTs)} MT/s.`
      :`Паспортная скорость — ${format(current.speedMTs)} MT/s у памяти в сборке и ${format(alternative.next.speedMTs)} MT/s у замены.`;
    let priceNote='Цена памяти при замене останется прежней.';
    if(difference){
      const amount=format(Math.abs(difference))+' ₸';
      const percent=Math.round(100*Math.abs(difference)/selected.price);
      const impact=percent?` (${difference>0?'+':'−'}${format(percent)}% от цены памяти в сборке)`:'';
      priceNote=`Замена ${difference>0?'дороже':'дешевле'} на ${amount}${impact}.`;
    }
    return [currentNote,replacementNote,speedNote,priceNote].join(' ');
  }
  return null;
}

function storageReadBenefit(board,drive,cpuName,sataDevices,editing,gaming){
  const read=drive.sequentialReadMBs;
  if(!Number.isFinite(read)||read<=0)return null;
  const link=assignM2Drives(board,[drive],{cpuName,sataDevices}).performance?.[0];
  if(!link?.ceiling)return null;
  const files=editing?'видеоисходников':gaming?'игровых файлов':'файлов';
  const speed=value=>value.toLocaleString('ru-RU')+' МБ/с';
  if(read>link.ceiling){
    const ceiling=Math.round(link.ceiling/100)*100||link.ceiling;
    return `При чтении крупных ${files} разъём платы ограничивает скорость SSD. Предел подключения — около ${speed(ceiling)} при паспортной скорости SSD до ${speed(read)}.`;
  }
  return `Для чтения крупных ${files} накопитель рассчитан на скорость до ${speed(read)}. Разъём платы поддерживает такую скорость.`;
}

function buildAdvantages(parts,inventory,request){
  const selected=parts.map(part=>({part,row:inventory.find(row=>row.skuOver===part.skuOver)}));
  const find=key=>selected.find(item=>item.row?.component?.facts?.[key]);
  const spec=key=>find(key)?.row.component.facts[key].value;
  const ram=spec('memorySpecifications'),board=spec('motherboardSpecifications');
  const psu=spec('powerSupplySpecifications');
  const benefits=[];
  if(request){
    const tasks=(request.workloadProfile||request.partPreferences?.workloadProfile)?.tasks||[];
    const editing=tasks.some(task=>task.application==='premiere')||/premiere|da\s*vinci|монтаж|видеоредакт/i.test(request.tasks||'');
    const gaming=request.purpose==='Для игр'||tasks.some(task=>task.application==='gaming');
    const cpuRow=find('processorSpecifications')?.row;
    const drives=selected.flatMap(({part,row})=>{
      const disk=row?.component?.facts?.solidStateDriveSpecifications?.value;
      if(!disk||!Number.isSafeInteger(part.quantity)||part.quantity<1)return [];
      return [{disk,quantity:part.quantity,nvme:/nvme|pci.?e/i.test(disk.interface||'')}];
    });
    const count=drives.reduce((sum,drive)=>sum+drive.quantity,0);
    const type=drives.every(drive=>drive.nvme)?'NVMe SSD':'SSD';
    if(count>1)benefits.push(`${count===2?'Два':count} ${type} позволяют разделить ${editing?'исходники и медиакэш':'систему и файлы'}.`);
    if(count===1&&drives[0].nvme){
      const sataDevices=selected.filter(({row})=>row?.component?.facts?.hardDriveSpecifications)
        .reduce((sum,{part})=>sum+part.quantity,0);
      const storage=storageReadBenefit(board,drives[0].disk,cpuRow?.product?.name,sataDevices,editing,gaming);
      if(storage)benefits.push(storage);
    }
  }
  if(board){
    if(board.wifiBuiltIn===true)benefits.push('Встроенный Wi-Fi — подключение к беспроводной сети без покупки отдельного адаптера.');
    if(/\b(?:2\.5|5|10)\s*Gigabit/i.test(board.lan||''))benefits.push(`Быстрый обмен файлами по локальной сети — ${board.lan}, если эту скорость поддерживает Ваш роутер и остальная сеть.`);
  }
  if(ram){
    const support=memoryProfileSupport(ram,board);
    if(support.common.length)benefits.push(`Память и плата поддерживают ${support.common.join(' / ')} для настройки готовым профилем BIOS.`);
  }
  if(psu&&/gold|platinum|titanium/i.test(psu.efficiencyCertification||''))
    benefits.push(`Эффективное использование электроэнергии — блок питания имеет сертификат ${psu.efficiencyCertification}, подтверждающий его энергоэффективность.`);
  return benefits;
}
// Reuse the already audited decision: no separate paid sales-copy request.
const customerExplanationRules=`The UI supplies the heading "Преимущества этой сборки". Return only the points, without headings. Write 1-4 short natural Russian points, one concise sentence per line separated by a newline, without bullet markers or Markdown, at most 650 characters in total: the main allocation decision for the named tasks and only practical, meaningful advantages or material compromises established by actual comparisons. Do not force a comparison or a compromise when none matters. Explain the consequence for the customer, not just a component feature. Skip generic CPU/GPU roles. Lead with the requested game or application. Explain any verified saving. The UI compares RAM and calculates upgrades. Compare FPS only within the same measured test, citing the source. Use only supplied facts and actual comparisons. Do not invent needs, prices, savings, benchmarks, speed, silence, reliability, future-proofing or application suitability. If a proposed performance benefit cannot be substantiated, omit that benefit rather than appending a disclaimer about missing tests. Omit generic notices that case fans are included. Explain technical claims with a concrete consequence for the named tasks in plain language. Omit certification, routine compatibility or generic "good balance" when the real decision concerns CPU/GPU/RAM/storage. Do not mention option IDs, SKU codes, JSON fields, the audit, search steps or protocol. Do not mention unmeasured FPS, lack of FPS tests, or phrases like "this does not confirm an FPS gain" in customer summary. If the customer explicitly asks about FPS, answer honestly in the dialogue; never invent a number. Keep measurement gaps in the internal limitations. In customer-facing summary omit memory and storage capacities, free DIMM slot counts and USB4 port counts. Describe the practical decision using the remaining verified facts. Retain the complete recorded specifications and warnings elsewhere. Higher recorded memory transfer rate can be stated as a bandwidth advantage at the same capacity; do not turn it into a claim about game FPS or guarantee an XMP/EXPO frequency unsupported by the board. Keep genuinely material limitations visible, such as insufficient RAM/storage for explicitly stated needs, required extra purchases or unresolved connection issues. When budget is insufficient, explain the minimum variant's useful features and limits; the server shows the exact deficit separately. Leave detailed evidence in structured fields.
`;
module.exports={buildAdvantages,customerExplanationRules,memoryTradeoff};
