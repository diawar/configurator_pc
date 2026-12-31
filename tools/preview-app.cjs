'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {gzipSync}=require('node:zlib');
const {createChatRequestLimiter,clientAddress}=require('./chat-request-limiter.cjs');
const {createBuildQueue} = require('./build-queue.cjs');
const {createCustomerBuildQueue,issueCatalogFallback,allowsCatalogFallback}=require('./customer-build-queue.cjs');
const {createSessionStore}=require('./chat-session-store.cjs');
const {createChatService, corelabAIStatus, AIError} = require('./corelab-ai.cjs');
const {createCorelabData} = require('./corelab-data.cjs');
const {buildPc,getOffers,gamingBudgetError} = require('./pc-builder.cjs');
const {isUrgent, prioritizesLocalStock, planUrgent, planEarliestBuild, scopeData, urgencyDetails}=require('./urgent-build.cjs');
const {catalogBuildOptions,strongerGamingBuild}=require('./catalog-build-options.cjs');
const {CASE_MENU_VERSION,withCaseMenus}=require('./case-quote-options.cjs');
const {organizationWarehouses,intercityAssemblyBranch,intercityDeliveryPolicy,withIntercityBuild,isIntercityDelivery,normalizeDeliveryCity}=require('./organization-logistics.cjs');
const {getPopularGames,refreshPopularGames}=require('./game-context.cjs');
const {getBenchmarkData}=require('./performance-evidence.cjs');
const {resolvePartChange,partChangeErrorPayload,validatePartPreferences,isCheaperRequest,isQuietRequest,AIR,AIO} = require('./part-preferences.cjs');
const files = new Map([
  ['/', ['index.html','text/html; charset=utf-8']],
  ['/index.html', ['index.html','text/html; charset=utf-8']],
  ['/style.css', ['style.css','text/css; charset=utf-8']],
  ['/mobile.css', ['mobile.css','text/css; charset=utf-8']],
  ['/quote-part-order.js', ['quote-part-order.js','text/javascript; charset=utf-8']],
  ['/build-intake.js', ['build-intake.js','text/javascript; charset=utf-8']],
  ['/app.js', ['app.js','text/javascript; charset=utf-8']],
  ['/viewport.js', ['viewport.js','text/javascript; charset=utf-8']],
  ['/branding-init.js', ['branding-init.js','text/javascript; charset=utf-8']],
  ['/lucide-icons.js', ['lucide-icons.js','text/javascript; charset=utf-8']],
  ['/corelab-logo.png', ['corelab-logo.png','image/png']],
]);
async function buildDataFromCorelab(organizationId=1,{timeoutMs=15000,closeConnection=false,skus,catalogSnapshot=false}={}) {
  const base=process.env.CORELAB_INTERNAL_API;
  const secret=process.env.CORELAB_INTERNAL_SECRET||process.env.SESSION_SECRET;
  if(!base||!secret)throw new Error('corelab_catalog_unavailable');
  try{
    const signedValue=organizationId===1?'corelab-builder-products-v1':`corelab-builder-products-v1:${organizationId}`;
    const signature=crypto.createHmac('sha256',secret).update(signedValue).digest('hex');
    const url=new URL(`${base}/api/v1/internal/builder/products?organization_id=${organizationId}`);
    for(const sku of skus||[])url.searchParams.append('sku_over',sku);
    if(catalogSnapshot&&!skus)url.searchParams.set('catalog_snapshot','true');
    const response=await fetch(url.href,{
      headers:{'X-CoreLab-Builder-Auth':signature,...(closeConnection?{Connection:'close'}:{})},signal:AbortSignal.timeout(timeoutMs),cache:'no-store'});
    if(!response.ok)throw Object.assign(new Error('corelab_catalog_unavailable'),{status:response.status});
    const data=await response.json();
    return createCorelabData(data.items, undefined, {rules:data.rules, rulesVersion:data.rulesVersion, operations:data.operations,
      paymentPricing:organizationId===1?'p1':null});
  }catch(cause){throw new Error('corelab_catalog_unavailable',{cause});}
}
function calculateBuildResponse(body,localData,onProgress=()=>{},organizationId=1) {
  const lighting=require('./lighting-policy.cjs');
  if(!body?.manualEdit)localData=lighting.filterData(localData,lighting.policy(body));
  const minimizeOfficeCaseCost=body.buildEngine==='local'&&body.purpose==='Для офиса';
  let partPreferences;let referenceBuild=null;
  try{
    partPreferences=validatePartPreferences(body.partPreferences);
    const initialStorage=body.buildEngine==='local'&&!partPreferences.ssdCount&&typeof body.tasks==='string'&&
      body.tasks.split(/(?:[,.](?!\d)|;\s*|\s+и\s+)/u).map(text=>require('../app/build-intake.js').catalogBuildChange(text.trim())).find(change=>change?.ssdCount===2);
    if(initialStorage){
      partPreferences=validatePartPreferences({...partPreferences,ssdCount:2,
        ...(initialStorage.ssdCapacityGB?{secondSsdCapacityGB:initialStorage.ssdCapacityGB}:{}),
        ...(initialStorage.bothSsds&&initialStorage.ssdCapacityGB?{ssdCapacityGB:initialStorage.ssdCapacityGB}:{})});
    }
    if(body.changeRequest!==undefined){
      if(typeof body.changeRequest!=='string')throw Error('invalid_part_request');
      const baseline=isCheaperRequest(body.changeRequest)||isQuietRequest(body.changeRequest)||
        require('../app/build-intake.js').requestsLargerSsd(body.changeRequest)
        ?buildPc({...body,localData,partPreferences,minimizeOfficeCaseCost,
          onProgress:progress=>onProgress({phase:'baseline',...progress})}):null;
      referenceBuild=baseline?.ok?baseline.build:null;
      partPreferences=resolvePartChange(body.changeRequest,
        localData.getBuildCandidates(body.city),partPreferences,referenceBuild);
    }
  }catch(error){return {status:422,payload:partChangeErrorPayload(error)};}
  const budgetError=body.buildEngine==='local'&&gamingBudgetError(body,localData);
  if(budgetError)return {status:422,payload:budgetError};
  const options={...body,localData,partPreferences,minimizeOfficeCaseCost,onProgress:progress=>onProgress({phase:'compare',...progress})};
  let urgentPlan;
  const branches=localData.getBranches?.(body.city)?.filter(branch=>!body.pickupBranch||body.pickupBranch===branch.code)||[];
  const urgent=isUrgent(body,partPreferences);
  if(branches.length&&prioritizesLocalStock(body,partPreferences)){
    options.partPreferences={...partPreferences,urgent};
    urgentPlan=planUrgent({data:localData,request:options,branches,search(scoped,branch){
      const candidate=buildPc({...options,localData:scoped,pickupBranch:branch.code});
      return candidate.ok&&!candidate.build.overBudget?candidate:null;
    }});
  }
  const ceiling=Math.min(body.budget,partPreferences.maxTotal??Infinity);
  const policy=require('./requirement-profile.cjs').resolveRequirements(options);
  const cheapestGaming=policy.gaming&&partPreferences.minimumCost===true;
  const earliestPlan=!cheapestGaming&&!urgentPlan&&branches.length?planEarliestBuild({data:localData,request:options,branches,search(scoped,plan){
    const result=buildPc({...options,localData:scoped,pickupBranch:plan.branch.code});
    return result.ok&&!result.build.overBudget&&result.build.readyDate<=plan.readyBy?
      {result,total:result.build.total,singleMemoryFallback:result.build.singleMemoryFallback}:null;
  }}):null;
  const result=urgentPlan?.seed||earliestPlan?.seed.result||buildPc(options);
  if(!result.ok){
    const code=result.code==='requested_part_no_build'
      ? isCheaperRequest(body.changeRequest)?'cheaper_part_no_build'
        : isQuietRequest(body.changeRequest)?'quiet_part_no_build':result.code
      : result.code;
    return {status:result.code==='invalid_build_request'?400:422,payload:{error:code,city:result.city,
      reasons:result.reasons,rulesVersion:result.rulesVersion,
      resolution:result.resolution,minimumReferenceFps:result.minimumReferenceFps,
      minimumVramGB:result.minimumVramGB,minimumTotal:result.minimumTotal,
      budgetLimit:result.budgetLimit,
      referenceNoiseDba:isQuietRequest(body.changeRequest)
        ? partPreferences.maxFanNoiseDba??partPreferences.maxCoolerNoiseDba:undefined}};
  }
  let build=result.build;
  if(earliestPlan){
    build.deliveryPriority={branchCode:earliestPlan.branch.code,readyBy:earliestPlan.readyBy};
    build.pickupOptions=build.pickupOptions.filter(option=>option.total<=ceiling&&option.readyDate<=earliestPlan.readyBy);
    if(!body.pickupBranch)build.pickupBranch=null;
  }
  const paymentPricing=localData.getPaymentPricing?.();
  if(paymentPricing)build.paymentPricing=paymentPricing;
  if(body.budgetPayment==='full')build.budgetPayment='full';
  if(urgentPlan){
    if(urgent)build.urgent=true;
    const target=branches.find(branch=>branch.code===build.pickupBranch?.code)||branches.find(branch=>
      build.pickupOptions?.some(option=>option.code===branch.code&&option.readyDate===build.readyDate));
    if(target)build.urgency=urgencyDetails(localData,body.city,target,build.parts,urgentPlan);
  }
  if(body.buildEngine==='local'&&!body.proposalParts&&!body.previewReplacement&&!body.deliveryDeadline){
    build.catalogFallback=true;
    const selected=build.pickupBranch||build.pickupOptions?.find(option=>option.total===build.total&&option.readyDate===build.readyDate);
    const branch=branches.find(b=>b.code===selected?.code);
    const searchData=scopeData(localData,urgentPlan||earliestPlan);
    const request={...body,tasks:body.tasks||'',partPreferences:options.partPreferences};
    const openMinimum=partPreferences.minimumCost&&body.budget===Number.MAX_SAFE_INTEGER;
    const comparePerformance=(openMinimum||policy.gaming&&policy.requiresGpu&&!cheapestGaming)&&!urgentPlan&&!body.changeRequest;
    const performanceOffer=comparePerformance?strongerGamingBuild(build,{data:localData,branch,organizationId,request}):null;
    const variants=performanceOffer?[performanceOffer]:cheapestGaming?[]:catalogBuildOptions(build,{data:localData,searchData,branch,organizationId,
      officeCpuAlternatives:minimizeOfficeCaseCost,request,urgencyPlan:urgentPlan});
    if(branch){
      const scope={organizationId,city:build.city,pickupBranch:branch.code,request};
      const {memoryTradeoff}=require('./build-advantages.cjs');
      const {createExactBuildValidator}=require('./exact-build-validator.cjs');
      const inventory=searchData.getBuildCandidates(build.city,branch.code);
      let validator;
      const verify=parts=>{
        validator??=createExactBuildValidator({...scope,localData:searchData});
        return validator.validate({snapshotId:validator.snapshotId,parts});
      };
      const offers=[build,...variants].map(offer=>({...offer,
        memoryTradeoff:memoryTradeoff(offer.parts,inventory,verify,offer.warnings,offer.readyDate)}));
      const context={scope:{organizationId,city:build.city,pickupBranch:branch.code,request},
        data:localData,searchData,branch,urgencyPlan:urgentPlan,optimizeOffice:!body.changeRequest,preferCooling:!body.changeRequest};
      if(performanceOffer&&!cheapestGaming)offers[0].offerRole='earliest';
      const contexts=offers.map(offer=>offer.offerRole==='performance'?{...context,searchData:localData}:context);
      const [main,...alternatives]=withCaseMenus(offers,contexts);
      build={...main,...(alternatives.length?{variants:alternatives}:{})};
    }else if(variants.length)build.variants=variants;
    const upgrade=require('./optional-budget.cjs').upgrade(build,body,{data:localData,branch,organizationId,request});
    if(upgrade)build.variants=[upgrade];
    for(const offer of [build,...(build.variants||[])]){
      require('./case-quote-options.cjs').restoreCaseChoices(offer,{organizationId,branch,data:localData,request,
        searchData:urgentPlan||offer.offerRole==='earliest'?searchData:localData,urgencyPlan:urgentPlan});
    }
  }
  let noiseComparison;
  if(isQuietRequest(body.changeRequest)&&referenceBuild){
    const chosenPart=part=>partPreferences.maxFanNoiseDba!==undefined
      ? part.category==='Охлаждение для корпусов ПК'
      : part.category===AIR||part.category===AIO;
    const previous=referenceBuild.parts.find(chosenPart);
    const selected=build.parts.find(chosenPart);
    const row=selected&&localData.getBuildCandidates(body.city).find(item=>item.skuOver===selected.skuOver);
    const noiseDba=row?.component?.facts?.[selected?.category==='Охлаждение для корпусов ПК'
      ? 'caseFanSpecifications':'cpuCoolerSpecifications']?.value?.noiseDba;
    if(previous&&selected&&Number.isFinite(noiseDba))noiseComparison={
      previousName:previous.name,previousDba:partPreferences.maxFanNoiseDba??partPreferences.maxCoolerNoiseDba,
      selectedName:selected.name,selectedDba:noiseDba};
  }
  lighting.annotate(build,lighting.policy(body));
  if(!body.proposalParts&&!body.manualEdit)require('./graphics-workload.cjs').annotate(
    [build,...(build.variants||[])],localData.getBuildCandidates(body.city,body.pickupBranch),body);
  return {status:200,payload:{partPreferences:options.partPreferences,noiseComparison,
    build:{...build,parts:build.parts.map(({skuOver,category,name,productUrl,quantity,price,promotion,bonusPrice,loanPrice,transferBusinessDays})=>
      ({skuOver,category,name,productUrl:typeof productUrl==='string'&&/^https:\/\//i.test(productUrl)?productUrl:null,
        quantity,price,...(promotion?{promotion}:{}),...(bonusPrice!==undefined?{bonusPrice}:{}),...(loanPrice!==undefined?{loanPrice}:{}),transferBusinessDays}))}}};
}
function calculateLocalBuildResponse(body,localData,onProgress,organizationId,loadData=async()=>localData,referenceBuild=null,checkoutOnly=false,confirmedOnly=false){
  const local=body?.buildEngine==='local';
  if(body?.proposalParts&&referenceBuild?.budgetPayment==='full'&&body.budgetPayment!=='full')
    return {status:409,payload:{error:'quote_changed'}};
  const localCpuReplacement=local&&typeof body.changeRequest==='string'&&
    require('../app/build-intake.js').catalogBuildChange(body.changeRequest)?.fasterCpu===true;
  if(body?.budgetPayment!==undefined&&(!['full','installment'].includes(body.budgetPayment)||
      localData.getPaymentPricing?.()!=='p1'))return {status:400,payload:{error:'invalid_build_request'}};
  const budgetPayment=body?.budgetPayment;
  const prepareData=data=>{
    if(!local&&!budgetPayment)return data;
    const cached=new Map();
    return {...data,getBuildCandidates(city,branch,options){
      const key=JSON.stringify([city,branch,options?.priceCity,options?.allOffers===true,options?.quantityOffers!==false]);
      if(!cached.has(key))cached.set(key,data.getBuildCandidates(city,branch,{...options,budgetPayment}));
      return cached.get(key);
    }};
  };
  localData=prepareData(localData);
  const deadline=local&&body.deliveryDeadline!==undefined;
  if(local&&body.budget===null&&body.partPreferences?.minimumCost&&!body.proposalParts&&!body.changeRequest&&!deadline){
    const out=calculateBuildResponse({...body,budget:Number.MAX_SAFE_INTEGER},localData,onProgress,organizationId);
    if(out.payload?.build)out.payload.build.budget=Math.ceil(out.payload.build.total);
    return out;
  }
  if(!localCpuReplacement&&!deadline&&!(local&&body.proposalParts)){
    const result=calculateBuildResponse(body,localData,onProgress,organizationId);
    if(!local||body.changeRequest||body.proposalParts||body.previewReplacement||checkoutOnly||confirmedOnly||
       !Number.isSafeInteger(body.budget)||!localData.getBranches||
       require('./game-context.cjs').requiresFrameRate(body.tasks))return result;
    const {build,error}=result.payload;
    if(!build?.overBudget&&!['budget_too_low','resolution_budget_unmet'].includes(error)&&
       !(error==='requested_part_no_build'&&body.partPreferences?.maxTotal))return result;
    // An arithmetic floor is not a quote. Reuse the same compatible minimum
    // and exact revalidation as the queued engine without calling a provider.
    return require('./ai-build-service.cjs').calculateAiBuildResponse(body,{
      organizationId,initialData:localData,loadData:async()=>prepareData(await loadData()),
      onProgress,referenceBuild,catalogMinimum:'shortfall'}).then(estimate=>estimate.status===200?estimate:result);
  }
  return require('./ai-build-service.cjs').calculateAiBuildResponse(body,{
    organizationId,initialData:localData,loadData:async()=>prepareData(await loadData()),onProgress,referenceBuild,
    localCpuReplacement:localCpuReplacement&&!deadline,includeCaseOptions:false,checkoutOnly,confirmedOnly
  });
}

