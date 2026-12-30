'use strict';

// Reference tiers are selection policy, not measured game FPS. Use a common
// benchmark at the requested resolution, never a model-number comparison.
const {gpuEvidence,gpuRankingValue}=require('./performance-evidence.cjs');
const tiers=['basic','mainstream','high'];
const streaming=/(?:стрим(?:ить|лю|им|инг|ят|а|ов|ы)?(?!\p{L})|(?:вести|веду|вести свою|собственн\p{L}*|прям\p{L}*) трансляци|прям\p{L}* эфир|live[ -]?stream|streaming|транслирова)/iu;
function liveIntent(text){
  if(!streaming.test(text)&&!/(?:без |не буду |не планирую )стрим/iu.test(text))return null;
  if(/(?:без |не |не буду |не планирую |смотр\p{L}* )(?:чужие |только )?(?:стрим|трансляц|прям\p{L}* эфир)|стрим\p{L}* (?:не |смотр)|только просмотр/iu.test(text))return false;
  return true;
}
function intent(request){
  const profile=request?.partPreferences?.workloadProfile;
  const text=String(request?.tasks||'');
  const encode=liveIntent(text)??(profile?.liveEncoding===true);
  const game=request?.purpose==='Для игр'||profile?.tasks?.some(t=>t.application==='gaming');
  const tier=profile?.graphicsTier;
  return {encode,display:/телевизор|(?:^|\s)тв\b|\bhdmi\b/iu.test(text),
    level:Math.max(tiers.indexOf(tier),encode&&game?1:0)};
}
// Model families with hardware H.264 support. Unknown is not "unsupported".
// https://obsproject.com/kb/hardware-encoding
// https://developer.nvidia.com/video-encode-and-decode-gpu-support-matrix-new
// https://www.amd.com/en/products/graphics/desktops/radeon/6000-series/amd-radeon-rx-6600.html
function encoder(model){
  if(/\bRTX\s*(?:20|30|40|50)[5-9]0\b|\bGTX\s*1660\b/i.test(model))return 'NVIDIA NVENC (H.264)';
  if(/\bRX\s*(?:6[6-9]|7[6-9]|90)[0-9]0\b/i.test(model))return 'AMD AMF (H.264)';
  return null;
}
const spec=r=>r?.component?.facts?.graphicsCardSpecifications?.value;
function evidence(row,request){
  const s=spec(row);
  if(!s)return null;
  const {encode,level,display}=intent(request);
  if(!encode&&!level&&!display)return null;
  const res=request.partPreferences?.gamingResolution||'1080p';
  const rating=s=>gpuRankingValue(gpuEvidence(s,'',res));
  const reference=level===2?{gpu:'GeForce RTX 4070',memoryGB:12}:{gpu:'GeForce RTX 3060',memoryGB:12};
  const score=rating(s),floor=level?rating(reference):0;
  const codec=encoder(s.gpu);
  return {encoder:codec,encodingRequested:encode,reference:level?reference.gpu:null,hdmi:s.hdmi||null,
    adequate:(!encode||!!codec)&&(!level||floor>0&&score>=floor)};
}
function scope(data,request){
  if(!data?.getBuildCandidates||request.partPreferences?.skus?.['Видеокарты']||
     request.graphicsPreference||request.constraints?.some(r=>r.part==='gpu'&&r.model))return data;
  const {encode,level,display}=intent(request);
  if(!encode&&!level&&!display)return data;
  const cache=new WeakMap();
  return {...data,getBuildCandidates(...args){
    const rows=data.getBuildCandidates(...args);
    if(cache.has(rows))return cache.get(rows);
    const eligible=rows.filter(row=>row.category!=='Видеокарты'||evidence(row,request)?.adequate);
    const stocked=r=>r.category==='Видеокарты'&&r.offer.quantity>0;
    const result=display&&eligible.some(r=>stocked(r)&&spec(r)?.hdmi)?
      eligible.filter(r=>r.category!=='Видеокарты'||spec(r)?.hdmi):eligible.some(stocked)?eligible:rows;
    cache.set(rows,result);
    return result;
  }};
}
function annotate(offers,rows,request){
  const {encode,display,level}=intent(request);
  if(!encode&&!display&&!level)return;
  const index=new Map(rows.map(r=>[r.skuOver,r]));
  for(const offer of offers){
    const gpu=offer.parts.find(p=>p.category==='Видеокарты');
    if(!gpu)continue;
    const proof=evidence(index.get(gpu.skuOver),request);
    const notes=new Set(offer.preferenceNotes||[]);
    if(encode&&proof?.encoder&&![...notes].some(n=>n.includes(proof.encoder.split(' ')[1])&&/FPS|кадр/iu.test(n)))
      notes.add('Для трансляции доступно аппаратное кодирование '+proof.encoder+'. Частота кадров при трансляции не измерялась.');
    if(encode&&!proof?.encoder)notes.add('Аппаратное кодирование для трансляции не подтверждено.');
    if(level&&!proof?.adequate)notes.add('Не удалось подтвердить рекомендуемый уровень производительности видеокарты для вашей нагрузки.');
    if(display)notes.delete('Для подключения внешнего устройства нужно сверить его разъёмы с разъёмами ПК.');
    if(display)notes.add(proof?.hdmi?'У видеокарты есть HDMI. Проверьте наличие входа HDMI на вашем экране.':
      'Перед покупкой сверьте выходы видеокарты и входы экрана. Наличие HDMI у этой модели не подтверждено.');
    if(notes.size)offer.preferenceNotes=[...notes];
  }
}
module.exports={intent,liveIntent,encoder,evidence,scope,annotate};
