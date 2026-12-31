'use strict';
const {orderedQuoteParts,uniqueBenefitPoints,clubQuotePricing,managerDeliveryTerms,warehouseAddress,promotionDeadlineText}=require('../app/quote-part-order.js');
const crypto=require('node:crypto');
const {isIntercityDelivery}=require('./organization-logistics.cjs');
const {zeroDayAssemblyText}=require('./branch-calendar.cjs');

function telegramUser(initData,token){
    if(typeof initData!=='string'||!token)return false;
    const params=new URLSearchParams(initData),fields=[...params.keys()],hash=params.get('hash');
    if(new Set(fields).size!==fields.length||!/^[0-9a-f]{64}$/.test(hash||''))return false;
    params.delete('hash');params.sort();

    const secret=crypto.createHmac('sha256','WebAppData').update(token).digest();
    const expected=crypto.createHmac('sha256',secret).update([...params].map(([k,v])=>k+'='+v).join('\n')).digest();
    if(!crypto.timingSafeEqual(expected,Buffer.from(hash,'hex')))return false;
    const age=Date.now()/1000-Number(params.get('auth_date'));
    if(!Number.isFinite(age)||age<0||age>3600)return false;
    let user;try{user=JSON.parse(params.get('user'));}catch{return false;}
    if(!Number.isSafeInteger(user?.id)||user.id<=0)return false;
    return user.id;
}

