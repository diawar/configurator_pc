'use strict';
const {orderedQuoteParts,quotePartInstalledFans,distinctCaseQuotes,clubQuotePricing,paymentPricedBuild,paymentQuoteIdentity:quoteIdentity,overShopConfiguration,isOverShopQuote,overShopDeliveryTerms}=require('../app/quote-part-order.js');
const crypto=require('node:crypto');
const {quoteWithCase}=require('./case-quote-options.cjs');
const {isIntercityDelivery}=require('./organization-logistics.cjs');
const payments=new Set(['В рассрочку','Рассрочка Kaspi','Удалённая оплата Kaspi','Удалённая оплата картой']);
const overShopPayment='Оплата на сайте OVER';
function orderParts(build){
 return orderedQuoteParts(build.parts).map(part=>{
   const installedFans=quotePartInstalledFans(part,build.caseAppearance);
   return installedFans?{...part,installedFans}:part;
 });
}
function checkoutRequest(original,saved){
 const p=saved.profile;
 return {city:original.city,purpose:original.purpose,tasks:original.tasks,cpu:p.cpu||'На усмотрение специалиста',budget:Math.max(p.budget||0,Math.ceil(original.total)),
  ...(isIntercityDelivery(original)?{intercityDelivery:true}:{}),
  ...(saved.localCheckout&&original.budgetPayment?{budgetPayment:original.budgetPayment}:{}),
  graphicsPreference:p.graphicsPreference||null,pickupBranch:original.pickupBranch.code,
  proposalParts:original.parts.map(({skuOver,quantity})=>({skuOver,quantity})),
  partPreferences:{coolerType:null,skus:{},...saved.partPreferences,
    ...(Number.isFinite(saved.partPreferences?.maxTotal)&&saved.partPreferences.maxTotal<original.total?{maxTotal:Math.ceil(original.total)}:{})},
  buildEngine:saved.localCheckout?'local':'ai'};
}
function orderSnapshot(build,original,verified,checkoutUrl){
 const {city,purpose,tasks,budget,total,pickupBranch,rulesVersion,calendarVersion,createdAt}=build;
 return {city,purpose,tasks,budget,total,urgent:original.urgent===true||build.urgent===true,parts:orderParts(build),pickupBranch,rulesVersion,calendarVersion,createdAt,expiresAt:original.expiresAt,calculatedAt:original.calculatedAt||original.createdAt,
   ...(original.memoryTradeoff?{memoryTradeoff:original.memoryTradeoff}:{}),
   ...(checkoutUrl?{checkoutUrl:checkoutUrl.href}:{}),
   ...(isIntercityDelivery(build)?{intercityDelivery:true,deliveryTerms:overShopDeliveryTerms}:{}),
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
async function resumeOrder(body,{organizationId,revalidate,post=internalPost,now=Date.now}){
 const token=body.resumeToken;
 if(organizationId!==1||typeof token!=='string'||!resumeTokenPattern.test(token))return {status:404,payload:{error:'saved_quote_not_found'}};
 const saved=await post('/api/v1/internal/orders/resume',organizationId,{token});
 if(saved.status!==200||!saved.payload.snapshot)return saved;
 const {snapshot,id}=saved.payload;
 if(body.action==='resume_view')return {status:200,payload:{id,build:customerSnapshot(snapshot)}};
 const context=snapshot.resumeContext||{profile:{budget:snapshot.budget},localCheckout:true};
 const result=await revalidate(checkoutRequest(snapshot,context),snapshot,true);
 if(result.status>=500)return {status:503,payload:{error:'order_store_unavailable'}};
 const build=result.payload?.build;
 if(result.status!==200||!build||!Number.isFinite(Date.parse(build.expiresAt))||
    build.pickupBranch?.code!==snapshot.pickupBranch.code||isIntercityDelivery(build)!==isIntercityDelivery(snapshot))return unavailableSavedQuote;
 const partsKey=quote=>JSON.stringify(quoteIdentity(quote).parts.map(row=>row.slice(0,2)));
 if(partsKey(build)!==partsKey(snapshot))return unavailableSavedQuote;
 const checkoutUrl=overShopConfiguration(build.parts).url;
 if(!checkoutUrl)return {status:409,payload:{error:'site_checkout_unavailable'}};
 const handoff=orderSnapshot(build,build,build,checkoutUrl);
 // Pin the price, branch and rules that were visible on this screen. Recheck
 // the exact components again on confirmation before creating a site handoff.
 const confirmation=crypto.createHmac('sha256',process.env.SESSION_SECRET).update(JSON.stringify([
  token,quoteIdentity(build),clubQuotePricing(build),build.pickupBranch.code,build.rulesVersion,build.calendarVersion,checkoutUrl.href
 ])).digest('hex');
 if(body.confirmation!==confirmation){
  const due=Date.parse(snapshot.expiresAt);
  const unchanged=Number.isFinite(due)&&due>now()&&JSON.stringify(quoteIdentity(build))===JSON.stringify(quoteIdentity(snapshot))&&
   JSON.stringify(clubQuotePricing(build))===JSON.stringify(snapshot.clubPricing)&&
   build.rulesVersion===snapshot.rulesVersion&&build.calendarVersion===snapshot.calendarVersion;
  if(!unchanged||body.confirmation!==undefined)
   return {status:200,payload:{id,build:customerSnapshot(handoff),confirmation}};
 }
 return post('/api/v1/internal/orders/resume',organizationId,{token,handoff,...telegramDelivery(body)});
}
async function submitOrder(body,{organizationId,chatService,revalidate,post=internalPost,now=Date.now}){
 const receivedAt=now();
 const siteCheckout=organizationId===1&&body?.paymentMethod===null;
 const calculationOnly=body?.action==='calculation_only';
 if(!body||!/^[a-f0-9]{48}$/.test(body.sessionId||'')||!/^[a-f0-9]{48}$/.test(body.requestId||'')||body.buildConsent!==true||
    (body.action!==undefined&&!calculationOnly))
  return {status:400,payload:{error:'invalid_order'}};
 if(calculationOnly&&(!siteCheckout&&!payments.has(body.paymentMethod)||
    ['name','contact','consent'].some(field=>Object.hasOwn(body,field))))
  return {status:400,payload:{error:'invalid_order'}};
 const contactless=calculationOnly||siteCheckout&&body.consentVersion==='order-site-v1';
 let name,contact;
 if(!contactless){
  if(body.consent!==true||body.consentVersion!=='order-contact-v1'||(!siteCheckout&&!payments.has(body.paymentMethod))||typeof body.name!=='string'||!body.name.trim()||body.name.length>100||typeof body.contact!=='string'||body.contact.length>120)
   return {status:400,payload:{error:'invalid_order'}};
  name=body.name.trim();contact=body.contact.trim();
  const phone=/^[+\d\s()\-]+$/.test(contact)&&contact.replace(/\D/g,'').length>=10&&contact.replace(/\D/g,'').length<=15;
  if(!phone&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact))return {status:400,payload:{error:'invalid_contact'}};
 }
 const saved=chatService.recordedCheckout?.(body.sessionId);
 const intercity=isIntercityDelivery(saved?.build);
 if(intercity&&!siteCheckout&&!calculationOnly)return {status:409,payload:{error:'delivery_confirmation_required'}};
 const secret=process.env.SESSION_SECRET;if(!secret)throw Error('not_configured');
 const hash=v=>crypto.createHmac('sha256',secret).update(JSON.stringify(v)).digest('hex');
 const idempotency_key=hash([organizationId,body.sessionId,body.requestId]);
 const intent_hash=hash([idempotency_key,name??null,contact??null,body.paymentMethod,body.quote]);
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
  const result=await revalidate(checkoutRequest(original,saved),original,siteCheckout);
  if(result.status>=500)return {status:503,payload:{error:'order_store_unavailable'}};
  verified=result.payload?.build;
  build=paymentPricedBuild(verified,body.paymentMethod);
  if(result.status!==200||!build||isIntercityDelivery(build)!==intercity||build.pickupBranch?.code!==original.pickupBranch.code||
     JSON.stringify(quoteIdentity(build))!==JSON.stringify(body.quote)||build.rulesVersion!==original.rulesVersion||build.calendarVersion!==original.calendarVersion)
   return {status:409,payload:{error:'quote_changed'}};
 }
 const checkoutUrl=siteCheckout&&!calculationOnly?overShopConfiguration(build.parts).url:null;
 if(siteCheckout&&!calculationOnly&&!checkoutUrl)return {status:409,payload:{error:'site_checkout_unavailable'}};
 const snapshot=orderSnapshot(build,original,verified,checkoutUrl);
 const journey=journeyTiming(body.journey,receivedAt,now());
 if(journey)snapshot.journey=journey;
 if(calculationOnly&&siteCheckout){
  snapshot.resumeContext={profile:{cpu:saved.profile?.cpu,budget:saved.profile?.budget,graphicsPreference:saved.profile?.graphicsPreference},
   partPreferences:saved.partPreferences,localCheckout:saved.localCheckout===true};
  if(original.budgetPayment)snapshot.budgetPayment=original.budgetPayment;
 }
 return post('/api/v1/internal/orders',organizationId,{idempotency_key,intent_hash,quote_hash,
   ...(!siteCheckout&&!calculationOnly?{name,contact,consent:true}:{}),build_consent:true,
   consent_version:calculationOnly?'calculation-only-v1':siteCheckout?'order-site-v1':body.consentVersion,
   payment_method:siteCheckout?overShopPayment:body.paymentMethod,snapshot,...telegramDelivery(body)});
}
async function internalPost(path,organizationId,data){
 const raw=JSON.stringify(data),stamp=String(Math.floor(Date.now()/1000)),digest=crypto.createHash('sha256').update(raw).digest('hex');
 const signature=crypto.createHmac('sha256',process.env.CORELAB_INTERNAL_SECRET||process.env.SESSION_SECRET).update(`${stamp}:${organizationId}:${digest}`).digest('hex');
 const response=await fetch(`${process.env.CORELAB_INTERNAL_API}${path}?organization_id=${organizationId}`,{method:'POST',headers:{'Content-Type':'application/json','X-CoreLab-AI-Timestamp':stamp,'X-CoreLab-AI-Auth':signature},body:raw,signal:AbortSignal.timeout(15000),redirect:'error'});
 return {status:response.status,payload:await response.json()};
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
   const websiteDelivery=intercity&&isOverShopQuote(b,organizationId);
   const deliveryTerms=websiteDelivery?overShopDeliveryTerms:b.deliveryPolicy?.terms;
   return {city:b.city,...(intercity?{intercityDelivery:true}:{}),...(!websiteDelivery&&b.deliveryCity?{deliveryCity:b.deliveryCity}:{}),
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
   data=resumed?{resume_token:body.resumeToken}:{idempotency_key:crypto.createHmac('sha256',secret).update(JSON.stringify([organizationId,body.sessionId,body.requestId])).digest('hex')};
 }
 const raw=JSON.stringify(data),stamp=String(Math.floor(Date.now()/1000)),digest=crypto.createHash('sha256').update(raw).digest('hex');
 const signature=crypto.createHmac('sha256',process.env.CORELAB_INTERNAL_SECRET||secret).update(`${stamp}:${organizationId}:${digest}`).digest('hex');
 const r=await fetch(`${process.env.CORELAB_INTERNAL_API}${path}?organization_id=${organizationId}`,{method:'POST',headers:{'Content-Type':'application/json','X-CoreLab-AI-Timestamp':stamp,'X-CoreLab-AI-Auth':signature},body:raw,signal:AbortSignal.timeout(15000),redirect:'error'});
 return {status:r.status,bytes:r.ok?Buffer.from(await r.arrayBuffer()):null};
}
module.exports={submitOrder,resumeOrder,quoteIdentity,downloadOrderPdf,resumeTokenPattern};
