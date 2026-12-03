'use strict';
const {ssdCategory,preservesSsdCapacity}=require('./storage-power-quality.cjs');

const amount=n=>n.toLocaleString('ru-RU');
const partKey=parts=>JSON.stringify(parts.map(({skuOver,quantity,price})=>[skuOver,quantity,price]).sort(([a],[b])=>a.localeCompare(b)));

function offerFacts(decision,comparison){
  const main=decision.selectedTotal,other=comparison.validation.total;
  const facts={};
  function fact(id,title,a,b){
    if(a&&b&&a!==b)facts[id]={title,main:String(a),other:String(b)};
  }
  fact('price','Цена',amount(main)+' ₸',amount(other)+' ₸');
  const {coolingLabel}=require('./cooling-case-options.cjs');
  const ssdChange=(comparison.changes||[]).find(change=>change.category===ssdCategory);
  const mainSsd=ssdChange?.selectedResources?.capacityGB*ssdChange?.selectedQuantity;
  const otherSsd=ssdChange?.alternativeResources?.capacityGB*ssdChange?.alternativeQuantity;
  const mainKeepsSsd=!ssdChange||preservesSsdCapacity(otherSsd,mainSsd);
  const otherKeepsSsd=!ssdChange||preservesSsdCapacity(mainSsd,otherSsd);
  let selectedCooling,otherCooling;
  for(const change of comparison.changes||[]){
    const a=change.selectedResources||{},b=change.alternativeResources||{};
    const value=(n,unit)=>Number.isFinite(n)&&n>0?n+' '+unit:null;
    if(change.category==='Оперативная память'){
      const mainGB=a.capacityGB*change.selectedQuantity,otherGB=b.capacityGB*change.alternativeQuantity;
      fact('ram','Объём ОЗУ',value(mainGB,'ГБ'),value(otherGB,'ГБ'));
      if((a.speedMTs>b.speedMTs&&mainGB>=otherGB&&mainKeepsSsd)||(b.speedMTs>a.speedMTs&&otherGB>=mainGB&&otherKeepsSsd))
        fact('ram_speed','Скорость памяти по паспорту',value(a.speedMTs,'МТ/с'),value(b.speedMTs,'МТ/с'));
    }
    if(change.selectedSku)selectedCooling=coolingLabel(change.category,a)||selectedCooling;
    if(change.alternativeSku)otherCooling=coolingLabel(change.category,b)||otherCooling;
    if(change.category==='Корпуса'){
      fact('gpuRoom','Максимальная длина видеокарты',value(a.maxGpuLengthMm,'мм'),value(b.maxGpuLengthMm,'мм'));
      fact('driveBays','Места для дисков 3,5″',Number.isInteger(a.driveBays35)?String(a.driveBays35):null,Number.isInteger(b.driveBays35)?String(b.driveBays35):null);
    }
    if(change.category==='Процессоры')fact('socket','Платформа',a.socket,b.socket);
    if(change.category.includes('SSD'))fact('storage','Объём SSD',value(a.capacityGB*change.selectedQuantity,'ГБ'),value(b.capacityGB*change.alternativeQuantity,'ГБ'));
    if(change.category==='Видеокарты')fact('vram','Видеопамять',value(a.memoryGB,'ГБ'),value(b.memoryGB,'ГБ'));
  }
  fact('cooling','Охлаждение процессора',selectedCooling,otherCooling);
  return facts;
}

function offerComparison(verified,alternative,decision,comparison,verdict,number){
  if(verdict?.verdict!=='justified'||!decision.audit?.accepted||
      verified.total!==decision.selectedTotal||alternative.total!==comparison.validation.total||
      partKey(verified.parts)!==partKey(decision.selectedPrices)||
      partKey(alternative.parts)!==partKey(comparison.validation.parts))return null;
  const facts=offerFacts(decision,comparison);
  for(const change of comparison.changes||[]){
    const a=verified.parts.find(p=>p.skuOver===change.selectedSku);
    const b=alternative.parts.find(p=>p.skuOver===change.alternativeSku);
    if(a&&b&&a.name!==b.name)facts[change.category]={title:change.category,main:a.name,other:b.name};
  }
  const main=facts[verdict.mainPriority],other=facts[verdict.alternativePriority];
  if(!main||!other||verdict.mainPriority==='price'&&verified.total>=alternative.total||verdict.alternativePriority==='price'&&alternative.total>=verified.total)return null;
  const delta=alternative.total-verified.total;
  const cpu=alternative.parts.find(p=>p.category==='Процессоры');
  const price='Вариант '+number+(cpu?' ('+cpu.name.replace(/^Процессор\s+/i,'')+')':'')+' — '+amount(alternative.total)+' ₸ ('+(delta===0?'та же цена':(delta>0?'дороже':'дешевле')+' на '+amount(Math.abs(delta))+' ₸')+')';
  const primary='Приоритет основной сборки — '+main.title.toLocaleLowerCase('ru')+': '+main.main+' против '+main.other+'.';
  const secondary='Вариант '+number+' предлагает '+other.other+' вместо '+other.main+' ('+other.title.toLocaleLowerCase('ru')+').';
  return {main:price+'. '+primary+' '+secondary,other:'По сравнению с основной сборкой за '+amount(verified.total)+' ₸. '+secondary+' '+primary};
}
module.exports={offerFacts,offerComparison,partKey};
