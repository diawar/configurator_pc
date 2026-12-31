'use strict';
const {requiredCaseFans,fansPerUnit,fanMountCount,availableFanMounts}=require('./case-airflow.cjs');
const {allowedCpuChipsets}=require('./cpu-chipset-policy.cjs');
const {allowsDrive}=require('./ssd-preference.cjs');
const {m2MountFit,assignM2Drives,pcieLinks,cpuStorageGeneration,storageWarnings}=require('./m2-storage.cjs');
const {offerForQuantity}=require('./urgent-build.cjs');
const {biosStatus,biosWarning}=require('./board-bios-evidence.cjs');
const {ssdCategory,ssdCapacityFloor,powerSupplyEfficiencyScore}=require('./storage-power-quality.cjs');
const {platformCpuFit}=require('./platform-cpu-fit.cjs');
const {ramPlatformFit}=require('./ram-platform-fit.cjs');
const {timings,referencePrices,balanceBonus,caseCapability,memoryProfileSupport}=require('./component-budget.cjs');
const {buildAdvantages}=require('./build-advantages.cjs');
const {resolveRequirements}=require('./requirement-profile.cjs');
const {assessWorkload,workloadGpuIssue,workloadGaps}=require('./workload-profile.cjs');
const workloadCohorts=require('./performance-models.json').workloadObservations||[];
const {gpuAssessment,gpuEvidence,gpuReferenceEvidence,gpuRankingValue,gpuResolutionReferenceFps,gpuUtilityFromEvidence,cpuEvidence,cpuUtilityFromEvidence,requests1440p,buildGameBenchmark}=require('./performance-evidence.cjs');
const {cpuModel}=require('./model-identity.cjs');
const {pcBuildsEstimate}=require('./pc-builds-estimates.cjs');
const {analyzeGames}=require('./game-context.cjs');
const {coolingConnectionFit}=require('./cooling-connectors.cjs');
const {cpuCoolingPower}=require('./cpu-cooling-power.cjs');
const psuPolicy=require('./psu-policy.cjs');
const {coolerThermalFit,coolingReserve}=require('./cooler-thermal-fit.cjs');
const {loadTest}=require('./cooler-load-evidence.cjs');
const {validatePartPreferences,AIR,AIO}=require('./part-preferences.cjs');
const {buildSchedule}=require('./branch-calendar.cjs');

const CATEGORY_FACT = {
  'Процессоры': 'processorSpecifications',
  'Материнские платы': 'motherboardSpecifications',
  'Оперативная память': 'memorySpecifications',
  'Видеокарты': 'graphicsCardSpecifications',
  'Блоки питания': 'powerSupplySpecifications',
  'Корпуса': 'caseSpecifications',
  'Жесткие диски 3.5" (для ПК)': 'hardDriveSpecifications',
  'Твердотельные диски (SSD)': 'solidStateDriveSpecifications',
  'Кулеры для процессоров': 'cpuCoolerSpecifications',
  'Системы водяного / жидкостного охлаждения (СЖО)': 'cpuCoolerSpecifications',
  'Охлаждение для корпусов ПК': 'caseFanSpecifications'
};
const EXCLUDED_SUPPLIERS = new Set(['OVER ALB', 'VENDER_P_S']);
const CITY_ALIAS = {'Другой город': 'Алматы'};
// Only rules with an implemented comparison may certify a required attribute.
// An unlisted rule is a review item even when the catalog contains a value.
const CHECKED_ATTRIBUTES = new Set([
  'gpu_graphics_processor','gpu_length_mm','gpu_power_connectors','gpu_recommended_psu_w',
  'cores','cpu_memory_type','cpu_tdp_w','cpu_max_turbo_power_w','cpu_ppt_w','integrated_graphics','max_memory_gb','socket',
  'psu_form_factor','psu_length_mm','psu_pcie_6plus2_count','psu_connector12v2x6_count',
  'psu_pcie_connectors','psu_power_w','psu_cpu_connectors',
  'aio_radiator_size_mm','capacity','memory_form_factor','memory_type','module_count',
  'motherboard_form_factor','motherboard_m2_interfaces','motherboard_m2_slots',
  'motherboard_max_memory_gb','motherboard_memory_slots','motherboard_pcie_x16',
  'motherboard_sata_ports','motherboard_socket','motherboard_chipset','motherboard_fan_headers',
  'motherboard_cpu_power_connectors','motherboard_rear_connector',
  'motherboard_internal_usb_headers','case_front_usb_headers',
  'motherboard_lighting_headers','cooler_fan_connectors','aio_pump_connectors','cooling_lighting_connectors',
  'case_cpu_cooler_max_height_mm','case_gpu_max_length_mm',
  'case_motherboard_form_factors','case_psu_form_factor','case_psu_max_length_mm',
  'case_drive_bays_25','case_drive_bays_35','case_drive_bays_shared_25_35',
  'case_preinstalled_fans','case_fan_mounts',
  'case_radiator_support','cpu_cooler_height_mm','cpu_cooler_sockets',
  'cpu_cooler_tdp_w','cpu_cooler_official_cpu_support','cpu_cooler_type','case_fan_connector','case_fan_size',
  'storage_connection','storage_form_factor','storage_interface'
]);
// Required catalog facts that do not impose a hard component compatibility
// constraint. They may describe or rank a part without blocking a build.
const NON_BLOCKING_ATTRIBUTES = new Set([
  'base_clock_ghz','cpu_p_core_base_clock_ghz','cpu_e_core_base_clock_ghz','psu_atx_version','psu_efficiency_rating','storage_tbw','psu_cybenetics_noise_230v_dba',
  'aio_radiator_dimensions_mm','memory_frequency','memory_timings','memory_profiles','motherboard_memory_profiles',
  'gpu_board_power_w','gpu_memory_gb','gpu_pcie_interface','gpu_video_outputs',
  'cpu_cooler_fan_noise_dba','aio_fan_noise_dba','case_fan_noise_dba','component_color'
]);
function uncheckedRules(rules,categories){
  const reasons=[];
  for(const rule of rules||[]){
    if(!categories.has(rule.category))continue;
    for(const code of rule.attributes||[]){
      if(!CHECKED_ATTRIBUTES.has(code)&&!NON_BLOCKING_ATTRIBUTES.has(code))reasons.push(`Для обязательной характеристики «${rule.category}: ${code}» требуется проверка совместимости`);
    }
  }
  return reasons;
}