function statusFromCatalog(data, organizationId){
  const branches=data.getBranches?.()||[];
  const cities=[...new Set(branches.map(branch=>branch.city))];
  const branch=intercityAssemblyBranch(data,organizationId);
  const delivery=intercityDeliveryPolicy(data);
  const builderAvailable=data.status().buildEngineReady&&
    (branches.length?branches:[{city:'Алматы'}]).some(target=>{
      const pricing=data.getPaymentPricing?.()==='p1'?{budgetPayment:'full'}:undefined;
      const categories=new Set(data.getBuildCandidates(target.city,target.code,pricing).map(row=>row.category));
      return [
        'Процессоры','Материнские платы','Оперативная память','Блоки питания','Корпуса','Твердотельные диски (SSD)'
      ].every(category=>categories.has(category))&&
        ['Кулеры для процессоров','Системы водяного / жидкостного охлаждения (СЖО)'].some(category=>categories.has(category));
    });
  return {catalogLoaded:data.status().catalogLoaded===true,builderAvailable,cities,
    ...(branch&&delivery?{intercityAssembly:{code:branch.code,city:branch.city,name:branch.name,delivery}}:{})};
}

function stockCatalog(summary){
  if(!summary||typeof summary.stock!=='object'||summary.stock===null||Array.isArray(summary.stock))
    throw Error('builder_status_unavailable');
  const operations=summary.operations;
  const data=createCorelabData([],undefined,{operations});
  const stock=Object.entries(summary.stock);
  return {...data,getBuildCandidates(city,branch){
    const warehouses=organizationWarehouses(operations,branch);
    return stock.flatMap(([category,dealersData])=>
      getOffers({priceLoan:1,dealersData},warehouses,city,{organizationPolicy:true}).length?[{category}]:[]);
  }};
}

