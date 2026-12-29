'use strict';
const {analyzeGames}=require('./game-context.cjs');

// Prefer the customer's task. Keep all figures tied to this exact offer.
function consultantPoints(build,request,countFans,inventory){
  const points=[];
  const add=(title,text)=>points.push({title,text});
  const gpu=build.parts.find(p=>p.category==='Видеокарты');
  const tasks=request.tasks||build.tasks||'';
  const gaming=(build.purpose||request.purpose)==='Для игр';
  const game=gaming?analyzeGames(tasks).titles[0]:null;
  const model=gpu?.name?.match(/(?:RTX|GTX|RX|Arc)\s*[AB]?\d{3,4}(?:\s*(?:Ti|XTX|XT|GRE|SUPER))?\b/i)?.[0];
  if(gaming&&gpu&&gpu.price>0&&gpu.price<build.total){
    const percent=Math.round(gpu.price*100/build.total);
    const focus=game?'Для игры '+game:'Игровая графика';
    const spec=inventory.find(r=>r.skuOver===gpu.skuOver)?.component?.facts?.graphicsCardSpecifications?.value;
    const measured=require('./performance-evidence.cjs').gpuEvidence(spec,tasks,request.partPreferences?.gamingResolution);
    const bench=build.gameBenchmark;
    const gpuName=spec?.gpu||model||'видеокарту';
    const headline=`На ${gpuName} приходится ${percent}% стоимости ПК.`;
    const rating=measured?.metric?.match(/^(1080p|1440p|4K|720p)\b/)?.[1];
    if(bench?.averageFps>0&&bench.source==='Tom’s Hardware')
      add('Для игры '+bench.title,`${headline} В тесте ${bench.source} при ${bench.resolution} с процессором ${bench.testCpu} карта показала в среднем ${bench.averageFps} FPS. На Вашем ПК результат может отличаться.`);
    else if(!game&&rating&&measured.referenceFps>0)
      add('Игры в '+rating,`${headline} В среднем по тестам ${measured.source} эта карта показала ${Math.round(measured.referenceFps)} FPS на стенде. В отдельных играх частота кадров зависит от настроек и процессора.`);
    else if(percent>=35)
      add(focus,`${headline} Акцент на графике особенно полезен при высоком качестве текстур, теней и отражений.`);
  }else{
    const cpu=build.parts.find(p=>p.category==='Процессоры');
    const spec=inventory.find(row=>row.skuOver===cpu?.skuOver)?.component?.facts?.processorSpecifications?.value;
    if(!gpu&&spec?.integratedGraphics===true)
      add('Экономия на графике','Встроенная графика процессора позволяет подключить монитор к материнской плате без покупки отдельной видеокарты.');
    if(spec?.cores>=6&&/монтаж|premiere|davinci|рендер|blender/i.test(tasks)){
      const title=/blender/i.test(tasks)?'Рендеринг в Blender':'Для монтажа и рендеринга';
      add(title,`При рендеринге на процессоре работу можно распределить между ядрами. В этой сборке их ${spec.cores}, поэтому несколько участков изображения могут обрабатываться параллельно.`);
    }
  }
  const box=build.caseAppearance, layout=box?.installedFans||'';
  if(box){
    const count=countFans(layout);
    const light=/\ba[ -]?rgb\b/i.test(layout);
    const compact=/компакт|мало места|маленьк|на стол/i.test(tasks);
    if(compact&&box.dimensions){
      const [w,,d]=box.dimensions;
      add('Место на столе',`Корпус занимает ${w} × ${d} мм. Оставьте дополнительное место для кабелей и вентиляции.`);
    }
    const view=box.kind==='panoramic'
      ?'Через переднее и боковое стекло видны '+(light?'комплектующие и ARGB-подсветка.':'комплектующие.')
      :box.kind==='mesh'?'Сетчатая передняя панель пропускает воздух к комплектующим.':'';
    const cooling=count>=2&&/front|side|bottom|спереди|сбоку|снизу|передн|боков|нижн/iu.test(layout)&&
      /rear|top|сзади|сверху|задн|верхн/iu.test(layout)
      ?`Вентиляторы размещены с разных сторон корпуса (${count} шт.), поэтому можно организовать приток воздуха и отвод тепла.`:'';
    if(view||cooling)add(box.kind==='panoramic'?'Панорамный обзор':'Вентиляция корпуса',[view,cooling].filter(Boolean).join(' '));
  }
  const upgrade=build.suggestedUpgrade;
  if(upgrade?.equalSpeed&&upgrade.total>build.total){
    const amount=(upgrade.total-build.total).toLocaleString('ru-RU',{maximumFractionDigits:2});
    add('На чём удалось сэкономить',`Выбранная память дешевле на ${amount} ₸ при той же паспортной скорости и том же объёме. У более дорогого комплекта ниже задержка чтения.`);
  }
  return points;
}
function storageUpgrade(build,inventory,check){
  const category='Твердотельные диски (SSD)';
  const drives=build.parts.filter(p=>p.category===category);
  if(drives.length!==1||drives[0].quantity!==1)return null;
  const selected=drives[0],spec=r=>r?.component?.facts?.solidStateDriveSpecifications?.value;
  const current=spec(inventory.find(r=>r.skuOver===selected.skuOver));
  if(!(current?.capacityGB>0&&current.sequentialReadMBs>0&&current.interface))return null;
  const candidates=inventory.filter(row=>{
    if(row.category!==category||!row.offer?.quantity||!(row.offer.price>0)||
      row.offer.price-selected.price>build.budget-build.total)return false;
    const next=spec(row);
    return next?.interface===current.interface&&next.capacityGB>=2*current.capacityGB&&
      next.sequentialReadMBs>=current.sequentialReadMBs&&
      (!(current.sequentialWriteMBs>0)||next.sequentialWriteMBs>=current.sequentialWriteMBs);
  }).sort((a,b)=>a.offer.price-b.offer.price);
  for(const candidate of candidates.slice(0,5)){
    const skuOver=candidate.skuOver;
    const result=check(build.parts.map(p=>({skuOver:p===selected?skuOver:p.skuOver,quantity:p.quantity})));
    if(!result.ok||!(result.total>0&&result.total<=build.budget)||!result.schedule?.readyDate||
      result.schedule.readyDate>build.readyDate||!result.warnings.every(w=>build.warnings?.includes(w)))continue;
    const part=result.parts.find(p=>p.skuOver===skuOver);
    if(!part?.name||!(part.price>0)||Math.abs(result.total-build.total-part.price+selected.price)>0.005)continue;
    const files=build.purpose==='Для игр'?'игр без переустановки':'проектов и файлов';
    return {from:selected.skuOver,skuOver,quantity:1,name:part.name,price:part.price,category,
      total:result.total,readyDate:result.schedule.readyDate,
      reason:`Как минимум вдвое больше места для ${files}. Паспортная скорость чтения не ниже, чем у выбранного SSD.`};
  }
  return null;
}
// Offer more capacity only as a separately checked, optional change.
// Never drop a channel, narrow the speed rating or change an explicit layout.
function capacityUpgrade(build,inventory,check){
  const category='Оперативная память';
  const memory=build.parts.filter(p=>p.category===category);
  if(memory.length!==1)return null;
  const [selected]=memory;
  const spec=r=>r?.component?.facts?.memorySpecifications?.value;
  const current=spec(inventory.find(r=>r.skuOver===selected.skuOver));
  const size=current?.capacityGB*selected.quantity;
  if(!current?.memoryType||!current.moduleCount||!(size>0&&size<=32))return null;
  const candidates=[];
  const {offerForQuantity}=require('./urgent-build.cjs');
  for(const row of inventory){
    if(row.category!==category)continue;
    const next=spec(row),quantity=size*2/next?.capacityGB;
    if(next?.memoryType!==current.memoryType||![1,2].includes(quantity)||
       next.moduleCount*quantity!==2||selected.quantity*current.moduleCount>2||
       current.speedMTs&&!(next.speedMTs>=current.speedMTs))continue;
    const cost=offerForQuantity(row,quantity)?.price*quantity;
    if(cost>0&&cost-selected.price<=build.budget-build.total)candidates.push({skuOver:row.skuOver,quantity,cost});
  }
  candidates.sort((a,b)=>a.cost-b.cost);
  for(const {skuOver,quantity} of candidates.slice(0,4)){
    const result=check(build.parts.map(p=>p===selected?{skuOver,quantity}:{skuOver:p.skuOver,quantity:p.quantity}));
    if(!result.ok||!(result.total>0&&result.total<=build.budget)||!result.schedule?.readyDate||
       result.schedule.readyDate>build.readyDate||!result.warnings.every(w=>build.warnings?.includes(w)))continue;
    const part=result.parts.find(p=>p.skuOver===skuOver);
    if(!part?.name||part.quantity!==quantity||!(part.price>0)||
       Math.abs(result.total-build.total-part.price+selected.price)>0.005)continue;
    return {from:selected.skuOver,skuOver,quantity,name:part.name,price:part.price,category,
      total:result.total,readyDate:result.schedule.readyDate,
      reason:`Вместо ${size} ГБ будет ${size*2} ГБ оперативной памяти. Больше места для одновременной работы нескольких программ.`};
  }
  return null;
}
module.exports={consultantPoints,storageUpgrade,capacityUpgrade};