function amount(value) { return Number.isSafeInteger(value) && value > 0 ? value : null; }
function fact(component, key) { return component?.facts?.[key]?.value ?? null; }
function byOffer(a,b) { return a.offer.price-b.offer.price || a.offer.days-b.offer.days || a.skuOver.localeCompare(b.skuOver); }
function cheapest(rows) { return rows.length ? Math.min(...rows.map(row=>row?.offer.price||0)) : Infinity; }
function normalized(value) { return String(value || '').toLocaleLowerCase('en-US'); }
function isDesktopRamFormFactor(value) {
  const formFactor=String(value||'').toUpperCase().replace(/[\s-]+/g,'');
  return ['DIMM','UDIMM','288PINUDIMM','UNBUFFEREDDIMM','DESKTOPDIMM'].includes(formFactor);
}
function memoryProfile(spec,quantity,board={}) {
  const modules=spec.moduleCount*quantity;
  const matchedKit=spec.moduleCount===2&&quantity===1;
  const speedBase=spec.memoryType==='DDR5'?5200:spec.memoryType==='DDR4'?3200:0;
  const speedTier=Number.isFinite(spec.speedMTs)&&speedBase
    ? Math.max(0,Math.min(2,Math.floor((spec.speedMTs-speedBase)/400))) : 0;
  const timing=timings(spec);
  const support=memoryProfileSupport(spec,board);
  const tuningAllowed=support.tuningAllowed;
  const tuningUtility=tuningAllowed?speedTier*0.5+timing.utility+support.utility:0;
  return {key:`${modules}:${matchedKit?1:0}:${tuningUtility}`,
    tuningUtility,
    utility:(matchedKit?3:modules===2?1:0)+tuningUtility};
}
function memoryCapacityUtility(capacityGB){
  // 64 GB is a useful optional tier, with a smaller gain than the first 32 GB.
  return 8*Math.min(32,capacityGB)/32+(capacityGB>=64?2:0);
}
function coolingUtility(spec,liquid) {
  if(liquid)return spec.radiatorSizeMm>=360?4:2;
  return spec.tdpW>=280?4:spec.tdpW>=240?3:spec.tdpW>=200?2:1;
}
function boardUtility(spec){
  const chipset=String(spec.chipset||'').toUpperCase().replace(/^AMD\s+/,'');
  const chipsetScore={X870E:1.5,X870:1,B850:0.5,X670E:1.25,X670:0.75,B650E:0.5,B650:0.25}[chipset]||0;
  const lan=String(spec.lan||'');
  return Math.min(4,spec.memorySlots||0)/2+Math.min(4,spec.m2Slots||0)+
    (/\b2\.5\s*Gigabit/i.test(lan)?1.5:/\b5\s*Gigabit/i.test(lan)?2.5:0)+
    (spec.wifiBuiltIn===true?1:0)+
    Math.min(2,spec.usb4Ports||0)*0.75+
    (/PCIe\s*5(?:\.0)?/i.test(spec.pcieX16||'')?1:0)+
    Math.min(4,spec.fanHeaders||0)*0.25+chipsetScore;
}
const BALANCED_SPEND={caseShare:0.03,coolingShare:0.025};
function socketName(value) {
  const label=String(value||'').trim().toUpperCase();
  const match=label.match(/^(?:(?:AMD|INTEL)\s+)?(AM[345]|LGA\s*\d{3,4})$/);
  return match?match[1].replace(/\s+/g,''):null;
}
// Selection policy: match CPU/board sockets and chipset platform. Descriptive
// CPU-series lists and BIOS versions do not restrict selection.
const CHIPSET_SOCKET = new Map([
  ...['A320','B350','X370','B450','X470','A520','B550','X570'].map(code=>[code,'AM4']),
  ...['A620','A620A','B650','B650E','X670','X670E','B840','B850','X870','X870E'].map(code=>[code,'AM5']),
  ...['H610','B660','H670','Z690','Q670','W680','B760','H770','Z790'].map(code=>[code,'LGA1700']),
  ...['H810','B860','Z890'].map(code=>[code,'LGA1851'])
]);
function chipsetSocket(value) {
  const label=String(value||'').trim().toUpperCase();
  const match=label.match(/^(?:(AMD|INTEL)\s+)?([A-Z][A-Z0-9]*)$/);
  if(!match)return null;
  const platform=CHIPSET_SOCKET.get(match[2]);
  if(match[1]&&platform&&(match[1]==='AMD')!==platform.startsWith('AM'))return null;
  return platform||null;
}
function resolutionRequirements(resolution){
  return resolution==='1440p'?{memoryGB:12,referenceFps:53,cpuScore:0}:
    resolution==='4K'?{memoryGB:16,referenceFps:54,cpuScore:24}:null;
}
// The 2.5" and 3.5" figures are separate maxima. Shared trays belong to both
// maxima, but each physical tray holds only one drive at a time.
function driveBayFit(enclosure, ssd25Count, hdd35Count) {
  const max25=enclosure?.driveBays25;
  const max35=enclosure?.driveBays35;
  if(!Number.isInteger(max25)||max25<0||!Number.isInteger(max35)||max35<0)
    return 'review';
  if(ssd25Count>max25||hdd35Count>max35)return 'no';
  if(ssd25Count===0||hdd35Count===0)return 'yes';
  const shared=enclosure.sharedDriveBays;
  if(shared===undefined||shared===null)
    return ssd25Count+hdd35Count<=Math.max(max25,max35)?'yes':'review';
  if(!Number.isInteger(shared)||shared<0||shared>Math.min(max25,max35))return 'review';
  return ssd25Count+hdd35Count<=max25+max35-shared?'yes':'no';
}
function frontUsbWarnings(front, internal, coolingUsb2) {
  if (!Array.isArray(front)) return [];
  const labels = {usb2_9pin:'USB 2.0',usb3_19pin:'USB 3.x Type-A',usb_c_type_e:'USB-C'};
  const warnings = [];
  for (const port of front) {
    if (!port || !labels[port.kind] || !Number.isInteger(port.count) || port.count < 1) continue;
    const reserved = port.kind === 'usb2_9pin' && coolingUsb2?.fit === 'yes' ? coolingUsb2.required : 0;
    const available = reserved ? coolingUsb2.available - reserved :
      (Array.isArray(internal) ? internal.find(row => row?.kind === port.kind)?.count : undefined);
    if (!Number.isInteger(available)) {
      warnings.push(`Порт ${labels[port.kind]} на передней панели корпуса: подключение к материнской плате не подтверждено — в характеристиках платы не указан соответствующий внутренний разъём.`);
    } else if (available < port.count) {
      warnings.push(reserved
        ? `USB 2.0 на передней панели корпуса может не работать. После подключения дисплея СЖО свободно ${available} из ${port.count} нужных внутренних разъёмов.`
        : `Порт ${labels[port.kind]} на передней панели корпуса может не работать: для его подключения нужно ${port.count} внутренних разъёмов, на плате указано ${available}.`);
    }
  }
  return warnings;
}
function connectorDemand(value) {
  if(Array.isArray(value)&&value.every(row=>row&&typeof row==='object')){
    const demand={six:0,eight:0,sixteen:0};
    for(const row of value){
      if(!Number.isInteger(row.count)||row.count<0)return null;
      if(row.kind==='none'&&row.count===0)continue;
      const key={pcie_6:'six',pcie_8:'eight',pcie_16:'sixteen'}[row.kind];
      if(!key||row.count===0)return null;
      demand[key]+=row.count;
    }
    return demand;
  }
  const rows=(Array.isArray(value)?value.join(','):String(value||'')).split(/[,;]+/).map(row=>row.trim()).filter(Boolean);
  if(!rows.length)return null;
  const demand={six:0,eight:0,sixteen:0};
  for(const row of rows){
    if(/^(нет|none|no)$/i.test(row))continue;
    const kind=/16[ -]?pin|12V[- ]?2x6|12VHPWR/i.test(row)?'sixteen':
      /(?:6\s*\+\s*2|8)[ -]?pin/i.test(row)?'eight':/6[ -]?pin/i.test(row)?'six':null;
    if(!kind)return null;
    const count=Number(row.match(/^(\d+)\s*(?:x|×)/i)?.[1]||
      row.match(/(?:^|\s)(?:x|×)\s*(\d+)\s*$/i)?.[1]||1);
    if(!Number.isSafeInteger(count)||count<1)return null;
    demand[kind]+=count;
  }
  return demand;
}
function psuConnectorCount(psu,kind) {
  if(Array.isArray(psu.pcieConnectors)&&psu.pcieConnectors.every(row=>row&&typeof row==='object')){
    const target={six:'pcie_6',eight:'pcie_8',sixteen:'pcie_16'}[kind];
    if(psu.pcieConnectors.some(row=>row.kind==='unresolved'))return null;
    return psu.pcieConnectors.filter(row=>row.kind===target).reduce((sum,row)=>sum+row.count,0);
  }
  const fields=kind==='sixteen' ? ['connector16PinCount','connector12V2x6Count','pciE12Plus4Count'] :
    ['pciE6Plus2Count','pciE8PinCount'];
  const known=fields.map(field=>psu[field]).filter(Number.isFinite);
  const fromCounts=known.length?known.reduce((sum,count)=>sum+count,0):null;
  const fromList=connectorDemand(psu.pcieConnectors)?.[kind];
  return fromCounts===null?fromList??null:fromList===undefined?fromCounts:Math.min(fromCounts,fromList);
}
function gpuPowerFit(gpuConnectors,psu) {
  const need=connectorDemand(gpuConnectors);
  if(!need)return 'review';
  const six=psuConnectorCount(psu,'six');
  const eight=psuConnectorCount(psu,'eight');
  const sixteen=psuConnectorCount(psu,'sixteen');
  if((need.six>0&&six===null&&eight===null)||(need.eight>0&&eight===null)||
     (need.sixteen>0&&sixteen===null))return 'review';
  if((eight??0)<need.eight||(sixteen??0)<need.sixteen||
     (six??0)+Math.max(0,(eight??0)-need.eight)<need.six)return 'no';
  // Several GPU sockets need separately documented cables, not just plugs on
  // one daisy-chain. An unknown cable count is a review item.
  if(Array.isArray(psu.pcieConnectors)&&psu.pcieConnectors.every(row=>row&&typeof row==='object')){
    const groups=[
      [new Set(['pcie_6','pcie_8']),need.six+need.eight],
      [new Set(['pcie_16']),need.sixteen]
    ];
    for(const [kinds,count] of groups){
      if(count<2)continue;
      const rows=psu.pcieConnectors.filter(row=>kinds.has(row.kind));
      const cables=rows.reduce((sum,row)=>
        sum+(Number.isInteger(row.cables)?row.cables:0),0);
      if(rows.some(row=>!Number.isInteger(row.cables)))return 'review';
      if(cables<count)return 'no';
    }
  }else if(need.eight+need.six+need.sixteen>1)return 'review';
  return 'yes';
}
function cpuPowerConnectorCounts(value, psu=false) {
  if(!Array.isArray(value)||!value.length)return null;
  const counts={four:0,eight:0,flex:0};
  for(const raw of value){
    if(raw&&typeof raw==='object'){
      const key={cpu_4:'four',cpu_8:'eight',cpu_4plus4:'flex'}[raw.kind];
      if(!key||!Number.isInteger(raw.count)||raw.count<1||(key==='flex'&&!psu))return null;
      counts[key]+=raw.count;
      continue;
    }
    if(typeof raw!=='string')return null;
    const match=raw.trim().match(/^(?:(\d+)\s*[x×]\s*)?(?:CPU\s+)?(4\s*\+\s*4|8|4)(?:\s*[- ]?pin)?(?:\s+(?:EPS|ATX12V))?$/i);
    if(!match)return null;
    const count=Number(match[1]||1);
    if(!Number.isSafeInteger(count)||count<1)return null;
    const kind=match[2].includes('+')?'flex':match[2]==='8'?'eight':'four';
    if(kind==='flex'&&!psu)return null;
    counts[kind]+=count;
  }
  return counts;
}
function cpuPowerConnectorFit(boardConnectors, psuConnectors) {
  const board=cpuPowerConnectorCounts(boardConnectors);
  const psu=cpuPowerConnectorCounts(psuConnectors,true);
  if(!board||!psu)return 'review';
  const flexAfterEight=psu.flex-Math.max(0,board.eight-psu.eight);
  return flexAfterEight>=0 && psu.four+flexAfterEight>=board.four?'yes':'no';
}
function motherboardCaseFit(board, enclosure) {
  const caseFormats=enclosure?.motherboardFormFactors;
  if(!Array.isArray(caseFormats)||!caseFormats.length||!nonEmpty(board?.formFactor)||
     typeof board?.rearConnector!=='boolean')return 'review';
  const identity=value=>{
    const text=String(value||'').trim().toLocaleLowerCase('en-US');
    const rear=/rear[\s-]*connector|back[\s-]*connect|\bbtf\b|project[\s-]*zero|\bstealth\b/i.test(text);
    const base=text.replace(/\(?\s*(?:rear[\s-]*connector|back[\s-]*connect|\bbtf\b|project[\s-]*zero|\bstealth\b)\s*\)?/ig,'').replace(/[\s()._-]/g,'');
    return {base:base==='matx'?'microatx':base,rear};
  };
  const boardType=identity(board.formFactor);
  const needsRear=board.rearConnector||boardType.rear;
  const matchesFormat=caseFormats.some(value=>{
    const caseType=identity(value);
    return caseType.base.startsWith(boardType.base)&&(!needsRear||caseType.rear);
  });
  if(!matchesFormat)return 'no';
  const limit=enclosure.maxMicroAtxBoardWidthMm;
  if(boardType.base!=='microatx'||!Number.isFinite(limit)||limit<=0)return 'yes';
  if(!Number.isFinite(board.boardWidthMm)||board.boardWidthMm<=0)return 'review';
  return board.boardWidthMm<=limit?'yes':'no';
}
function caseFanHeaderFit(connector, fanQuantity, boardHeaders, boardUsb2Headers) {
  if(Array.isArray(connector)&&connector.every(row=>row&&typeof row==='object')){
    if(!Number.isInteger(fanQuantity)||fanQuantity<1||!Number.isInteger(boardHeaders)||boardHeaders<0)
      return 'review';
    const kinds=new Set(connector.map(row=>row.kind));
    if(kinds.has('unresolved'))return 'review';
    if(kinds.has('usb2_9pin')){
      if(!Number.isInteger(boardUsb2Headers)||boardUsb2Headers<0)return 'usb_unknown';
      if(boardUsb2Headers===0)return 'no';
      return 'external';
    }
    if([...kinds].some(kind=>kind==='sata_power'||kind==='molex_4'||
        (kind.startsWith('proprietary_')&&kind!=='proprietary_nzxt_rgb')))
      return 'external';
    if(kinds.has('fan_pwm_4pin')||kinds.has('fan_dc_3pin'))
      return boardHeaders>=fanQuantity?'yes':'no';
    return 'review';
  }
  if(typeof connector!=='string'||!connector.trim()||!Number.isInteger(fanQuantity)||fanQuantity<1||
     !Number.isInteger(boardHeaders)||boardHeaders<0)return 'review';
  const value=connector.trim();
  if(/9\s*[- ]?pin\s+usb(?:\s*2\.0)?/i.test(value)){
    if(!Number.isInteger(boardUsb2Headers)||boardUsb2Headers<0)return 'usb_unknown';
    if(boardUsb2Headers===0)return 'no';
    return 'external';
  }
  if(/molex|sata|9\s*[- ]?pin\s+usb|controller|hub/i.test(value))return 'external';
  const primary=value.split(';')[0].trim();
  if(/^3\s*[- ]?pin(?:\s|$)/i.test(primary)||/^4\s*[- ]?pin\s+pwm(?:\s|$)/i.test(primary))
    return boardHeaders>=fanQuantity?'yes':'no';
  return 'review';
}
function componentDimension(value, index) {
  const dimensions = value?.dimensions;
  if (dimensions && Number.isFinite(dimensions.lengthMm)) return dimensions.lengthMm;
  const nums = String(value?.dimensionsMm || '').match(/\d+(?:\.\d+)?/g);
  return nums?.length > index ? Number(nums[index]) : null;
}
function getOffers(product, warehouses, destinationCity, options = {}) {
  const price=amount(product?.priceLoan);
  if (!price||!Array.isArray(product?.dealersData)) return [];
  const bonusPrice=Number(product.priceBonus);
  const offers = [];
  for (const row of product.dealersData) {
    const match = String(row).match(/^(.*?)\s+\((\d+)\)/);
    if (!match) continue;
    const supplier = match[1].trim();
    const quantity = Number(match[2]);
    if (quantity < 1 || (!options.organizationPolicy && EXCLUDED_SUPPLIERS.has(supplier))) continue;
    const warehouse = warehouses.get(supplier);
    const days = warehouse?.deliveries?.[destinationCity];
    if (!warehouse || !Number.isFinite(days) || days < 0) continue;
    offers.push({supplier, quantity, days, price, ...bonusPriceForQuantity(bonusPrice,1), local: warehouse.city === destinationCity});
  }
  offers.sort((a, b) => Number(b.local) - Number(a.local) || a.days - b.days || a.supplier.localeCompare(b.supplier));
  return offers;
}

// Operations are configured in Astana time. The end minute is exclusive.
// Without an end time, legacy promotions run through the entire last day.
function promotionDeadline(promo){
  if(promo.end_time)return Date.parse(promo.end+'T'+promo.end_time+':00+05:00');
  return Date.parse(promo.end+'T00:00:00+05:00')+86400000;
}

function activePromotion(promo,now=Date.now()){
  return promo?.enabled===true && Number.isInteger(promo.percent) && promo.percent>0 && promo.percent<100 &&
    Date.parse(promo.start+'T'+(promo.start_time||'00:00')+':00+05:00')<=now && now<promotionDeadline(promo);
}

function quoteExpiry(createdAt,parts){
  let until=Date.parse(createdAt)+86400000;
  for(const {promotion} of parts)if(promotion)until=Math.min(until,promotionDeadline(promotion));
  return new Date(until).toISOString();
}

function bonusPriceForQuantity(unitPrice,quantity,promotion){
  const unitCents=Math.round(unitPrice*100);
  const totalCents=unitCents*quantity;
  return Number.isSafeInteger(totalCents)&&totalCents>0?{bonusPrice:totalCents/100,
    ...(promotion?{promotion:{...promotion,base:Math.round(promotion.base*100)*quantity/100}}:{})}:{};
}

function loanPriceForQuantity(offer,quantity){
  if(!Number.isFinite(offer.loanPrice))return {};
  const totalCents=Math.round(offer.loanPrice*100)*quantity;
  return Number.isSafeInteger(totalCents)?{loanPrice:totalCents/100}:{};
}

function getOffer(product,warehouses,destinationCity,options={}){
  return getOffers(product,warehouses,destinationCity,options)[0]||null;
}

