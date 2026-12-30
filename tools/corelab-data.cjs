'use strict';

const path = require('node:path');
const {validSku}=require('./catalog-sku.cjs');
const {getOffers,activePromotion} = require('./pc-builder.cjs');
const {organizationWarehouses,transferPriority} = require('./organization-logistics.cjs');
const {boardEvidence}=require('./board-bios-evidence.cjs');
const caseSpecs=require('./case-reference-specs.json');

// A dealer can change a model without changing the parent product. Supplement
// only a verified identity and exact layout, never infer LEDs from fan count.
function applyCaseReference(item,enclosure){
  const ref=caseSpecs[item.skuOver];
  if(!ref||!['manufacturer','article','name'].every(key=>item[key]===ref[key]))return;
  if(ref.lighting&&enclosure.lighting==null)enclosure.lighting=ref.lighting;
  if(ref.maxGpuLengthMm>0&&enclosure.maxGpuLengthMm>ref.maxGpuLengthMm)
    enclosure.maxGpuLengthMm=ref.maxGpuLengthMm;
  if(ref.confirmedLayout&&ref.preinstalledFans&&enclosure.preinstalledFans===ref.confirmedLayout)
    enclosure.preinstalledFans=ref.preinstalledFans;
  if(!enclosure.sidePanel&&ref.sidePanel)enclosure.sidePanel=ref.sidePanel;
  if(!enclosure.frontPanel&&ref.frontPanel)enclosure.frontPanel=ref.frontPanel;
}

function roundedLoanPrice(value) {
  const price = Number(value);
  return Number.isFinite(price) && price > 0 ? Math.ceil(price / 5) * 5 : null;
}

