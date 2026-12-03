'use strict';
const category='Твердотельные диски (SSD)';
const sata=/(?:\bsata(?:[123]|iii?)?\b|сата)/iu;
function requestedSataSsd(message){
  const text=String(message||'').trim();
  if(/только\s+nvme/iu.test(text))return false;
  if(!sata.test(text))return undefined;
  const drive='(?:(?:sata|сата)(?:\\s+(?:iii|3))?[\\s-]+(?:ssd|ссд|накопител[а-я]*)|(?:ssd|ссд|накопител[а-я]*)[\\s-]+(?:на\\s+)?(?:sata|сата))';
  const avoid='(?:без|исключи[а-я]*|не\\s+(?:хочу|нуж[а-я]*|использ[а-я]*|став[а-я]*|надо))';
  if(new RegExp(avoid+'\\s+(?:'+drive+'|sata|сата)|(?:'+drive+'|sata|сата)\\s+не\\s+нуж','iu').test(text))return false;
  if(!new RegExp(drive,'iu').test(text)||/почему|зачем/iu.test(text))return undefined;
  if(new RegExp('^'+drive+'(?:\\s+[0-9].*)?[.!]?$','iu').test(text)||
     /хочу|нужен|нужны|нужно|прошу|разрешаю|подойд[её]т|постав[а-я]*|установ[а-я]*|использ[а-я]*|выбира[а-я]*|можно/iu.test(text))return true;
}
function allowsDrive(row,preferences){
  if(row.category!==category)return true;
  const spec=row.component?.facts?.solidStateDriveSpecifications?.value;
  const isSata=sata.test(spec?.interface)||sata.test(spec?.connection)||sata.test(row.product?.name);
  return !isSata||preferences?.allowSataSsd===true||
    (preferences?.allowSataSsd!==false&&preferences?.skus?.[category]===row.skuOver);
}
module.exports={requestedSataSsd,allowsDrive};