function pickupOptionsForBuild(build, localData, branches, urgent) {
  const options = [];
  for (const branch of branches) {
    const candidates = localData.getBuildCandidates(build.city, branch.code);
    const parts = build.parts.map(part => {
      const row = candidates.find(row => String(row.skuOver) === String(part.skuOver) && row.category === part.category);
      const offer=offerForQuantity(row,part.quantity);
      if (!offer) return null;
      return {...part, price: Math.round(offer.price*part.quantity*100)/100,
        ...bonusPriceForQuantity(offer.bonusPrice,part.quantity,offer.promotion),...loanPriceForQuantity(offer,part.quantity),supplier: offer.supplier,
        stock: offer.quantity, transferBusinessDays: offer.days};
    });
    if (parts.some(part => !part)) continue;
    const maxTransferBusinessDays = Math.max(...parts.map(part => part.transferBusinessDays));
    try {
      const schedule = buildSchedule(build.createdAt, maxTransferBusinessDays, localData.getOperations(),
        {parts, destinationCity: build.city, destinationBranch: branch.code, urgent, requireBranches: true});
      options.push({code: branch.code, name: branch.name, address: branch.address || '', city: branch.city,
        total: parts.reduce((sum, part) => sum + Math.round(part.price*100), 0)/100, maxTransferBusinessDays, ...schedule});
    } catch { /* An unavailable route/calendar must not become a pickup option. */ }
  }
  return options;
}

function buildPc(options) {
  let preferences;
  try { preferences=validatePartPreferences(options.partPreferences); }
  catch { return {ok:false,code:'invalid_build_request'}; }
  const policy=resolveRequirements({...options,partPreferences:preferences});
  options={...options,policy};
  if(preferences.workloadGpu?.mode==='preferred'&&!policy.requiresGpu&&
     !preferences.includeGpu&&!preferences.skus['Видеокарты']){
    const withGpu=buildPc({...options,partPreferences:{...preferences,
      workloadGpu:{...preferences.workloadGpu,mode:'required'}}});
    if(withGpu.ok&&!withGpu.build.overBudget)return withGpu;
    const withoutGpu=buildPc({...options,partPreferences:{...preferences,
      workloadGpu:{mode:'not_required',minVramGB:0,technology:null}}});
    if(withoutGpu.ok)withoutGpu.build.warnings.push('Желательная дискретная видеокарта не вошла в бюджет; выбран вариант со встроенной графикой.');
    return withoutGpu;
  }
  // Price minimisation happens inside the workload tier. A missing tier
  // must not erase a compatible quote or weaken an explicit customer rule.
  const goal=policy.resourceTargets;
  // A minimum search lifts the validation ceiling to compute a shortfall.
  // Retain the customer's real limit when testing soft recommendations.
  const ceiling=options.recommendationLimit??Math.min(options.budget,preferences.maxTotal??Infinity);
  let cheapest;
  function accept(result){
    if(result.code==='catalog_probe_limit')return true;
    if(!result.ok)return false;
    if(!cheapest||result.build.total<cheapest.build.total)cheapest=result;
    return result.build.total<=ceiling;
  }
  if(goal.memoryGB>policy.minMemoryGB||goal.ssdGB>policy.minSsdGB||
     goal.cores>0||goal.vramGB>policy.minVramGB){
    const sized={...policy,minMemoryGB:Math.max(policy.minMemoryGB,goal.memoryGB),
      minSsdGB:Math.max(policy.minSsdGB,goal.ssdGB),recommendedCores:goal.cores,
      hw:{...policy.hw,minVramGB:Math.max(policy.hw.minVramGB,goal.vramGB)}};
    const fit=searchCapacity({...options,policy:sized},preferences,sized);
    if(accept(fit))return fit;
    // An unavailable CPU, GPU or drive tier should not also halve the RAM.
    if(sized.minMemoryGB>policy.minMemoryGB&&(goal.cores||goal.vramGB||goal.ssdGB)){
      const memory={...policy,minMemoryGB:sized.minMemoryGB};
      const partial=searchCapacity({...options,policy:memory},preferences,memory);
      if(accept(partial))return partial;
    }
  }
  const basic=searchCapacity(options,preferences,policy);
  return accept(basic)?basic:cheapest||basic;
}
function searchCapacity(options,preferences,policy){
  // Search the recommended capacity first. Economical estimates use the
  // admission floor, never an arbitrary higher recommendation.
  const floor=policy.minSsdGB||(policy.officeOnly?1:480);
  const target=preferences.minimumCost&&!policy.officeOnly?floor:Math.max(floor,policy.targetSsdGB);
  const recommended=buildPcWithStorage(options,target);
  if (options.editorialStorageFallback && options.purpose==='Для игр' &&
      (!recommended.ok || recommended.build.total>options.budget)) {
    const smaller=buildPcWithStorage(options,480);
    if(smaller.ok && smaller.build.total<=options.budget)return smaller;
  }
  if(target===floor||recommended.ok&&!recommended.build.overBudget&&recommended.build.total<=(options.recommendationLimit??Infinity))return recommended;
  const smaller=buildPcWithStorage(options,floor);
  return smaller.ok?smaller:recommended;
}

function gamingBudgetError(request,localData) {
  const {city,budget,pickupBranch,cpu,proposalParts,changeRequest,deliveryDeadline}=request;
  if(!amount(budget)||typeof city!=='string'||!city.trim()||
    !['AMD','Intel','На усмотрение специалиста'].includes(cpu)||proposalParts||changeRequest||deliveryDeadline)
    return null;

  let policy;
  try{policy=resolveRequirements({...request,partPreferences:validatePartPreferences(request.partPreferences)});}
  catch{return null;}
  if(!policy.gaming||!policy.requiresGpu)return null;
  // The cheapest individual parts are a price floor even if they cannot be combined.
  const required=['Процессоры','Материнские платы','Оперативная память','Видеокарты',
    'Твердотельные диски (SSD)','Блоки питания','Корпуса',AIR];
  const branches=pickupBranch?[pickupBranch]:localData.getBranches?.(city).map(branch=>branch.code)??[undefined];
  const cheapest=new Map();
  for(const branch of branches){
    for(const {category,offer,component} of localData.getBuildCandidates(city,branch,{allOffers:true})){
      const key=category===AIO?AIR:category;
      if(!required.includes(key)||!Number.isFinite(offer?.price)||offer.price<=0)continue;
      const capacity=fact(component,CATEGORY_FACT[category])?.capacityGB;
      if(category===ssdCategory&&!(capacity>=policy.minSsdGB))continue;
      if(category==='Оперативная память'&&!(capacity>0))continue;
      const cost=category==='Оперативная память'?offer.price*Math.ceil(policy.minMemoryGB/capacity):offer.price;
      if(cost<(cheapest.get(key)??Infinity))cheapest.set(key,cost);
    }
  }
  if(cheapest.size!==required.length)return null;
  const priceFloor=required.reduce((sum,category)=>sum+cheapest.get(category),0);
  const budgetLimit=Math.floor(budget*1.05);
  return priceFloor>budgetLimit?{error:'budget_too_low',priceFloor,budgetLimit}:null;
}

function buildPcWithStorage(options, minimumSsdGB) {
  // Aggregate across pickup branches. An early cutoff may cover an entire subtree.
  const searchStats={considered:0,checked:0,earlyCuts:0};
  options={...options,searchStats};
  const {localData, city, pickupBranch} = options;
  if (typeof city !== 'string' || !city.trim() || city.length > 120) return {ok:false, code:'invalid_build_request'};
  // Historical test fixtures have no organization directory.
  if (typeof localData.getBranches !== 'function') {
    const result = buildForBranch({...options, minimumSsdGB}); delete result.utility; return result;
  }
  const branches = localData.getBranches(city);
  const targets = pickupBranch == null ? branches : branches.filter(b => b.code === pickupBranch);
  if (!targets.length) return {ok:false, code:'invalid_build_request'};
  let best = null, failure = null;
  for (const branch of targets) {
    const scopedData = {...localData, getBuildCandidates: targetCity => localData.getBuildCandidates(targetCity, branch.code)};
    const result = buildForBranch({...options, localData:scopedData, destinationBranch:branch.code, minimumSsdGB});
    if (result.code==='catalog_probe_limit')return result;
    if (!result.ok) { failure ??= result; continue; }
    if (!best || compareBuilds(result, best) < 0) best = result;
  }
  if (!best) return failure || {ok:false, code:'no_verified_build', city};
  const urgent=require('./urgent-build.cjs').isUrgent(options,options.partPreferences||{});
  const pickupOptions = pickupOptionsForBuild(best.build, localData, branches, urgent);
  if (!pickupOptions.length) return {ok:false, code:'needs_review', city, reasons:['Нет доступного филиала для всей сборки.']};
  best.build.pickupOptions = pickupOptions;
  best.build.pickupBranch = pickupBranch == null ? null : pickupOptions.find(b => b.code === pickupBranch);
  if (pickupBranch != null && !best.build.pickupBranch) return {ok:false, code:'requested_part_unavailable', city};
  delete best.utility;
  return best;
}

