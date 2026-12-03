'use strict';

// Minimum number of separate case fans for a documented empty enclosure.
function requiredCaseFans(layout, purpose) {
  const text = String(layout ?? '').trim();
  if (/^(?:0(?:\s*(?:шт\.?|fans?))?|нет|none|without|без вентиляторов)$/i.test(text) ||
      /^(?:none included|no (?:preinstalled |included )?fans|without fans)\b/i.test(text)) {
    return purpose === 'Для офиса' ? 1 : 2;
  }
  if (/^[1-9]\d*(?:\s*(?:шт\.?|fans?))?$|[1-9]\d*\s*[xх×]\s*\d+|\b(?:front|rear|side|top|bottom)\b/i.test(text)) return 0;
  return null;
}

function fansPerUnit(spec, name) {
  const pack = String(name || '').match(/(?:^|[^0-9])([1-9]\d?)\s*(?:шт\.?|[- ]?pack\b|pcs\b)/i);
  const count = pack ? Number(pack[1]) : 1;
  if (!Array.isArray(spec?.connector)) return count;
  const motors = spec.connector.filter(row => ['fan_pwm_4pin','fan_dc_3pin','fan_4pin','fan_3pin'].includes(row?.kind))
    .reduce((count,row) => count + (Number.isInteger(row.count) && row.count > 0 ? row.count : 0), 0);
  // A single connector listed on a multi-fan kit does not establish its shared wiring/load.
  return pack && motors !== count ? 0 : motors;
}

function fanMountCount(mounts, size) {
  if(!Array.isArray(mounts)||!Number.isFinite(size))return null;
  return mounts.reduce((total, row)=>{
    if(typeof row!=='string')return total;
    const groups=[...row.matchAll(/(\d+)\s*[xх×]\s*((?:\d{2,3}\s*\/\s*)*\d{2,3})\s*(?:mm|мм)/gi)];
    if(groups.length){
      // Alternatives describe the same area; do not add mutually exclusive layouts.
      const counts=groups.filter(m=>m[2].split('/').some(v=>Number(v.trim())===size))
        .map(m=>Number(m[1])).filter(n=>n>0&&n<=32);
      return total+(counts.length?Math.max(...counts):0);
    }
    return total+(new RegExp(`(?:^|\\D)${size}(?:\\D|$)`).test(row)?1:0);
  },0);
}

const fanFace=value=>{
  const face=String(value).toLowerCase().match(/\b(front|rear|back|top|bottom|side)\b/u)?.[1];
  if(face)return face==='back'?'rear':face;
  if(/спереди|передн/u.test(value))return 'front';
  if(/сзади|задн/u.test(value))return 'rear';
  if(/сверху|верхн/u.test(value))return 'top';
  if(/снизу|нижн/u.test(value))return 'bottom';
  if(/сбоку|боков/u.test(value))return 'side';
  return undefined;
};

function fanMountLayouts(enclosure,radiatorSize){
  const mounts=Array.isArray(enclosure.fanMounts)?enclosure.fanMounts:[];
  if(!radiatorSize)return [mounts];
  // Reserve a full mounting face for the radiator.
  const faces=(Array.isArray(enclosure.radiatorSupport)?enclosure.radiatorSupport:[])
    .flatMap(row=>String(row).split(';'))
    .filter(row=>(row.match(/\d+/g)||[]).includes(String(radiatorSize)))
    .map(fanFace).filter(Boolean);
  return faces.map(face=>mounts.filter(row=>fanFace(row)&&fanFace(row)!==face));
}

function availableFanMounts(enclosure,size,radiatorSize){
  return Math.max(0,...fanMountLayouts(enclosure,radiatorSize).map(rows=>fanMountCount(rows,size)));
}

function availableAdditionalFanMounts(enclosure,size,radiatorSize){
  const installed=String(enclosure.preinstalledFans??'').trim().toLowerCase();
  if(requiredCaseFans(installed,'Для офиса')===1)return availableFanMounts(enclosure,size,radiatorSize);
  const occupied=new Map();
  for(const row of installed.split(/[;\n]+/u)){
    const face=fanFace(row);
    const count=Number(row.match(/\b([1-9]\d*)\s*[xх×]\s*\d{2,3}\s*(?:mm|мм)/u)?.[1]);
    if(!face||!Number.isSafeInteger(count)||count<1||count>32)return null;
    occupied.set(face,(occupied.get(face)||0)+count);
  }
  const layouts=fanMountLayouts(enclosure,radiatorSize);
  if(layouts.some(rows=>rows.some(row=>fanMountCount([row],size)>0&&!fanFace(row))))return null;
  return Math.max(0,...layouts.map(rows=>{
    const byFace=new Map();
    for(const row of rows){
      const face=fanFace(row);
      byFace.set(face,(byFace.get(face)||0)+fanMountCount([row],size));
    }
    return [...byFace].reduce((total,[face,count])=>total+Math.max(0,count-(occupied.get(face)||0)),0);
  }));
}

module.exports = {requiredCaseFans,fansPerUnit,fanMountCount,availableFanMounts,availableAdditionalFanMounts};