function createCorelabData(items, root=path.join(__dirname,'..'), settings=null) {
  if(!Array.isArray(items)||items.length>100000)throw new Error('corelab_catalog_invalid');
  const warehouses=organizationWarehouses(settings?.operations);
  const products=[];
  const seen=new Set();
  for(const item of items){
    const sku=String(item?.skuOver??'');
    if(!validSku(sku)||seen.has(sku))throw new Error('corelab_catalog_invalid');
    seen.add(sku);
    if(!item.attributes||typeof item.attributes!=='object'||Array.isArray(item.attributes)||!Array.isArray(item.offers))continue;
    const component=componentFromAttributes(item.category,item.attributes);
    if(!component)continue;
    if(!component.officialModel)component.officialModel=String(item.article||'');
    const graphics=component.facts.graphicsCardSpecifications?.value;
    if(graphics){
      // Match exact board part numbers backed by the manufacturers' specifications.
      if(/^maxsun$/i.test(item.manufacturer)&&/^MS-GTX1650 TR 4GD6$/i.test(item.article))
        graphics.memoryType='GDDR6'; // https://www.maxsun.com/products/ms-gtx1660-super-bmb-6g
      if(/^maxsun$/i.test(item.manufacturer)&&/^MS-RX580 2048SP TRW 8G(?: L0)?$/i.test(item.article))
        graphics.gpu='Radeon RX 580 2048SP'; // https://www.maxsun.com.cn/2025/1220/6712.html
      if(/^ocpc$/i.test(item.manufacturer)&&/^OCVARX580G8XE$/i.test(item.article)){
        // https://www.ocpcgaming.com/product-page/rx-580-8gb-xe
        graphics.gpu='Radeon RX 580 2048SP';
        graphics.powerConnectors=[{kind:'pcie_8',count:1,raw:'1 x 8-pin'}];
      }
    }
    const board=component.facts.motherboardSpecifications?.value;
    if(board){
      const evidence=boardEvidence(item,component.officialModel);
      if(evidence?.m2Slots)board.m2SlotDetails=evidence.m2Slots;
    }
    // DeepCool lists 340 mm, but OVER lists 320 mm for the same part number.
    // Use the smaller envelope until the stocked revision is measured.
    // https://over-shop.kz/catalog/komplektuyushchie_pk/korpusa/23651/
    const enclosure=component.facts.caseSpecifications?.value;
    if(enclosure)applyCaseReference(item,enclosure);
    if(enclosure&&/^deepcool$/i.test(item.manufacturer)&&/^DP-MATX-DPWAVE2$/i.test(item.article)&&enclosure.maxGpuLengthMm>320)
      enclosure.maxGpuLengthMm=320;
    products.push({item,component});
  }
  const branchWarehouses = new Map();
  const p1 = settings?.paymentPricing === 'p1';
  // A local unit is not enough for a two-module build. Keep the first
  // eligible single source for each larger quantity through checkout.
  function getBuildCandidates(city, branchCode, {allOffers=false,budgetPayment,priceCity=city,quantityOffers=true}={}){
    const targets = getBranches(city);
    if (!branchCode && targets.length > 1) {
      const bySku = new Map();
      for (const target of targets) for (const row of getBuildCandidates(city, target.code,{budgetPayment,priceCity,quantityOffers})) {
        const previous = bySku.get(row.skuOver);
        if (!previous || row.offer.price < previous.offer.price || (row.offer.price === previous.offer.price && row.offer.days < previous.offer.days)) bySku.set(row.skuOver, row);
      }
      return [...bySku.values()];
    }
    if (branchCode && !branchWarehouses.has(branchCode)) branchWarehouses.set(branchCode, organizationWarehouses(settings?.operations, branchCode));
    const destinationWarehouses = branchCode ? branchWarehouses.get(branchCode) : warehouses;
    const result=[];
    const promo=settings?.operations?.promotion;
    const active=activePromotion(promo);
    for(const {item,component} of products){
      let offers=item.offers.flatMap(source=>{
        const cityPrice=source?.cityPrices?.[priceCity];
        const priceBonus=cityPrice?.priceBonus??source?.priceBonus;
        const loanPrice=p1?(roundedLoanPrice(cityPrice?.price)??roundedLoanPrice(source?.price)):
          Number(cityPrice?.price??source?.price);
        const stockPrice=p1&&budgetPayment==='full'?Math.ceil(Number(priceBonus)):loanPrice;
        return getOffers({priceLoan:stockPrice,priceBonus,dealersData:source?.dealersData},
          destinationWarehouses,city,{organizationPolicy:true}).map(offer=>(
            p1&&loanPrice!==null?{...offer,loanPrice}:offer));
      });
      if(active)for(const offer of offers){
        if(!(offer.bonusPrice>0))continue;
        const base=offer.bonusPrice;
        const discounted=Math.max(1,Math.round(Math.round(base*100)*(100-promo.percent)/10000));
        if(discounted>base)continue;
        offer.promotion={name:promo.name,percent:promo.percent,start:promo.start,end:promo.end,base,
          ...(promo.start_time?{start_time:promo.start_time}:{}),...(promo.end_time?{end_time:promo.end_time}:{}),
          ...(promo.theme==='new_year'?{theme:'new_year'}:{})};
        offer.bonusPrice=discounted;
      }
      if(budgetPayment==='full')offers=offers.flatMap(offer=>offer.bonusPrice>0
        ? [{...offer,...(!p1?{loanPrice:offer.price}:{}),price:offer.bonusPrice}] : []);
      offers.sort((a,b)=>transferPriority(city,a.days)-transferPriority(city,b.days)||Number(b.local)-Number(a.local)||a.days-b.days||a.price-b.price);
      const largerOffers=[];
      if(quantityOffers&&!allOffers&&offers.length){
        let stock=offers[0].quantity;
        for(const candidate of offers.slice(1)){
          if(candidate.quantity<=stock)continue;
          largerOffers.push(candidate);
          stock=candidate.quantity;
        }
      }
      for(const offer of allOffers?offers:offers.slice(0,1)){
        result.push({skuOver:item.skuOver,category:item.category,component,
          ...(largerOffers.length?{largerOffers}:{}),
          product:{skuOver:item.skuOver,name:item.name,article:item.article,manufacturer:item.manufacturer,
            ...(item.imageUrl?{imageUrl:item.imageUrl}:{}),
            productUrl:typeof item.productUrl==='string'&&/^https:\/\//i.test(item.productUrl)?item.productUrl:null},offer});
      }
    }
    return result;
  }
  function status(){return {catalogLoaded:true,catalogSource:'corelab',itemCount:items.length,
    technicalSource:'corelab',pcProductCount:products.length,
    buildEngineReady:warehouses.size>0,buildsReady:false};}
  function getRules(){return settings?.rules || null;}
  function getRulesVersion(){return settings?.rulesVersion || null;}
  function getOperations(){return settings?.operations || {};}
  function getBranches(city){return (settings?.operations?.branches || []).filter(b=>b.active&&(b.kind??'branch')==='branch'&&b.city&&(!city||b.city===city));}
  const getPaymentPricing=()=>settings?.paymentPricing||null;
  return {getBuildCandidates,status,getRules,getRulesVersion,getOperations,getBranches,getPaymentPricing};
}

function componentFromAttributes(category, attrs){
  const n=key=>typeof attrs[key]==='number'&&Number.isFinite(attrs[key])?attrs[key]:undefined;
  const s=key=>typeof attrs[key]==='string'&&attrs[key].trim()?attrs[key].trim():undefined;
  const b=key=>typeof attrs[key]==='boolean'?attrs[key]:undefined;
  const list=key=>Array.isArray(attrs[key])&&attrs[key].every(value=>typeof value==='string')?attrs[key]:undefined;
  const officialSupport=()=>Array.isArray(attrs.cpu_cooler_official_cpu_support)?attrs.cpu_cooler_official_cpu_support:undefined;
  const connectors=key=>Array.isArray(attrs[key])&&attrs[key].every(value=>
    value&&typeof value==='object'&&typeof value.kind==='string'&&Number.isInteger(value.count))?
    attrs[key]:list(key)||s(key);
  const fanHeaders=()=>{
    const value=attrs.motherboard_fan_headers;
    if(Array.isArray(value)&&value.length&&value.every(row=>row&&Number.isInteger(row.count)&&row.count>=0))
      return value.filter(row=>row.kind==='system_fan_header'||row.roles?.includes('system_fan'))
        .reduce((sum,row)=>sum+row.count,0);
    return n('motherboard_fan_headers');
  };
  let key, value;
  switch(category){
    case 'Процессоры':
      key='processorSpecifications';value={socket:s('socket'),cores:n('cores'),threads:n('threads'),
        baseClockGHz:n('base_clock_ghz'),pCoreBaseClockGHz:n('cpu_p_core_base_clock_ghz'),eCoreBaseClockGHz:n('cpu_e_core_base_clock_ghz'),
        tdpW:n('cpu_tdp_w'),maxTurboPowerW:n('cpu_max_turbo_power_w'),pptW:n('cpu_ppt_w'),
        memoryTypes:s('cpu_memory_type')?.match(/DDR[345]/gi)?.map(type=>type.toUpperCase()),
        integratedGraphics:b('integrated_graphics'),series:s('cpu_series'),
        maxMemoryGB:n('max_memory_gb')};break;
    case 'Материнские платы': {
      const formFactor=s('motherboard_form_factor');
      const dimensions=s('motherboard_dimensions_mm');
      const dimensionsMmReported=b('motherboard_dimensions_reported');
      const width=dimensionsMmReported===true&&/^(?:micro|m)[\s-]*atx\b/i.test(formFactor||'')?
        dimensions?.match(/^\d+(?:[.,]\d+)?\s*[x×х]\s*(\d+(?:[.,]\d+)?)\s*(?:mm|мм)?$/iu)?.[1]:undefined;
      key='motherboardSpecifications';value={color:s('component_color'),socket:s('motherboard_socket'),chipset:s('motherboard_chipset'),
        memoryType:s('memory_type'),
        supportedCpuSeries:list('motherboard_supported_cpu_series')?.map(series=>
          series.replace(/^AMD\s+/i,'').replace(/\s+Series$/i,'').trim()),formFactor,
        rearConnector:b('motherboard_rear_connector'),
        dimensionsMmReported,boardWidthMm:width?Number(width.replace(',','.')):undefined,
        memorySlots:n('motherboard_memory_slots'),
        maxMemoryGB:n('motherboard_max_memory_gb'),pcieX16:s('motherboard_pcie_x16'),
        m2Slots:n('motherboard_m2_slots'),m2Interface:s('motherboard_m2_interface'),
        m2Interfaces:list('motherboard_m2_interfaces'),sataPorts:n('motherboard_sata_ports'),
        lan:s('motherboard_lan'),wifiBuiltIn:b('motherboard_wifi_built_in'),wifi:s('motherboard_wifi'),
        usb4Ports:n('motherboard_usb4_ports'),
        fanHeaders:fanHeaders(),
        coolingHeaders:connectors('motherboard_fan_headers'),
        lightingHeaders:connectors('motherboard_lighting_headers'),
        usb2Headers:connectors('motherboard_internal_usb_headers')?.find?.(row=>row.kind==='usb2_9pin')?.count ?? n('motherboard_usb2_headers'),
        internalUsbHeaders:connectors('motherboard_internal_usb_headers'),
        cpuPowerConnectors:connectors('motherboard_cpu_power_connectors'),memoryProfiles:list('motherboard_memory_profiles')};
      break;
    }
    case 'Оперативная память':
      key='memorySpecifications';value={color:s('component_color'),memoryType:s('memory_type'),capacityGB:n('capacity'),
        moduleCount:n('module_count'),formFactor:s('memory_form_factor'),speedMTs:n('memory_frequency'),timings:s('memory_timings'),profiles:list('memory_profiles')};break;
    case 'Видеокарты':
      key='graphicsCardSpecifications';value={color:s('component_color'),gpu:s('gpu_graphics_processor'),memoryType:s('gpu_memory_type'),
        ...(Array.isArray(attrs.gpu_video_outputs)&&attrs.gpu_video_outputs.some(port=>
          /^hdmi$/i.test(port?.type)&&Number.isInteger(port.count)&&port.count>0)?{hdmi:true}:{}),
        memoryGB:n('gpu_memory_gb'),
        dimensions:{lengthMm:n('gpu_length_mm')},recommendedPsuW:n('gpu_recommended_psu_w'),
        boardPowerW:n('gpu_board_power_w'),pcieInterface:s('gpu_pcie_interface'),
        powerConnectors:connectors('gpu_power_connectors')};break;
    case 'Блоки питания':
      key='powerSupplySpecifications';value={color:s('component_color'),ratedPowerW:n('psu_power_w'),lengthMm:n('psu_length_mm'),
        formFactor:s('psu_form_factor'),efficiencyCertification:s('psu_efficiency_rating'),atxVersion:s('psu_atx_version'),
        cybeneticsNoise230VDba:n('psu_cybenetics_noise_230v_dba'),
        cpuConnectors:connectors('psu_cpu_connectors'),
        pcieConnectors:connectors('psu_pcie_connectors'),
        connector16PinCount:n('psu_connector_16pin_count'),connector12V2x6Count:n('psu_connector12v2x6_count'),
        pciE12Plus4Count:n('psu_pcie_12plus4_count'),pciE6Plus2Count:n('psu_pcie_6plus2_count'),
        pciE8PinCount:n('psu_pcie_8pin_count')};break;
    case 'Корпуса':
      key='caseSpecifications';value={color:s('component_color'),motherboardFormFactors:list('case_motherboard_form_factors'),
        maxMicroAtxBoardWidthMm:n('case_microatx_max_board_width_mm'),
        frontPanel:s('case_front_panel'),sidePanel:s('case_side_panel'),widthMm:n('case_width_mm'),
        heightMm:n('case_height_mm'),depthMm:n('case_depth_mm'),
        maxCpuCoolerHeightMm:n('case_cpu_cooler_max_height_mm'),maxGpuLengthMm:n('case_gpu_max_length_mm'),
        maxPsuLengthMm:n('case_psu_max_length_mm'),psuFormFactors:list('case_psu_form_factor')||s('case_psu_form_factor'),
        driveBays25:n('case_drive_bays_25'),driveBays35:n('case_drive_bays_35'),
        sharedDriveBays:n('case_drive_bays_shared_25_35'),preinstalledFans:s('case_preinstalled_fans'),
        frontUsbHeaders:connectors('case_front_usb_headers'),
        radiatorSupport:list('case_radiator_support'),fanMounts:list('case_fan_mounts')};break;
    case 'Жесткие диски 3.5" (для ПК)':
      key='hardDriveSpecifications';value={capacityGB:n('capacity'),formFactor:s('storage_form_factor'),
        interface:s('storage_interface'),connection:s('storage_connection')};break;
    case 'Вентиляторы для корпуса':
    case 'Корпусные вентиляторы':
    case 'Вентиляторы корпуса':
    case 'Охлаждение для корпусов ПК':
      key='caseFanSpecifications';value={color:s('component_color'),size:s('case_fan_size'),connector:connectors('case_fan_connector'),
        noiseDba:n('case_fan_noise_dba'),noiseSone:n('case_fan_noise_sone')};break;
    case 'Твердотельные диски (SSD)':
      key='solidStateDriveSpecifications';value={capacityGB:n('capacity'),formFactor:s('storage_form_factor'),
        interface:s('storage_interface'),connection:s('storage_connection'),
        tbw:n('storage_tbw')>0?n('storage_tbw'):undefined,
        sequentialReadMBs:n('storage_sequential_read_mbs'),
        sequentialWriteMBs:n('storage_sequential_write_mbs')};break;
    case 'Кулеры для процессоров':
      key='cpuCoolerSpecifications';value={color:s('component_color'),mountingSockets:list('cpu_cooler_sockets'),
        fanConnectors:connectors('cooler_fan_connectors'),lightingConnectors:connectors('cooling_lighting_connectors'),
        dimensionsMm:{heightMm:n('cpu_cooler_height_mm')},tdpW:n('cpu_cooler_tdp_w'),officialCpuSupport:officialSupport(),
        type:coolerType(s('cpu_cooler_type')),noiseDba:n('cpu_cooler_fan_noise_dba')};break;
    case 'Системы водяного / жидкостного охлаждения (СЖО)':
      key='cpuCoolerSpecifications';value={color:s('component_color'),mountingSockets:list('cpu_cooler_sockets'),
        fanConnectors:connectors('cooler_fan_connectors'),pumpConnectors:connectors('aio_pump_connectors'),
        lightingConnectors:connectors('cooling_lighting_connectors'),
        tdpW:n('cpu_cooler_tdp_w'),officialCpuSupport:officialSupport(),radiatorSizeMm:n('aio_radiator_size_mm'),
        type:'aio',noiseDba:n('aio_fan_noise_dba')};break;
    default:return null;
  }
  return {officialModel:s('official_model')||'',facts:{[key]:{value}}};
}

function coolerType(value){
  if(!value)return undefined;
  const normalized=value.trim().toLocaleLowerCase('ru-RU');
  if(/башенн|tower/.test(normalized))return 'tower';
  if(/сжо|жидкост|aio|liquid/.test(normalized))return 'aio';
  if(/низкопрофил|top.?flow|down.?flow/.test(normalized))return 'low_profile';
  return 'other';
}

module.exports={createCorelabData,componentFromAttributes};