function buildForBranch({policy,searchStats,localData, city, destinationBranch, budget, cpu, purpose, minimumSsdGB, requestedModels=[], tasks = '', graphicsPreference = null, partPreferences = null, minimizeOfficeCaseCost=false, coolingReserve:requireCoolingReserve=false, buildEngine=null, onProgress = null, seedProbe = null}) {
  let preferred;
  try{preferred=validatePartPreferences(partPreferences);}catch{return {ok:false,code:'invalid_build_request'};}
  const color=require('./build-color.cjs');
  const colors=new Map();
  const namedColor=row=>{if(!colors.has(row))colors.set(row,color.namedColor(row));return colors.get(row);};
  const requiredColors=color.colorCategories(preferred,tasks);
  const style=require('./case-preferences.cjs'),appearanceGoal=style.preferences({tasks});
  const allocation=require('./assembly-balance.cjs'),brand=allocation.desiredGpu({tasks});
  const whiteBuild=requiredColors.length>0;
  const isWhite=row=>color.isWhite(fact(row?.component,CATEGORY_FACT[row?.category])?.color);
  const matchesColor=row=>!color.colorIssue(row,fact(row.component,CATEGORY_FACT[row.category]),requiredColors,preferred,tasks);
  const destinationCity = typeof localData.getBranches === 'function' ? city : CITY_ALIAS[city] || city;
  const validCity = typeof localData.getBranches === 'function' ? localData.getBranches(destinationCity).length > 0 : ['Алматы', 'Астана', 'Павлодар'].includes(destinationCity);
  if (!validCity || !amount(budget) ||
      !['AMD', 'Intel', 'На усмотрение специалиста'].includes(cpu) ||
      !(graphicsPreference==null||['RTX 5060','RTX 5060 Ti','RTX 5070','RTX 5080'].includes(graphicsPreference)) ||
      !['Для игр', 'Для офиса', 'Для работы и творчества'].includes(purpose)) {
    return {ok:false, code:'invalid_build_request'};
  }
  const lights=require('./lighting-policy.cjs');
  const stock=lights.filterData(localData,lights.policy({tasks}));
  const available = require('./graphics-workload.cjs').scope(stock,{tasks,purpose,graphicsPreference,partPreferences:preferred}).getBuildCandidates(destinationCity);
  for(const [category,sku] of Object.entries(preferred.skus)){
    if(!available.some(row=>row.category===category&&row.skuOver===sku))
      return {ok:false,code:'requested_part_unavailable',city:destinationCity};
  }
  const inventory = available.filter(row=>matchesColor(row)&&allowsDrive(row,preferred)&&
    (!preferred.skus[row.category]||preferred.skus[row.category]===row.skuOver||
      row.category===ssdCategory&&preferred.ssdCount===2)&&
    (!preferred.cheaperThan||row.offer.price <
      (row.category===AIR||row.category===AIO
        ? Math.min(preferred.cheaperThan[AIR]??Infinity,preferred.cheaperThan[AIO]??Infinity)
        : preferred.cheaperThan[row.category]??Infinity))&&
    (!preferred.coolerType||(
      row.category!==AIR&&row.category!==AIO)||
      (preferred.coolerType==='air'?row.category===AIR:row.category===AIO)));
  const currentRules = localData.getRules?.();
  const requiredCategories = new Set((currentRules || []).filter(row=>row.required).map(row=>row.category));
  const rulesVersion = localData.getRulesVersion?.() || null;
  const {workload:workloadProfile,hw:requirements}=policy;
  const gaming=policy.gaming&&!policy.integrated;
  const minimizeCaseCost=preferred.minimumCost===true||minimizeOfficeCaseCost&&purpose==='Для офиса'&&!gaming;
  const workloadCpu=new Map(),workloadGpu=new Map();
  const workloadScore=assessment=>assessment?.score==null?0:assessment.score*0.24;
  const gpuRequired=policy.requiresGpu;
  const cpuRows = inventory.filter(row => row.category === 'Процессоры' &&
    (cpu === 'На усмотрение специалиста' || row.product.manufacturer === cpu) &&
    (!preferred.platformPreference ||
      socketName(fact(row.component,CATEGORY_FACT['Процессоры'])?.socket)===preferred.platformPreference)).sort(byOffer);
  const motherboardRows = inventory.filter(row => row.category === 'Материнские платы').sort(byOffer);
  const memoryRows = inventory.filter(row => row.category === 'Оперативная память').sort(byOffer);
  const gpuRows = gpuRequired ? inventory.filter(row => row.category === 'Видеокарты') : [];
  const powerSupplies = inventory.filter(row => row.category === 'Блоки питания').sort(byOffer);
  const psuOptions = new Map();
  const psuRows = powerSupplies.filter(row=>{
    const spec=fact(row.component,CATEGORY_FACT[row.category]);
    if(!Number.isFinite(spec?.lengthMm)||!Number.isFinite(spec.ratedPowerW)||!nonEmpty(spec.formFactor))return true;
    const gpuConnectors=gpuRequired?['six','eight','sixteen'].map(kind=>psuConnectorCount(spec,kind)):null;
    if(gpuRequired&&!psuPolicy.grade(spec))return false;
    const key=JSON.stringify([spec.formFactor,spec.cpuConnectors,gpuConnectors,
      gpuRequired?spec.pcieConnectors:null,psuPolicy.grade(spec)]);
    const ratings=psuOptions.get(key)||[];
    const efficiency=powerSupplyEfficiencyScore(spec);
    if(ratings.some(other=>other.row.offer.price<row.offer.price&&other.row.offer.days<=row.offer.days&&
      other.spec.lengthMm<=spec.lengthMm&&other.spec.ratedPowerW>=spec.ratedPowerW&&other.efficiency>=efficiency))return false;
    ratings.push({row,spec,efficiency});
    psuOptions.set(key,ratings);
    return true;
  });
  const caseRows = inventory.filter(row => row.category === 'Корпуса').sort(byOffer);
  const ssdRows = inventory.filter(row => row.category === 'Твердотельные диски (SSD)');
  const hddRows = inventory.filter(row => row.category === 'Жесткие диски 3.5" (для ПК)');
  const coolerRows = inventory.filter(row => (row.category === 'Кулеры для процессоров' ||
    row.category === 'Системы водяного / жидкостного охлаждения (СЖО)') &&
    (preferred.maxCoolerNoiseDba===undefined||
      (Number.isFinite(fact(row.component,CATEGORY_FACT[row.category])?.noiseDba)&&
       fact(row.component,CATEGORY_FACT[row.category]).noiseDba>10&&
       fact(row.component,CATEGORY_FACT[row.category]).noiseDba<preferred.maxCoolerNoiseDba)));
  const caseFanRows = inventory.filter(row => row.category === 'Охлаждение для корпусов ПК' &&
    (preferred.maxFanNoiseDba===undefined||
      (Number.isFinite(fact(row.component,CATEGORY_FACT[row.category])?.noiseDba)&&
       fact(row.component,CATEGORY_FACT[row.category]).noiseDba>10&&
       fact(row.component,CATEGORY_FACT[row.category]).noiseDba<preferred.maxFanNoiseDba)));
  const caseReferencePrices=referencePrices(caseRows,row=>fact(row.component,CATEGORY_FACT[row.category]));
  const coolerReferencePrices=referencePrices(coolerRows,row=>fact(row.component,CATEGORY_FACT[row.category]));
  const hddRequired = requiredCategories.has('Жесткие диски 3.5" (для ПК)') ||
    !!preferred.skus['Жесткие диски 3.5" (для ПК)'] || preferred.includeHdd===true;
  const hddOptions = hddRequired ? hddRows.filter(row => {
    const spec=fact(row.component,CATEGORY_FACT['Жесткие диски 3.5" (для ПК)']);
    return Number.isFinite(spec?.capacityGB) && spec.capacityGB>0 &&
      /3[.,]5/.test(spec.formFactor||'') && /sata/i.test(spec.interface||'') &&
      /sata/i.test(spec.connection||'');
  }).sort((a,b)=>a.offer.price-b.offer.price || a.offer.days-b.offer.days ||
    a.skuOver.localeCompare(b.skuOver)).slice(0,1) : [null];
  // Compare complete configurations. No CPU/GPU pair is frozen in advance.
  let best = null;
  let buildCount = 0;
  const minimize=preferred.minimumCost===true;
  // Only provisional AI candidates have a search window. A partial search
  // cannot prove a minimum price or justify a budget shortfall.
  let probes=0,interrupted=false;
  const stopProbe=()=>seedProbe&&((probes++&127)===0)&&seedProbe.expired();
  const canImproveOnPrice=floor=>{
    if(seedProbe&&!minimize&&floor>seedProbe.ceiling)return false;
    if(!best||floor<=((minimize||best.build.overBudget)?best.build.total:budget))return true;
    if(minimize)searchStats.earlyCuts++;
    return false;
  };
  const reviewReasons = new Set();
  const needs=(message)=>reviewReasons.add(message);
  if(whiteBuild){
    const colorCategories=['Корпуса','Материнские платы','Оперативная память','Блоки питания',
      ...(gpuRequired?['Видеокарты']:[]),
      ...(preferred.coolerType==='air'?[AIR]:preferred.coolerType==='aio'?[AIO]:[AIR,AIO]),
      ...((preferred.includeCaseFans===true||preferred.skus['Охлаждение для корпусов ПК'])?
        ['Охлаждение для корпусов ПК']:[])];
    for(const category of colorCategories){
      if(requiredColors.includes(category)&&!inventory.some(row=>row.category===category&&isWhite(row)))
        needs(`Нет товара категории «${category}» с подтверждённым белым цветом`);
    }
  }
  if(hddRequired&&!hddOptions.length)
    needs('Не найдён подтверждённый 3.5-дюймовый HDD для обязательной категории');
  const memoryMinimumGB=policy.minMemoryGB;
  const memoryTargetGB=Math.max(policy.targetMemoryGB,policy.useOfficePool?16:gaming?64:32);
  const gamingMemoryAllowed=(capacity,modules)=>!gaming||modules>=2||(modules===1&&(capacity===16||!!preferred.memoryLayout));
  const {memoryFits}=require('./customer-constraints.cjs');
  const storageTierFor = capacity => policy.officeOnly||policy.integrated
    ? Math.min(1, capacity / 480) : Math.min(4, Math.floor(capacity / 1000));
  const storageUtilityFor = capacity => {
    const tier = storageTierFor(capacity);
    return policy.officeOnly||policy.integrated ? tier * 2 : tier >= 4 ? 9 : tier >= 2 ? 6 : tier >= 1 ? 2 : 1;
  };
  const gameContext=gaming?analyzeGames(tasks):null;
  const resolution=preferred.gamingResolution;
  // An explicit resolution is a selection constraint, not just a score multiplier.
  // The floor refers to a published comparison cohort, not a specific GPU model
  // or a promise of this build's frame rate in every game.
  const resolutionMinimum=gaming?resolutionRequirements(resolution):null;
  const competitive=gaming&&(gameContext.competitiveOnly||
    (gameContext.titles.length===0&&/киберспорт/iu.test(tasks)))&&
    !requests1440p(tasks,resolution)&&resolution!=='4K';
  const gpuFocused=gaming&&(requests1440p(tasks,resolution)||resolution==='4K')&&!competitive;
  const cpuEvidenceBySku=new Map(),headroom=new Map();
  const cpuPriority = new Map(cpuRows.map(row=>{
    const assessment=assessWorkload(workloadProfile,'cpu',cpuModel(row.component.officialModel||row.product.name,row.product.manufacturer),null,workloadCohorts);
    workloadCpu.set(row.skuOver,assessment);
    const evidence=gaming?cpuEvidence(row.product,
      fact(row.component,CATEGORY_FACT['Процессоры']),row.component.officialModel):null;
    cpuEvidenceBySku.set(row.skuOver,evidence);
    headroom.set(row.skuOver,allocation.cpuHeadroom(fact(row.component,CATEGORY_FACT['Процессоры']),evidence,policy));
    return [row.skuOver, (gaming?(cpuUtilityFromEvidence(evidence)??0):0)+workloadScore(assessment)];
  }));
  const gpuEvidenceBySku=new Map();
  const measuredWorkloadGpu=row=>{
    if(!row)return null;
    if(!workloadGpu.has(row.skuOver)){
      const spec=fact(row.component,CATEGORY_FACT['Видеокарты']);
      workloadGpu.set(row.skuOver,assessWorkload(workloadProfile,'gpu',spec.gpu,spec.memoryGB,workloadCohorts));
    }
    return workloadGpu.get(row.skuOver);
  };
  const graphicsScore=row=>(gaming?(gpuUtilityFromEvidence(row?measuredGpu(row):null)??0):0)+workloadScore(measuredWorkloadGpu(row));
  const measuredGpu=row=>{
    if(!gaming)return null;
    if(!gpuEvidenceBySku.has(row.skuOver))
      gpuEvidenceBySku.set(row.skuOver,gpuEvidence(
        fact(row.component,CATEGORY_FACT['Видеокарты']),tasks,resolution));
    return gpuEvidenceBySku.get(row.skuOver);
  };
  // A requested performance floor uses the same rating scale as candidates.
  const graphicsReference=graphicsPreference?gpuRankingValue(gpuReferenceEvidence(graphicsPreference,resolution,tasks)):null;
  cpuRows.sort((a,b)=>cpuPriority.get(b.skuOver)-cpuPriority.get(a.skuOver)||byOffer(a,b));
  const resolutionGpuAvailable=!resolutionMinimum||gpuRows.some(row=>{
    const spec=fact(row.component,CATEGORY_FACT['Видеокарты']);
    const evidence=measuredGpu(row);
    return Number.isFinite(spec?.memoryGB)&&spec.memoryGB>=resolutionMinimum.memoryGB&&
      (gpuResolutionReferenceFps(evidence,resolution)??0)>=resolutionMinimum.referenceFps;
  });

  // Cooling and fan wiring depends on these three parts, not on RAM/SSD/GPU/PSU.
  // Reuse the result only inside this build request, preserving all compatibility checks.
  const caseCoolingCache = new Map();
  const caseBoardFits = new Map();
  const caseRadiatorFits = new Map();
  const caseFanMounts = new Map();
  const availableFans = new Map();
  const caseFanSpecs = caseFanRows.map(row=>{
    const spec=fact(row.component,CATEGORY_FACT[row.category]);
    return {row,spec,size:Number(String(spec?.size||'').match(/\d{2,3}/)?.[0]),motors:fansPerUnit(spec,row.product.name)};
  });
  function coolingInCase(caseRow, enclosure, cooler, liquid) {
    if(!liquid){
      if(!Number.isFinite(enclosure.maxCpuCoolerHeightMm))return 'review';
      return cooler.dimensionsMm.heightMm<=enclosure.maxCpuCoolerHeightMm?'yes':'no';
    }
    const key=`${caseRow.skuOver}:${cooler.radiatorSizeMm}`;
    if(!caseRadiatorFits.has(key))caseRadiatorFits.set(key,caseSupportsRadiator(enclosure.radiatorSupport,cooler.radiatorSizeMm));
    return caseRadiatorFits.get(key);
  }
  const wiringFits = new Map();
  const looks=new Map(caseRows.map(r=>[r,style.enclosure(fact(r.component,CATEGORY_FACT['Корпуса']),r.product.name)]));
  function caseCooling(boardRow, caseRow, coolerRow) {
    const key = JSON.stringify([boardRow.skuOver,caseRow.skuOver,coolerRow.skuOver]);
    if (caseCoolingCache.has(key)) return caseCoolingCache.get(key);
    const board = fact(boardRow.component, CATEGORY_FACT[boardRow.category]);
    const enclosure = fact(caseRow.component, CATEGORY_FACT[caseRow.category]);
    const cooler = fact(coolerRow.component, CATEGORY_FACT[coolerRow.category]);
    if (!enclosure) {
      needs(`Корпус ${caseRow.skuOver}: не подтверждены характеристики`);
      caseCoolingCache.set(key, null);
      return null;
    }
    const liquidCooler = coolerRow.category === 'Системы водяного / жидкостного охлаждения (СЖО)';
    // The electrical fit is independent of the case for the same fan and quantity.
    function wiring(fanRow, spec, quantity){
      const key=`${boardRow.skuOver}:${coolerRow.skuOver}:${fanRow?.skuOver||''}:${quantity}`;
      if(!wiringFits.has(key))wiringFits.set(key,coolingConnectionFit(board,cooler,{liquid:liquidCooler,caseFan:spec,quantity}));
      return wiringFits.get(key);
    }
    const evaluate = () => {
      const minimumFans = requiredCaseFans(enclosure.preinstalledFans, purpose);
      if (minimumFans === null) {
        reviewReasons.add('Нет подтверждённых данных о штатных вентиляторах корпуса');
        return null;
      }
      const needCaseFans = requiredCategories.has('Охлаждение для корпусов ПК') ||
        !!preferred.skus['Охлаждение для корпусов ПК'] || preferred.includeCaseFans===true ||
        preferred.maxFanNoiseDba!==undefined || minimumFans > 0;
      let caseFanRow = null;
      let caseFanQuantity = 0;
      const coolerFit=wiring(null,null,0);
      if(coolerFit.fit==='review'){
        needs(coolerFit.usb2?.fit==='review'
          ? `Нужно подтвердить внутренний разъём USB 2.0 на плате ${boardRow.skuOver} для дисплея СЖО ${coolerRow.skuOver}`
          : `Плата ${boardRow.skuOver} / охлаждение ${coolerRow.skuOver}: требуется проверка разъёмов вентиляторов CPU, помпы, управления или допустимого тока`);
      }
      if(coolerFit.fit!=='yes'||coolerFit.missingLightingHeader&&!preferred.skus[coolerRow.category])return null;
      let coolingFit=coolerFit;
      if (needCaseFans) {

        const mounts = enclosure.fanMounts;
        if (!Array.isArray(mounts) || !Number.isInteger(board.fanHeaders)) {
          reviewReasons.add('Неизвестны свободные места корпуса или разъёмы вентиляторов платы');
          return null;
        }

        const radiatorSize=liquidCooler?cooler.radiatorSizeMm:0;
        const layoutKey=`${caseRow.skuOver}:${radiatorSize}:${board.fanHeaders}:${board.usb2Headers}`;
        if(!availableFans.has(layoutKey)){
          let externalPower=false;
          const fans=caseFanSpecs.flatMap(({row,spec,size,motors})=>{
            if(!motors||!Number.isFinite(size))return [];
            const quantity=Math.ceil(Math.max(1,minimumFans)/motors);
            const offer=offerForQuantity(row,quantity);
            if(!offer)return [];
            const mountKey=`${caseRow.skuOver}:${size}:${radiatorSize}`;
            if(!caseFanMounts.has(mountKey))caseFanMounts.set(mountKey,availableFanMounts(enclosure,size,radiatorSize));
            if(caseFanMounts.get(mountKey)<quantity*motors)return [];
            const fit=caseFanHeaderFit(spec?.connector,quantity,board.fanHeaders,board.usb2Headers);
            if(fit==='external')externalPower=true;
            if(fit==='usb_unknown')needs(`Вентилятор ${row.skuOver}: неизвестно число внутренних разъёмов USB 2.0 на плате`);
            if(fit==='review')needs(`Вентилятор ${row.skuOver}: не распознана схема питания или контроллер`);
            return fit==='yes'?[{row:offer===row.offer?row:{...row,offer},spec,quantity}]:[];
          });
          if(minimizeCaseCost)fans.sort((a,b)=>a.row.offer.price*a.quantity-b.row.offer.price*b.quantity||
            a.row.offer.days-b.row.offer.days||a.row.skuOver.localeCompare(b.row.skuOver));
          availableFans.set(layoutKey,{fans,externalPower}); // Ordered by the cost of the entire required fan set.
        }
        const {fans,externalPower}=availableFans.get(layoutKey);
        const preferLight=appearanceGoal.lighting&&!style.matches(looks.get(caseRow),{lighting:appearanceGoal.lighting});
        const lit=fan=>style.matches({lighting:style.lights(fan.row.product.name)},{lighting:appearanceGoal.lighting});
        const ordered=preferLight&&!minimizeCaseCost?[...fans].sort((a,b)=>Number(lit(b))-Number(lit(a))):fans;
        for(const {row,spec,quantity} of ordered){
          const combined=wiring(row,spec,quantity);
          if(combined.fit==='review')reviewReasons.add(`Вентилятор ${row.skuOver}: требуется проверка общего подключения с охлаждением CPU и помпой`);
          if(combined.fit!=='yes'||combined.missingLightingHeader&&!preferred.skus[row.category])continue;
          caseFanRow=row;
          caseFanQuantity=quantity;
          coolingFit=combined;
          break;
        }
        if (!caseFanRow) {
          if(externalPower)reviewReasons.add('Вентилятору с Molex/SATA или контроллером нужна подтверждённая схема подключения к БП/плате');
          return null;
        }
      }
      return { caseFanRow, caseFanQuantity, coolingFit };
    };
    const result = evaluate();
    caseCoolingCache.set(key, result);
    return result;
  }

  let checkedCpus=0;
    const ssdMatches = ssdRows.filter(row => {
      const spec = fact(row.component, CATEGORY_FACT['Твердотельные диски (SSD)']);
      if(!Number.isFinite(spec?.capacityGB)||!nonEmpty(spec.formFactor)||
         !nonEmpty(spec.interface)||!nonEmpty(spec.connection)){
        needs(`SSD ${row.skuOver}: не подтверждены объём, форм-фактор, интерфейс или подключение`);return false;
      }
      const m2=/m\.2/i.test(spec.formFactor);
      return (m2 && /^m\.2$/i.test(spec.connection)) ||
        (!m2 && /2[.,]5/.test(spec.formFactor) && /sata/i.test(spec.connection));
    });
  const twoSsds=preferred.ssdCount===2;
  const storageSpec=row=>fact(row.component,CATEGORY_FACT[ssdCategory]);
  const isM2=ssd=>/m\.2/i.test(ssd.formFactor);
  const ssdTier=ssd=>Math.min(7,Math.floor(Math.min(ssd.sequentialReadMBs||0,ssd.sequentialWriteMBs||0)/1000));
  function groupedSsds(rows,keep){
    const groups=new Map();
    for(const row of rows.sort(byOffer)){
      const spec=storageSpec(row);
      const key=JSON.stringify([spec.formFactor,spec.interface,storageTierFor(spec.capacityGB),ssdTier(spec),
        ...(buildEngine==='local'?[pcieLinks(spec.interface),spec.sequentialReadMBs,spec.sequentialWriteMBs]:[]),
        ...(twoSsds?[offerForQuantity(row,2)?.price??null]:[])]);
      const group=groups.get(key)||[];
      if(group.length<keep){group.push(row);groups.set(key,group);}
    }
    return [...groups.values()].flat().sort(byOffer);
  }
  const eligibleSsds=ssdMatches.filter(row=>{
    const ssd=storageSpec(row);
    return (isM2(ssd)?/sata|pci[\s-]*(?:e|express)|nvme/i.test(ssd.interface):/sata/i.test(ssd.interface))&&
      row.offer.price<=(preferred.partPriceLimits?.[ssdCategory]??Infinity);
  });
  const matchesCapacity=(row,capacity)=>!capacity||ssdCapacityFloor(storageSpec(row).capacityGB)===ssdCapacityFloor(capacity);
  const selectedSsds=groupedSsds(eligibleSsds.filter(row=>{
    const pinned=preferred.skus[ssdCategory];
    return (!pinned||row.skuOver===pinned)&&storageSpec(row).capacityGB>=minimumSsdGB&&matchesCapacity(row,preferred.ssdCapacityGB);
  }),twoSsds?2:1);
  const secondSsds=twoSsds?groupedSsds(eligibleSsds.filter(row=>matchesCapacity(row,preferred.secondSsdCapacityGB)),2):[null];

  const storageChoicesByBoard=new Map();
  function storageChoices(board,boardSku,cpuName) {
    const key=JSON.stringify([boardSku,cpuStorageGeneration(cpuName),/\bAthlon\b/i.test(cpuName)]);
    if(storageChoicesByBoard.has(key))return storageChoicesByBoard.get(key);
    const picks=new Map();
    const fits=row=>{
      if(!row)return true;
      const ssd=storageSpec(row);
      if(!isM2(ssd)){
        if(!Number.isInteger(board.sataPorts))needs('Плата '+boardSku+': не подтверждено число портов SATA');
        return board.sataPorts>0;
      }
      const fit=m2MountFit(board,ssd);
      if(!Number.isInteger(board.m2Slots)||fit==='review'){
        needs('Плата '+boardSku+': не подтверждены слоты M.2, интерфейс или размер SSD');
        return false;
      }
      return fit==='yes';
    };
    const primary=selectedSsds.filter(fits),secondary=secondSsds.filter(fits);
    for(const first of primary)for(const second of secondary){
      const pair=first===second?offerForQuantity(first,2):null;
      if(first===second&&!pair)continue;
      const rows=second?[first,second]:[first];
      const specs=rows.map(storageSpec);
      const m2=specs.filter(isM2);
      const sataSsds=specs.length-m2.length;
      const sataDevices=sataSsds+Number(hddRequired);
      if(sataDevices&&(!Number.isInteger(board.sataPorts)||board.sataPorts<sataDevices))continue;
      const useSlots=m2.length>1||m2.length&&(buildEngine==='local'||board.m2SlotDetails&&sataDevices);
      const assignment=useSlots?assignM2Drives(board,m2,{cpuName,sataDevices}):null;
      if(assignment&&assignment.fit!=='yes')continue;
      const speed=specs.reduce((sum,ssd)=>sum+(buildEngine==='local'&&isM2(ssd)&&!/sata/i.test(ssd.interface)?0:ssdTier(ssd)),0)+
        (buildEngine==='local'?(assignment?.performance||[]).reduce((sum,link)=>sum+Math.min(7,Math.floor((link?.measured||0)/1000)),0):0);
      const utility=storageUtilityFor(specs[0].capacityGB)+(second?storageUtilityFor(specs[1].capacityGB)*0.5:0)+speed*0.1;
      const price=pair?2*pair.price:first.offer.price+(second?.offer.price||0);
      const days=pair?pair.days:Math.max(first.offer.days,second?.offer.days||0);
      const key=JSON.stringify([sataSsds,utility]);
      const old=picks.get(key);
      if(!old||price<old.price||price===old.price&&days<old.days)
        picks.set(key,{rows:pair?[{...first,offer:pair,quantity:2}]:rows,m2,sataSsds,sataDevices,utility,price,days});
    }
    const choices=[...picks.values()].sort((a,b)=>a.price-b.price||a.days-b.days);
    storageChoicesByBoard.set(key,choices);
    return choices;
  }
    let graphicsMatches = gpuRequired ? gpuRows.filter(row => {
      const spec = fact(row.component, CATEGORY_FACT['Видеокарты']);
      if(!spec?.gpu||!Number.isFinite(spec.dimensions?.lengthMm)||
         !Number.isFinite(spec.recommendedPsuW)||!connectorDemand(spec.powerConnectors)){
        needs(`Видеокарта ${row.skuOver}: не подтверждены модель GPU, длина или питание`);return false;
      }
      const evidence=measuredGpu(row);
      if(gaming&&!evidence&&!preferred.skus['Видеокарты'])
        needs(`Видеокарта ${row.skuOver}: производительность не оценена для игр; нужны проверенные тесты модели`);
      return nonEmpty(spec.gpu) &&
        !workloadGpuIssue(spec,requirements,preferred.workloadGpu?.minVramGB) &&
        (preferred.workloadGpu?.technology!=='cuda'||/\b(?:GeForce|Quadro|NVIDIA)\b/i.test(spec.gpu)) &&
        (!resolutionMinimum||(Number.isFinite(spec.memoryGB)&&
          spec.memoryGB>=resolutionMinimum.memoryGB&&
          (gpuResolutionReferenceFps(evidence,resolution)??0)>=resolutionMinimum.referenceFps)) &&
        (!graphicsPreference || (graphicsReference!==null&&(gpuRankingValue(evidence)??-1)>=graphicsReference)) &&
        (!gaming||!!evidence||requestedModels.includes('gpu')||preferred.skus['Видеокарты']===row.skuOver) &&
        Number.isFinite(spec.dimensions?.lengthMm) &&
        Number.isFinite(spec.recommendedPsuW) && !!connectorDemand(spec.powerConnectors);
    }) : [null];
    const preferredCards=brand?new Set(graphicsMatches.filter(r=>r&&allocation.gpuBrand(fact(r.component,CATEGORY_FACT['Видеокарты']).gpu)===brand)):null;
    const brandCost=r=>brand&&r&&!preferredCards.has(r)?1:0;
    // Model-number ordering is not workload performance. Keep all compatible
    // candidates: an unrecognised model must not exclude RTX/RX alternatives.
    if(gpuRequired&&!gaming&&!preferred.skus['Видеокарты']){
      // With no workload benchmark score, discard only operationally dominated
      // options. This is a price/fit reduction, NOT a performance comparison.
      const candidates=graphicsMatches.map(row=>({row,spec:fact(row.component,CATEGORY_FACT['Видеокарты'])}));
      graphicsMatches=candidates.filter(({row,spec})=>!candidates.some(other=>{
        if(other.row===row)return false;
        const a=other.row,b=row,x=other.spec,y=spec;
        return brandCost(a)<=brandCost(b)&&graphicsScore(a)>=graphicsScore(b)&&a.offer.price<=b.offer.price&&a.offer.days<=b.offer.days&&
          x.memoryGB>=y.memoryGB&&x.dimensions.lengthMm<=y.dimensions.lengthMm&&
          x.recommendedPsuW<=y.recommendedPsuW&&(x.boardPowerW||x.recommendedPsuW/2)<=(y.boardPowerW||y.recommendedPsuW/2)&&
          JSON.stringify(connectorDemand(x.powerConnectors))===JSON.stringify(connectorDemand(y.powerConnectors))&&
          (a.offer.price<b.offer.price||a.offer.days<b.offer.days||
            a.skuOver.localeCompare(b.skuOver)<0);
      })).map(item=>item.row);
    }
    graphicsMatches.sort((a,b)=>a&&b?
      (gpuUtilityFromEvidence(measuredGpu(b))-gpuUtilityFromEvidence(measuredGpu(a))||byOffer(a,b)):0);
    const economicalGpuByFit=new Map();
    if(gpuRequired&&!gaming&&!preferred.skus['Видеокарты']){
      // All workload GPUs currently have no measured utility. For a fixed PSU
      // and enclosure, a dearer/later option cannot improve this provisional
      // price/compatibility calculation. Retain ties with differing delivery.
      for(const psuRow of psuRows)for(const caseRow of caseRows){
        const psu=fact(psuRow.component,CATEGORY_FACT['Блоки питания']);
        const enclosure=fact(caseRow.component,CATEGORY_FACT['Корпуса']);
        const fit=graphicsMatches.filter(row=>{
          const spec=fact(row.component,CATEGORY_FACT['Видеокарты']);
          return psuPolicy.eligible(spec,psu)&&
            spec.dimensions.lengthMm<=enclosure?.maxGpuLengthMm&&gpuPowerFit(spec.powerConnectors,psu)==='yes';
        });
        const selected=fit.filter(row=>!fit.some(other=>other!==row&&
          brandCost(other)<=brandCost(row)&&graphicsScore(other)>=graphicsScore(row)&&other.offer.price<=row.offer.price&&other.offer.days<=row.offer.days&&
          (other.offer.price<row.offer.price||other.offer.days<row.offer.days||other.skuOver.localeCompare(row.skuOver)<0)));
        economicalGpuByFit.set(JSON.stringify([psuRow.skuOver,caseRow.skuOver]),new Set(selected.map(row=>row.skuOver)));
      }
    }

  const supportedBoards=new Map(cpuRows.map(row=>{
    const name=row.component.officialModel||row.product?.name;
    const socket=socketName(fact(row.component,CATEGORY_FACT['Процессоры'])?.socket);
    const boards=motherboardRows.filter(boardRow=>{
      const board=fact(boardRow.component,CATEGORY_FACT['Материнские платы']);
      return socket&&socketName(board?.socket)===socket&&chipsetSocket(board?.chipset)===socket&&
        allowedCpuChipsets(row,board.chipset)&&platformCpuFit(name,board);
    });
    return [row,new Set(boards)];
  }));

  // Exact reduction for the existing ranking, not a claim of equal real-world
  // performance: keep every different score, socket and compatibility frontier.
  const searchCpus=gaming||preferred.skus['Процессоры']?cpuRows:cpuRows.filter(row=>{
    const spec=fact(row.component,CATEGORY_FACT['Процессоры']);
    const power=cpuCoolingPower(spec,`${row.component.officialModel||''} ${row.product?.name||''}`);
    const boards=[...supportedBoards.get(row)];
    return !boards.length||!cpuRows.some(other=>{
      if(buildEngine==='local'&&cpuStorageGeneration(other.product.name)!==cpuStorageGeneration(row.product.name))return false;
      if(other===row||other.offer.price>=row.offer.price||other.offer.days>row.offer.days||
         cpuPriority.get(other.skuOver)!==cpuPriority.get(row.skuOver)||
         !boards.every(board=>supportedBoards.get(other).has(board)))return false;
      const candidate=fact(other.component,CATEGORY_FACT['Процессоры']);
      const candidatePower=cpuCoolingPower(candidate,`${other.component.officialModel||''} ${other.product?.name||''}`);
      return socketName(candidate?.socket)===socketName(spec?.socket)&&!!socketName(spec?.socket)&&
        Array.isArray(spec?.memoryTypes)&&Array.isArray(candidate?.memoryTypes)&&
        spec.memoryTypes.every(type=>candidate.memoryTypes.includes(type))&&
        Number.isFinite(spec.maxMemoryGB)&&Number.isFinite(candidate.maxMemoryGB)&&candidate.maxMemoryGB>=spec.maxMemoryGB&&
        Number.isFinite(power)&&Number.isFinite(candidatePower)&&candidatePower<=power&&candidatePower>0&&
        (gpuRequired||candidate.integratedGraphics)&&
        JSON.stringify(workloadCpu.get(other.skuOver).tasks.map(t=>t.status))===JSON.stringify(workloadCpu.get(row.skuOver).tasks.map(t=>t.status));
    });
  });
  search: for (const cpuRow of searchCpus) {
    if(stopProbe()){interrupted=true;break;}
    onProgress?.({completed:checkedCpus++,total:searchCpus.length});
    if(gaming&&!requestedModels.includes('cpu')&&!preferred.skus['Процессоры']&&!cpuEvidenceBySku.get(cpuRow.skuOver)){
      needs('Для части доступных процессоров нет подтверждённых игровых тестов.');
      continue;
    }
    if(resolutionMinimum&&cpuPriority.get(cpuRow.skuOver)<resolutionMinimum.cpuScore)continue;
    const cpuSpec = fact(cpuRow.component, CATEGORY_FACT['Процессоры']);
    const cpuPowerW = cpuCoolingPower(cpuSpec, `${cpuRow.component.officialModel || ''} ${cpuRow.product?.name || ''}`);
    if (!cpuSpec?.socket || !Array.isArray(cpuSpec.memoryTypes) || !Number.isFinite(cpuPowerW) ||
        !Number.isFinite(cpuSpec.maxMemoryGB)) {
      needs(`Процессор ${cpuRow.skuOver}: не подтверждены сокет, тип памяти, мощность или предел памяти`);continue;
    }
    if (!gpuRequired && !cpuSpec.integratedGraphics) continue;
    if (gaming && (!Number.isFinite(cpuSpec.cores) || cpuSpec.cores < 6)) continue;
    if(policy.recommendedCores&&!(cpuSpec.cores>=policy.recommendedCores))continue;
    const boardRows = motherboardRows.filter(row => {
      const spec = fact(row.component, CATEGORY_FACT['Материнские платы']);
      if(!socketName(spec?.socket)||!socketName(cpuSpec.socket)||!spec?.memoryType||
         !spec.formFactor||typeof spec.rearConnector!=='boolean'||
         !Number.isFinite(spec.memorySlots)||!Number.isFinite(spec.maxMemoryGB)){
        needs(`Плата ${row.skuOver}: не подтверждены сокет, тип памяти, форм-фактор, обратная сторона разъёмов или предел RAM`);return false;
      }
      const chipsetPlatform=chipsetSocket(spec.chipset);
      if(!chipsetPlatform){
        needs(`Плата ${row.skuOver}: не подтверждён или не распознан чипсет`);return false;
      }
      return supportedBoards.get(cpuRow).has(row) && cpuSpec.memoryTypes.includes(spec.memoryType) &&
        spec.formFactor && Number.isFinite(spec.memorySlots) &&
        Number.isFinite(spec.maxMemoryGB);
    });
    const coolerMatches = coolerRows.filter(row => {
      const spec = fact(row.component, CATEGORY_FACT['Кулеры для процессоров']);
      const liquid = row.category === 'Системы водяного / жидкостного охлаждения (СЖО)';
      const kind = spec?.type || (liquid ? 'aio' : null);
      const thermal=coolerThermalFit(spec,cpuSpec,{cpuModel:cpuRow.component.officialModel,
        coolerModel:row.component.officialModel,coolerManufacturer:row.product?.manufacturer});
      if(!Array.isArray(spec?.mountingSockets)||!socketName(cpuSpec.socket)||thermal.fit==='review'||
         (liquid?!Number.isFinite(spec.radiatorSizeMm):
           !Number.isFinite(spec.dimensionsMm?.heightMm))){
        needs(`Кулер ${row.skuOver}: не подтверждены крепление, размеры или мощность охлаждения`);return false;
      }
      if(gaming&&!kind){needs(`Кулер ${row.skuOver}: не подтверждён тип охлаждения`);return false;}
      return spec.mountingSockets.some(socket=>socketName(socket)===socketName(cpuSpec.socket)) &&
        (liquid ? Number.isFinite(spec.radiatorSizeMm) && spec.radiatorSizeMm >= 240 :
          Number.isFinite(spec.dimensionsMm?.heightMm)) &&
        (!gaming || kind === 'tower' || kind === 'aio') &&
        thermal.fit==='yes'&&(!requireCoolingReserve||
          coolingReserve(spec,thermal,loadTest(row.product?.manufacturer,row.component.officialModel))?.basis);
    }).sort(byOffer);
    const memoryMatches = memoryRows.filter(row => {
      if(ramPlatformFit(row,cpuRow.product?.manufacturer)!=='yes')return false;
      const spec = fact(row.component, CATEGORY_FACT['Оперативная память']);
      if(!spec?.memoryType||!Number.isFinite(spec.capacityGB)||!Number.isFinite(spec.moduleCount)||
         !nonEmpty(spec.formFactor)){
        needs(`Память ${row.skuOver}: не подтверждены тип, объём, число модулей или форм-фактор`);return false;
      }
      return spec?.memoryType && cpuSpec.memoryTypes.includes(spec.memoryType) &&
        Number.isFinite(spec.capacityGB) && Number.isFinite(spec.moduleCount) &&
        nonEmpty(spec.formFactor) && isDesktopRamFormFactor(spec.formFactor) &&
        spec.capacityGB >= 8;
    });
    const minCoolerPrice=cheapest(coolerMatches);
    const minGpuPrice=cheapest(graphicsMatches);
    const minPsuPrice=cheapest(psuRows);
    const minHddPrice=cheapest(hddOptions);
    const minAfterPsu=cheapest(caseRows)+minCoolerPrice;
    const minAfterGpu=minPsuPrice+minAfterPsu;
    const minTailPrice=minGpuPrice+minAfterGpu+minHddPrice;
    const minSsdPrice=cheapest(selectedSsds)+cheapest(secondSsds);
    const coolerScores=coolerMatches.map(row=>{
      const spec=fact(row.component,CATEGORY_FACT[row.category]);
      const liquid=row.category===AIO;
      const score=coolingUtility(spec,liquid);
      const bonus=balanceBonus(coolerReferencePrices.get(row.skuOver),budget,BALANCED_SPEND.coolingShare,
        Number.isFinite(spec.tdpW)?Math.max(0,(spec.tdpW/cpuPowerW-1)/0.5):0);
      return {row,spec,liquid,score,bonus,color:namedColor(row)};
    });

    for (const boardRow of boardRows) {
      if(stopProbe()){interrupted=true;break search;}
      const board = fact(boardRow.component, CATEGORY_FACT['Материнские платы']);
      const cpuName=cpuRow.product.name;
      const drives=storageChoices(board,boardRow.skuOver,cpuName);
      if(!drives.length)continue;
      const bios=buildEngine==='local'?biosStatus(cpuRow,boardRow):null;
      const biosNote=bios&&biosWarning(bios);
      const boardScore=boardUtility(board);
      const cpuPowerFits=new Map();
      const memoryProfiles=new Map();
      const profileFor=(row,quantity)=>{
        let profiles=memoryProfiles.get(row);
        if(!profiles){profiles=new Map();memoryProfiles.set(row,profiles);}
        if(!profiles.has(quantity))profiles.set(quantity,memoryProfile(
          fact(row.component,CATEGORY_FACT['Оперативная память']),quantity,board));
        return profiles.get(quantity);
      };
      if(!canImproveOnPrice(cpuRow.offer.price+boardRow.offer.price+minSsdPrice+minTailPrice))continue;
      const fittedCases=caseRows.filter(caseRow=>{
        if(!canImproveOnPrice(cpuRow.offer.price+boardRow.offer.price+minSsdPrice+minGpuPrice+
          minPsuPrice+caseRow.offer.price+minCoolerPrice+minHddPrice))return false;
        const key=`${boardRow.skuOver}:${caseRow.skuOver}`;
        if(!caseBoardFits.has(key)){
          const enclosure=fact(caseRow.component,CATEGORY_FACT['Корпуса']);
          const fit=motherboardCaseFit(board,enclosure);
          if(fit==='review')needs(`Плата ${boardRow.skuOver} / корпус ${caseRow.skuOver}: не подтверждены форм-фактор, расположение разъёмов или ширина microATX`);
          caseBoardFits.set(key,fit);
        }
        return caseBoardFits.get(key)==='yes';
      });
      if(!fittedCases.length)continue;
      const casesByDimensions=new Map();
      function compatibleCases(psu,gpu,sataSsds,hdd){
        const psuFormat=psu.formFactor.toUpperCase().match(/ATX|SFX-L|SFX/)?.[0];
        const gpuLength=gpu?.dimensions.lengthMm;
        const key=`${psuFormat}:${psu.lengthMm}:${gpuLength??''}:${sataSsds}:${hdd}`;
        if(!casesByDimensions.has(key))casesByDimensions.set(key,fittedCases.flatMap(row=>{
          const enclosure=fact(row.component,CATEGORY_FACT[row.category]);
          if((gpu&&!Number.isFinite(enclosure.maxGpuLengthMm))||!Number.isFinite(enclosure.maxPsuLengthMm)){
            needs(`Корпус ${row.skuOver}: не подтверждены ограничения GPU или БП`);return [];
          }
          if((gpu&&gpuLength>enclosure.maxGpuLengthMm)||psu.lengthMm>enclosure.maxPsuLengthMm)return [];
          if(!enclosure.psuFormFactors){needs(`Корпус ${row.skuOver}: не подтверждены поддерживаемые форм-факторы БП`);return [];}
          const supported=Array.isArray(enclosure.psuFormFactors)?enclosure.psuFormFactors:[enclosure.psuFormFactors];
          if(!psuFormat||!supported.some(value=>String(value).toUpperCase().startsWith(psuFormat)))return [];
          const bays=driveBayFit(enclosure,sataSsds,hdd?1:0);
          if(bays==='review')needs(`Корпус ${row.skuOver}: не подтверждены общие места для HDD и SSD`);
          return bays==='yes'?[{row,enclosure}]:[];
        }));
        return casesByDimensions.get(key);
      }
      const coolersByGpuAndCase=new Map();
      function coolerChoices(caseRow,enclosure,gpuRow,gpu,priceLimit){
        const key=`${gpuRow?.skuOver||''}:${caseRow.skuOver}`;
        const saved=coolersByGpuAndCase.get(key);
        if(saved&&saved.priceLimit>=priceLimit)return saved.choices;
        const caseColor=namedColor(caseRow);
        const options=[];
        for(const {row,spec,liquid,score,bonus,color:coolerColor} of coolerScores){
          const requiredCooler=liquid?AIR:AIO;
          if(preferred.skus[requiredCooler]||requiredCategories.has(requiredCooler))continue;
          if(row.offer.price>priceLimit)break;
          const fit=coolingInCase(caseRow,enclosure,spec,liquid);
          if(fit==='review')needs(liquid?`Корпус ${caseRow.skuOver}: расположение радиатора ${spec.radiatorSizeMm} мм требует проверки`:
            `Корпус ${caseRow.skuOver}: не подтверждена максимальная высота кулера`);
          if(fit!=='yes')continue;
          const cooling=caseCooling(boardRow,caseRow,row);
          if(!cooling)continue;
          const {caseFanRow,caseFanQuantity}=cooling;
          const price=row.offer.price+(caseFanRow?.offer.price||0)*caseFanQuantity;
          if(price>priceLimit)continue;
          const balance=bonus+(minimizeCaseCost?0:balanceBonus(caseReferencePrices.get(caseRow.skuOver),budget,
            BALANCED_SPEND.caseShare,caseCapability(enclosure,gpu,spec)));
          const penalty=!minimizeCaseCost&&caseColor&&coolerColor&&caseColor!==coolerColor?0.5:0;
          const days=Math.max(row.offer.days,caseFanRow?.offer.days||0);
          const sku=[row.skuOver,caseFanRow?.skuOver].filter(Boolean).join(':');
          options.push({row,cooling,price,days,score,balance,penalty,sku});
        }
        options.sort((a,b)=>a.price-b.price||a.days-b.days||a.sku.localeCompare(b.sku));
        // Within the same case, a cheaper or equivalent cooler can replace a
        // dominated one for any PSU, RAM and drive combination.
        const choices=[];
        for(const option of options){
          if(choices.some(other=>other.days<=option.days&&
            (other.price<option.price||other.sku.localeCompare(option.sku)<=0)&&
            ((other.score===option.score&&other.balance===option.balance&&other.penalty===option.penalty)||
             (other.score+other.balance-other.penalty)>(option.score+option.balance-option.penalty)+1e-9)))continue;
          choices.push(option);
        }
        coolersByGpuAndCase.set(key,{priceLimit,choices});
        return choices;
      }
      // Keep the least expensive option for each capacity and module layout.
      // A matched two-module kit must remain available beside loose modules.
      const bestMemoryByProfile=new Map();
      const memoryKey=(row,quantity)=>{
        const spec=fact(row.component,CATEGORY_FACT['Оперативная память']);
        const profile=profileFor(row,quantity);
        return `${spec.capacityGB*quantity}:${gaming?profile.key:profile.tuningUtility}:${namedColor(row)||''}`;
      };
      for(const row of memoryMatches){
        const spec=fact(row.component,CATEGORY_FACT['Оперативная память']);
        for(const quantity of [1,2,4]){
          const capacity=spec.capacityGB*quantity;
          const modules=spec.moduleCount*quantity;
          if(!memoryFits(spec,quantity,preferred.memoryLayout)||spec.memoryType!==board.memoryType||modules>board.memorySlots||
             capacity>board.maxMemoryGB||capacity>cpuSpec.maxMemoryGB||
             capacity<memoryMinimumGB||capacity>memoryTargetGB||
             !gamingMemoryAllowed(capacity,modules))continue;
          const offer=offerForQuantity(row,quantity);
          if(!offer)continue;
          const key=memoryKey(row,quantity);
          const previous=bestMemoryByProfile.get(key);
          const price=offer.price*quantity;
          const previousPrice=previous?.offer.price*previous?.quantity;
          if(!previous||price<previousPrice||
             (price===previousPrice&&(
               offer.days<previous.offer.days||
               (offer.days===previous.offer.days&&row.skuOver.localeCompare(previous.row.skuOver)<0))))
            bestMemoryByProfile.set(key,{row,offer,quantity});
        }
      }
      for (const memoryRow of memoryMatches) {
        const ram = fact(memoryRow.component, CATEGORY_FACT['Оперативная память']);
        const quantities=[1,2,4].filter(quantity=>ram.capacityGB*quantity<=memoryTargetGB);
        for(const ramQuantity of quantities) {
        const totalRamGB=ram.capacityGB*ramQuantity;
        const totalRamModules=ram.moduleCount*ramQuantity;
        if (ram.memoryType !== board.memoryType || totalRamModules > board.memorySlots ||
            (Number.isFinite(board.maxMemoryGB) && totalRamGB > board.maxMemoryGB) ||
            (Number.isFinite(cpuSpec.maxMemoryGB) && totalRamGB > cpuSpec.maxMemoryGB) ||
            totalRamGB<memoryMinimumGB || totalRamGB>memoryTargetGB ||
            !gamingMemoryAllowed(totalRamGB,totalRamModules)) continue;
        if(!memoryFits(ram,ramQuantity,preferred.memoryLayout))continue;
        const singleMemoryFallback=gaming&&totalRamModules===1&&!preferred.memoryLayout&&!minimize;
        const memoryChoice=bestMemoryByProfile.get(memoryKey(memoryRow,ramQuantity));
        if(memoryChoice?.row!==memoryRow||memoryChoice.quantity!==ramQuantity)continue;
        const ramProfile=profileFor(memoryRow,ramQuantity);
        const ramUtility=memoryCapacityUtility(totalRamGB)+(gaming?ramProfile.utility:ramProfile.tuningUtility);
        const partialPrice=cpuRow.offer.price+boardRow.offer.price+memoryChoice.offer.price*ramQuantity;
        if(!canImproveOnPrice(partialPrice+minSsdPrice+minTailPrice))continue;
        for (const drive of drives) {
            for (const hddRow of hddOptions) {
            const storagePrice=partialPrice+drive.price+(hddRow?.offer.price||0);
            if(!canImproveOnPrice(storagePrice+minAfterGpu+minGpuPrice))continue;
            for (const gpuRow of graphicsMatches) {
              if(stopProbe()){interrupted=true;break search;}
              const gpu = gpuRow ? fact(gpuRow.component, CATEGORY_FACT['Видеокарты']) : null;
              const unratedCount=(gaming?Number(!cpuEvidenceBySku.get(cpuRow.skuOver))+
                Number(!!gpuRow&&!measuredGpu(gpuRow)):0)+
                workloadCpu.get(cpuRow.skuOver).tasks.filter(task=>task.priority==='primary'&&task.status!=='measured').length+
                (measuredWorkloadGpu(gpuRow)?.tasks.filter(task=>task.priority==='primary'&&task.status!=='measured').length||0);
              if (gpu && !nonEmpty(board.pcieX16)) continue;
              const resourceFit=headroom.get(cpuRow.skuOver);
              const graphicsWeight=policy.creative||policy.cpuHeavy?1:competitive?0.75:gpuFocused?1.25:1;
              const baseUtility=cpuPriority.get(cpuRow.skuOver)*(competitive?1.5:gpuFocused&&!policy.creative?0.75:1)+
                graphicsScore(gpuRow)*graphicsWeight*resourceFit-
                brandCost(gpuRow)*100+
                boardScore+drive.utility+ramUtility;
              // Only discard a branch when even its best possible tail cannot win.
              // Keep ties (and a rounding margin) for price and delivery tie-breaks.
              const cannotBeatUtility=upper=>!minimize&&best&&!best.build.overBudget&&
                unratedCount>=(best.build.unratedCount||0)&&upper+1e-9<best.utility;
              if(cannotBeatUtility(baseUtility+10))continue;
              const powerRule=psuPolicy.requirements(gpu,cpuPowerW,drive.rows.reduce((n,r)=>n+(r.quantity||1),0),hddRow?1:0);
              const gpuPrice=storagePrice+(gpuRow?.offer.price||0);
              if(!canImproveOnPrice(gpuPrice+minAfterGpu))continue;
              for (const psuRow of psuRows) {
                if(stopProbe()){interrupted=true;break search;}
                const psuPrice=gpuPrice+psuRow.offer.price;
                if(!canImproveOnPrice(psuPrice+minAfterPsu))break;
                const psu = fact(psuRow.component, CATEGORY_FACT['Блоки питания']);
                const efficiencyUtility = powerSupplyEfficiencyScore(psu);
                if(cannotBeatUtility(baseUtility+efficiencyUtility+7))continue;
                if(!Number.isFinite(psu?.ratedPowerW)||!Number.isFinite(psu.lengthMm)||
                   !nonEmpty(psu.formFactor)){
                  needs(`Блок питания ${psuRow.skuOver}: не подтверждены мощность, длина или форм-фактор`);continue;
                }
                if (!psuPolicy.meets(psu,powerRule) || !Number.isFinite(psu.lengthMm) ||
                    !/^(ATX|ATX12V|ATX\s)/i.test(psu.formFactor || '')) continue;
                if(!cpuPowerFits.has(psuRow))cpuPowerFits.set(psuRow,
                  cpuPowerConnectorFit(board.cpuPowerConnectors,psu.cpuConnectors));
                const cpuPowerFit=cpuPowerFits.get(psuRow);
                if(cpuPowerFit==='review'){
                  needs(`Плата ${boardRow.skuOver} / блок питания ${psuRow.skuOver}: не подтверждены разъёмы питания CPU`);continue;
                }
                if(cpuPowerFit==='no')continue;
                if(gpu){
                  const gpuFit=gpuPowerFit(gpu.powerConnectors,psu);
                  if(gpuFit==='review'){
                    needs(`Видеокарта ${gpuRow.skuOver} / БП ${psuRow.skuOver}: не подтверждены тип, число разъёмов или отдельных кабелей`);
                    continue;
                  }
                  if(gpuFit==='no')continue;
                }
                for (const {row:caseRow,enclosure} of compatibleCases(psu,gpu,drive.sataSsds,Boolean(hddRow))) {
                  if(stopProbe()){interrupted=true;break search;}
                  if(!canImproveOnPrice(psuPrice+caseRow.offer.price+minCoolerPrice))break;
                  if(economicalGpuByFit.size&&!economicalGpuByFit.get(JSON.stringify([psuRow.skuOver,caseRow.skuOver]))?.has(gpuRow.skuOver))continue;
                  const fixedPrice=psuPrice+caseRow.offer.price;
                  const priceLimit=Math.min(preferred.maxTotal??Infinity,best?(best.build.overBudget?best.build.total:budget):Infinity)-fixedPrice;
                  const choices=coolerChoices(caseRow,enclosure,gpuRow,gpu,priceLimit);
                  // Each choice completes the parts tuple with a cooler and all required fans.
                  if(minimize)searchStats.considered+=choices.length;
                  for(const {row:coolerRow,cooling,price,days,score,balance,penalty} of choices){
                  if(price>priceLimit||!canImproveOnPrice(fixedPrice+price))break;
                  if(cannotBeatUtility(baseUtility+efficiencyUtility+score+balance-penalty))continue;
                  const {caseFanRow,caseFanQuantity,coolingFit}=cooling;
                  const total=Math.round((fixedPrice+price)*100)/100;
                  const maxTransferBusinessDays=Math.max(cpuRow.offer.days,boardRow.offer.days,memoryChoice.offer.days,
                    drive.days,hddRow?.offer.days||0,gpuRow?.offer.days||0,psuRow.offer.days,caseRow.offer.days,days);
                  // Treat 1000/1024, 2000/2048 GB as the same capacity class.
                  // Capacity beyond the useful target is not a reason to spend more.
                  // Rated sequential throughput is a secondary SSD criterion,
                  // not a claim about application or sustained-write speed.
                   const performanceEvidence=gpuRow?measuredGpu(gpuRow):null;
                  const processorEvidence=cpuEvidenceBySku.get(cpuRow.skuOver);
                  const gpuUtility = graphicsScore(gpuRow);
                  const caseColor=namedColor(caseRow),memoryColor=namedColor(memoryRow);
                  const colorMismatchPenalty=penalty+(!minimizeCaseCost&&caseColor&&memoryColor&&caseColor!==memoryColor?0.5:0);
                  const look=caseFanRow&&appearanceGoal.lighting?
                    style.enclosure(enclosure,caseRow.product.name,caseFanRow.product.name):looks.get(caseRow);
                  const appearancePenalty=style.matches(look,appearanceGoal)?0:1000;
                  const utility=minimize?-(fixedPrice+price):baseUtility+efficiencyUtility+score+balance-colorMismatchPenalty-appearancePenalty;
                  buildCount++;
                  const overBudget=total>budget;
                  if(singleMemoryFallback&&overBudget)continue;
                  if(best){
                    const previous=best.build;
                    const bothInBudget=!overBudget&&!previous.overBudget&&(!minimize||total===previous.total);
                    const sameMemoryPriority=singleMemoryFallback===Boolean(previous.singleMemoryFallback);
                    if((overBudget&&!previous.overBudget)||
                       (overBudget&&previous.overBudget&&total>previous.total)||
                       (bothInBudget&&singleMemoryFallback&&!previous.singleMemoryFallback)||
                       (bothInBudget&&sameMemoryPriority&&unratedCount>(previous.unratedCount||0))||
                       (bothInBudget&&sameMemoryPriority&&unratedCount===(previous.unratedCount||0)&&utility<best.utility)||
                       (overBudget===previous.overBudget&&sameMemoryPriority&&unratedCount===(previous.unratedCount||0)&&
                        (overBudget?total===previous.total:utility===best.utility)&&
                        (total>previous.total||(total===previous.total&&
                         maxTransferBusinessDays>previous.maxTransferBusinessDays))))continue;
                  }
                  const parts = [cpuRow,boardRow,{...memoryRow,offer:memoryChoice.offer,quantity:ramQuantity},...(gpuRow?[gpuRow]:[]),...drive.rows,
                    ...(hddRow?[hddRow]:[]),psuRow,caseRow,coolerRow,
                    ...(caseFanRow ? [{...caseFanRow,quantity:caseFanQuantity}] : [])];
                  if(Object.entries(preferred.skus).some(([category,sku])=>
                    !parts.some(row=>row.category===category&&row.skuOver===sku)))continue;
                  if ([...requiredCategories].some(category => !parts.some(row => row.category === category))) continue;
                  if(minimize)searchStats.checked++;
                  const candidate = {
                    city: destinationCity,purpose,tasks,budget,rulesVersion,total,overBudget,unratedCount,
                    ...(singleMemoryFallback?{singleMemoryFallback:true}:{}),
                    workloadProfile,workloadAssessment:{cpu:workloadCpu.get(cpuRow.skuOver),gpu:measuredWorkloadGpu(gpuRow)},
                    ...(performanceEvidence?{performanceEvidence}:{}),
                    ...(gpuRow?{gpuAssessment:gpuAssessment(
                      fact(gpuRow.component,CATEGORY_FACT['Видеокарты']),performanceEvidence)}:{}),
                    cpuAssessment:{model:cpuModel(cpuRow.product.name,cpuRow.product.manufacturer),
                      status:processorEvidence?'measured':'not_evaluated',
                      label:processorEvidence?'Производительность оценена':'Производительность не оценена',
                      score:cpuUtilityFromEvidence(processorEvidence)},
                    ...(processorEvidence?{processorEvidence}:{}),
                    maxTransferBusinessDays,
                    ...(bios?{bios}:{}),
                    warnings: [...(biosNote?[biosNote]:[]),
                      ...(singleMemoryFallback?['Чтобы уложиться в бюджет, выбран один модуль памяти на 16 ГБ. Два модуля обычно дают более высокую пропускную способность.']:[]),
                      ...(buildEngine==='local'?storageWarnings(board,drive.m2,cpuName,drive.sataDevices):[]),
                      ...frontUsbWarnings(enclosure.frontUsbHeaders,board.internalUsbHeaders,coolingFit.usb2),...coolingFit.warnings,
                      ...workloadGaps(workloadCpu.get(cpuRow.skuOver),measuredWorkloadGpu(gpuRow)),
                      ...(memoryProfileSupport(ram,board).advertised?[memoryProfileSupport(ram,board).common.length?
                        'Память и плата поддерживают общий профиль EXPO/XMP. Заявленная частота требует настройки BIOS и проверки стабильности сборки.':
                        'Поддержка заявленного профиля EXPO/XMP выбранной платой не подтверждена; частота и тайминги профиля не гарантированы.']:[]),
                      ...((gaming&&(!processorEvidence||gpuRow&&!performanceEvidence))||
                        workloadCpu.get(cpuRow.skuOver).tasks.some(task=>task.status!=='measured')||
                        measuredWorkloadGpu(gpuRow)?.tasks.some(task=>task.status!=='measured')?
                        ['Для выбранных задач нет подтверждённых тестов всех CPU/GPU этой сборки. Совместимость проверена; оптимальность по производительности не подтверждена.']:[])],
                    parts: parts.map(row => ({skuOver:row.product.skuOver,category:row.category,
                      name:row.product.name,productUrl:row.product.productUrl||null,quantity:row.quantity||1,price:Math.round(row.offer.price*(row.quantity||1)*100)/100,
                      ...bonusPriceForQuantity(row.offer.bonusPrice,row.quantity||1,row.offer.promotion),...loanPriceForQuantity(row.offer,row.quantity||1),supplier:row.offer.supplier,
                      transferBusinessDays:row.offer.days,stock:row.offer.quantity}))
                  };
                  const ranked = {build:candidate,utility,minimize};
                  if (!best || compareBuilds(ranked,best)<0) best=ranked;
                }
              }
            }
            }
          }
        }
        }
      }
    }
  }
  if(interrupted&&(minimize||!best||best.build.total>seedProbe.ceiling))
    return {ok:false,code:'catalog_probe_limit',city:destinationCity};
  if(!interrupted)onProgress?.({completed:searchCpus.length,total:searchCpus.length});
  if (!best){
    if(resolutionMinimum&&!resolutionGpuAvailable)
      return {ok:false,code:'resolution_requirement_unmet',city:destinationCity,
        resolution,minimumReferenceFps:resolutionMinimum.referenceFps,
        minimumVramGB:resolutionMinimum.memoryGB,rulesVersion};
    const relevant=new Set(inventory.map(row=>row.category).filter(category=>gaming||category!=='Видеокарты'));
    const reasons=[...reviewReasons,...uncheckedRules(currentRules,relevant)];
    if(whiteBuild||preferred.colorPreference||preferred.platformPreference||preferred.coolerType||Object.keys(preferred.skus).length||preferred.includeGpu||preferred.includeHdd||
       preferred.includeCaseFans||preferred.minMemoryGB||preferred.maxTotal||preferred.ssdCount||preferred.ssdCapacityGB||
       preferred.maxCoolerNoiseDba!==undefined||preferred.maxFanNoiseDba!==undefined||
       Object.keys(preferred.cheaperThan||{}).length)
      return {ok:false,code:'requested_part_no_build',city:destinationCity,
        reasons:reasons.slice(0,20),rulesVersion};
    return reasons.length?{ok:false,code:'needs_review',city:destinationCity,
      reasons:reasons.slice(0,20),rulesVersion}:{ok:false,code:'no_verified_build',city:destinationCity};
  }
  const selected = best.build;
  if(resolutionMinimum&&selected.total>Math.floor(budget*1.05))
    return {ok:false,code:'resolution_budget_unmet',city:destinationCity,resolution,
      minimumTotal:selected.total,budgetLimit:Math.floor(budget*1.05),rulesVersion};
  const fpsEstimate=gaming?pcBuildsEstimate(selected.parts,tasks,
    requests1440p(tasks,resolution)?'1440p':resolution):null;
  const gameBenchmark=buildGameBenchmark(selected.parts,inventory,{purpose,tasks,partPreferences:preferred});
  const selectedCategories=new Set(selected.parts.map(part=>part.category));
  const coverageReasons=uncheckedRules(currentRules,selectedCategories);
  if(coverageReasons.length)return {ok:false,code:'needs_review',city:destinationCity,
    reasons:coverageReasons.slice(0,20),rulesVersion};
  const createdAt=new Date().toISOString();
  let schedule;
  const urgent=require('./urgent-build.cjs').isUrgent({tasks},preferred);
  try { schedule=buildSchedule(createdAt, selected.maxTransferBusinessDays, localData.getOperations?.() || {}, {parts:selected.parts,destinationCity,destinationBranch,urgent,requireBranches:typeof localData.getOperations==='function'}); }
  catch { return {ok:false,code:'needs_review',city:destinationCity,reasons:['Проверьте календари складов отправления и филиала сборки.'],rulesVersion}; }
  return {ok:true,...(minimize?{minimize}:{}),utility:best.utility,build:{...selected,advantages:buildAdvantages(selected.parts,inventory,{...selected,partPreferences:preferred}),...schedule,...(fpsEstimate?{fpsEstimate}:{}),...(gameBenchmark?{gameBenchmark}:{}),createdAt,expiresAt:quoteExpiry(createdAt,selected.parts),priceValidDays:1,
    assemblyFree:true,alternatives:buildCount-1,...(minimize?{searchStats}:{}),
    remainingBudget:Math.max(0,budget-selected.total)}};
}

