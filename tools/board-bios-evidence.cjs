'use strict';

const boards=require('./board-bios-support.json');
const clean=value=>String(value||'').trim().replace(/\s+/g,' ').toUpperCase();

function boardEvidence(product,officialModel){
  const manufacturer=Object.keys(boards).find(key=>clean(key)===clean(product?.manufacturer));
  const models=boards[manufacturer];
  if(!models)return null;
  const withoutBrand=value=>clean(value).replace(new RegExp('^'+manufacturer+'\\s+','i'),'');
  return [officialModel,product?.article,product?.name?.replace(/^Материнская плата\s+/iu,'')]
    .map(withoutBrand).map(model=>Object.hasOwn(models,model)?models[model]:null).find(Boolean)||null;
}

function biosStatus(cpuRow,boardRow){
  const evidence=boardEvidence(boardRow.product,boardRow.component?.officialModel);
  const cpuText=clean([cpuRow.component?.officialModel,cpuRow.product?.name].filter(Boolean).join(' ')).replace(/[®™]/g,'');
  const model=cpuText.match(/\b(?:RYZEN\s+[3579]\s+(?:PRO\s+)?\d{4}[A-Z0-9]*|CORE\s+I[3579][ -]\d{4,5}[A-Z]*)\b/)?.[0];
  const support=evidence?.processors?.[model];
  if(!support)return {status:'unknown',...(evidence?{source:evidence.source}:{})};
  const variant=support.variants?.[clean(cpuRow.product?.article)];
  if(variant==='All'||support.minimum==='All')return {status:'supported',source:support.source||evidence.source};
  return {status:'verify',minimum:support.minimum,source:support.source||evidence.source,
    ...(support.variants&&!variant?{variesByRevision:true}:{})};
}

function biosWarning(status){
  if(status.status==='supported')return null;
  if(status.status==='unknown')return 'BIOS: минимальная версия для этой пары процессора и платы не подтверждена. Совместимость версии нужно проверить перед сборкой.';
  return status.variesByRevision
    ? 'BIOS: для отдельных ревизий процессора требуется '+status.minimum+'. Перед сборкой нужно сверить ревизию и установленную версию.'
    : 'BIOS: для выбранного процессора требуется '+status.minimum+' или совместимая более новая версия. При сборке нужно проверить установленную версию и при необходимости обновить.';
}

module.exports={boardEvidence,biosStatus,biosWarning};
