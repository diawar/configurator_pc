'use strict';
// Presentation order only. Keep the validated composition and SKU order intact.
const quotePartOrder=[
  'Процессоры','Кулеры для процессоров','Системы водяного / жидкостного охлаждения (СЖО)',
  'Материнские платы','Оперативная память','Твердотельные диски (SSD)','Жесткие диски 3.5" (для ПК)',
  'Видеокарты','Блоки питания','Корпуса','Охлаждение для корпусов ПК'
];
function orderedQuoteParts(parts){
  const rank=p=>{const i=quotePartOrder.indexOf(p.category);return i<0?quotePartOrder.length:i;};
  return [...parts].sort((a,b)=>rank(a)-rank(b));
}
const fanLocations={front:'спереди',side:'сбоку',rear:'сзади',top:'сверху',bottom:'снизу'};
function installedCaseFans(appearance){
  if(typeof appearance?.installedFans!=='string'||!appearance.installedFans.trim())return null;
  const value=appearance.installedFans.trim();
  if(/^(?:нет|0|none)$/i.test(value))return 'нет';
  return value.replace(/\b(front|side|rear|top|bottom):/gi,(_,location)=>fanLocations[location.toLowerCase()]+':')
    .replace(/\s+x\s+/gi,' × ').replace(/\bmm\b/gi,'мм');
}
function quotePartInstalledFans(part,appearance){
  return part.category==='Корпуса'&&part.skuOver===appearance?.sku?installedCaseFans(appearance):null;
}
function comparableBenefitText(value){
  if(typeof value!=='string')return '';
  const generic=/плавность(?: движения)? зависит|(?:готовит|подготавливает) (?:новые )?кадры|обрабатывает игровую логику|рисует их|больше работы приходится на видеокарту|особенно важна видеокарта|насколько детальной можно сделать картинку|это особенно важно на мониторе|помогает быстрее увидеть результат эффектов|отвечает за подготовку сцены|чем меньше задержка памяти/iu;
  const timing=/\bCAS\b|расч[её]тн\p{L}*\s+(?:пауза при чтении|задержк\p{L}*\s+(?:памяти|при чтении))/iu;
  const compared=/против|вместо|по сравнению|чем у|(?:^|\s)[cс]\s+\d[\d,.]*\s*(?:нс\s*)?до\s+\d|у обоих|у основно[йго]/iu;
  return value.split(/(?<=[.!?])\s+(?=[\p{Lu}\d])/u)
    .filter(sentence=>!generic.test(sentence)&&(!timing.test(sentence)||compared.test(sentence))).join(' ').trim();
}
function uniqueBenefitPoints(points){
  const seen=new Set();
  return points.flatMap(value=>{
    const text=comparableBenefitText(value);
    const key=text.replace(/\s+/gu,' ').toLocaleLowerCase('ru-RU').replace(/[.!?]+$/u,'');
    if(!key||seen.has(key))return [];
    seen.add(key);
    return [text];
  });
}
function quoteCaseSku(quote){
  return quote.caseAppearance?.sku??quote.parts?.find(p=>p.category==='Корпуса')?.skuOver;
}
function caseQuoteKey(quote){
  if(quote.parts?.length)
    return JSON.stringify(quote.parts.map(p=>[p.skuOver,p.quantity]).sort(([a],[b])=>a.localeCompare(b)));
  return quoteCaseSku(quote);
}
// Work with whole validated quotes. Keep the most offers, then keep the saved
// choices, then change as few original cases as possible.
function distinctCaseQuotes(offers,selections={},confirmedIndex=-1){
  const keepCases=offers.some(offer=>offer.offerRole==='performance'||offer.wishesChecked);
  let best={items:[],saved:0,cases:0,original:0};
  function visit(index,items,used,saved,original){
    if(index===offers.length){
      const cases=keepCases?0:new Set(items.map(({quote})=>quoteCaseSku(quote)).filter(Boolean)).size;
      if(items.length>best.items.length||items.length===best.items.length&&
          (saved>best.saved||saved===best.saved&&(cases>best.cases||cases===best.cases&&original>best.original))){
        best={items:[...items],saved,cases,original};
      }
      return;
    }
    const offer=offers[index];
    const options=index===confirmedIndex?[offer]:[offer,...(offer.caseOptions||[])];
    for(const quote of options){
      const sku=quoteCaseSku(quote);
      const explicitSwap=quote!==offer&&sku===selections[index];
      if(quote!==offer&&(quote.manualCaseChoice||offer.wishesChecked||quote.caseUpgradeBenefits?.length||
        offer.caseAppearance?.preferredCooling&&!quote.caseAppearance?.preferredCooling)&&!explicitSwap)continue;
      const key=explicitSwap&&!quote.parts?.length?null:caseQuoteKey(quote);
      if(key&&used.has(key))continue;
      items.push({index,quote});
      if(key)used.add(key);
      visit(index+1,items,used,saved+Number(Boolean(sku)&&sku===selections[index]),original+Number(quote===offer));
      if(key)used.delete(key);
      items.pop();
    }
    if(index!==confirmedIndex)visit(index+1,items,used,saved,original);
  }
  visit(0,[],new Set(),0,0);
  return best.items;
}
function bonusQuoteTotal(build){
  const parts=build?.parts;
  if(!parts?.length||parts.some(part=>!Number.isFinite(part.bonusPrice)||part.bonusPrice<=0))return null;
  const cents=parts.reduce((sum,part)=>sum+Math.round(part.bonusPrice*100),0);
  return Number.isSafeInteger(cents)?cents/100:null;
}

