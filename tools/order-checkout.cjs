'use strict';
const {orderedQuoteParts,quotePartInstalledFans,distinctCaseQuotes,clubQuotePricing,paymentPricedBuild,paymentQuoteIdentity:quoteIdentity,managerDeliveryTerms}=require('../app/quote-part-order.js');
const crypto=require('node:crypto');
const {quoteWithCase}=require('./case-quote-options.cjs');
const {isIntercityDelivery,normalizeDeliveryCity}=require('./organization-logistics.cjs');
const {calculationIdentity,orderKey}=require('./calculation-identity.cjs');
const payments=new Set(['В рассрочку','Рассрочка Kaspi','Удалённая оплата Kaspi','Удалённая оплата картой']);
const overShopPayment='Оплата на сайте OVER';
function orderParts(build){
 return orderedQuoteParts(build.parts).map(part=>{
   const installedFans=quotePartInstalledFans(part,build.caseAppearance);
   return installedFans?{...part,installedFans}:part;
 });
}
function checkoutRequest(original,saved,deliveryCity){
 const p=saved.profile;
 return {city:original.city,purpose:original.purpose,tasks:original.tasks,cpu:p.cpu||'На усмотрение специалиста',budget:Math.max(p.budget||0,Math.ceil(original.total)),
  ...(isIntercityDelivery(original)?{intercityDelivery:true,...(deliveryCity?{deliveryCity}:{})}:{}),
  ...(original.budgetPayment?{budgetPayment:original.budgetPayment}:{}),
  graphicsPreference:p.graphicsPreference||null,pickupBranch:original.pickupBranch.code,
  proposalParts:original.parts.map(({skuOver,quantity})=>({skuOver,quantity})),
  partPreferences:{coolerType:null,skus:{},...saved.partPreferences,
    ...(Number.isFinite(saved.partPreferences?.maxTotal)&&saved.partPreferences.maxTotal<original.total?{maxTotal:Math.ceil(original.total)}:{})},
  buildEngine:saved.localCheckout?'local':'ai'};
}
function orderSnapshot(build,original,verified,deliveryCity){
 const {city,purpose,tasks,budget,total,pickupBranch,rulesVersion,calendarVersion,createdAt}=build;
 const expiresAt=Date.parse(verified.expiresAt)<Date.parse(original.expiresAt)?verified.expiresAt:original.expiresAt;
 return {city,purpose,tasks,budget,total,urgent:original.urgent===true||build.urgent===true,parts:orderParts(build),pickupBranch,rulesVersion,calendarVersion,createdAt,expiresAt,calculatedAt:original.calculatedAt||original.createdAt,
   ...(build.manualEdit===true?{manualEdit:true}:{}),
   ...(original.memoryTradeoff?{memoryTradeoff:original.memoryTradeoff}:{}),
   ...(build.budgetPayment?{budgetPayment:build.budgetPayment}:{}),
   ...(isIntercityDelivery(build)?{intercityDelivery:true,deliveryTerms:managerDeliveryTerms,
     ...(deliveryCity?{deliveryCity}:{})}:{}),
   clubPricing:clubQuotePricing(verified),
   sameDayAssembly:build.sameDayAssembly===true,maxTransferBusinessDays:build.maxTransferBusinessDays,assemblyBusinessDays:build.assemblyBusinessDays,totalBusinessDays:build.totalBusinessDays,arrivalDate:build.arrivalDate,readyDate:build.readyDate};
}
function journeyTiming(data,receivedAt,now){
 if(!Number.isSafeInteger(data?.totalMs)||data.totalMs<0||data.totalMs>=receivedAt)return null;
 const startedAt=receivedAt-data.totalMs;
 const totalMs=now-startedAt;
 const firstOfferMs=data.firstOfferMs;
 return {startedAt,totalMs,
   ...(Number.isSafeInteger(firstOfferMs)&&firstOfferMs>=0&&firstOfferMs<=totalMs?{firstOfferMs}:{})};
}
const resumeTokenPattern=/^[a-f0-9]{32}\.[a-f0-9]{32}$/;
const unavailableSavedQuote={status:409,payload:{error:'saved_parts_unavailable'}};
function savedQuoteReference(snapshot){
 // Earlier saved calculations did not persist manualEdit. Only the editor could confirm these storage quantities.
 if(snapshot.manualEdit!==undefined)return snapshot;
 const multipleHdds=snapshot.parts.some(part=>part.category==='Жесткие диски 3.5" (для ПК)'&&part.quantity>1);
 const ssdCount=snapshot.parts.filter(part=>part.category==='Твердотельные диски (SSD)')
  .reduce((total,part)=>total+part.quantity,0);
 return multipleHdds||ssdCount>2?{...snapshot,manualEdit:true}:snapshot;
}
function customerSnapshot(snapshot){
 const {resumeContext,journey,tasks,checkoutUrl,...build}=snapshot;
 return {...build,paymentPricing:'p1'};
}
function telegramDelivery(body){
 const data=body?.telegramDelivery;
 if(typeof data?.initData!=='string'||!data.initData||data.initData.length>8192)return {};
 const alias=typeof data.alias==='string'&&/^[a-z0-9_]{1,32}$/i.test(data.alias)?data.alias:undefined;
 return {telegram:{init_data:data.initData,alias}};
}
function managerContact(body){
 if(body.consent!==true||!['order-contact-v1','order-contact-v2'].includes(body.consentVersion)||!payments.has(body.paymentMethod)||
    typeof body.name!=='string'||typeof body.contact!=='string')return null;
 const name=body.name.trim(),contact=body.contact.trim();
 const phone=/^[+\d\s()\-]+$/.test(contact)&&/^\d{10,15}$/.test(contact.replace(/\D/g,''));
 if(!name||name.length>100||contact.length>120||/[\u0000-\u001f]/u.test(name+contact)||
    !phone&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact))return null;
 return {name,contact,consent:true};
}
async function resumeOrder(body,{organizationId,revalidate,post=internalPost,now=Date.now}){
 if(body.action==='resume_legacy'){
  if(organizationId!==1||!/^[a-f0-9]{48}$/.test(body.sessionId||'')||!/^[a-f0-9]{48}$/.test(body.requestId||''))
   return {status:404,payload:{error:'saved_quote_not_found'}};
  return post('/api/v1/internal/orders/legacy-resume',organizationId,
   {idempotency_key:orderKey(organizationId,body,process.env.SESSION_SECRET)});
 }
 const token=body.resumeToken;
 if(organizationId!==1||typeof token!=='string'||!resumeTokenPattern.test(token))return {status:404,payload:{error:'saved_quote_not_found'}};
 const saved=await post('/api/v1/internal/orders/resume',organizationId,{token});
 if(saved.status!==200||!saved.payload.snapshot)return saved;
 const {snapshot,id,payment_method}=saved.payload;
 if(body.action==='resume_view')return {status:200,payload:{id,build:customerSnapshot(snapshot),
   paymentMethod:payments.has(payment_method)?payment_method:null}};
 const manager=managerContact(body);
 if(!manager||body.buildConsent!==true)return {status:400,payload:{error:'invalid_contact'}};
 const intercity=isIntercityDelivery(snapshot);
 const deliveryCity=intercity?normalizeDeliveryCity(body.deliveryCity):null;
 if(intercity&&!deliveryCity)return {status:400,payload:{error:'invalid_delivery_city'}};
 const context=snapshot.resumeContext||{profile:{budget:snapshot.budget},localCheckout:true};
 const result=await revalidate(checkoutRequest(snapshot,context,deliveryCity),savedQuoteReference(snapshot),true);
 if(result.status>=500)return {status:503,payload:{error:'order_store_unavailable'}};
 const verified=result.payload?.build;
 if(result.status!==200||!verified||!Number.isFinite(Date.parse(verified.expiresAt))||Date.parse(verified.expiresAt)<=now()||
    verified.pickupBranch?.code!==snapshot.pickupBranch.code||isIntercityDelivery(verified)!==intercity)return unavailableSavedQuote;
 const partsKey=quote=>JSON.stringify(quoteIdentity(quote).parts.map(row=>row.slice(0,2)));
 if(partsKey(verified)!==partsKey(snapshot))return unavailableSavedQuote;
 const method=body.paymentMethod;
 const build=paymentPricedBuild(verified,method);
 if(!build)return {status:409,payload:{error:'payment_price_unavailable'}};
 const handoff=orderSnapshot(build,verified,verified,deliveryCity);
 const identity=quoteIdentity(verified,method);
 // Bind confirmation to the displayed price, pickup branch and delivery city.
 const confirmation=crypto.createHmac('sha256',process.env.SESSION_SECRET).update(JSON.stringify([
  token,method,deliveryCity,identity,clubQuotePricing(verified),build.pickupBranch.code,build.rulesVersion,build.calendarVersion
 ])).digest('hex');
 if(body.confirmation!==confirmation){
  const due=Date.parse(snapshot.expiresAt);
  const unchanged=Number.isFinite(due)&&due>now()&&JSON.stringify(identity)===JSON.stringify(quoteIdentity(snapshot,method))&&
   JSON.stringify(body.quote)===JSON.stringify(identity)&&JSON.stringify(clubQuotePricing(verified))===JSON.stringify(snapshot.clubPricing)&&
   build.rulesVersion===snapshot.rulesVersion&&build.calendarVersion===snapshot.calendarVersion;
  if(!unchanged||body.confirmation!==undefined)
   return {status:200,payload:{id,build:customerSnapshot(orderSnapshot(verified,verified,verified,deliveryCity)),confirmation}};
 }
 return post('/api/v1/internal/orders/resume',organizationId,{token,handoff,
   manager:{...manager,payment_method:method,consent_version:body.consentVersion},...telegramDelivery(body)});
}
async function submitOrder(body,{organizationId,chatService,revalidate,post=internalPost,now=Date.now}){
 const receivedAt=now();
 const calculationOnly=body?.action==='calculation_only';
 const unpricedCalculation=calculationOnly&&organizationId===1&&body.paymentMethod===null;
 if(!body||!/^[a-f0-9]{48}$/.test(body.sessionId||'')||!/^[a-f0-9]{48}$/.test(body.requestId||'')||body.buildConsent!==true||
    (body.action!==undefined&&!calculationOnly))
  return {status:400,payload:{error:'invalid_order'}};
 if(calculationOnly&&(!unpricedCalculation&&!payments.has(body.paymentMethod)||
    ['name','contact','consent'].some(field=>Object.hasOwn(body,field))))
  return {status:400,payload:{error:'invalid_order'}};
 if(!calculationOnly&&body.paymentMethod===null)
  return {status:409,payload:{error:'manager_checkout_required',message:'Откройте Mini App заново, чтобы оформить заявку через менеджера.'}};
 const manager=calculationOnly?null:managerContact(body);
 if(!calculationOnly&&!manager)return {status:400,payload:{error:'invalid_contact'}};
 const saved=chatService.recordedCheckout?.(body.sessionId);
 const intercity=isIntercityDelivery(saved?.build);
 const requestedCity=normalizeDeliveryCity(body.deliveryCity);
 const deliveryCity=intercity?requestedCity||normalizeDeliveryCity(saved.build.deliveryCity):null;
 if(intercity&&!calculationOnly&&(organizationId!==1||!requestedCity))
  return {status:409,payload:{error:'delivery_confirmation_required'}};
 const secret=process.env.SESSION_SECRET;if(!secret)throw Error('not_configured');
 const hash=v=>crypto.createHmac('sha256',secret).update(JSON.stringify(v)).digest('hex');
 if(saved?.calculationId&&body.calculationId&&body.calculationId!==saved.calculationId)
  return {status:409,payload:{error:'quote_changed'}};
 const idempotency_key=orderKey(organizationId,saved?.calculationId?{...body,calculationId:saved.calculationId}:body,secret);
 const intent=[idempotency_key,manager?.name??null,manager?.contact??null,body.paymentMethod,body.quote];
 if(requestedCity&&!calculationOnly)intent.push(requestedCity);
 const intent_hash=hash(intent);
 const quote_hash=hash([idempotency_key,body.paymentMethod,body.quote]);
 const prior=await post('/api/v1/internal/orders/receipt',organizationId,
  {idempotency_key,intent_hash,quote_hash,...(calculationOnly?{calculation_only:true}:{})});
 if(prior.status===200||prior.status===409)return prior;
 if(prior.status!==404)return {status:503,payload:{error:'order_store_unavailable'}};
 if(!saved?.build?.pickupBranch?.code)return {status:409,payload:{error:'confirmed_quote_required'}};
 const original=saved.build;
 let verified=original;
 let build=paymentPricedBuild(verified,body.paymentMethod);
 const originalQuote=quoteIdentity(original,body.paymentMethod);
 if(!originalQuote)return {status:409,payload:{error:'payment_price_unavailable'}};
 if(!Number.isFinite(Date.parse(original.expiresAt||''))||now()>=Date.parse(original.expiresAt||0)||JSON.stringify(body.quote)!==JSON.stringify(originalQuote))return {status:409,payload:{error:'quote_changed'}};
 if(!calculationOnly){
  const result=await revalidate(checkoutRequest(original,saved,deliveryCity),original,organizationId===1);
  if(result.status>=500)return {status:503,payload:{error:'order_store_unavailable'}};
  verified=result.payload?.build;
  build=paymentPricedBuild(verified,body.paymentMethod);
  if(result.status!==200||!build||isIntercityDelivery(build)!==intercity||build.pickupBranch?.code!==original.pickupBranch.code||
     JSON.stringify(quoteIdentity(build))!==JSON.stringify(body.quote)||build.rulesVersion!==original.rulesVersion||build.calendarVersion!==original.calendarVersion)
   return {status:409,payload:{error:'quote_changed'}};
 }
 const snapshot=orderSnapshot(build,original,verified,deliveryCity);
 if(now()>=Date.parse(snapshot.expiresAt))return {status:409,payload:{error:'quote_changed'}};
 const journey=journeyTiming(body.journey,receivedAt,now());
 if(journey)snapshot.journey=journey;
 if(calculationOnly&&organizationId===1){
  snapshot.resumeContext={profile:{cpu:saved.profile?.cpu,budget:saved.profile?.budget,graphicsPreference:saved.profile?.graphicsPreference},
   partPreferences:saved.partPreferences,localCheckout:saved.localCheckout===true};
  if(original.budgetPayment)snapshot.budgetPayment=original.budgetPayment;
 }
 return post('/api/v1/internal/orders',organizationId,{idempotency_key,intent_hash,quote_hash,
   ...manager,build_consent:true,consent_version:calculationOnly?'calculation-only-v1':body.consentVersion,
   payment_method:unpricedCalculation?overShopPayment:body.paymentMethod,snapshot,...telegramDelivery(body)});
}
async function internalPost(path,organizationId,data,timeoutMs=15000){
 const raw=JSON.stringify(data),stamp=String(Math.floor(Date.now()/1000)),digest=crypto.createHash('sha256').update(raw).digest('hex');
 const signature=crypto.createHmac('sha256',process.env.CORELAB_INTERNAL_SECRET||process.env.SESSION_SECRET).update(`${stamp}:${organizationId}:${digest}`).digest('hex');
 const response=await fetch(`${process.env.CORELAB_INTERNAL_API}${path}?organization_id=${organizationId}`,{method:'POST',headers:{'Content-Type':'application/json','X-CoreLab-AI-Timestamp':stamp,'X-CoreLab-AI-Auth':signature},body:raw,signal:AbortSignal.timeout(timeoutMs),redirect:'error'});
 return {status:response.status,payload:await response.json()};
}
async function reportCalculation(organizationId,body,event,output){
 const identity=calculationIdentity(body);
 if(!identity||!process.env.CORELAB_INTERNAL_API||!process.env.SESSION_SECRET)return false;
 const request={...identity,city:body.city,purpose:body.purpose,budget:body.budget,
   step:body.step,stepVersion:body.stepVersion,conversation:body.conversation,tasks:body.tasks};
 let result;
 if(output){
  const {build,error}=output.payload||{};
  const fields=['city','purpose','budget','total','readyDate','expiresAt','intercityDelivery','deliveryCity','urgent',
   'arrivalDate','assemblyBusinessDays','maxTransferBusinessDays','pickupBranch','minimumEstimate'];
  const quote=build?.parts?.length?{...Object.fromEntries(fields.map(key=>[key,build[key]])),
   parts:historyParts(build)}:undefined;
  if((event==='draft'||event==='case')&&output.editorSource){
   request.variant=body.variant;
   request.source={total:output.editorSource.total,parts:historyParts(output.editorSource)};
  }
  result={status:output.status,payload:{build:quote,error,wishAudit:output.payload?.wishAudit,
    calculationIssue:output.payload?.calculationIssue}};
 }
 try{return (await internalPost('/api/v1/internal/orders/calculation',organizationId,{event,request,output:result},2500)).status===200;}
 catch{return false;}
}
function historyParts(build){
 return build.parts.slice(0,40).map(({skuOver,category,name,quantity,price})=>({skuOver,category,name,quantity,price}));
}
async function downloadOrderPdf(body,organizationId,chatService){
 const calculation=body?.preview===true&&body.scope==='calculation';
 const selectedWithoutPayment=body?.preview===true&&body.scope==='selected'&&body.paymentMethod===null;
 const resumed=body?.preview===false&&typeof body.resumeToken==='string'&&resumeTokenPattern.test(body.resumeToken);
 if(!resumed&&(!/^[a-f0-9]{48}$/.test(body?.sessionId||'')||(!calculation&&!/^[a-f0-9]{48}$/.test(body?.requestId||''))))return {status:400};
 const secret=process.env.SESSION_SECRET;
 let path,data;
 if(body.preview===true){
   const saved=chatService.recordedCheckout?.(body.sessionId);
   if(!saved?.build||(!calculation&&(!saved.build.pickupBranch||!selectedWithoutPayment&&!payments.has(body.paymentMethod))))return {status:409};
   const selectedOnly=body.scope==='selected';
   const quoted=selectedOnly?[saved.build]:saved.quotedOffers||[saved.build,...(saved.build.variants||[])];
   const selections=selectedOnly?undefined:body.caseSelections;
   if(selections!==undefined&&(!selections||typeof selections!=='object'||Array.isArray(selections)||
      Object.entries(selections).some(([i,sku])=>!/^\d$/.test(i)||typeof sku!=='string'||!sku||
        body.variantQuoteDate!==quoted[0]?.createdAt||!quoteWithCase(quoted[Number(i)],sku))))
     return {status:409};
   const confirmedIndex=calculation?-1:(saved.selectedOffer??0);
   const variants=selectedOnly?[saved.build]:distinctCaseQuotes(
     quoted.map((offer,i)=>i===confirmedIndex?saved.build:offer),selections||{},confirmedIndex).map(item=>item.quote);
   const priced=variants.map(build=>paymentPricedBuild(build,calculation?null:body.paymentMethod));
 if(priced.some(build=>!build))return {status:409};
 const offers=priced.map((b,index)=>{
   const branch=b.pickupBranch||b.pickupOptions?.find(o=>o.total===b.total&&o.code===saved.build.pickupBranch?.code)||b.pickupOptions?.find(o=>o.total===b.total);
   const intercity=isIntercityDelivery(b);
   const deliveryTerms=intercity?(organizationId===1?managerDeliveryTerms:b.deliveryPolicy?.terms):null;
   return {city:b.city,...(intercity?{intercityDelivery:true}:{}),...(b.deliveryCity?{deliveryCity:b.deliveryCity}:{}),
     ...(deliveryTerms?{deliveryTerms}:{}),parts:orderParts(b).map(({skuOver,name,quantity,price,installedFans})=>({skuOver,name,quantity,price,...(installedFans?{installedFans}:{})})),total:b.total,
     clubPricing:clubQuotePricing(variants[index]),
     ...(b.memoryTradeoff?{memoryTradeoff:b.memoryTradeoff}:{}),
     pickupBranch:branch||{code:'unspecified',name:'Уточняется'},calculatedAt:b.calculatedAt||b.createdAt,expiresAt:b.expiresAt,
     sameDayAssembly:(branch?branch.sameDayAssembly:b.sameDayAssembly)===true,arrivalDate:branch?.arrivalDate||b.arrivalDate,readyDate:branch?.readyDate||b.readyDate,maxTransferBusinessDays:branch?.maxTransferBusinessDays??b.maxTransferBusinessDays,assemblyBusinessDays:branch?.assemblyBusinessDays??b.assemblyBusinessDays};
 });
 if(offers.some(o=>Date.now()>=Date.parse(o.expiresAt)))return {status:409};
 path='/api/v1/internal/orders/preview-pdf';data={snapshots:offers,payment_method:calculation?null:body.paymentMethod};
 }else{
   path='/api/v1/internal/orders/pdf';
   data=resumed?{resume_token:body.resumeToken}:{idempotency_key:orderKey(organizationId,body,secret)};
 }
 const raw=JSON.stringify(data),stamp=String(Math.floor(Date.now()/1000)),digest=crypto.createHash('sha256').update(raw).digest('hex');
 const signature=crypto.createHmac('sha256',process.env.CORELAB_INTERNAL_SECRET||secret).update(`${stamp}:${organizationId}:${digest}`).digest('hex');
 const r=await fetch(`${process.env.CORELAB_INTERNAL_API}${path}?organization_id=${organizationId}`,{method:'POST',headers:{'Content-Type':'application/json','X-CoreLab-AI-Timestamp':stamp,'X-CoreLab-AI-Auth':signature},body:raw,signal:AbortSignal.timeout(15000),redirect:'error'});
 return {status:r.status,bytes:r.ok?Buffer.from(await r.arrayBuffer()):null};
}
module.exports={submitOrder,resumeOrder,quoteIdentity,downloadOrderPdf,resumeTokenPattern,reportCalculation};