function createServer({chatService:providedChatService,buildDataProvider:providedBuildDataProvider,buildQueue:providedBuildQueue,chatRequestLimiter=createChatRequestLimiter(),
  buildRequestLimiter=createChatRequestLimiter({perMinute:8,perHour:60,newSessionsPerHour:15}),
  buildResumeLimiter=createChatRequestLimiter({perMinute:30,perHour:180}),buildStreamHeartbeatMs=15000,waitForBuildRetry=require('node:timers/promises').setTimeout,notifications=require('./build-notifications.cjs').createBuildNotifications({
    bots:JSON.parse(process.env.TELEGRAM_BOTS_JSON||'{}'),broker:require('./telegram-broker.cjs').createTelegramBroker()
  })}={}) {
const buildDataProvider=providedBuildDataProvider || buildDataFromCorelab;
const editorCatalogs=new Map();
const actionLimiter=createChatRequestLimiter({perMinute:30,perHour:240,newSessionsPerHour:15});
const orderLimiter=createChatRequestLimiter();
const verificationLimiter=createChatRequestLimiter({perMinute:180,perHour:3000});
const verifiedLaunches=new Map();
async function requestClient(req,org,body,onVerified){
  const ip=clientAddress(req);
  const proof=body?.telegramContext;
  if(proof!==undefined)delete body.telegramContext;
  const data=proof?.initData;
  if(typeof data!=='string'||!data||data.length>4096)return ip;
  const alias=typeof proof.alias==='string'?proof.alias:'';
  const key=crypto.createHash('sha256').update(JSON.stringify([org,alias,data])).digest('hex');
  const known=verifiedLaunches.get(key);
  if(known?.until>Date.now()){onVerified?.(known.chat);return known.client;}
  if(!verificationLimiter.acquire(ip).allowed)return ip;
  try{
    const settings=await notifications.refresh?.(org);
    const aliases=notifications.aliasesFor(org);
    const bot=alias||settings?.bot_username||(aliases.length===1?aliases[0]:null);
    if(!bot||!aliases.includes(bot))return ip;
    const id=Number(await notifications.recipient(org,bot,data));
    if(!Number.isSafeInteger(id)||id<=0)return ip;
    const client='tg:'+org+':'+id;
    const until=Math.min(Date.now()+300000,Number(new URLSearchParams(data).get('auth_date'))*1000+3600000);
    if(verifiedLaunches.size>=4096)verifiedLaunches.delete(verifiedLaunches.keys().next().value);
    const chat={alias:bot,id};
    verifiedLaunches.set(key,{client,until,chat});
    onVerified?.(chat);
    return client;
  }catch{return ip;}
}
const editorBrowseLimiter=createChatRequestLimiter({perMinute:75,perHour:500});
function editorCatalog(organizationId){
  const now=Date.now();
  for(const [id,value] of editorCatalogs)if(value.expiresAt<=now)editorCatalogs.delete(id);
  const existing=editorCatalogs.get(organizationId);
  if(existing)return existing.data;
  if(editorCatalogs.size>=12)return buildDataProvider(organizationId);
  const entry={expiresAt:now+35000,data:null};
  entry.data=Promise.resolve().then(()=>buildDataProvider(organizationId)).catch(error=>{
    if(editorCatalogs.get(organizationId)===entry)editorCatalogs.delete(organizationId);
    throw error;
  });
  editorCatalogs.set(organizationId,entry);
  return entry.data;
}
const chatServices=new Map();
const serviceUse=new Map();
const activeBuilds=new Map();
const buildsByClient=new Map();
const customerStatusLimiter=createChatRequestLimiter({perMinute:180,perHour:6000});
const completedLocalBuilds=new Map();
const localBuildResultTtlMs=15*60*1000;
const maxCompletedLocalBuilds=128;
function retainLocalBuild(jobKey,job){
  const now=Date.now();
  completedLocalBuilds.set(jobKey,{job,expiresAt:now+localBuildResultTtlMs});
  for(const [key,entry] of completedLocalBuilds){
    if(completedLocalBuilds.size<=maxCompletedLocalBuilds&&entry.expiresAt>now)break;
    completedLocalBuilds.delete(key);
  }
}
const pdfDownloads=new Map();
const buildQueue=providedBuildQueue||createBuildQueue();
async function queuedBuild(body,organizationId,options={}){
  if(customerQueueEnabled&&organizationId===1&&Array.isArray(body.proposalParts)&&!options.restoreOffers?.length&&
     options.referenceBuild&&require('./case-quote-options.cjs').findQuotedComposition(
       [options.referenceBuild,...(options.referenceBuild.variants||[])],body.proposalParts)){
    const catalog=await buildDataProvider(organizationId,{timeoutMs:30000,closeConnection:true,
      skus:body.proposalParts.map(part=>part.skuOver)});
    options.signal?.throwIfAborted();
    return withIntercityBuild(body,catalog,organizationId,(request,data)=>request.buildEngine==='local'
      ?calculateLocalBuildResponse(request,data,undefined,organizationId,async()=>data,options.referenceBuild,false,true)
      :require('./ai-build-service.cjs').calculateAiBuildResponse(request,{
        organizationId,initialData:data,referenceBuild:options.referenceBuild,confirmedOnly:true,signal:options.signal
      }));
  }
  if(providedBuildDataProvider)return withIntercityBuild(body,await buildDataProvider(organizationId),organizationId,
    (request,data)=>calculateLocalBuildResponse(request,data,undefined,organizationId));
  return buildQueue.run({body,organizationId,callsUsed:options.callsUsed,traceId:options.traceId,attempt:options.attempt,referenceBuild:options.referenceBuild,restoreOffers:options.restoreOffers,checkpoint:options.checkpoint,initialRepair:options.initialRepair,canCheckpoint:Boolean(options.onCheckpoint),preparedStart:options.preparedStart,canSaveStart:Boolean(options.onPreparedStart),
    catalogRecoveryIssue:options.catalogRecoveryIssue,popularGames:getPopularGames(),benchmarkData:getBenchmarkData()},options);
}
function sweepChatSessions(){
  const directory=process.env.CHAT_SESSION_DIRECTORY;
  if(!directory||providedChatService)return;
  const protectedByOrganization=new Map();
  for(const {organizationId,sessionId} of activeBuilds.values()){
    if(!sessionId)continue;
    const ids=protectedByOrganization.get(organizationId)||new Set();
    ids.add(sessionId);
    protectedByOrganization.set(organizationId,ids);
  }
  for(const [id,service] of chatServices)service.pruneExpiredSessions(protectedByOrganization.get(id));
  if(!fs.existsSync(directory))return;
  for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
    if(!entry.isDirectory()||!/^\d+$/.test(entry.name))continue;
    const id=Number(entry.name);
    if(!Number.isSafeInteger(id)||id<1||chatServices.has(id))continue;
    createSessionStore(directory,id).prune();
  }
}
const sessionSweep=setInterval(()=>{
  try{sweepChatSessions();}catch{console.warn('Mini App session cleanup failed');}
},5*60*1000).unref();
function serviceFor(organizationId){
  if(providedChatService)return providedChatService;
  for(const [id,service] of chatServices)if(Date.now()-(serviceUse.get(id)||0)>3600000&&!service.isBusy()){
    if([...activeBuilds.values()].some(job=>job.organizationId===id))continue;
    chatServices.delete(id);serviceUse.delete(id);
  }
  if(!chatServices.has(organizationId)&&chatServices.size>=100)throw new Error('server_busy');
  if(!chatServices.has(organizationId))chatServices.set(organizationId,createChatService({
    config:()=>({provider:'corelab',organizationId}),
    sessionStore:process.env.CHAT_SESSION_DIRECTORY?createSessionStore(process.env.CHAT_SESSION_DIRECTORY,organizationId):null,
    catalogLookup:async (profile,query,build,signal)=>{
      const data=await buildDataProvider(organizationId);
      signal?.throwIfAborted();
      const branch=build?.pickupBranch?.code||build?.caseAppearance?.branchCode||data.getBranches(profile.city)[0]?.code;
      const options={budgetPayment:build?.budgetPayment,...(organizationId===1&&isIntercityDelivery(build)?{priceCity:'Алматы'}:{})};
      return require('./part-preferences.cjs').searchReplacementCatalog(query,data.getBuildCandidates(profile.city,branch,options));
    },
    buildProvider:async (profile,options)=>{
      const result=await queuedBuild(profile,organizationId,options);
      return result.status===200?{ok:true,build:result.payload.build}:{ok:false,...result.payload};
    }}));
  serviceUse.set(organizationId,Date.now());
  return chatServices.get(organizationId);
}
const injectedServices=providedChatService||providedBuildDataProvider||providedBuildQueue;
const customerQueueEnabled=!injectedServices&&process.env.CORELAB_INTERNAL_API&&process.env.CHAT_SESSION_DIRECTORY;
async function deliverQueuedBuild(organizationId,request,recipient,result){
  if(!recipient)return;
  const build=result.payload?.build;
  const service=serviceFor(organizationId);
  const key=build&&service.linkTelegramOffer?.(request.sessionId,recipient,build.createdAt);
  await notifications.deliver(organizationId,recipient,result,key||null);
}
const customerQueue=customerQueueEnabled?createCustomerBuildQueue({
  async execute(job,signal,onProgress){
    const {organizationId,attempts,request}=job;
    const service=serviceFor(organizationId);
    const run=(profile,recovery={})=>queuedBuild(profile,organizationId,{...recovery,
      canCheckpoint:Boolean(recovery.onCheckpoint),signal,onProgress,
      referenceBuild:service.recordedBuild?.(request.sessionId)});
    let retryReason;
    const hooks={resumeOnly:attempts>1,onPending:reason=>{retryReason=reason;},onImmediateRetry:reason=>{retryReason=reason;}};
    try{
      let output=await service.runBuild(request,run,hooks);
      if(attempts>1&&output.payload?.error==='build_receipt_not_found')
        output=await service.runBuild(request,run,{...hooks,resumeOnly:false});
      if(retryReason&&!output.payload?.calculationIssue)
        output={...output,payload:{...output.payload,calculationIssue:{reason:retryReason,phase:'retry'}}};
      if(output.status===200&&output.payload?.build){
        if(!service.recordBuild(request.sessionId,{...request,partPreferences:output.payload.partPreferences||request.partPreferences},output.payload.build))
          return {status:409,payload:{error:'session_expired'}};
      }else if(output.status>=400)service.recordBuildError?.(request.sessionId,request,output.payload);
      return output;
    }catch(error){
      console.warn(JSON.stringify({event:'queued_build_error',attempts,type:error?.name,
        frames:String(error?.stack||'').match(/[A-Za-z0-9_-]+\.cjs:\d+:\d+/g)?.slice(0,4)}));
      return {status:503,payload:{error:'build_worker_failed',calculationIssue:{reason:'build_worker_failed',phase:'retry'}}};
    }
  },
  notify:deliverQueuedBuild,
}):null;
async function fetchAvailability(organizationId,{summary=false,signal}={}){
  const base=process.env.CORELAB_INTERNAL_API,secret=process.env.CORELAB_INTERNAL_SECRET||process.env.SESSION_SECRET;
  if(!base||!secret)throw Error('builder_status_unavailable');
  const value=organizationId===1?'corelab-builder-products-v1':`corelab-builder-products-v1:${organizationId}`;
  const signature=crypto.createHmac('sha256',secret).update(value).digest('hex');
  const timeout=AbortSignal.timeout(5000);
  const response=await fetch(`${base}/api/v1/internal/builder/availability?organization_id=${organizationId}${summary?'&summary=true':''}`,{
    headers:{'X-CoreLab-Builder-Auth':signature},signal:signal?AbortSignal.any([timeout,signal]):timeout});
  if(response.status===404)return null;
  if(!response.ok)throw Error('builder_status_unavailable');
  return response.json();
}
async function organizationAvailable(organizationId){
  return Boolean(injectedServices)||(await fetchAvailability(organizationId))?.available===true;
}
const server=http.createServer(async (req,res)=>{
  let notificationJob=null,detachedBuild=false;
  const controller=new AbortController();
  res.on('close',()=>{if(!res.writableEnded&&!notificationJob?.recipient&&!detachedBuild)controller.abort();});
  const requestedRoute=(req.url||'/').split('?')[0];
  const route=requestedRoute==='/mini-app' ? '/' : requestedRoute.startsWith('/mini-app/') ? requestedRoute.slice('/mini-app'.length) : requestedRoute;
  const host=req.headers.host||'';
  if(!/^(127\.0\.0\.1|localhost):\d+$/.test(host)){res.writeHead(403);res.end('Forbidden');return;}
  if(requestedRoute==='/mini-app') {res.writeHead(308,{Location:'/mini-app/'});res.end();return;}
  function json(status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));}
  if(route==='/healthz'&&req.method==='GET'){json(200,{ok:true,officeReviewVersion:4,p1LoanPricingVersion:2,telegramApprovalCoverVersion:3,minimumBudgetEstimateVersion:5,mixedWorkloadVersion:1,requirementProfileVersion:1,gamingShortlistVersion:1,aiQuoteSelectionVersion:1,catalogSearchVersion:1,allocationVersion:7,aiRecoveryVersion:2});return;}
  const rawOrganizationId=new URL(req.url||'/',`http://${host}`).searchParams.get('organization_id')||'1';
  const organizationId=Number(rawOrganizationId);
  if(!Number.isSafeInteger(organizationId)||organizationId<1){json(400,{error:'invalid_organization'});return;}
  const orderPdfHeaders={'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="pc-configuration.pdf"',
    'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'};
  if(route==='/api/orders/pdf'&&['GET','HEAD'].includes(req.method)){
    const token=new URL(req.url,`http://${host}`).searchParams.get('token');
    const file=pdfDownloads.get(token);
    if(!file||file.organizationId!==organizationId||file.expires<=Date.now()){json(404,{error:'pdf_unavailable'});return;}
    res.writeHead(200,{...orderPdfHeaders,'Content-Length':file.bytes.length,'Access-Control-Allow-Origin':'https://web.telegram.org'});
    res.end(req.method==='HEAD'?undefined:file.bytes);return;
  }
  // Read-only calculation reports exported locally for review. The opaque URL
  // identifies a single report and grants no access to sessions or orders.
  const report = /^\/reports\/([0-9a-f]{64})$/.exec(route);
  if(report && req.method==='GET' && process.env.CHAT_SESSION_DIRECTORY){
    const filename=path.join(process.env.CHAT_SESSION_DIRECTORY,'reports',String(organizationId),report[1]+'.html');
    fs.readFile(filename,(error,content)=>{
      if(error){res.writeHead(404);res.end();return;}
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
        'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
      res.end(content);
    });
    return;
  }
  let chatService;
  if(['/api/chat','/api/pc-build','/api/orders','/api/orders/pdf'].includes(route)){
    try{
      if(!await organizationAvailable(organizationId)){json(404,{error:'organization_unavailable'});return;}
      chatService=serviceFor(organizationId);
    }catch{json(503,{error:'server_busy'});return;}
  }
  if(route==='/api/branding'&&req.method==='GET'){
    try{
      const base=process.env.CORELAB_INTERNAL_API;
      if(!base)throw new Error('branding_unavailable');
      const response=await fetch(`${base}/api/v1/organizations/${organizationId}/branding`,{signal:AbortSignal.timeout(5000),cache:'no-store'});
      if(!response.ok){json(response.status===404?404:503,{error:'branding_unavailable'});return;}
      json(200,await response.json());
    }catch{json(503,{error:'branding_unavailable'});}
    return;
  }
  if(route==='/api/branding/logo'&&req.method==='GET'){
    try{
      const base=process.env.CORELAB_INTERNAL_API;
      if(!base)throw new Error('branding_unavailable');
      const response=await fetch(`${base}/api/v1/organizations/${organizationId}/branding/logo`,{signal:AbortSignal.timeout(5000),cache:'no-store'});
      if(!response.ok){res.writeHead(response.status===404?404:503);res.end();return;}
      res.writeHead(200,{'Content-Type':response.headers.get('content-type')||'image/png','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'});
      res.end(Buffer.from(await response.arrayBuffer()));
    }catch{res.writeHead(503);res.end();}
    return;
  }
  if(route==='/api/status'&&req.method==='GET'){
    try{
      const statusPromise=injectedServices?Promise.resolve().then(()=>buildDataProvider(organizationId)).catch(()=>null):
        fetchAvailability(organizationId,{summary:true,signal:controller.signal});
      const [result,provider]=await Promise.all([statusPromise,providedChatService?null:corelabAIStatus(organizationId,fetch,{detail:true})]);
      if(!injectedServices&&result?.available!==true){json(404,{error:'organization_unavailable'});return;}
      const data=injectedServices?result:stockCatalog(result);
      const aiStatus=serviceFor(organizationId).status();
      if(!providedChatService)aiStatus.ready=provider?.ready===true;
      const catalog=data?statusFromCatalog(data,organizationId):{catalogLoaded:false,builderAvailable:false,cities:[]};
      json(200,{...aiStatus,...catalog,...(!injectedServices&&process.env.CORELAB_INTERNAL_API?{calculationTracking:true}:{}),...(customerQueue?{customerBuildQueue:true,
        ...(provider?.ready===false?{aiFallbackReason:'ai_provider_unavailable',catalogFallbackToken:issueCatalogFallback(organizationId)}:{})}:{})});
    }catch{json(503,{error:'status_unavailable'});}
    return;
  }
  if(route==='/api/catalog/status'&&req.method==='GET'){
    try{json(200,(await buildDataProvider(organizationId)).status());}
    catch{json(503,{catalogLoaded:false,catalogSource:'corelab',buildsReady:false});}
    return;
  }
  if(route==='/api/orders/pdf'&&req.method==='POST'){
    if(req.headers.origin!==`http://${host}`||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')){json(403,{error:'forbidden'});return;}
    const admission=orderLimiter.acquire(clientAddress(req),{newSession:false});if(!admission.allowed){json(429,{error:'rate_limited'});return;}
    try{const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>16000){json(413,{error:'request_too_large'});return;}chunks.push(chunk);}
      const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if(size>500&&!(body?.preview===true&&body.downloadLink===true&&typeof body.telegramShare?.initData==='string')){
        json(413,{error:'request_too_large'});return;
      }
      if(body?.downloadLink===true&&body.preview!==true&&
         (body.preview!==false||!(require('./order-checkout.cjs').resumeTokenPattern.test(body.resumeToken||'')||
          /^[a-f0-9]{48}$/.test(body.sessionId||'')&&/^[a-f0-9]{48}$/.test(body.requestId||''))||
          body.scope!==undefined||(!require('./order-checkout.cjs').resumeTokenPattern.test(body.resumeToken||'')&&
          (body.shareLink!==undefined||body.telegramShare!==undefined)))){
        json(400,{error:'invalid_pdf_request'});return;
      }
      const output=await require('./order-checkout.cjs').downloadOrderPdf(body,organizationId,chatService);
      if(output.status!==200){json(output.status,{error:'pdf_unavailable'});return;}
      if(body.downloadLink===true){
        const now=Date.now();
        for(const [token,file] of pdfDownloads)if(file.expires<=now)pdfDownloads.delete(token);
        if(pdfDownloads.size>=128||output.bytes.length>1024*1024){json(503,{error:'pdf_unavailable'});return;}
        const token=crypto.randomBytes(24).toString('hex');
        pdfDownloads.set(token,{organizationId,expires:now+(body.shareLink===true?60:5)*60000,bytes:output.bytes});
        let messageId;
        if(typeof body.telegramShare?.initData==='string'){
          try{messageId=await notifications.preparePdfShare?.(organizationId,{...body.telegramShare,pdfToken:token,scope:body.scope});}
          catch{/* The same PDF is still available for download. */}
        }
        json(200,{token,...(messageId?{messageId}:{})});return;
      }
      res.writeHead(200,orderPdfHeaders);res.end(output.bytes);
    }catch{json(503,{error:'pdf_unavailable'});}return;
  }
  if(route==='/api/orders/over-shop-confirmation'&&req.method==='POST'){
    if(organizationId!==1){json(404,{error:'not_found'});return;}
    const stamp=req.headers['x-over-shop-timestamp'],signature=req.headers['x-over-shop-signature'];
    if(!/^[0-9]{10}$/.test(stamp||'')||Math.abs(Date.now()/1000-Number(stamp))>300||
       !/^[a-f0-9]{64}$/.test(signature||'')||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')){
      json(403,{error:'forbidden'});return;
    }
    const admission=orderLimiter.acquire(clientAddress(req),{newSession:false});
    if(!admission.allowed){json(429,{error:'rate_limited'});return;}
    try{
      const chunks=[];let size=0;
      for await(const chunk of req){size+=chunk.length;if(size>1024){json(413,{error:'request_too_large'});return;}chunks.push(chunk);}
      const upstream=await fetch(
        `${process.env.CORELAB_INTERNAL_API}/api/v1/internal/orders/over-shop-confirmation`,{
          method:'POST',headers:{'Content-Type':'application/json','X-Over-Shop-Timestamp':stamp,'X-Over-Shop-Signature':signature},
          body:Buffer.concat(chunks),signal:AbortSignal.timeout(5000),redirect:'error'
        });
      json(upstream.status,await upstream.json());
    }catch{json(503,{error:'order_store_unavailable'});}
    return;
  }
  if(route==='/api/orders'&&req.method==='POST'){
    if(req.headers.origin!==`http://${host}`||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')){json(403,{error:'forbidden'});return;}
    const admission=orderLimiter.acquire(clientAddress(req),{newSession:false});
    if(!admission.allowed){json(429,{error:'rate_limited'});return;}
    try{
      const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>20000){json(413,{error:'request_too_large'});return;}chunks.push(chunk);}
      let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{json(400,{error:'invalid_order'});return;}
      const {submitOrder,resumeOrder,reportCalculation}=require('./order-checkout.cjs');
      if(body?.action==='track_case_choice'){
        const {quoteWithCase}=require('./case-quote-options.cjs');
        const offers=typeof body.sessionId==='string'&&chatService.recordedCheckout?.(body.sessionId)?.quotedOffers;
        const base=offers?.[0]?.createdAt===body.quoteDate&&Number.isSafeInteger(body.variant)&&offers?.[body.variant];
        if(base&&Date.parse(base.expiresAt)>Date.now()&&body.caseSku&&body.previousSku){
          const source=quoteWithCase(base,body.previousSku),build=quoteWithCase(base,body.caseSku);
          if(source&&build&&source!==build)
            await reportCalculation(organizationId,body,'case',{status:200,payload:{build},editorSource:source});
        }
        json(200,{ok:true});return;
      }
      if(body?.action==='track_calculation_step'){
        await reportCalculation(organizationId,body,'step');
        json(200,{ok:true});return;
      }
      const options={organizationId,chatService,
        revalidate:async(request,referenceBuild,exact)=>{
          if(!exact)
            return queuedBuild(request,organizationId,{signal:controller.signal,referenceBuild});
          const catalog=await buildDataProvider(organizationId,{timeoutMs:30000,closeConnection:true,
            skus:request.proposalParts.map(part=>part.skuOver)});
          controller.signal.throwIfAborted();
          return withIntercityBuild(request,catalog,organizationId,(exact,data)=>{
            if(exact.buildEngine==='local')
              return calculateLocalBuildResponse(exact,data,undefined,organizationId,async()=>data,referenceBuild,true);
            return require('./ai-build-service.cjs').calculateAiBuildResponse(exact,{
              organizationId,initialData:data,referenceBuild,checkoutOnly:true,signal:controller.signal
            });
          });
        }};
      const output=await (['resume_view','resume_checkout','resume_legacy'].includes(body?.action)?resumeOrder:submitOrder)(body,options);
      json(output.status,output.payload);
    }catch{json(503,{error:'order_store_unavailable'});}
    return;
  }
  if(route==='/api/build-notification'&&req.method==='POST'){
    res.once('finish',()=>console.info(JSON.stringify({event:'telegram_build_notification_request',organizationId,status:res.statusCode})));
    if(req.headers.origin!==`http://${host}`||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')){json(403,{error:'forbidden'});return;}
    try{
      const chunks=[];let size=0;
      for await(const chunk of req){size+=chunk.length;if(size>12000){json(413,{});return;}chunks.push(chunk);}
      const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if(data.offer){
        const user=await notifications.recipient(organizationId,data.alias,data.initData);
        if(!user){json(403,{error:'telegram_identity_required'});return;}
        if(!await organizationAvailable(organizationId)){json(404,{});return;}
        const offer=serviceFor(organizationId).openTelegramOffer(data.offer,user,data.alias,data.variant,data.caseSku);
        json(offer?200:410,offer||{error:'offer_expired'});return;
      }
      const ok=await notifications.subscribe(organizationId,data);
      if(ok){
        try{await notifications.sendCompleted?.(data.ticket);}
        catch(error){
          require('./build-notifications.cjs').reportTelegramFailure(error);
          json(502,{subscribed:false});return;
        }
      }
      json(ok?200:409,{subscribed:ok});
    }catch{json(400,{subscribed:false});}
    return;
  }
  if(route==='/api/pc-build'&&req.method==='POST'){
    const requestStartedAt=Date.now(),traceId=crypto.randomUUID();let queueTiming=null;
    if(req.headers.origin!==`http://${host}`||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')){json(403,{error:'forbidden'});return;}
    try{
      let size=0;const chunks=[];
      for await(const chunk of req){size+=chunk.length;if(size>16384)throw new Error('request_too_large');chunks.push(chunk);}
      let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{json(400,{error:'invalid_request'});return;}
      if(body&&typeof body==='object'){
        if(size>8192&&(!body.telegramContext||Buffer.byteLength(JSON.stringify({...body,telegramContext:undefined}))>8192))throw new Error('request_too_large');
        delete body.conversation;
        delete body.optionalBudget;
        delete body.rankBy;
        delete body.constraints;
        delete body.repairWishes;
        delete body.requirements;
        const workload=chatService.workloadForBuild?.(body);
        if(workload&&Object.keys(workload).length&&(!body.partPreferences||
          typeof body.partPreferences==='object'&&!Array.isArray(body.partPreferences)))
          body.partPreferences={skus:{},...body.partPreferences,...workload};
        if(!body.proposalParts&&!body.changeRequest&&!body.deliveryDeadline&&body.city){
          const limit=chatService.optionalBudgetForBuild?.(body);
          if(limit)body.optionalBudget=limit;
          const turns=chatService.dialogueForBuild?.(body);
          if(turns?.length)body.conversation=turns;
          const constraints=chatService.constraintsForBuild?.(body);
          if(constraints)body.constraints=constraints;
          const rankBy=chatService.prioritiesForBuild?.(body);
          if(rankBy?.length)body.rankBy=rankBy;
        }
      }
      let telegramChat;
      const buildClient=await requestClient(req,organizationId,body,chat=>{telegramChat=chat;});
      const acceptBuildRequest=(limiter=buildRequestLimiter,options)=>{
        const admission=limiter.acquire(buildClient,options);
        if(admission.allowed)return true;
        res.setHeader('Retry-After',admission.retryAfter);
        json(429,{error:'build_rate_limited',retryAfter:admission.retryAfter});
        return false;
      };
      const queueAction=req.headers['x-build-job'];
      if(queueAction&&customerQueue){
        const identity={sessionId:body?.sessionId,requestId:body?.requestId};
        if(!['enqueue','status','notify'].includes(queueAction)||
           Object.values(identity).some(value=>typeof value!=='string'||!/^[a-f0-9]{48}$/.test(value))){
          json(400,{error:'invalid_request'});return;
        }
        const limiter=queueAction==='enqueue'?buildRequestLimiter:queueAction==='status'?customerStatusLimiter:buildResumeLimiter;
        if(!acceptBuildRequest(limiter))return;
        if(queueAction==='enqueue'){
          if(body.buildEngine!=='ai'||body.changeRequest||body.proposalParts||body.deliveryDeadline||
             !chatService.prepareQueuedBuild?.(body)){
            json(409,{error:'invalid_build_profile'});return;
          }
          delete body.catalogOnly;
          body.queuePolicy='ai_required';
        }
        let payload=identity;
        if(queueAction==='enqueue')payload={...identity,request:body,...(telegramChat?{telegram_chat:telegramChat}:{})};
        if(queueAction==='notify'){
          const id=await notifications.recipient(organizationId,body.alias,body.initData);
          if(!id){json(403,{error:'telegram_identity_required'});return;}
          payload={...identity,alias:body.alias,userId:id};
        }
        const output=await customerQueue.post(queueAction,organizationId,payload);
        if(queueAction==='enqueue'&&output.status>=400&&output.payload?.error!=='calculation_in_progress')
          await require('./order-checkout.cjs').reportCalculation(organizationId,body,'result',output);
        if(queueAction==='enqueue'&&output.status===200)customerQueue.kick();
        if(queueAction==='notify'&&output.payload?.result)
          void deliverQueuedBuild(organizationId,identity,{alias:body.alias,id:payload.userId},output.payload.result).catch(()=>{});
        const {storedRequest,...view}=output.payload||{};
        if(output.status===200&&queueAction!=='notify')await notifications.refresh?.(organizationId);
        const result=output.status===200&&queueAction!=='notify'
          ?{...view,botAliases:notifications.aliasesFor?.(organizationId)||[]}
          :output.status===200?{subscribed:true}:view;
        if(storedRequest&&result.result?.status===200&&result.result.payload?.build){
          const request=JSON.parse(storedRequest.wire);
          if(!chatService.restoreQueuedResult?.(request,result.result.payload.build))
            result.result={status:409,payload:{error:'build_queue_expired'}};
        }
        if(['ai_provider_unavailable','ai_funds_exhausted'].includes(result.result?.payload?.error))
          result.result.payload.catalogFallbackToken=issueCatalogFallback(organizationId);
        json(output.status,result);
        return;
      }
      if(req.headers['x-build-editor']){
        const limiter=req.headers['x-build-editor']==='check'?orderLimiter:editorBrowseLimiter;
        const admission=limiter.acquire(buildClient,{newSession:false});
        if(!admission.allowed){res.setHeader('Retry-After',admission.retryAfter);json(429,{error:'rate_limited'});return;}
        try{
          const output=await require('./build-editor.cjs').buildEditor(req.headers['x-build-editor'],body,{
            organizationId,chatService,signal:controller.signal,
            loadData:()=>editorCatalog(organizationId)
          });
          if(output.editorSource && body.calculationId){
            await require('./order-checkout.cjs').reportCalculation(organizationId,body,'draft',{
              status:200,payload:{build:output.payload},editorSource:output.editorSource
            });
          }
          json(output.status,output.payload);
        }catch{json(503,{error:'corelab_catalog_unavailable'});}
        return;
      }
      if(req.headers['x-build-delivery-city']==='1'){
        const city=normalizeDeliveryCity(body?.deliveryCity);
        if(!city){json(400,{error:'invalid_delivery_city'});return;}
        const saved=chatService.recordDeliveryCity?.(body.sessionId,body.variantQuoteDate,city);
        json(saved?200:409,saved?{deliveryCity:city}:{error:'no_saved_quote'});return;
      }
      if(req.headers['x-build-confirm-replacement']==='1'){
        if(!/^[a-f0-9]{48}$/.test(body?.replacementId||'')){json(400,{error:'invalid_request'});return;}
        const confirmed=chatService.confirmReplacement?.(body.sessionId,body.replacementId);
        if(confirmed)
          await require('./order-checkout.cjs').reportCalculation(organizationId,body,'revise',{status:200,payload:confirmed});
        json(confirmed?200:409,confirmed||{error:'replacement_preview_expired'});return;
      }
      if(req.headers['x-build-delivery-dates']==='1'){
        if(!acceptBuildRequest())return;
        const saved=chatService.recordedCheckout?.(body?.sessionId);
        const original=saved?.quotedOffers?.[0];
        if(!original||original.createdAt!==body.variantQuoteDate||!(Date.parse(original.expiresAt)>Date.now())){
          json(409,{error:'replacement_source_expired'});return;
        }
        try{
          const data=await buildDataProvider(organizationId);
          const {deliveryCalendar,deliveryDateOptions}=require('./delivery-deadline.cjs');
          const now=new Date().toISOString();
          const dates=deliveryDateOptions(data,saved.profile.city,saved.partPreferences?.localStock===true,now);
          json(200,{...deliveryCalendar(now),dates});
        }catch{json(503,{error:'corelab_catalog_unavailable'});}
        return;
      }
      if(req.headers['x-build-saved']==='1'){
        if(!acceptBuildRequest(buildResumeLimiter))return;
        const issue=chatService.recordedBudgetIssue?.(body?.sessionId,body);
        if(issue){json(422,issue);return;}
        const saved=chatService.recordedCheckout?.(body?.sessionId);
        const matches=saved&&Date.parse(saved.build.expiresAt)>Date.now()&&
          isIntercityDelivery(body)===isIntercityDelivery(saved.build)&&
          ['city','tasks','cpu','purpose','budget','graphicsPreference'].every(k=>(body[k]??null)===(saved.profile[k]??null))&&
          require('node:util').isDeepStrictEqual(validatePartPreferences(body.partPreferences),saved.partPreferences);
        if(matches&&isIntercityDelivery(saved.build)){
          const data=await buildDataProvider(organizationId);
          const branch=intercityAssemblyBranch(data,organizationId);
          if(!intercityDeliveryPolicy(data)||!branch||branch.code!==saved.build.pickupBranch?.code){json(404,{error:'no_saved_quote'});return;}
        }
        const refreshCaseStyle=matches&&!saved.build.pickupBranch&&
          require('./case-quote-options.cjs').requestedArgbPanoramicCase(saved.profile.tasks)&&
          saved.quotedOffers?.some(offer=>!offer.caseStyleChecked);
        const refreshMemoryTradeoff=matches&&!saved.build.pickupBranch&&
          saved.quotedOffers?.some(offer=>!Object.hasOwn(offer,'memoryTradeoff'));
        const refreshCaseMenus=matches&&!saved.build.pickupBranch&&
          saved.quotedOffers?.some(offer=>offer.caseMenuVersion!==CASE_MENU_VERSION);
        if(matches&&saved.quotedOffers?.length&&
          (refreshCaseStyle||refreshMemoryTradeoff||refreshCaseMenus||saved.quotedOffers.length>1&&!saved.build.variants?.length||!saved.quotedOffers[0].caseAppearance)){
          const offers=saved.quotedOffers;
          const output=await queuedBuild({...body,...(saved.build.budgetPayment?{budgetPayment:saved.build.budgetPayment}:{}),
            ...(saved.build.deliveryCity?{deliveryCity:saved.build.deliveryCity}:{}),buildEngine:'ai',proposalParts:offers[0].parts},organizationId,{
            signal:controller.signal,traceId,restoreOffers:offers});
          if(output.status===200)chatService.refreshQuotedOffers?.(body.sessionId,offers[0].createdAt,output.payload.build);
          json(output.status,output.payload);
        }else json(matches?200:404,matches?{build:saved.build,partPreferences:saved.partPreferences}:{error:'no_saved_quote'});
        return;
      }
      if(customerQueue){
        if(body.buildEngine==='local'&&
           !allowsCatalogFallback(organizationId,body.catalogFallbackToken)&&
           !chatService.recordedCheckout?.(body.sessionId)?.localCheckout){
          const provider=await corelabAIStatus(organizationId,fetch,{detail:true});
          if(provider?.ready!==false){json(409,{error:'catalog_fallback_not_available'});return;}
        }else if(body.buildEngine!=='local'){
          body.queuePolicy='ai_required';
          delete body.catalogOnly;
        }
      }
      const streaming=(req.headers.accept||'').includes('application/x-ndjson')&&!providedBuildDataProvider;
      const resumable=streaming&&/^[a-f0-9]{48}$/.test(body?.requestId)&&(body.buildEngine==='local'||typeof body.sessionId==='string');
      const jobKey=resumable?JSON.stringify([organizationId,body.sessionId,body.requestId]):null;
      const retained=jobKey&&completedLocalBuilds.get(jobKey);
      if(retained&&retained.expiresAt<=Date.now())completedLocalBuilds.delete(jobKey);
      const existing=jobKey&&(activeBuilds.get(jobKey)||completedLocalBuilds.get(jobKey)?.job);
      const fingerprint=jobKey&&JSON.stringify(body);
      if(existing&&existing.fingerprint!==fingerprint){json(409,{error:'request_conflict'});return;}
      const resumeOnly=req.headers['x-build-resume']==='1';
      if(resumeOnly&&!existing&&(!resumable||body.buildEngine==='local'||!chatService.runBuild)){json(409,{error:'build_request_interrupted'});return;}
      if(!acceptBuildRequest(existing||resumeOnly?buildResumeLimiter:buildRequestLimiter,
        {newSession:!existing&&!resumeOnly&&!body.sessionId}))return;
      const clientJobs=buildsByClient.get(buildClient)||0;
      if(!existing&&clientJobs>=2){
        res.setHeader('Retry-After','10');
        json(429,{error:'build_client_busy',retryAfter:10});return;
      }
      const writeProgress=event=>{if(streaming&&!res.destroyed)res.write(JSON.stringify(event)+'\n');};
      if(streaming){
        res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8',
          'Cache-Control':'no-store, no-transform','X-Accel-Buffering':'no','X-Content-Type-Options':'nosniff'});
        res.flushHeaders();
        if(existing)notificationJob=existing.notificationJob;
        else if(!body.previewReplacement&&!body.deliveryDeadline&&req.headers['x-build-notification']==='telegram'){
          await notifications.refresh?.(organizationId);
          notificationJob=notifications.start(organizationId);
        }
        res.write(JSON.stringify({type:'progress',phase:'queued',...(notificationJob?{notificationTicket:notificationJob.ticket,botAliases:notificationJob.aliases}:{})})+'\n');
        // Provider calls can be silent longer than a reverse proxy's idle limit.
        // Heartbeats keep transport alive without changing the displayed phase.
        const heartbeat=setInterval(()=>{
          if(!res.destroyed&&!res.writableEnded)res.write('{"type":"heartbeat"}\n');
        },buildStreamHeartbeatMs);
        heartbeat.unref();
        const stopHeartbeat=()=>clearInterval(heartbeat);
        res.once('close',stopHeartbeat);res.once('finish',stopHeartbeat);
      }
      if(existing){
        if(existing.latest)writeProgress(existing.latest);
        existing.listeners.add(writeProgress);
        res.once('close',()=>existing.listeners.delete(writeProgress));
        const output=await existing.result;
        if(!res.destroyed)res.end(JSON.stringify({type:'result',...output})+'\n');
        return;
      }
      const job={fingerprint,notificationJob,listeners:new Set([writeProgress]),latest:null,organizationId,sessionId:body.sessionId};
      const progress=event=>{job.latest=event;for(const listener of job.listeners)listener(event);};
      const run=async()=>{
        let output;
        try{
          let attempt=0,lastError;
          const logRetry=(reason,phase,delayMs)=>console.info(JSON.stringify({event:'build_retry_scheduled',traceId,attempt,reason,phase,delayMs}));
          const execute=(request,recovery={})=>queuedBuild(request,organizationId,{...recovery,preparedStart:job.preparedStart,onPreparedStart:start=>{job.preparedStart=start;},signal:controller.signal,traceId,attempt:++attempt,onTiming:timing=>{queueTiming=timing;},
            referenceBuild:chatService.recordedBuild?.(body.sessionId),
            onProgress:progress});
          let delayMs=3000;
          const retryHooks={onSavedStep:()=>{delayMs=3000;},onPending:reason=>{lastError=reason;},onImmediateRetry:reason=>logRetry(reason,'checkpoint',0)};
          output=chatService.runBuild?await chatService.runBuild(body,execute,{resumeOnly,...retryHooks}):await execute(body);
          while(jobKey&&output.status===202&&output.payload?.status==='build_pending'&&!controller.signal.aborted){
            progress({type:'progress',phase:output.payload.phase||'build_pending'});
            const waitMs=Math.max(delayMs,output.payload.retryAfterMs||0);
            logRetry(lastError||output.payload.phase,output.payload.phase,waitMs);
            await waitForBuildRetry(waitMs,undefined,{signal:controller.signal});
            delayMs=Math.min(delayMs*2,300000);
            output=await chatService.runBuild(body,execute,{resumeOnly:true,...retryHooks});
          }
        }catch(error){
          output={status:503,payload:{error:['build_queue_full','build_timeout'].includes(error.code)?error.code:'corelab_catalog_unavailable'}};
        }
        let offerKey=null;
        if(output.status===200&&output.payload?.replacement){
          const staged=chatService.stageReplacement?.(body.sessionId,body,output.payload);
          output=staged?{status:200,payload:staged}:{status:409,payload:{error:'replacement_source_expired'}};
        }else if(output.status===200&&output.payload?.build){
          const request={...body,partPreferences:output.payload.partPreferences||body.partPreferences};
          const localId=body.buildEngine==='local'&&chatService.recordLocalBuild?.(body.sessionId,request,output.payload.build);
          if(localId)output.payload.sessionId=localId;
          const recordedId=localId||(body.buildEngine!=='local'&&chatService.recordBuild?.(body.sessionId,request,output.payload.build)?body.sessionId:null);
          if(recordedId&&notificationJob){
            const createdAt=output.payload.build.createdAt;
            offerKey=recipient=>chatService.linkTelegramOffer?.(recordedId,recipient,createdAt);
          }
        }
        if(output.status!==202)void notifications.finish(notificationJob,output,offerKey).catch(error=>require('./build-notifications.cjs').reportTelegramFailure(error,traceId));
        if(output.status>=400&&!body.deliveryDeadline)
          chatService.recordBuildError?.(body.sessionId,body,output.payload);
        console.info(JSON.stringify({event:'pc_build_http_result',traceId,organizationId,status:output.status,error:output.payload?.error||null,totalMs:Date.now()-requestStartedAt,queueTiming}));
        return output;
      };
      detachedBuild=Boolean(jobKey);
      buildsByClient.set(buildClient,clientJobs+1);
      const tracked=Boolean(require('./calculation-identity.cjs').calculationIdentity(body));
      job.result=(async()=>{
        const report=(event,output)=>require('./order-checkout.cjs').reportCalculation(organizationId,body,event,output);
        const revision=tracked&&Array.isArray(body.proposalParts);
        const opening=tracked&&!revision?report('start'):null;
        const heartbeat=opening?setInterval(()=>void report('heartbeat'),30000).unref():null;
        try{
          const output=await run();
          if(revision&&output.status===200)await report('revise',output);
          if(opening&&output.status!==202){
            await opening;
            if(!await report('result',output))
              setTimeout(()=>void report('result',output),5000).unref();
          }
          if(output.payload?.wishAudit||output.payload?.calculationIssue){
            const {wishAudit,calculationIssue,...payload}=output.payload;
            return {...output,payload};
          }
          return output;
        }finally{clearInterval(heartbeat);}
      })();
      if(jobKey)activeBuilds.set(jobKey,job);
      let output;
      try{output=await job.result;}
      finally{
        const remaining=buildsByClient.get(buildClient)-1;
        if(remaining)buildsByClient.set(buildClient,remaining);
        else buildsByClient.delete(buildClient);
        job.listeners.clear();
        if(jobKey){
          if(body.buildEngine==='local'){
            activeBuilds.delete(jobKey);
            if(output)retainLocalBuild(jobKey,job);
          }else if(res.destroyed)setTimeout(()=>activeBuilds.delete(jobKey),60000).unref();
          else activeBuilds.delete(jobKey);
        }
      }
      if(res.destroyed)return;
      if(streaming)res.end(JSON.stringify({type:'result',...output})+'\n');
      else json(output.status,output.payload);
    }catch(error){json(error?.message==='request_too_large'?413:503,
      {error:error?.message==='request_too_large'?'request_too_large':'corelab_catalog_unavailable'});}
    return;
  }
  if(route==='/api/chat'&&req.method==='POST'){
    if(req.headers.origin!==`http://${host}`||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')){json(403,{error:'forbidden'});return;}
    const started=Date.now(),traceId=crypto.randomUUID();
    let stage;
    try{
      let size=0;const chunks=[];
      for await(const chunk of req){size+=chunk.length;if(size>16384)throw new AIError('request_too_large',413);chunks.push(chunk);}
      let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new AIError('invalid_request');}
      if(['tasks','discussion','initial_build','build_review','build_feedback'].includes(body?.stage))stage=body.stage;
      if(customerQueue&&body&&typeof body==='object'){
        body.queuePolicy='ai_required';
        delete body.catalogOnly;
      }
      const client=await requestClient(req,organizationId,body);
      const structured=chatService.isButtonTurn?.(body)===true;
      const admission=(structured?actionLimiter:chatRequestLimiter).acquire(client,{newSession:!body?.sessionId});
      if(!admission.allowed){
        console.warn(JSON.stringify({event:'miniapp_dialogue_limited',traceId,organizationId,stage,source:structured?'buttons':'chat',
          scope:client.startsWith('tg:')?'telegram':'ip',retryAfter:admission.retryAfter}));
        res.setHeader('Retry-After',String(admission.retryAfter));
        json(429,{error:'ai_rate_limited',limitSource:'client',...(customerQueue?{catalogFallbackToken:issueCatalogFallback(organizationId)}:{})});
        return;
      }
      json(200,await chatService.chat(body,{signal:controller.signal}));
    }catch(error){
      if(error instanceof AIError&&error.retryAfter)res.setHeader('Retry-After',String(error.retryAfter));
      const status=error instanceof AIError?error.status:500;
      const code=error instanceof AIError?error.code:'internal_error';
      const reason=code==='ai_unavailable'?error.reason:undefined;
      if(status>=500||code==='request_interrupted')
        console.warn(JSON.stringify({event:'miniapp_dialogue_failed',traceId,organizationId,stage,status,code,reason,elapsedMs:Date.now()-started}));
      if(status===429)console.warn(JSON.stringify({event:'miniapp_dialogue_limited',traceId,organizationId,stage,source:'service',code,retryAfter:error.retryAfter}));
      const fallback=customerQueue&&['ai_rate_limited','ai_daily_limit','ai_unavailable','ai_timeout','ai_not_configured','configuration_invalid','unsupported_provider','ai_auth_failed','ai_quota_exceeded'].includes(code);
      json(status,{error:code,reason,...(fallback?{catalogFallbackToken:issueCatalogFallback(organizationId)}:{})});
    }
    return;
  }
  const file=files.get(route);
  if(!file || !['GET','HEAD'].includes(req.method)) {res.writeHead(404);res.end('Not found');return;}
  fs.readFile(path.join(__dirname,'..','app',file[0]),(error,body)=>{
    if(error){res.writeHead(500);res.end('Preview unavailable');return;}
    const gzip=body.length>1024&&String(req.headers['accept-encoding']||'').split(',').some(entry=>{
      const [encoding,...parameters]=entry.trim().toLowerCase().split(';');
      return encoding==='gzip'&&!parameters.some(p=>/^q=0(?:\.0*)?$/.test(p.trim()));
    });
    const payload=gzip?gzipSync(body):body;
    res.writeHead(200,{'Content-Type':file[1],'Content-Length':payload.length,Vary:'Accept-Encoding',
      ...(gzip?{'Content-Encoding':'gzip'}:{}),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; style-src 'self'; script-src 'self' https://telegram.org/js/telegram-web-app.js; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"});
    res.end(req.method==='HEAD'?undefined:payload);
  });
});
server.on('close',()=>{clearInterval(sessionSweep);customerQueue?.close();void buildQueue.close();});
return server;
}
if(require.main===module){
if(process.env.MINI_APP_STEAM_REFRESH!=='0'){
  const updateGames=()=>refreshPopularGames().then(count=>console.log(`Steam chart games: ${count}`))
    .catch(error=>console.warn(`Steam chart refresh skipped: ${error.message}`));
  void updateGames();
  setInterval(updateGames,24*60*60*1000).unref();
}
// Reviewed local observations are shared with the admin model queue. Do not
// silently replace them with an in-memory scrape invisible to administrators.
const server=createServer();
server.requestTimeout=150000;
server.on('error',error=>{console.error(error.message);process.exitCode=1;});
const port=Number(process.env.PORT)||8000;
const host=process.env.HOST||'127.0.0.1';
server.listen(port,host,()=>console.log(`CoreLab preview: http://${host}:${port} (Ctrl+C to stop)`));
}
module.exports={createServer,buildDataFromCorelab,calculateBuildResponse,calculateLocalBuildResponse};