function paymentPricedBuild(build,method){
  if(!build)return null;
  const full=['Полная оплата','Удалённая оплата Kaspi','Удалённая оплата картой'].includes(method);
  const loan=['В рассрочку','Рассрочка Kaspi'].includes(method);
  if(full&&build.paymentPricing!=='p1'&&!build.parts?.some(part=>part.bonusPrice>0))return build;
  if(!full&&!(loan&&build.budgetPayment==='full'))return build;
  const key=full?'bonusPrice':'loanPrice';
  if(!build.parts?.length||build.parts.some(part=>!Number.isFinite(part[key])||part[key]<=0))return null;
  const total=build.parts.reduce((sum,part)=>sum+Math.round(part[key]*100),0)/100;
  return {...build,total,parts:build.parts.map(part=>({...part,price:Math.round(part[key]*100)/100})),
    ...(build.pickupBranch?{pickupBranch:{...build.pickupBranch,total}}:{})};
}

const quoteDiscountPercent=new Intl.NumberFormat('ru-RU',{style:'percent',maximumFractionDigits:2});
function clubQuotePricing(build){
  const total=bonusQuoteTotal(build);
  if(total===null)return null;
  const installment=paymentPricedBuild(build,'В рассрочку')?.total;
  const installmentCents=Math.round(installment*100);
  const clubCents=Math.round(total*100);
  const result={total};
  const promo=build.parts[0].promotion;
  if(promo && build.parts.every(p=>p.promotion?.name===promo.name&&p.promotion.percent===promo.percent&&
      p.promotion.start===promo.start&&p.promotion.end===promo.end&&
      p.promotion.start_time===promo.start_time&&p.promotion.end_time===promo.end_time&&Number.isFinite(p.promotion.base))){
    const base=build.parts.reduce((sum,p)=>sum+Math.round(p.promotion.base*100),0)/100;
    result.promotion={...promo,base};
  }
  if(!Number.isSafeInteger(installmentCents)||installmentCents<=clubCents)return result;
  const savings=installmentCents-clubCents;
  const ratio=savings/installmentCents;
  return {...result,discount:{percent:ratio<0.0001?'менее 0,01 %':quoteDiscountPercent.format(ratio),amount:savings/100}};
}