function nonEmpty(value) { return typeof value === 'string' && value.trim().length > 0; }
function caseSupportsRadiator(support, sizeMm) {
  if(!Array.isArray(support)||!Number.isFinite(sizeMm))return 'review';
  let uncertain=false;
  for(const row of support){
    for(const segment of String(row).split(';')){
      if(!/top|front|side|bottom/i.test(segment))continue;
      if(new RegExp(`(?:^|\\D)${Number(sizeMm)}(?:\\D|$)`).test(segment))return 'yes';
      const max=Number(segment.match(/up to\s*(\d+)|до\s*(\d+)/i)?.slice(1).find(Boolean));
      if(Number.isFinite(max)&&max>=sizeMm)uncertain=true;
    }
  }
  return uncertain?'review':'no';
}
function compareBuilds(a,b) {
  if(a.minimize&&b.minimize&&a.build.total!==b.build.total)return a.build.total-b.build.total;
  return Number(a.build.overBudget)-Number(b.build.overBudget) ||
    Number(Boolean(a.build.singleMemoryFallback))-Number(Boolean(b.build.singleMemoryFallback)) ||
    (!a.build.overBudget ? (a.build.unratedCount||0)-(b.build.unratedCount||0) : 0) ||
    (a.build.overBudget ? a.build.total-b.build.total : b.utility-a.utility) ||
    a.build.total-b.build.total || a.build.maxTransferBusinessDays-b.build.maxTransferBusinessDays ||
    a.build.parts.map(p=>p.skuOver).join(':').localeCompare(b.build.parts.map(p=>p.skuOver).join(':'));
}

module.exports = {activePromotion,quoteExpiry,loanPriceForQuantity,buildPc, getOffer, getOffers, bonusPriceForQuantity, driveBayFit, cpuPowerConnectorFit, gpuPowerFit, caseFanHeaderFit, fanMountCount, m2MountFit, motherboardCaseFit, CATEGORY_FACT,
  socketName,chipsetSocket,caseSupportsRadiator,frontUsbWarnings,isDesktopRamFormFactor,uncheckedRules,resolutionRequirements,gamingBudgetError};
