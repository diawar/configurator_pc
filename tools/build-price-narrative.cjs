'use strict';

// Line prices already include quantity. Use the validator's minor units.
function checkLineTotals(parts,total){
  if(!parts?.length||parts.every(p=>p.price===undefined))return; // SKU-only descriptions
  if(!Number.isFinite(total)||parts.some(p=>!Number.isFinite(p.price))||
    parts.reduce((sum,p)=>sum+Math.round(p.price*100),0)!==Math.round(total*100))
    throw Error('inconsistent_build_total');
}
const pricingRule='Use server totals and signed deltas as given. Never sum lines or quote monetary numbers in prose. Explain the workload tradeoff qualitatively; the UI inserts verified amounts.';
const amount=/[+−-]?\s*(?:\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)(?:[.,]\d{1,2})?(?:\s*(?:тыс\.?|млн))?/.source;
const currency=/(?:₸|(?:тенге|тг|KZT)(?!\p{L}))/.source;
const money=new RegExp(/(?<![\p{L}\d])(?:(?:на|за|от|до|в|по)\s+)?/.source+amount+'\\s*'+currency,'giu');
const implicit=new RegExp(/(?<!\p{L})(дороже|дешевле|доплата|экономия|разница|цена|итого|стоимость)(?:\s+на)?\s*[:—–]?\s*/.source+amount+/(?![\d\p{L}]|\s*(?:ГБ|ТБ|МГц|Вт|FPS|мм|нс|%))/.source,'giu');
function withoutMoney(text){
  if(typeof text!=='string')return text;
  const clean=text.replace(money,'').replace(implicit,'$1');
  if(clean===text)return text;
  return clean.replace(/\(\s*\)/g,'')
    .replace(/(^|[.!?]\s+|,\s*)(?:цена|стоимость|доплата|экономия|итого|разница)\s*[:—–-]?\s*(?=[.!?]|$)/giu,
      (_,prefix)=>prefix.startsWith(',')?'':prefix)
    .replace(/\s+([.!?])/g,'$1').replace(/([.!?])[.!?]+/g,'$1')
    .replace(/[ \t]+([,.;!?])/g,'$1')
    .replace(/[ \t]{2,}/g,' ').replace(/^[\s,.;:—–+-]+|[\s,;:—–+-]+$/gu,'').trim();
}
module.exports={pricingRule,withoutMoney,checkLineTotals};
