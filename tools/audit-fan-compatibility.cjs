'use strict';
// Read-only local catalog checks. Run in mini_app with its existing internal secret.
const crypto=require('node:crypto');
const {createCorelabData}=require('./corelab-data.cjs');
const {CATEGORY_FACT,fanMountCount,socketName}=require('./pc-builder.cjs');
const {coolingConnectionFit}=require('./cooling-connectors.cjs');
const MOTOR=new Set(['fan_pwm_4pin','fan_dc_3pin','fan_4pin','fan_3pin']);
const spec=row=>row.component.facts[CATEGORY_FACT[row.category]]?.value;
const role=kind=>MOTOR.has(kind)?'motor':kind==='proprietary_nzxt_rgb'?'proprietary_lighting':
  ['argb_3pin_5v','rgb_4pin_12v'].includes(kind)?'lighting':
  ['sata_power','molex_4'].includes(kind)?'external_power':kind==='usb2_9pin'?'controller_usb':'unconfirmed';

(async()=>{
  const secret=process.env.CORELAB_INTERNAL_SECRET||process.env.SESSION_SECRET;
  if(!secret)throw Error('Internal signing secret is required');
  const base=process.env.CORELAB_INTERNAL_API||'http://backend:8000';
  const response=await fetch(`${base}/api/v1/internal/builder/products?organization_id=1`,{
    headers:{'X-CoreLab-Builder-Auth':crypto.createHmac('sha256',secret)
      .update('corelab-builder-products-v1').digest('hex')},signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw Error(`Catalog status ${response.status}`);
  const feed=await response.json(), data=createCorelabData(feed.items,process.cwd(),feed);
  const city=process.argv[2]||'Алматы', rows=data.getBuildCandidates(city);
  const cooler=rows.find(row=>row.category==='Кулеры для процессоров'&&/AG600 ARGB/i.test(row.product.name));
  if(!cooler)throw Error('Reference cooler is unavailable; choose a reviewed reference first');
  const coolerSpec=spec(cooler);
  const boards=rows.filter(row=>row.category==='Материнские платы'&&
    coolerSpec.mountingSockets?.some(value=>socketName(value)&&socketName(value)===socketName(spec(row).socket)));
  const cases=rows.filter(row=>row.category==='Корпуса');
  const fans=rows.filter(row=>CATEGORY_FACT[row.category]==='caseFanSpecifications');
  const results=fans.map(fan=>{
    const value=spec(fan), checked={yes:[],review:[],no:[]};
    for(const board of boards){
      const result=coolingConnectionFit(spec(board),coolerSpec,{caseFan:value,quantity:1});
      checked[result.fit].push({sku:board.skuOver,name:board.product.name,warnings:result.warnings});
    }
    const units=Array.isArray(value.connector)?value.connector.filter(r=>MOTOR.has(r.kind))
      .reduce((sum,r)=>sum+r.count,0):0;
    const size=Number(String(value.size||'').match(/\d{2,3}/)?.[0]);
    const mounting=cases.filter(row=>units>0&&fanMountCount(spec(row).fanMounts,size)>=units)
      .map(row=>({sku:row.skuOver,name:row.product.name}));
    return {sku:fan.skuOver,name:fan.product.name,connections:(value.connector||[])
      .map(r=>({...r,purpose:role(r.kind)})),noiseDba:value.noiseDba,noiseSone:value.noiseSone,
      electrical:{compatible_count:checked.yes.length,needs_review_count:checked.review.length,
        incompatible_count:checked.no.length,examples:checked.yes.slice(0,3)},
      physical:{direct_motor_count:units,fan_size_mm:size,matching_case_count:mounting.length,
        examples:mounting.slice(0,3)}};
  });
  console.log(JSON.stringify({city,reference_cooler:{sku:cooler.skuOver,name:cooler.product.name},
    scope:'One catalog unit, direct wiring. Electrical checks include the reference CPU cooler; physical checks cover listed free fan positions only. These independent checks do not certify a complete PC build or shared splitter/controller wiring.',
    summary:{stock_fans:fans.length,boards:boards.length,cases:cases.length,
      fans_with_confirmed_electrical_match:results.filter(r=>r.electrical.compatible_count>0).length},
    results},null,2));
})().catch(error=>{console.error(error.message);process.exit(1)});