function createBuildNotifications({bots={},send=sendResult,menuUrl=getMenuUrl,prepareMessage=savePreparedMessage,broker=null}={}){
  const active=new Map();
  const resolveOfferKey=(key,recipient)=>typeof key==='function'?key(recipient):key;
  const configuration=new Map();
  const aliasesFor=org=>broker?(configuration.get(org)?.aliases||[]):
    Object.keys(bots).filter(key=>bots[key]?.token&&(!bots[key].organization_id||bots[key].organization_id===org));
  async function refresh(org){
    if(!broker)return null;
    const settings=await broker.config(org).catch(()=>null);
    if(settings)configuration.set(org,settings);else configuration.delete(org);
    return settings;
  }
  function recipient(org,alias,initData){
    if(broker)return broker.call(org,'verify',alias,{init_data:initData}).then(result=>result.id,()=>false);
    const bot=Object.hasOwn(bots,alias)&&bots[alias];
    return bot&&(!bot.organization_id||bot.organization_id===org)&&telegramUser(initData,bot.token);
  }
  async function launchUrl(org,alias){
    if(!broker)return menuUrl(bots[alias].token);
    const settings=await refresh(org);
    if(settings?.public_url)return settings.public_url;
    const menu=(await broker.call(org,'menu',alias)).menu;
    return menu?.type==='web_app'&&menu.web_app?.url?.startsWith('https://')?menu.web_app.url:null;
  }
  function start(org){
    const aliases=aliasesFor(org);
    if(!aliases.length)return null;
    const ticket=crypto.randomBytes(24).toString('hex');
    const job={ticket,org,aliases,recipient:null};
    active.set(ticket,job);
    return job;
  }
  function subscribe(org,{ticket,alias,initData}){
    const job=active.get(ticket);
    if(!job||job.org!==org||!job.aliases.includes(alias)||typeof initData!=='string')return false;
    const user=recipient(org,alias,initData);
    const subscribeUser=id=>{
      if(!id)return false;
      if(job.recipient)return job.recipient.id===id&&job.recipient.alias===alias;
      job.recipient={id,alias};
      return true;
    };
    return broker?user.then(subscribeUser):subscribeUser(user);
  }
  async function finish(job,output,offerKey){
    if(!job||!active.has(job.ticket)||job.completed)return;
    if(!job.recipient&&output?.status===200&&output.payload?.build){
      job.completed=output;
      job.offerKey=offerKey;
      setTimeout(()=>active.delete(job.ticket),300000).unref();
      return;
    }
    active.delete(job.ticket);
    if(job.recipient)return deliver(job.org,job.recipient,output,resolveOfferKey(offerKey,job.recipient));
  }
  async function sendCompleted(ticket){
    const job=active.get(ticket);
    if(!job?.completed||!job.recipient)return;
    job.delivery??=deliver(job.org,job.recipient,job.completed,resolveOfferKey(job.offerKey,job.recipient));
    await job.delivery;
  }
  async function deliver(org,{id,alias},output,offerKey){
    const bot=Object.hasOwn(bots,alias)&&bots[alias];
    if(!broker&&(!bot?.token||(bot.organization_id&&bot.organization_id!==org)))throw Error('telegram_bot_unavailable');
    const notify=(text,markup)=>broker?broker.notify(org,alias,id,text,markup):send(bot.token,id,text,markup);
    const build=output?.status===200&&output.payload?.build;
    if(!build){
      await notify('Сейчас не удалось подготовить предложение. Ваши условия сохранены в Mini App.');
      return;
    }
    const offers=[build,...(build.variants||[])];
    const url=offerKey?await launchUrl(org,alias).catch(()=>null):null;
    for(const [index,offer] of offers.entries()){
      const options=caseAlternatives(offer);
      const button=(action,text,style,caseSku)=>{
        const link=new URL(url);
        link.searchParams.set('bot',alias);link.searchParams.set('organization_id',String(org));
        link.searchParams.set('offer',offerKey);link.searchParams.set('variant',String(index));link.searchParams.set('action',action);
        if(caseSku)link.searchParams.set('caseSku',caseSku);
        else link.searchParams.delete('caseSku');
        return [{text,...(style?{style}:{}),web_app:{url:link.href}}];
      };
      const managerDelivery=isIntercityDelivery(offer)&&org===1;
      const chooseLabel=managerDelivery?'Оформить с доставкой':isIntercityDelivery(offer)?'Открыть расчёт':'Выбрать предложение';
      const buttons=url?[button('choose',chooseLabel,'success'),button('edit','Изменить сборку','primary'),
        ...options.map((option,i)=>button('case',`Корпус ${i+1} · ${money(option.total)}`,null,option.caseAppearance.sku))]:null;
      const pages=quoteMessages(offer,index,offers.length,build.city,build.total,org);
      for(const [page,text] of pages.entries())
        await notify(text,page===pages.length-1&&buttons?{inline_keyboard:buttons}:undefined);
    }
  }
  async function preparePdfShare(org,{alias,initData,pdfToken,scope,asLink}){
    await refresh(org);
    const available=aliasesFor(org);
    const entries=typeof alias==='string'&&available.includes(alias)?[alias]:available;
    for(const entry of entries){
      const id=await recipient(org,entry,initData);
      if(!id)continue;
      const appUrl=await launchUrl(org,entry);
      if(!appUrl)return null;
      const url=new URL('/mini-app/api/orders/pdf',appUrl);
      if(url.protocol!=='https:')return null;
      url.searchParams.set('organization_id',String(org));
      url.searchParams.set('token',pdfToken);
      const title=scope==='selected'?'Сборка ПК':'Расчёт стоимости ПК';
      const heading=`${title} в PDF\n`,label='Открыть PDF';
      const message=asLink===true?{type:'article',id:pdfToken,title,input_message_content:{
        message_text:`${heading}${label}\nСсылка действует один час.`,
        entities:[{type:'text_link',offset:heading.length,length:label.length,url:url.href}],link_preview_options:{is_disabled:true}}}:
        {type:'document',id:pdfToken,title,document_url:url.href,mime_type:'application/pdf'};
      if(broker){
        const prepared=await broker.call(org,'prepare',entry,{user_id:id,result:message,
          allow_user_chats:true,allow_group_chats:true,allow_channel_chats:true});
        return prepared.message_id;
      }
      return prepareMessage(bots[entry].token,id,message);
    }
    return null;
  }
  return {start,subscribe,finish,sendCompleted,deliver,preparePdfShare,aliasesFor,recipient,refresh};
}
async function savePreparedMessage(token,userId,result){
  const response=await fetch('https://api.telegram.org/bot'+token+'/savePreparedInlineMessage',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),headers:{'Content-Type':'application/json'},
    body:JSON.stringify({user_id:userId,result,allow_user_chats:true,allow_group_chats:true,allow_channel_chats:true})});
  if(!response.ok)return null;
  const output=await response.json();
  return typeof output.result?.id==='string'&&output.result.id?output.result.id:null;
}
async function getMenuUrl(token){
  const r=await fetch('https://api.telegram.org/bot'+token+'/getChatMenuButton',{redirect:'error',signal:AbortSignal.timeout(5000)});
  const menu=(await r.json()).result;
  return menu?.type==='web_app'&&menu.web_app.url.startsWith('https://')?menu.web_app.url:null;
}
const quoteCategories=new Map([
  ['Процессоры','Процессор'],
  ['Кулеры для процессоров','Охлаждение процессора'],
  ['Системы водяного / жидкостного охлаждения (СЖО)','Жидкостное охлаждение'],
  ['Материнские платы','Материнская плата'],
  ['Оперативная память','Оперативная память'],
  ['Твердотельные диски (SSD)','SSD'],
  ['Жесткие диски 3.5" (для ПК)','Жёсткий диск'],
  ['Видеокарты','Видеокарта'],
  ['Блоки питания','Блок питания'],
  ['Корпуса','Корпус'],
  ['Охлаждение для корпусов ПК','Вентиляторы корпуса'],
]);
const money=n=>new Intl.NumberFormat('ru-RU').format(n)+' ₸';
function caseAlternatives(offer){
  return (offer.caseOptions||[]).filter(option=>option.caseAppearance?.sku&&option.caseAppearance.name&&Number.isFinite(option.total));
}
function quoteMessages(offer,index,count,city,baseTotal,organizationId){
  const stamp=v=>Number.isFinite(Date.parse(v))?new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Almaty',dateStyle:'short',timeStyle:'short'}).format(new Date(v)):null;
  const day=v=>/^\d{4}-\d{2}-\d{2}$/.test(v)?v.split('-').reverse().join('.'):null;
  const lines=[],line=(value,bold=false)=>lines.push({value:String(value),bold});
  line(count===1?'Расчёт стоимости ПК':`Вариант ${index+1} из ${count}`,true);
  if(city)line('Город сборки — '+city);
  const intercity=isIntercityDelivery(offer);
  if(intercity){
    if(offer.deliveryCity)line('Город доставки — '+offer.deliveryCity);
    line(organizationId===1?managerDeliveryTerms:offer.deliveryPolicy?.terms||'Срок и стоимость доставки согласует продавец.');
  }
  line('Итого — '+money(offer.total),true);
  const club=clubQuotePricing(offer);
  if(club){
    const discount=club.discount?` · скидка ${club.discount.percent} · экономия ${money(club.discount.amount)}`:'';
    const promo=club.promotion;
    line('Клубная цена (при оплате сразу) — '+money(club.total)+(promo?'':discount),true);
    if(promo)line((promo.theme==='new_year'?'🎄 ':'')+promo.name+' · −'+promo.percent+'% от клубной цены до '+promotionDeadlineText(promo)+'. Без акции '+money(promo.base)+'. Скидка уже учтена.',true);
  }
  if(offer.overBudget&&Number.isFinite(offer.budgetDeficit)&&offer.budgetDeficit>0)
    line('Сумма выше бюджета на '+money(offer.budgetDeficit));
  const calculated=stamp(offer.calculatedAt||offer.createdAt);
  const expires=stamp(offer.expiresAt);
  if(calculated)line('Дата расчёта — '+calculated);
  if(expires)line('Цена действует до '+expires+' (Алматы)',true);

  const benefits=uniqueBenefitPoints([offer.memoryTradeoff,...(offer.advantages||[])]).slice(0,3);
  const comparison=uniqueBenefitPoints([...benefits,offer.catalogTradeoff||offer.customerTradeoff]).slice(benefits.length);
  if(benefits.length||comparison.length){
    line('');line('Преимущества этой сборки',true);
    for(const benefit of benefits)line('• '+benefit);
    if(comparison.length){
      const delta=offer.total-baseTotal;
      if(index>0&&Number.isFinite(delta))line(delta===0?'Цена как у варианта 1':
        `На ${money(Math.abs(delta))} ${delta>0?'дороже':'дешевле'} варианта 1`,true);
      for(const benefit of comparison)line('• '+benefit);
    }
  }

  line('');line('Комплектация',true);
  for(const part of orderedQuoteParts(offer.parts)){
    const category=quoteCategories.get(part.category)||part.category;
    if(category)line('▪ '+category,true);
    line(part.name);
    const details=[];
    if(part.skuOver)details.push('Арт. '+part.skuOver);
    if(Number.isFinite(part.quantity))details.push(part.quantity+' шт.');
    if(Number.isFinite(part.price)){
      if(part.quantity>1&&Number.isInteger(part.price/part.quantity))details.push(money(part.price/part.quantity)+' за шт.');
      details.push('сумма '+money(part.price));
    }
    if(details.length)line(details.join(' · '));
    line('');
  }
  const options=caseAlternatives(offer);
  if(options.length){
    line('Варианты корпуса',true);
    for(const [i,option] of options.entries())
      line(`${i+1}. ${option.caseAppearance.name}${option.total>offer.total?' · доплата '+money(option.total-offer.total):''} · итог сборки ${money(option.total)}`);
    line('');
  }
  if(offer.assemblyFree)line('Сборка ПК — бесплатно');
  if(offer.warnings?.length){
    line('');line('Условия и ограничения',true);
    for(const warning of offer.warnings)line('• '+warning);
  }

  const branches=offer.pickupBranch?[offer.pickupBranch]:offer.pickupOptions||[];
  if(branches.length||day(offer.readyDate)||day(offer.arrivalDate)||Number.isInteger(offer.maxTransferBusinessDays)||Number.isInteger(offer.assemblyBusinessDays)){
    line('');line(intercity?'Сроки сборки и перемещения':'Сроки и получение',true);
  }
  for(const branch of branches){
    line(warehouseAddress(branch,organizationId)||'Адрес уточняется',true);
    if(day(branch.arrivalDate))line('Комплектующие — до '+day(branch.arrivalDate));
    if(day(branch.readyDate))line((intercity?'Готовность к отправке — ':'Ориентировочная готовность — ')+day(branch.readyDate),true);
    if(Number.isFinite(branch.total)&&branch.total!==offer.total)line('Итого в этом филиале — '+money(branch.total));
  }
  if(!branches.length&&day(offer.readyDate))line((intercity?'Готовность к отправке — ':'Ориентировочная готовность — ')+day(offer.readyDate),true);
  if(branches.length<=1){
    if(day(offer.arrivalDate)&&!day(branches[0]?.arrivalDate))line('Комплектующие — до '+day(offer.arrivalDate));
    if(Number.isInteger(offer.maxTransferBusinessDays))
      line(offer.maxTransferBusinessDays?'Перемещение — до '+offer.maxTransferBusinessDays+' раб. дн.':'Комплектующие в городе сборки');
  }
  if(offer.sameDayAssembly===true||offer.assemblyBusinessDays===0)line(zeroDayAssemblyText(offer));
  else if(Number.isInteger(offer.assemblyBusinessDays))line('Сборка — до '+offer.assemblyBusinessDays+' раб. дн. после поступления деталей');
  const escape=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const pages=[];let page='';
  for(const {value,bold} of lines){
    for(const chunk of value.match(/.{1,700}/gsu)||['']){
      const label=bold?'<b>'+escape(chunk)+'</b>':escape(chunk);
      if(page.length+label.length+1>4096){pages.push(page);page='';}
      page+=(page?'\n':'')+label;
    }
  }
  if(page)pages.push(page);
  return pages;
}
function reportTelegramFailure(error,traceId){
  console.warn(JSON.stringify({event:'telegram_build_notification_failed',traceId,
    status:error.telegramStatus,code:error.telegramCode,networkCode:error.telegramNetworkCode,reason:error.telegramReason||
      (error.name==='TimeoutError'?'timeout':error instanceof TypeError?'network_error':'delivery_failed')}));
}
async function sendResult(token,id,text,reply_markup){
  let response;
  for(let attempt=0;attempt<3;attempt++){
    try{
      response=await fetch('https://api.telegram.org/bot'+token+'/sendMessage',{method:'POST',redirect:'error',
        signal:AbortSignal.timeout(10000),headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:id,text,parse_mode:'HTML',reply_markup})});
      break;
    }catch(error){
      // A connection failure before the POST is sent is safe to retry.
      // A read timeout or reset may follow an accepted message.
      const cause=error.cause;
      const failures=cause?.errors||[cause];
      const beforeSend=cause?.code==='UND_ERR_CONNECT_TIMEOUT'||failures.every(e=>e?.syscall==='connect'&&
        ['ETIMEDOUT','ENETUNREACH','EHOSTUNREACH','ECONNREFUSED'].includes(e.code));
      if(!beforeSend||attempt===2){
        error.telegramNetworkCode=typeof cause?.code==='string'?cause.code:undefined;
        throw error;
      }
      await new Promise(resolve=>setTimeout(resolve,(attempt+1)*400));
    }
  }
  const data=await response.json().catch(()=>null);
  if(response.ok&&data?.ok===true)return;
  const description=String(data?.description||'').toLowerCase();
  const reason=[
    [/web_app|web app|button_url|button.*url/,'invalid_web_app_button'],
    [/parse entities|entity/,'invalid_message_format'],
    [/too long/,'message_too_long'],
    [/bot was blocked/,'bot_blocked'],
    [/chat not found/,'chat_not_found'],
    [/too many requests/,'rate_limited']
  ].find(([pattern])=>pattern.test(description))?.[1];
  throw Object.assign(Error('telegram_delivery_failed'),{
    telegramStatus:response.status,telegramCode:Number.isInteger(data?.error_code)?data.error_code:undefined,
    telegramReason:reason||'telegram_api_error'
  });
}
module.exports={createBuildNotifications,reportTelegramFailure};