function paymentQuoteIdentity(build,method){
  const priced=paymentPricedBuild(build,method);
  return priced?{total:priced.total,readyDate:priced.pickupBranch?.readyDate||priced.readyDate,
    parts:priced.parts.map(p=>[p.skuOver,p.quantity,p.price]).sort(([a],[b])=>a.localeCompare(b))}:null;
}

const overShopSlots=new Map([
  ['Процессоры','cpu'],['Кулеры для процессоров','cooler'],['Системы водяного / жидкостного охлаждения (СЖО)','cooler'],
  ['Материнские платы','mb'],['Оперативная память','ram'],['Твердотельные диски (SSD)','ssd'],
  ['Жесткие диски 3.5" (для ПК)','hdd'],['Видеокарты','gpu'],['Блоки питания','psu'],
  ['Корпуса','case'],['Охлаждение для корпусов ПК','fans']
]);
function overShopProductId(part){
  try{
    const url=new URL(part.productUrl);
    if(url.origin==='https://over-shop.kz'&&!url.username&&!url.password)
      return /^\/catalog\/(?:[^/]+\/)+([1-9]\d{0,14})\/?$/.exec(url.pathname)?.[1]??null;
  }catch{}
  return null;
}
function isOverShopQuote(build,organizationId){
  return organizationId===1&&(build?.paymentPricing==='p1'||Boolean(build?.parts?.some(overShopProductId)));
}
const managerDeliveryTerms='Срок и стоимость доставки согласует менеджер OVER.';

const overPickupAddresses=new Map([
  ['PAV','г. Павлодар, ул. Желтоксан, 7 (бывшая Володарского)'],
  ['ALP','г. Алматы, проспект Абылай хана, 7 (вход со стороны ул. Тузова)'],
  ['AS','г. Астана, проспект Республики, 72 (со стороны Республики)']
]);
const overPickupCityCodes=new Map([['ПАВЛОДАР','PAV'],['АЛМАТЫ','ALP'],['АСТАНА','AS']]);
function overPickupAddress(label){
  if(typeof label!=='string')return '';
  const key=label.trim().toUpperCase().replace(/^OVER[_ -]+/,'');
  return overPickupAddresses.get(overPickupCityCodes.get(key)||key)||'';
}
function warehouseAddress(branch,organizationId){
  const address=typeof branch?.address==='string'?branch.address.trim():'';
  if(address||organizationId!==1)return address;
  return overPickupAddress(branch?.code)||overPickupAddress(branch?.name);
}

function overShopConfiguration(parts){
  const picks=new Map();
  const remaining=[];
  for(const part of parts){
    const slot=overShopSlots.get(part.category);
    const id=overShopProductId(part);
    const supported=slot&&id&&!picks.has(slot);
    const count=supported?Math.min(part.quantity,slot==='fans'?9:1):0;
    if(count>0){
      picks.set(slot,id);
      if(slot==='fans'&&count>1)picks.set('fans_n',count);
    }
    if(count<part.quantity)remaining.push(`${part.name} × ${part.quantity-count}`);
  }
  // The shop's b parameter replaces the selection saved in the visitor's browser.
  const url=picks.size?new URL('https://over-shop.kz/konfigurator/'):null;
  if(url)url.searchParams.set('b',[...picks].map(([slot,id])=>slot+'-'+id).join('.'));
  return {url,remaining};
}

function promotionDeadlineText(promo){
  const date=promo.end.split('-').reverse().join('.');
  return date+(promo.end_time?' '+promo.end_time+' по времени Астаны':' включительно');
}

if(typeof module!=='undefined')module.exports={promotionDeadlineText,orderedQuoteParts,quotePartInstalledFans,distinctCaseQuotes,uniqueBenefitPoints,
  bonusQuoteTotal,clubQuotePricing,paymentPricedBuild,paymentQuoteIdentity,overShopConfiguration,isOverShopQuote,managerDeliveryTerms,warehouseAddress};
