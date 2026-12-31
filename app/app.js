/* AI dialogue uses the local server. A ready build/payment requires verified product data. */
'use strict';
const icon = globalThis.corelabIcon;
const $ = selector => document.querySelector(selector);
const messages = $('#messages');
const form = $('#composer');
const input = $('#answer');
const touchInput = () => globalThis.matchMedia?.('(pointer: coarse)').matches === true;
function focusAnswer(){if(!touchInput())input.focus({preventScroll:true});}
function resizeAnswer(){
  if(!input.style||globalThis.CSS?.supports('field-sizing','content'))return;
  input.style.height='20px';
  input.style.height=`${Math.max(20,Math.min(input.scrollHeight,40))}px`;
}
let state;
let transcript=[];
let restoringChat=false;
let activeChoice=null;
let pendingProposalAction=null;
const messageActions=new Set();
let quoteActions=null;
let generation=0;
let busy=false;
let aiController;
const demoMode=new URLSearchParams(window.location.search).get('demo')==='1';
const catalogPreviewRequested=new URLSearchParams(window.location.search).get('no_ai')==='1';
let noAiMode=catalogPreviewRequested;
let dialogueReady=false,aiAvailable=!noAiMode,customerBuildQueue=false,aiFallbackReason=null,aiFallbackToken=null;
let organizationCities=null;
let intercityAssembly=null;
let statusPromise;
let calculationTrackingEnabled=false;
let catalogState=demoMode?'ready':'loading';
let welcomeStart;
let openingSavedCalculation=false;
let brandingReady=demoMode;
function updateWelcomeStart(){
  if(!welcomeStart||state?.step!=='welcome')return;
  const loading=catalogState==='loading';
  welcomeStart.disabled=openingSavedCalculation||!brandingReady||loading;
  welcomeStart.setAttribute('aria-busy',String(loading));
  welcomeStart.querySelector('strong').textContent=loading?'Загружаем каталог…':catalogState==='unavailable'?'Повторить загрузку':'Старт';
  welcomeStart.querySelector('small').hidden=catalogState!=='ready';
}
const money = value => new Intl.NumberFormat('ru-RU').format(value) + ' ₸';
function promotionText(promo){
  return promo.name+' · −'+promo.percent+'% от клубной цены до '+promotionDeadlineText(promo);
}
function promotionMarkup(promo){
  return promo?'<span class="budget-alert club-offer"><strong>'+escapeHTML(promotionText(promo))+'</strong><br>Без акции <s>'+money(promo.base)+'</s> · скидка уже учтена</span>':'';
}
function clubSavingsMarkup(pricing){
  const discount=pricing?.discount;
  return discount?` · скидка <strong>${discount.percent}</strong> · экономия <strong>${money(discount.amount)}</strong>`:'';
}
const stages = ['Знакомство', 'Ваши задачи', 'Пожелания', 'Обсуждение сборки', 'Получение и оплата'];
const escapeHTML = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const organizationId = (()=>{const value=Number(new URLSearchParams(window.location.search).get('organization_id')||1);return Number.isSafeInteger(value)&&value>0?value:1;})();
const apiUrl = path => `${path}?organization_id=${organizationId}`;
const appName='Over AI Конфигуратор ПК';
const savedTokenPattern=/^[a-f0-9]{32}\.[a-f0-9]{32}$/;
let organizationName = 'Магазин';
let welcomeHeadline = ['Ваши задачи.', 'Ваш характер.', 'Ваш компьютер.'];
let holiday=null, holidayTimer, holidayRequest=0;
function welcomeHeading(){
  const lines=holiday?['Новый год.', 'Новый компьютер.', organizationName]:welcomeHeadline;
  return lines.map((line,index)=>index===2?`<em>${escapeHTML(line)}</em>`:escapeHTML(line)).join('<br>');
}
function holidayBanner(){
  if(!holiday)return '';
  const end=escapeHTML(promotionDeadlineText(holiday));
  return `<div class="winter-offer"><strong>${escapeHTML(holiday.name)}</strong>
    <span>До ${end}</span><b>−${holiday.percent}%</b>
    <small>От клубной цены при полной оплате</small></div>`;
}
function applyHoliday(value,startsAt){
  clearTimeout(holidayTimer);
  const now=Date.now();
  holiday=value?.until*1000>now && typeof value.name==='string' && Number.isInteger(value.percent)
    && /^\d{4}-\d\d-\d\d$/.test(value.end)?value:null;
  document.documentElement.classList.toggle('new-year',!!holiday);
  const heading=$('#welcome-heading');
  if(heading)heading.innerHTML=welcomeHeading();
  const banner=$('#welcome-season');
  if(banner)banner.innerHTML=holidayBanner();
  if(!document.addEventListener||demoMode)return;
  const day=86400000, midnight=day-((now+5*3600000)%day);
  const boundary=holiday?holiday.until:startsAt;
  const delay=boundary*1000>now?Math.min(boundary*1000-now,midnight):midnight;
  holidayTimer=setTimeout(refreshHoliday,delay+50);
}
async function refreshHoliday(){
  const seq=++holidayRequest;
  if(holiday && Date.now()>=holiday.until*1000)applyHoliday(null);
  try{
    const response=await fetch(apiUrl('api/branding'),{cache:'no-store',signal:AbortSignal.timeout(6000)});
    if(!response.ok)throw new Error('branding_unavailable');
    const data=await response.json();
    if(seq===holidayRequest)applyHoliday(data.new_year,data.new_year_starts_at);
  }catch{
    if(seq===holidayRequest){
      clearTimeout(holidayTimer);
      holidayTimer=setTimeout(refreshHoliday,holiday?Math.max(0,Math.min(60000,holiday.until*1000-Date.now())):60000);
    }
  }
}
document.addEventListener?.('visibilitychange',()=>{
  if(!document.hidden && brandingReady && !demoMode)void refreshHoliday();
});
function showBrandName(name){
  document.documentElement.classList.toggle("over-header",organizationId===1 && name.toUpperCase()==="OVER");
  document.documentElement.classList.toggle('app-name-branding',name===appName);
  document.querySelectorAll('.brand-name').forEach(node=>{node.textContent=name;});
}
async function loadBranding(){
  const signal=AbortSignal.timeout(6000);
  try{
    const response=await fetch(apiUrl('api/branding'), {cache:'no-store',signal});
    if(!response.ok)throw new Error('branding_unavailable');
    const branding=await response.json();
    const name=branding.short_name?.trim()||branding.name?.trim()||'Магазин';
    organizationName=name==='pc_configurator'?appName:name;
    if(Array.isArray(branding.welcome_headline)&&branding.welcome_headline.length===3&&branding.welcome_headline.every(line=>typeof line==='string'&&line.trim())) welcomeHeadline=branding.welcome_headline;
    applyHoliday(branding.new_year,branding.new_year_starts_at);
    document.title=appName;
    const color=/^#[0-9a-fA-F]{6}$/.test(branding.primary_color)?branding.primary_color:'#ff416c';
    if(globalThis.corelabTheme)globalThis.corelabTheme.apply(color);
    else document.documentElement.style.setProperty('--accent',color);
    showBrandName(organizationName);
    document.querySelectorAll('.assistant-name').forEach(node=>{node.textContent=organizationName;});
    const logo=branding.logo_url?apiUrl('api/branding/logo'):null;
    if(logo){
      const image=new Image();
      image.onload=()=>{
        document.querySelectorAll('.brand-logo').forEach(node=>{node.src=logo;node.hidden=false;});
        document.documentElement.style.setProperty('--brand-logo',`url("${logo}")`);
        document.documentElement.classList.toggle('has-brand-logo',true);
        document.documentElement.classList.toggle('logo-loading',false);
      };
      image.onerror=()=>document.documentElement.classList.toggle('logo-loading',false);
      image.src=logo;
    }else document.documentElement.classList.toggle('logo-loading',false);
    $('.brand').setAttribute('aria-label',`${organizationName} — главная`);
  }catch{
    document.documentElement.classList.toggle('logo-loading',false);
    showBrandName(appName);
  }finally{
    brandingReady=true;
    const heading=$('#welcome-heading');
    if(heading)heading.innerHTML=welcomeHeading();
    globalThis.corelabTheme?.ready();
    updateWelcomeStart();
  }
}

const isIntercityDelivery=value=>value?.intercityDelivery===true||Boolean(value?.deliveryCity);

function pickupAddress(branch){
  return warehouseAddress(branch,organizationId);
}
function restoreWarehouseLabels(value){
  if(organizationId!==1)return value;
  const formerLabel=/\bOVER[ _-]+(?:PAV|ALP|AS|Павлодар|Алматы|Астана)(?![\p{L}\p{N}_])/giu;
  return value
    .replace(/(<strong>)OVER[ _-]+(?:PAV|ALP|AS|Павлодар|Алматы|Астана)<\/strong>, (.+?)\. Готовность:/giu,'$1$2</strong>. Готовность:')
    .replace(/\bOVER[ _-]+(?:PAV|ALP|AS|Павлодар|Алматы|Астана) · ([^<>]+?) · готовность/giu,'$1 · готовность')
    .replace(formerLabel,overPickupAddress);
}
function refreshBrief() {

  const stage = {welcome:0,intake:1,need:1,city:1,intercity:1,purpose:1,tasks:1,resolution:2,budget:2,cpu:2,proposal:3,deliverycity:4,delivery:4,pickup:4,payment:4,method:4,order:4,calculation:4,finished:4}[state.step];
  $('#progress').innerHTML = stages.map((label,index) => `<div class="step ${index===stage?'active':index<stage?'done':''}" ${index===stage?'aria-current="step"':''}><b>${index<stage?icon('check'):String(index+1).padStart(2,'0')}</b>${label}</div>`).join('');
  const delivery=isIntercityDelivery(state);
  const entries = [[delivery?'Город сборки':'Город',state.city],['Город доставки',state.deliveryCity],['Задачи',state.purpose],['Разрешение',state.partPreferences?.gamingResolution],['Бюджет',state.budget ? money(state.budget) : ''],['Процессор',state.cpu],['Платформа',state.partPreferences?.platformPreference],['Видеокарта от',state.graphicsPreference],[delivery?'Филиал сборки':'Получение',pickupAddress(state.currentBuild?.pickupBranch)],['Оплата',state.method]];
  $('#brief').innerHTML = entries.filter(([,value])=>value).map(([label,value])=>`<div><dt>${label}</dt><dd>${escapeHTML(value)}</dd></div>`).join('');
  saveChat();
}

function chatStorageKey(){return `corelab-chat-v1:${organizationId}:${demoMode?'demo':catalogPreviewRequested?'local':'ai'}`;}
function queuedBuildStorageKey(){return `corelab-pending-build:${organizationId}`;}
function telegramChatStorageKey(){
  const userId=window.Telegram?.WebApp?.initDataUnsafe?.user?.id;
  const alias=new URLSearchParams(window.location.search).get('bot');
  return telegramLaunch&&Number.isSafeInteger(userId)&&alias?`${chatStorageKey()}:${alias}:${userId}`:null;
}
function savedCalculationKey(){return `pc_configurator:last-calculation:${telegramChatStorageKey()||organizationId}`;}
function rememberCalculation(token){
  if(!savedTokenPattern.test(token||''))return;
  state.resumeToken=token;
  try{localStorage.setItem(savedCalculationKey(),token);}catch{}
}
function savedCalculationRequest(){
  return savedTokenPattern.test(state.resumeToken||'')?{preview:false,resumeToken:state.resumeToken}:null;
}
function journeyData(){
  if(!Number.isSafeInteger(state.journeyStartedAt))return;
  return {totalMs:Math.max(0,Date.now()-state.journeyStartedAt),firstOfferMs:state.firstOfferMs};
}
function calculationReference(){
  return state.calculationId?{calculationId:state.calculationId,calculationAttempt:state.calculationAttempt}:{};
}
function trackCalculationStep(step){
  if(!state.calculationId||state.calculationLastStep===step)return;
  state.calculationLastStep=step;
  state.calculationStepVersion=Math.max(Date.now(),(state.calculationStepVersion||0)+1);
  const body={action:'track_calculation_step',...calculationReference(),step,stepVersion:state.calculationStepVersion};
  void fetch(apiUrl('api/orders'),{method:'POST',headers:{'Content-Type':'application/json'},keepalive:true,
    body:JSON.stringify(body)}).catch(()=>{});
}
function saveChat(){
  if(restoringChat||!state)return;
  try{
    const snapshot=JSON.stringify({version:1,savedAt:Date.now(),state,transcript:transcript.slice(-160),
      choice:activeChoice,draft:input.value||(busy?[...transcript].reverse().find(row=>row.role==='user')?.text:'')||'',interrupted:busy});
    if(snapshot.length<1500000)sessionStorage.setItem(telegramChatStorageKey()||chatStorageKey(),snapshot);
  }catch{}
  try{
    const ticket=state.pendingBuild?.request?.customerQueue?state.pendingBuild:state.latestQueuedBuild;
    if(ticket?.request?.customerQueue){
      localStorage.setItem(queuedBuildStorageKey(),JSON.stringify(ticket));
    }
  }catch{}
  try{
    const key=telegramChatStorageKey();
    const snapshot=key&&sessionStorage.getItem(key);
    if(snapshot)localStorage.setItem(key,snapshot);
  }catch{}
}
function readChat(){
  try{
    const key=telegramChatStorageKey();
    let raw=sessionStorage.getItem(key||chatStorageKey())||sessionStorage.getItem(chatStorageKey());
    if(!raw&&key)raw=localStorage.getItem(key);
    if(!raw){
      const queuedRaw=localStorage.getItem(queuedBuildStorageKey());
      const ticket=queuedRaw&&queuedRaw.length<12000?JSON.parse(queuedRaw):null;
      const request=ticket?.request;
      if(request?.customerQueue===true&&request.buildEngine==='ai'&&
         /^[a-f0-9]{48}$/.test(request.sessionId||'')&&/^[a-f0-9]{48}$/.test(request.requestId||'')&&
         Number.isFinite(ticket.startedAt)&&Date.now()-ticket.startedAt<=86400000&&ticket.startedAt<=Date.now()){
        const {sessionId,city,purpose,tasks,budget,budgetPayment,cpu,graphicsPreference,partPreferences,intercityDelivery,deliveryCity,calculationId,calculationAttempt}=request;
        return {version:1,savedAt:Date.now(),state:{step:'proposal',sessionId,city,purpose,tasks,budget,budgetPayment,cpu,graphicsPreference,
          partPreferences,intercityDelivery,deliveryCity,calculationId,calculationAttempt,aiSelectionSent:true,pendingBuild:ticket,
          journeyStartedAt:ticket.journeyStartedAt,firstSelectionStartedAt:ticket.firstSelectionStartedAt},transcript:[]};
      }
      if(queuedRaw)localStorage.removeItem(queuedBuildStorageKey());
      return null;
    }
    if(raw.length>1500000)return null;
    const saved=JSON.parse(raw);
    if(Number.isFinite(saved.savedAt)&&Date.now()-saved.savedAt>86400000){
      sessionStorage.removeItem(key||chatStorageKey());
      if(key)localStorage.removeItem(key);
      return null;
    }
    if(saved.version!==1||!Number.isFinite(saved.savedAt)||saved.savedAt>Date.now()||
       !Array.isArray(saved.transcript)||saved.transcript.length>160||
       !['name','intake','city','intercity','purpose','tasks','resolution','budget','budget-payment','cpu','build-ready','proposal','deliverycity','delivery','pickup','payment','method','order','calculation','finished'].includes(saved.state?.step)||
       (saved.state.deliveryCity!==undefined&&typeof saved.state.deliveryCity!=='string'))return null;
    return saved;
  }catch{return null;}
}
// Stored markup is untrusted: keep formatting only, never scripts, attributes or controls.
function restoredMarkup(html){
  html=restoreWarehouseLabels(String(html));
  if(html.includes('class="proposal"'))html=html
    .replace(/<fieldset class="case-switch">[\s\S]*?<\/fieldset>/g,'')
    .replace(/<button\b([^>]*\bdata-offer="\d+"[^>]*)>([\s\S]*?)<\/button>/g,(_,attributes,label)=>
      '<div class="offer-option'+(attributes.includes('aria-pressed="true"')?' is-selected':'')+'">'+label+'</div>')
    .replace(/<p\b[^>]*>При выборе процессора учтён[\s\S]*?<\/p>/g,'')
    .replace(/На сборку потребуется ещё /g,'На сборку потребуется до ')
    .replace(/На сборку потребуется до (\d+) рабочих дня/g,'На сборку потребуется до $1 рабочих дней')
    .replace(/Доставка комплектующих — до 0 рабочих дней\./g,'Комплектующие в наличии.')
    .replace(/На сборку потребуется до 0 рабочих дней\./g,'Сборка — в день поступления комплектующих.')
    .replace(/<li>Несколько задач одновременно —[\s\S]*?<\/li>/g,'')
    .replace(/<li>Место для программ и файлов —[\s\S]*?<\/li>/g,'');
  const allowed=new Set(['p','br','strong','em','b','small','div','span','h1','h2','h3','h4','ul','li','a','details','summary']);
  let safe=html.split(/(<[^>]*>)/g).map(token=>{
    if(token.startsWith('<')){
      const match=/^<(\/?)\s*([a-z][a-z0-9]*)\b[^>]*>$/i.exec(token);
      if(!match||!allowed.has(match[2].toLowerCase()))return '';
      const tag=match[2].toLowerCase();
      if(match[1])return `</${tag}>`;
      let attributes='';
      const classMatch=/\bclass="([^"]*)"/i.exec(token);
      const classes=(classMatch?.[1]||'').split(/\s+/).filter(value=>
        ['proposal','pdf-share-heading','offer-switch','offer-option','is-selected','delivery-date-highlight','part','part-name',
          'part-details','total','note','muted','budget-alert','build-advantages','benefit-comparison','benefit-detail','demo-label'].includes(value));
      if(classes.length)attributes+=` class="${classes.join(' ')}"`;
      const href=/\bhref="([^"]*)"/i.exec(token)?.[1];
      if(tag==='a'&&href&&/^https:\/\//i.test(href))attributes+=` href="${escapeHTML(href.replace(/&amp;/g,'&'))}" target="_blank" rel="noopener noreferrer"`;
      return `<${tag}${attributes}>`;
    }
    return token.replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/gi,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }).join('');
  if(!safe.includes('class="proposal"'))return safe;
  safe=safe.replace(/(?:<div class="part"><span>[^<]*<\/span>[\s\S]*?<\/div>\s*)+/g,group=>{
    const rows=[...group.matchAll(/<div class="part"><span>([^<]*)<\/span>[\s\S]*?<\/div>/g)];
    return orderedQuoteParts(rows.map(m=>({
      category:m[1].replace(/&quot;/g,'"'),
      html:m[0].replace(/<small>([\s\S]*?)<br>([\s\S]*?)<\/small>/,
        '<span class="part-name">$1</span><small class="part-details">$2</small>')
    }))).map(r=>r.html).join('');
  });
  // Older transcripts store the rendered card, including its original section wrappers.
  const sections=/<div(?: class="build-advantages")?>\s*<h4>\s*(?:Почему выбрана эта сборка|Преимущества этой сборки)\s*[:?]?\s*<\/h4>\s*<ul>([\s\S]*?)<\/ul>\s*<\/div>/gi;
  const matches=[...safe.matchAll(sections)];
  if(!matches.length)return safe;
  const items=new Set(matches.flatMap(match=>match[1].match(/<li\b[^>]*>[\s\S]*?<\/li>/gi)||[])
    .map(item=>item.replace(/<(li|p|span)([^>]*)>([^<>]*)<\/\1>/gi,(_,tag,attributes,text)=>{
      const kept=benefitText(text);
      return kept?`<${tag}${attributes}>${kept}</${tag}>`:'';
    }))
    .filter(Boolean));
  return safe.replace(sections,(section,list,offset)=>offset===matches[0].index&&items.size
    ? '<div class="build-advantages"><h4>Преимущества этой сборки</h4><ul>'+[...items].join('')+'</ul></div>':'');
}
function restoreChat(saved){
  if(!saved)return;
  restoringChat=true;
  state=saved.state;if(state.catalogMode)noAiMode=true;
  transcript=saved.transcript.filter(row=>row&&
    (row.role==='user'&&typeof row.text==='string'||row.role==='assistant'&&typeof row.html==='string'));
  const step=state.step;
  const last=transcript.at(-1);
  if(step==='proposal'&&last?.role==='assistant'&&
    last.html==='<p>Расчёт остановлен до подтверждения сборки. Ваши условия сохранены.</p>')transcript.pop();
  if(step==='name'&&last?.role==='assistant'&&last.html.endsWith('<p>Как к Вам обращаться?</p>'))transcript.pop();
  if(['intake','city','intercity','purpose','cpu','build-ready','budget-payment','resolution','deliverycity','delivery'].includes(step)&&typeof saved.choice?.question==='string'){
    const suffix=`<p>${saved.choice.question}</p>`;
    if(last?.role==='assistant'&&last.html.endsWith(suffix)){
      last.html=last.html.slice(0,-suffix.length);if(!last.html)transcript.pop();
    }
  }
  activeChoice=null;messages.replaceChildren();
  for(const row of transcript){if(row.role==='user')user(restoreWarehouseLabels(row.text));else bot(restoredMarkup(row.html));}
  const hasOrderReceipt=state.step==='finished'&&Number.isSafeInteger(state.orderId)&&state.orderId>0&&
    (savedCalculationRequest()||/^[a-f0-9]{48}$/.test(state.sessionId)&&/^[a-f0-9]{48}$/.test(state.orderRequestId));
  if(!hasOrderReceipt&&!state.pendingBuild?.request?.customerQueue&&Date.now()-saved.savedAt>=3600000){
    state.sessionId=null;state.aiSelectionSent=false;
  }
  // A browser snapshot is a transcript, not proof of current prices or consent.
  const pending=state.pendingBuild;
  const resume=step==='proposal'&&pending?.request?.requestId&&pending.request.sessionId===state.sessionId&&
    Number.isFinite(pending.startedAt)&&pending.startedAt<=Date.now();
  if(hasOrderReceipt){
    showOrderReceipt();
  }else if(resume){
    void loadProposal(generation,pending.request.changeRequest,null,pending.startedAt,pending.request);
  }else if(step==='build-ready'){
    if(state.catalogFallbackReason&&!state.catalogMode)offerCatalogFallback(state.catalogFallbackReason,state.catalogFallbackJob);
    else showBuildReady();
  }else if(['order','calculation'].includes(step)&&state.sessionId&&state.currentBuild?.pickupBranch?.readyDate&&
    Array.isArray(state.currentBuild.parts)&&Date.parse(state.currentBuild.expiresAt)>Date.now()){
    // Restore the displayed offer only. Submission still revalidates the server quote.
    if(state.method||step==='calculation')finish(state.method==='Рассрочка Kaspi'?'В рассрочку':state.method,step==='calculation');
    else askPayment();
  }else if(['deliverycity','delivery'].includes(step)&&isIntercityDelivery(state)&&Date.parse(state.currentBuild?.expiresAt)>Date.now()){
    if(usesManagerDelivery()){
      state.step='proposal';
      offerCheckout();
    }else if(step==='delivery'&&state.deliveryCity)showDeliveryContact();else askDeliveryCity();
  }else if(['proposal','deliverycity','delivery','pickup','payment','method','order','calculation','finished'].includes(step)){
    state.step='proposal';state.currentBuild=null;delete state.payment;delete state.method;
    const followsCustomer=messages.lastElementChild?.className==='message user';
    choices('Переписка восстановлена. Проверим актуальные цены и наличие?', ['Обновить расчёт'],()=>{
      if(demoMode)showProposal();else void loadProposal();
    });
    noInput('Сначала восстановите расчёт.');
    if(step==='proposal'&&state.sessionId&&!demoMode&&!noAiMode)
      void restoreServerProposal(generation,buildCriteriaKey(),followsCustomer?messages.lastElementChild:null);
  }else if(step==='intake'||step==='name')askCity(true);
  else if(step==='city')askCity();
  else if(step==='intercity')askCity();
  else if(step==='purpose')choices(purposeQuestion,purposeOptions,choosePurpose);
  else if(step==='cpu')continueIntake();
  else if(step==='budget-payment')askBudgetPayment();
  else if(step==='resolution')askResolution();
  else if(step==='budget-confirm')askBudget();
  else if(step==='budget')textMode('Введите сумму в ₸','Например, 500 000 ₸',!canInterpretIntake());
  else if(step==='tasks'&&state.clarification&&last?.role==='assistant')clarificationButtons(messages.lastElementChild,state.clarification);
  else textMode('Напишите сообщение…','Продолжите обсуждение Ваших задач.');
  if(saved.interrupted&&!resume&&!hasOrderReceipt)bot('<p>Страница была обновлена во время запроса. При необходимости отправьте сообщение повторно.</p>');
  input.value=!resume&&!hasOrderReceipt&&step!=='name'&&typeof saved.draft==='string'?saved.draft.slice(0,2000):'';
  resizeAnswer();
  restoringChat=false;refreshBrief();scrollLatest();
}
function buildCriteriaKey(){return JSON.stringify({city:state.city,purpose:state.purpose,tasks:state.tasks||'',budget:state.budget||null,budgetPayment:state.budgetPayment||null,cpu:state.cpu||null,graphicsPreference:state.graphicsPreference||null,partPreferences:state.partPreferences||null,...(isIntercityDelivery(state)?{intercityDelivery:true}:{})});}
function isPartChange(text){return /замен|поменя|постав|установ|добав|дешев|подешев|эконом|сниз.{0,15}(?:цен|стоим)|уменьш.{0,15}(?:цен|стоим)|воздушн|сжо|жидкостн|тише|тихий|бесшумн|(?:больш|увелич).{0,25}(?:памят|озу|ram)|(?:памят|озу|ram).{0,25}(?:больш|увелич)|(?:\d{1,3}\s*(?:гб|gb).{0,25}(?:памят|озу|ram)|(?:памят|озу|ram).{0,25}\d{1,3}\s*(?:гб|gb))|(?:хочу|нужн).{0,50}(?:кулер|процессор|видеокарт|корпус|памят|озу|ram|ssd|hdd|жестк|вентилятор|блок питан)/i.test(text);}
function isPartCategory(text){return componentTypes(text).length>0;}
function isSsdCapacityChange(text){
  if(requestsLargerSsd(text))return true;
  return /^(?:постав(?:ь|ьте)|замени(?:те)?|поменя(?:й|йте)|установи(?:те)?)\s+(?:ssd|ссд)\s+(?:на\s+)?\d+\s*(?:тб|tb|гб|gb)[.!]?$/iu.test(text);
}
function isCatalogBuildChange(text){
  return splitPartChanges(text).every(clause=>isSsdCapacityChange(clause)||Boolean(catalogBuildChange(clause)));
}
let scrollFrame;
function scrollLatest(smooth=false) {
  const conversation=$('#conversation');
  cancelAnimationFrame(scrollFrame);
  scrollFrame=requestAnimationFrame(()=>{
    const reducedMotion=globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    conversation.scrollTo({top:conversation.scrollHeight,behavior:smooth&&!reducedMotion?'smooth':'instant'});
  });
}
function disableMessageActions(){
  for(const button of messageActions)button.disabled=true;
  messageActions.clear();
  quoteActions?.querySelectorAll('button').forEach(button=>{button.disabled=true;});
  quoteActions=null;
  activeChoice=null;
}
function consultationReply(reply,intent){
  if(organizationId!==1||!['upgrade','repair'].includes(intent))return reply;
  // Older responses may still invite customers to send details to the assistant.
  return reply.split(/(?<=[.!?])(?=\s)|(?=\n)/u).filter(sentence=>
    !/^\s*(?:если\s+(?:вы\s+)?(?:пришл[её]те|отправите|укажете|напишете)|пришлите|присылайте|отправьте|напишите|укажите|поделитесь|я помогу|помогу оценить)/iu.test(sentence)||
    /менеджер|консультант/iu.test(sentence)).join('').trim();
}
function managerContact(reply,intent){
  if(organizationId!==1||(!['repair','upgrade'].includes(intent)&&!/менеджер|консультант|связаться с магазином/iu.test(reply)))return '';
  const guidance=intent==='upgrade'
    ?'По вопросам модернизации ПК обратитесь к нашему менеджеру в WhatsApp. Отправьте ему список комплектующих или фото характеристик вашего ПК.'
    :intent==='repair'?'По вопросам ремонта и выезда мастера обратитесь к нашему менеджеру в WhatsApp.'
    :'По этому вопросу обратитесь к нашему менеджеру в WhatsApp.';
  const intro=/менеджер|консультант/iu.test(reply)?'':'<p>'+guidance+'</p>';
  return intro+'<p><a class="manager-whatsapp" href="https://wa.me/77710130020" target="_blank" rel="noopener noreferrer">Написать менеджеру в WhatsApp</a></p>';
}
function bot(html, pending=false) {
  disableMessageActions();
  if(!pending&&!restoringChat)transcript.push({role:'assistant',html});
  const separate=html.startsWith('<div class="proposal">');
  const previous=messages.lastElementChild;
  if(!pending&&!separate&&previous?.className==='message assistant'&&!previous.separateReply){
    previous.insertAdjacentHTML('beforeend',html);
    scrollLatest();
    return previous;
  }
  const box = document.createElement('article');
  box.separateReply=separate;
  box.className = `message assistant${pending?' is-pending':''}`;
  box.innerHTML = `<div class="assistant-label"><span class="assistant-icon">${icon('sparkles')}</span><span class="assistant-name">${escapeHTML(organizationName)}</span><span class="assistant-divider" aria-hidden="true">·</span><span class="assistant-role">${aiAvailable?'AI-помощник':'Помощник'}</span></div>${html}`;
  messages.append(box);
  scrollLatest(pending);
  return box;
}
function user(text) {
  disableMessageActions();
  if(!restoringChat)transcript.push({role:'user',text});
  const box = document.createElement('article');
  box.className = 'message user';
  const paragraph = document.createElement('p');
  paragraph.textContent = text;
  box.append(paragraph);
  messages.append(box);
}
function removeMessage(box) {
  if(typeof box.remove==='function'){box.remove();return;}
  const index=Array.from(messages.children||[]).indexOf(box);
  if(index>=0)messages.children.splice(index,1);
}
const chatMessageLimit=2000;
function textMode(placeholder, hint, numeric = false, preserveDraft = false, focusInput = true) {
  form.hidden = false;
  if(!preserveDraft)input.value = '';
  input.placeholder = placeholder;
  input.inputMode = numeric ? 'numeric' : 'text';
  input.maxLength = numeric ? 14 : chatMessageLimit;
  resizeAnswer();
  $('#input-hint').textContent = hint;
  if(focusInput&&!busy)focusAnswer();
}
function noInput(hint = 'Выберите подходящий вариант выше') {
  if(document.activeElement===input)input.blur();
  form.hidden = true;
  $('#input-hint').textContent = hint;
}
function askBudget(preface='',question='На какой бюджет Вы рассчитываете?') {
  state.step='budget';
  const box=bot(preface+`<p>${question}</p><p class="muted">Укажите сумму в тенге только на системный блок.</p>`);
  if(!demoMode&&!preface.includes('от '+money(minimumBuildBudget))){
    const btn=document.createElement('button');btn.type='button';btn.className='task-skip';btn.textContent='Подобрать по минимальной цене';
    btn.addEventListener('click',()=>{
      if(state.step!=='budget'||busy||btn.disabled)return;
      state.partPreferences={skus:{},...state.partPreferences,minimumCost:true};state.budget=null;
      user(btn.textContent);continueIntake();refreshBrief();
    });
    box.append(btn);messageActions.add(btn);
  }
  textMode('Введите сумму в ₸','Например, 500 000 ₸',!canInterpretIntake());
}
const minimumBuildBudget=100000;
function isBelowMinimumBudget(amount){
  return Number.isSafeInteger(amount)&&amount>0&&amount<minimumBuildBudget;
}
function askForMinimumBudget(amount){
  state.budget=null;
  delete state.pendingBudgetAmount;
  askBudget(`<p>Вы указали ${money(amount)}.</p>`,`Укажите бюджет на системный блок от ${money(minimumBuildBudget)}.`);
  refreshBrief();
}
function askResolution(preface=''){
  if(state.partPreferences?.gamingResolution||nextBuildQuestion(state)!=='resolution'){continueIntake(preface);return;}
  state.step='resolution';
  const options={'Full HD · 1080p':'1080p','QHD · 1440p':'1440p','4K · 2160p':'4K','Пока не знаю':'unknown'};
  choices('В каком разрешении планируете играть?', Object.keys(options),label=>{
    state.partPreferences={...(state.partPreferences||{coolerType:null,skus:{}}),gamingResolution:options[label]};
    continueIntake();
  },true,preface);
}
function pcAssemblyLoader(label='Подбираем комплектующие') {
  return `<div class="pc-loading" role="status" aria-label="${escapeHTML(label)}">
    <div class="pc-loading-scene" aria-hidden="true">
      <span class="pc-loading-case">${icon('pc-case')}</span>
      ${['cpu','memory-stick','gpu','hard-drive','fan'].map((name,index)=>`<span class="pc-loading-part pc-loading-part-${index}"><span>${icon(name)}</span></span>`).join('')}
    </div><span class="pc-loading-label" aria-hidden="true">${escapeHTML(label)}…</span>
  </div>`;
}
// Ordinary browser visits never load the Telegram bridge.
const telegramLaunch=Boolean(window.Telegram?.WebApp?.initData||new URLSearchParams((window.location.hash||'').slice(1)).has('tgWebAppData'));
let telegramReady;
let orderContactVersion=0;
if(telegramLaunch&&window.Telegram?.WebApp)window.Telegram.WebApp.ready?.();
else if(telegramLaunch){
  telegramReady=new Promise(resolve=>{
    const script=document.createElement('script');
    script.src='https://telegram.org/js/telegram-web-app.js';
    script.onload=()=>{
      const telegram=window.Telegram?.WebApp;
      telegram?.ready?.();
      resolve(telegram);
    };
    script.onerror=()=>resolve(null);
    document.head.append(script);
  });
}
function buildNotificationCard(waiting){
  const card=document.createElement('div');card.className='build-notice';
  card.innerHTML=`<div class="build-notice-copy"><strong>Уведомление в Telegram</strong><p>${telegramLaunch?'Проверяем возможность отправки в Telegram…':'Откройте Mini App из меню бота, чтобы получить расчёт в Telegram.'}</p></div><button type="button" disabled>Сообщить в Telegram <span aria-hidden="true">↗</span></button><small role="status"></small>`;
  waiting.append(card);
  return card;
}
async function offerBuildNotification(card,event){
  const telegram=window.Telegram?.WebApp||await telegramReady;
  const alias=new URLSearchParams(window.location.search).get('bot')||(event.botAliases?.length===1?event.botAliases[0]:'corelab');
  if(!card.isConnected||!telegramLaunch)return;
  if((!event.notificationTicket&&!event.jobIdentity)||!telegram?.initData||!event.botAliases?.includes(alias)||
      (!telegram.initDataUnsafe?.user?.allows_write_to_pm&&!telegram.isVersionAtLeast?.('6.9'))){
    card.querySelector('p').textContent='Для этого расчёта уведомления недоступны. Дождитесь результата здесь.';
    return;
  }
  card.querySelector('p').textContent='Пришлём в чат состав и цену каждого предложенного варианта.';
  const button=card.querySelector('button'),status=card.querySelector('small');
  button.disabled=false;
  button.onclick=async()=>{
    button.disabled=true;
    telegram.enableClosingConfirmation?.();
    try{
      status.textContent='Подтверждаем подписку. Дождитесь сообщения «Уведомление включено».';
      const allowed=telegram.initDataUnsafe?.user?.allows_write_to_pm||await new Promise(resolve=>telegram.requestWriteAccess(resolve));
      if(!allowed){status.textContent='Можно дождаться результата здесь.';button.disabled=false;return;}
      const response=await fetch(apiUrl(event.jobIdentity?'api/pc-build':'api/build-notification'),{method:'POST',keepalive:true,
        headers:{'Content-Type':'application/json',...(event.jobIdentity?{'X-Build-Job':'notify'}:{})},
        body:JSON.stringify({...event.jobIdentity,ticket:event.notificationTicket,initData:telegram.initData,alias})});
      if(!response.ok||!(await response.json()).subscribed)throw Error('subscription_failed');
      card.classList.add('subscribed');card.querySelector('strong').textContent='Уведомление включено';
      card.querySelector('p').textContent='Можно закрыть Mini App. Результат придёт в чат с ботом.';
      status.textContent='';
      button.hidden=true;
    }catch{status.textContent='Не удалось включить уведомление. Результат можно посмотреть здесь.';button.disabled=false;}
    finally{telegram.disableClosingConfirmation?.();}
  };
}
function showBuildProgress(waiting,event){
  if(event?.catalogFallback)showCatalogBuildStatus();
  const labels={provider_wait:'Запрос сохранён. Ждём доступный лимит ИИ',
    retry_wait:'Запрос сохранён. Продолжим расчёт автоматически',catalog_fallback:'Подбираем по каталогу без ИИ',service_pending:'Расчёт сохранён. Ожидаем доступности сервиса подбора',build_pending:'Расчёт сохранён. Восстанавливаем соединение',queued:'Расчёт в очереди. Ожидаем начала подбора',review_recovery:'Продолжаем сравнение выбранной сборки',reconnecting:'Связь прервалась. Продолжаем проверку сборки',inventory:'Проверяем каталог',planning:'Подбираем комплектующие',
    comparison:'Сравниваем варианты',compare:'Сравниваем варианты',audit:'Проверяем рекомендацию',verifying:'Проверяем наличие и стоимость',
    delivery_deadline:'Проверяем наличие к выбранной дате'};
  let label=Object.hasOwn(labels,event?.phase)?labels[event.phase]:null;if(!label)return;
  if(event.phase==='queued'&&Number.isInteger(event.position)&&event.position>0)
    label=`Место в очереди — ${event.position}${event.estimateMinutes>0?` · ожидание около ${event.estimateMinutes} мин`:''}`;
  waiting.querySelector('.pc-loading')?.setAttribute('aria-label',label);
  const text=waiting.querySelector('.pc-loading-label');if(text)text.textContent=label+'…';
}
// Add signed launch data only at the network boundary, never to saved drafts.
function clientPayload(request){
  const initData=window.Telegram?.WebApp?.initData;
  if(!initData)return JSON.stringify(request);
  return JSON.stringify({...request,telegramContext:{initData,alias:new URLSearchParams(window.location.search).get('bot')}});
}
async function sendDialogue(request,signal,pending){
  for(let attempt=0;;attempt++){
    const response=await fetch(apiUrl('api/chat'),{
      method:'POST',headers:{'Content-Type':'application/json'},signal,body:clientPayload(request)
    });
    const result=await response.json();
    const seconds=Number(response.headers?.get?.('Retry-After'))||3;
    if(attempt||response.status!==429||result.error!=='ai_rate_limited'||seconds>15||seconds<1)
      return {response,result};
    const label=pending.querySelector('.pc-loading-label');
    if(label)label.textContent='Повторим запрос через '+Math.ceil(seconds)+' с…';
    await new Promise(resolve=>setTimeout(resolve,Math.ceil(seconds)*1000));
    if(signal.aborted||state.pendingAI!==request)throw new DOMException('Aborted','AbortError');
    // The service records provider failures by ID. A rejected admission has no receipt.
    if(result.limitSource!=='client'&&request.requestId){
      request.requestId=Array.from(crypto.getRandomValues(new Uint8Array(24)),b=>b.toString(16).padStart(2,'0')).join('');
      saveChat();
    }
  }
}
let dialogueRetryButton;
function offerDialogueRetry(box,message,selection,stage,requestGeneration){
  dialogueRetryButton?.remove();
  const button=document.createElement('button');
  button.type='button';button.className='choice';button.textContent='Повторить запрос';
  button.addEventListener('click',()=>{
    if(button.disabled||busy||requestGeneration!==generation)return;
    if(input.value===message)input.value='';
    void aiTurn(message,selection,stage);
  });
  box.append(button);
  messageActions.add(button);
  dialogueRetryButton=button;
}
async function aiTurn(message, selection, stageOverride=null) {
  if(busy)return;
  dialogueRetryButton?.remove();
  let advanceToBuild=false;
  if(state.step==='proposal'&&!state.aiSelectionSent&&!selection)
    selection={budget:state.budget,cpu:state.cpu};
  const currentGeneration=generation,selectionStartedAt=Date.now();
  busy=true;input.readOnly=true;form.querySelector('button').disabled=true;
  $('#input-hint').textContent='AI-помощник отвечает…';
  const pending=bot(pcAssemblyLoader(customerBuildQueue&&stageOverride==='initial_build'?'Уточняем условия расчёта':
    state.step==='tasks'?'Готовим ответ':'Подбираем комплектующие'),true);
  if(stageOverride==='initial_build'&&!customerBuildQueue){
    buildNotificationCard(pending);
    scrollLatest(true);
  }
  const controller=new AbortController();aiController=controller;
  const timer=setTimeout(()=>controller.abort(),250000);
  try{
    const request=state.pendingAI?.message===message?state.pendingAI:{
      requestId:globalThis.crypto?.getRandomValues?Array.from(crypto.getRandomValues(new Uint8Array(24)),b=>b.toString(16).padStart(2,'0')).join(''):undefined,
      sessionId:state.sessionId,stage:stageOverride||(state.step==='tasks'?'tasks':'discussion'),message,
      profile:{city:state.city||null,purpose:state.purpose||null,tasks:state.tasks||'',budget:state.budget||null,cpu:state.cpu||null,graphicsPreference:state.graphicsPreference||null},
      ...(state.step==='tasks'?{intakeCities:organizationCities,intakeStep:state.intakeStep||'tasks'}:{}),
      partPreferences:state.partPreferences||null,selection,buildEngine:noAiMode?'local':'ai',
      ...(isIntercityDelivery(state)?{intercityDelivery:true}:{}),...(state.deliveryCity?{deliveryCity:state.deliveryCity}:{}),
      ...(stageOverride==='initial_build'&&state.catalogOnly?{catalogOnly:true}:{})};
    state.pendingAI=request;stageOverride=request.stage;selection=request.selection;saveChat();
    const {response,result}=await sendDialogue(request,controller.signal,pending);
    if(currentGeneration!==generation)return;
    if(!response.ok){
      const code=result.error||'ai_unavailable';
      if(result.catalogFallbackToken)state.catalogFallbackToken=result.catalogFallbackToken;
      if(!customerBuildQueue&&code==='ai_daily_limit'&&request.stage==='discussion'&&state.currentBuild&&isPartChange(message)){
        state.pendingAI=null;
        removeMessage(pending);
        state.catalogOnly=true;
        showDialogueConnection(false,'Дневной лимит');
        showCatalogBuildStatus();
        await loadProposal(currentGeneration,message);
        return;
      }
      if(code==='ai_output_limit')showDialogueConnection(true);
      else showDialogueConnection(false,code==='ai_rate_limited'?'Лимит запросов':'Диалог недоступен');
      if(code!=='request_in_progress')state.pendingAI=null;
      throw new Error(code);
    }
    showDialogueConnection(true);
    if(result.catalogFallback){
      state.catalogOnly=true;
      showCatalogBuildStatus();
    }
    state.pendingAI=null;
    removeMessage(pending);
    state.sessionId=result.sessionId;
    if(request.stage==='tasks'&&result.intent&&result.intent!=='build'){
      state.step='tasks';
      const answer=consultationReply(result.reply,result.intent);
      bot((answer?'<p>'+escapeHTML(answer).replace(/\n/g,'<br>')+'</p>':'')+managerContact(answer,result.intent));
      if(request.intakeStep!=='intake'){
        choices('Продолжить с сохранёнными ответами?',['Вернуться к подбору'],()=>{
          const step=request.intakeStep;
          delete state.intakeStep;
          if(step==='build-ready')showBuildReady();
          else if(step==='budget')askBudget();
          else if(step==='budget-payment')askBudgetPayment();
          else if(step==='tasks'&&state.tasks){
            state.step='tasks';
            textMode('Опишите задачи…','Продолжите обсуждение Ваших задач.');
          }else continueIntake();
        });
      }
      textMode('Напишите сообщение…','Можно продолжить разговор или попросить подобрать новый ПК.');
      return;
    }
    if(request.stage==='tasks'){
      delete state.intakeStep;
      collectIntake(message,true);
      if(!result.profile.tasks&&result.tasksClear&&state.tasks)result.profile.tasks=state.tasks;
      if(!result.profile.cpu&&state.cpu)result.profile.cpu=state.cpu;
      if(result.partPreferences)result.partPreferences={...state.partPreferences,...result.partPreferences};
    }
    if(selection)state.aiSelectionSent=true;
    if(state.step==='proposal'&&state.currentBuild&&result.action?.kind==='delivery_options'){
      await offerDeliveryDates(deliveryQuestion(message),currentGeneration,deliveryChangeRequest(message));
      return;
    }
    const profile=result.profile;
    if(request.stage==='tasks'){
      if(request.profile.purpose)profile.purpose=request.profile.purpose;
      const namedCity=parseBuildIntake(message,organizationCities||[]).city;
      profile.city=namedCity&&profile.city===namedCity?namedCity:request.profile.city||profile.city;
      if(!request.profile.city&&!organizationCities?.includes(profile.city))profile.city=null;
    }
    if(request.stage==='tasks'&&result.budgetPayment)state.budgetPayment=result.budgetPayment;
    Object.assign(state,profile);
    if(result.skippedTaskQuestions)state.skippedTaskQuestions=message;
    if(result.partPreferences)state.partPreferences=result.partPreferences;
    if(isBelowMinimumBudget(state.budget)){askForMinimumBudget(state.budget);return;}
    const replyHtml=`<p>${escapeHTML(result.reply).replace(/\n/g,'<br>')}</p>`+managerContact(result.reply,result.intent);
    const advanceFromTasks=state.step==='tasks'&&result.tasksClear;
    delete state.clarification;
    if(state.step==='tasks'&&!result.tasksClear&&result.clarification?.question){
      const details=result.clarification;
      const rest=result.reply.replace(details.question,'').trim();
      const question=details.video?'В каком разрешении вы снимаете видео?':details.question;
      const box=bot((rest?'<p>'+escapeHTML(rest)+'</p>':'')+managerContact(result.reply,result.intent)+
        '<p><strong>'+escapeHTML(question)+'</strong></p>');
      state.clarification=details;
      clarificationButtons(box,details);
      refreshBrief();
      return;
    }
    if(!advanceFromTasks&&!((stageOverride==='initial_build'||state.step==='proposal')&&
         ['rebuild','change_part'].includes(result.action?.kind)))
      bot(replyHtml);
    if(advanceFromTasks){
      advanceToBuild=nextBuildQuestion(state)==='build';
      if(!advanceToBuild)continueIntake(replyHtml);
    }
    else textMode('Напишите сообщение…',state.step==='tasks'?'Расскажите о Ваших задачах':'Можно уточнить задачи или изменить пожелания. Пересчитаю состав после ответа.',false,true);
    refreshBrief();
    if(stageOverride==='initial_build'){
      if(result.action?.kind!=='clarify'){
        if(customerBuildQueue)showBuildReady();
        else await loadProposal(currentGeneration,null,null,selectionStartedAt);
      }
    }else if(state.step==='proposal'&&(
      result.action?.kind==='rebuild'||result.action?.kind==='change_part'||
      buildCriteriaKey()!==state.buildCriteria))
      await loadProposal(currentGeneration,result.action?.kind==='change_part'?result.action.changeRequest:null,message,selectionStartedAt);
  }catch(error){
    if(currentGeneration!==generation)return;
    if(error.name==='AbortError'||error instanceof TypeError)showDialogueConnection(false,'Нет ответа');
    removeMessage(pending);
    if(error.message==='request_interrupted'||error.message==='request_in_progress'||
       (state.pendingAI&&(error.name==='AbortError'||error instanceof TypeError))){
      const box=bot('<p>Предыдущий запрос был прерван или ещё обрабатывается. Попробуйте повторить его через несколько секунд.</p>');
      offerDialogueRetry(box,message,selection,stageOverride,currentGeneration);
      textMode('Напишите сообщение…','Ваши пожелания сохранены.',false,true);
      if(!input.value)input.value=message;
      resizeAnswer();
      return;
    }
    if(['ai_not_configured','configuration_invalid','unsupported_provider','ai_auth_failed'].includes(error.message))
      aiAvailable=false;
    if(error.message==='session_expired'){state.sessionId=null;state.aiSelectionSent=false;}
    if(customerBuildQueue&&['ai_rate_limited','ai_daily_limit','ai_unavailable','ai_timeout','ai_not_configured','configuration_invalid','unsupported_provider','ai_auth_failed','ai_quota_exceeded'].includes(error.message)){
      if(state.step==='tasks'){collectIntake(message);state.tasks||=message;}
      offerCatalogFallback(error.message==='ai_quota_exceeded'?'ai_funds_exhausted':
        ['ai_rate_limited','ai_daily_limit'].includes(error.message)?'ai_temporarily_limited':'ai_provider_unavailable');
      return;
    }
    const descriptions={ai_invalid_response:'AI вернул некорректный ответ. Ваше сообщение сохранено — попробуйте отправить его повторно.',ai_not_configured:'AI выключен или не настроен на сервере. Обратитесь к администратору.',configuration_invalid:'Настройки AI на сервере требуют исправления.',unsupported_provider:'Этот провайдер пока не подключён.',ai_auth_failed:'Не удалось авторизоваться у провайдера AI. Проверьте серверный ключ.',ai_quota_exceeded:'AI сейчас недоступен. Обратитесь к консультанту магазина.',ai_timeout:'AI не успел ответить. Ваше сообщение сохранено — попробуйте отправить его ещё раз.',ai_rate_limited:'Достигнут лимит запросов к AI. Попробуйте позже.',request_in_progress:'Предыдущий запрос ещё обрабатывается. Попробуйте через несколько секунд.',session_expired:'Сессия завершилась. Начните диалог заново.',conversation_limit:'Достигнут лимит этого диалога. Начните новый.',ai_refusal:'Не удалось обработать этот запрос. Попробуйте переформулировать его.'};
    descriptions.ai_output_limit='ИИ не завершил ответ. Ваше сообщение осталось в поле ввода.';
    const box=bot(`<p>${descriptions[error.message]||'Не удалось получить ответ AI. Сообщение можно отправить повторно.'}</p>`);
    if(!['session_expired','conversation_limit','ai_refusal','ai_not_configured','configuration_invalid','unsupported_provider','ai_auth_failed','ai_quota_exceeded'].includes(error.message))
      offerDialogueRetry(box,message,selection,stageOverride,currentGeneration);
    textMode('Напишите сообщение…','Ответ не получен. Можно отправить сообщение повторно.',false,true);
    if(!input.value)input.value=message;
    resizeAnswer();
    if(state.step==='tasks'||stageOverride==='initial_build')return;
    if(state.step==='proposal'&&state.currentBuild&&stageOverride!=='initial_build')
      bot('<p class="muted">Пожелание не применено. Предыдущее предложение остаётся без изменений.</p>');
  }finally{
    clearTimeout(timer);
    if(currentGeneration===generation){
      busy=false;input.readOnly=false;form.querySelector('button').disabled=false;focusAnswer();
      saveChat();
      if(advanceToBuild)continueIntake();
    }
  }
}
async function explainFailedChange(requestGeneration,message){
  if(!aiAvailable||!state.sessionId||requestGeneration!==generation)return false;
  const pending=bot(pcAssemblyLoader('Проверяем Ваше пожелание'),true);
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),15000);
  try{
    const response=await fetch(apiUrl('api/chat'),{method:'POST',headers:{'Content-Type':'application/json'},
      signal:controller.signal,
      body:JSON.stringify({sessionId:state.sessionId,stage:'build_feedback',message,
        partPreferences:state.partPreferences||null})});
    const result=await response.json();
    if(requestGeneration!==generation)return true;
    removeMessage(pending);
    if(!response.ok||!result.reply)return false;
    bot(`<p>${escapeHTML(result.reply).replace(/\n/g,'<br>')}</p><p class="muted">Предыдущее предложение остаётся без изменений.</p>`);
    textMode('Уточните пожелание…','Расскажите, какого результата Вы хотите добиться.');
    return true;
  }catch{
    if(requestGeneration===generation)removeMessage(pending);
    return false;
  }finally{clearTimeout(timer);}
}
async function readBuildResponse(response,onProgress=()=>{},onActivity=()=>{}){
  if(!response.headers?.get('content-type')?.includes('application/x-ndjson'))
    return {status:response.status??(response.ok?200:422),data:await response.json()};
  if(!response.body?.getReader)throw new Error('invalid_build_response');
  const reader=response.body.getReader();
  const decoder=new TextDecoder();
  let buffer='';let final=null;
  while(true){
    const {done,value}=await reader.read();
    if(value?.length)onActivity();
    buffer+=decoder.decode(value||new Uint8Array(),{stream:!done});
    const lines=buffer.split('\n');buffer=lines.pop();
    for(const line of lines){
      if(!line.trim())continue;
      const event=JSON.parse(line);
      if(event.type==='progress')onProgress(event);
      if(event.type==='result')final=event;
    }
    if(done)break;
  }
  if(!final||!Number.isInteger(final.status))throw new Error('invalid_build_response');
  return {status:final.status,data:final.payload};
}
function showUnavailableProposal(changeRequest,error,reasons){
  const reason=error==='build_queue_full'?'Очередь заполнена. Ваши условия сохранены, можно повторить отправку чуть позже.':
    error==='build_queue_expired'?'Время ожидания истекло. Отправьте расчёт повторно с сохранёнными условиями.':
    error==='build_timeout'?'Не успели завершить подбор. Попробуйте повторить расчёт.':
    error==='build_rate_limited'?'Слишком много расчётов за короткое время. Подождите немного и повторите.':
    error==='build_client_busy'?'С этого подключения уже идут два расчёта. Дождитесь завершения одного из них.':
    error==='catalog_fallback_no_build'?'По каталогу не удалось подтвердить сборку на этих условиях.':
    error==='ai_audit_incomplete'?'Не удалось проверить сборку по Вашим пожеланиям.':
    error==='ai_response_lost'?'Связь прервалась до завершения проверки сборки.':
    error==='ai_review_request_failed'?'Сервис подбора не смог завершить проверку сборки.':
    noAiMode&&error==='build_request_interrupted'?'Сервер не нашёл сохранённый расчёт.':
    changeRequest&&state.currentBuild?'Замену проверить не удалось. Предыдущая сборка доступна в чате.':
    'Не удалось завершить подбор комплектующих.';
  const details=noAiMode&&error==='needs_review'&&Array.isArray(reasons)&&reasons.length
    ?`<ul>${reasons.slice(0,3).map(item=>`<li>${escapeHTML(item)}</li>`).join('')}</ul>`:'';
  const failedGeneration=generation,criteria=buildCriteriaKey();
  choices(reason+' Ваши условия сохранены.', ['Повторить расчёт'],()=>{
    if(busy||generation!==failedGeneration||state.step!=='proposal'||buildCriteriaKey()!==criteria)return;
    if(!state.sessionId&&aiAvailable)void aiTurn(state.cpu,{budget:state.budget,cpu:state.cpu},'initial_build');
    else void loadProposal(generation,changeRequest);
  },false,details);
  textMode('Уточнить пожелания…','Можно повторить расчёт с теми же условиями или написать, что изменить.');
}
function showBudgetIssue(budget,priceFloor){
  state.budget=null;
  state.currentBuild=null;
  delete state.unfinishedBuild;
  const floor=Number.isFinite(priceFloor)
    ?`<p>Даже базовый набор деталей по каталогу стоит от ${money(priceFloor)}. Совместимая сборка может стоить дороже.</p>`:'';
  askBudget(`<p>Игровая сборка не укладывается в бюджет ${money(budget)}.</p>${floor}`,'Введите новый бюджет, чтобы продолжить.');
  refreshBrief();
}
async function restoreServerProposal(currentGeneration,criteria,refreshNotice){
  const choice=activeChoice;
  try{
    const response=await fetch(apiUrl('api/pc-build'),{method:'POST',headers:{'Content-Type':'application/json','X-Build-Saved':'1'},
      body:JSON.stringify({sessionId:state.sessionId,...JSON.parse(criteria)})});
    if(!response.ok&&response.status!==422)return;
    const data=await response.json();
    if(busy||currentGeneration!==generation||activeChoice!==choice||state.step!=='proposal'||criteria!==buildCriteriaKey())return;
    if(data.error==='budget_too_low'){
      if(refreshNotice){
        removeMessage(refreshNotice);
        if(transcript.at(-1)?.html===`<p>${choice.question}</p>`)transcript.pop();
      }
      showBudgetIssue(state.budget,data.priceFloor);
    }else if(response.ok&&data.build)await loadProposal(currentGeneration,null,null,Date.now(),null,data);
  }catch{/* The refresh action remains available when there is no saved quote. */}
}
// Older saved offers store the audited sentence at the end of both descriptions,
// following different server-generated comparison text.
function savedTradeoff(primaryText, alternativeText){
  const sentences=text=>(text||'').trim().split(/(?<=[.!?])\s+(?=[А-ЯЁA-Z])/u);
  const left=sentences(primaryText),right=sentences(alternativeText),shared=[];
  while(left.length&&right.length&&left.at(-1)===right.at(-1)){
    shared.unshift(left.pop());right.pop();
  }
  return shared.join(' ').trim();
}
function readinessBenefits(offers,index){
  const current=offers[index],points=[];
  const byBranch=new Set(offers.flatMap(o=>(o.pickupOptions||[]).map(b=>b.code))).size>1;
  const branches=byBranch?(current.pickupOptions||[]):[null];
  for(const branch of branches){
    const date=o=>branch?o.pickupOptions?.find(b=>b.code===branch.code)?.readyDate:o.readyDate;
    const own=date(current);
    if(!own)continue;
    const groups=new Map();
    offers.forEach((offer,i)=>{
      const other=date(offer);
      if(!other||other===own)return;
      if(!groups.has(other))groups.set(other,[]);
      groups.get(other).push(i+1);
    });
    const address=pickupAddress(branch);
    if(!groups.size||branch&&!address)continue;
    const format=d=>d.split('-').reverse().join('.');
    const comparisons=[...groups].map(([d,ids])=>(ids.length===1?'вариант ':'варианты ')+ids.join(' и ')+' — '+format(d));
    points.push('Ориентировочная готовность'+(address?' ('+address+')':'')+' — '+format(own)+'. '+comparisons.join(', ').replace(/^в/, 'В')+'.');
  }
  return points;
}
function benefitText(value){
  if(typeof value!=='string')return '';
  const volume=/(?:^|[^\p{L}\p{N}])\d+(?:[.,]\d+)?\s*(?:ГБ|ТБ|GB|TB)(?![\p{L}\p{N}]|\s*\/)|объ[её]м\p{L}*\s+(?:ОЗУ|видеопамят\p{L}*|памят\p{L}*|SSD|накопител\p{L}*)/iu;
  const usbCount=/(?:порт|разъ[её]м)\p{L}*\s+USB[ -]?4\s*[:—–-]?\s*\d+|(?:\d+|один|два|три|четыре)\s+(?:порт|разъ[её]м)\p{L}*\s+USB[ -]?4\b/iu;
  const dimmSlots=/(?:свободн|незанят)\p{L}*\s+(?:\d+\s+)?(?:слот|разъ[её]м)\p{L}*[^.!?]*(?:ОЗУ|памят|DIMM)/iu;
  const bundledFans=/вентиляторы уже в комплекте|базовое охлаждение корпуса не нужно покупать отдельно/iu;
  return comparableBenefitText(value).split(/(?<=[.!?])\s+(?=[\p{Lu}\d])/u)
    .filter(sentence=>!volume.test(sentence)&&!usbCount.test(sentence)&&!dimmSlots.test(sentence)&&!bundledFans.test(sentence)).join(' ').trim();
}
function offerSwitchLabel(offer,index,primary){
  const labels={upgrade:'Для основных задач',earliest:'Самая ранняя выдача',performance:'Мощнее для игр'};
  const label=offer.optionalBudget?'С доплатой до '+money(offer.optionalBudget):labels[offer.offerRole]||('Вариант '+(index+1));
  const date=offer.offerRole&&offer.readyDate?formatDeliveryDate(offer.readyDate):'';
  let difference='';
  if(offer.optionalBudget||offer.offerRole==='performance'||offer.offerRole==='upgrade'){
    const amount=offer.total-primary.total;
    const dateDelta=offer.readyDate&&primary.readyDate
      ?Math.round((Date.parse(offer.readyDate)-Date.parse(primary.readyDate))/86400000):null;
    const price=amount>0?'+'+money(amount):amount<0?'−'+money(-amount):'Та же цена';
    const timing=dateDelta===0?'в тот же день':Number.isFinite(dateDelta)
      ?'на '+Math.abs(dateDelta)+' календ. дн. '+(dateDelta>0?'позже':'раньше'):'';
    difference='<span>'+escapeHTML([price,timing].filter(Boolean).join(' · '))+'</span>';
  }
  return '<span>'+escapeHTML(label)+'</span><strong>'+money(offer.total)+'</strong>'+
    (date?'<span>'+escapeHTML(date)+'</span>':'')+difference;
}
function benefitHeading(text){
  if(/SSD|NVMe|накопител|чтении крупных/i.test(text))return 'Работа с файлами';
  if(/XMP|EXPO|BIOS/i.test(text))return 'Настройка памяти';
  if(/Wi-Fi/i.test(text))return 'Подключение без кабеля';
  if(/локальной сети/i.test(text))return 'Передача файлов по сети';
  if(/80 PLUS|энергоэффектив/i.test(text))return 'Эффективность питания';
  if(/задержк|тайминг/i.test(text))return 'Сравнение памяти';
  return 'Почему выбрали эти детали';
}
function upgradeFor(build,original){
  if(!build||build.overBudget||build.minimumEstimate||!(build.total<=build.budget)||
    !build.readyDate||!(Date.parse(build.expiresAt)>Date.now()))return null;
  const eligible=u=>u?.total>0&&u.total<=build.budget&&u.readyDate&&u.readyDate<=build.readyDate;
  const next=build.suggestedUpgrade;
  if(eligible(next)&&build.parts.some(p=>p.skuOver===next.from))return next;
  if(build===original){
    const box=original.caseOptions?.find(o=>o.caseUpgradeBenefits?.length&&o.caseAppearance?.sku&&
      eligible(o)&&o.total>build.total&&o.warnings?.every(w=>build.warnings?.includes(w)));
    if(box)return {name:box.caseAppearance.name,caseSku:box.caseAppearance.sku,reason:box.caseUpgradeBenefits.join('. '),total:box.total};
  }
  return null;
}
function upgradeMarkup(build,original){
  const option=upgradeFor(build,original);
  if(!option)return '';
  const delta=Math.round((option.total-build.total)*100)/100;
  const change=delta>0?'Доплата '+money(delta):delta<0?'Экономия '+money(-delta):'Без доплаты';
  const action=option.caseSku?'data-case-sku="'+escapeHTML(option.caseSku)+'"':'data-upgrade="part"';
  const current=build.parts.find(p=>option.caseSku?p.category==='Корпуса':p.skuOver===option.from);
  const previous=current?'<small>Сейчас · '+escapeHTML(current.name)+(current.quantity>1?' × '+current.quantity:'')+'</small>':'';
  return '<section class="proposal-upgrade"><h4>Что можно улучшить в рамках Вашего бюджета</h4>'+
    previous+'<strong>Замена · '+escapeHTML(option.name)+(option.quantity>1?' × '+option.quantity:'')+'</strong>'+
    '<p>'+escapeHTML(option.reason)+'</p><div>'+change+' · Срок не увеличится</div>'+
    '<div class="upgrade-action"><strong>Итого '+money(option.total)+'</strong><button type="button" '+action+'>Заменить</button></div></section>';
}
function offerBenefits(offers,index,readiness=readinessBenefits(offers,index),compare=true){
  const build=offers[index],main=offers[0];
  const comparisons=[];
  for(let i=1;i<offers.length;i++){
    if(index!==0&&i!==index)continue;
    const alternate=offers[i];
    const benefit=benefitText(alternate.catalogTradeoff||(compare&&
      (alternate.customerTradeoff||savedTradeoff(main.choiceExplanation?.split('\n')[i-1],alternate.choiceExplanation))));
    if(!benefit)continue;
    const delta=alternate.total-main.total;
    if(!Number.isFinite(delta))continue;
    const price=delta>0?'доплата '+money(delta):delta<0?'экономия '+money(-delta):'та же цена';
    const heading=index===0?`Вариант ${i+1} · ${price}`:delta===0?'Цена как у варианта 1':
      `На ${money(Math.abs(delta))} ${delta>0?'дороже':'дешевле'} варианта 1`;
    comparisons.push(`<li class="benefit-comparison"><strong>${escapeHTML(heading)}</strong><span>${escapeHTML(benefit)}</span></li>`);
  }
  const facts=uniqueBenefitPoints((build.advantages||[]).map(benefitText));
  const legacy=!facts.length&&!comparisons.length&&compare?(build.choiceExplanation||'').split(/\n+/).map(benefitText):[];
  const advice=build.consultantPoints||[];
  const titles=new Map(advice.map(p=>[p.text,p.title]));
  const mainPoints=uniqueBenefitPoints([...titles.keys(),...(build.choiceSummary||'').split(/\n+/).map(benefitText),
    build.suggestedUpgrade?.comparison?null:benefitText(build.memoryTradeoff)].filter(Boolean));
  const points=uniqueBenefitPoints([...mainPoints,...facts,...legacy]);
  const limit=build.consultantPoints?5:Math.max(4,mainPoints.length+2);
  const short=points.slice(0,limit);
  const cooling=(build.coolingRecommendations||[]).map(value=>{
    const text=benefitText(value);
    if(/[.!?]$/.test(text))return text;
    // Older saved offers may end mid-sentence at the model's length limit.
    return text.replace(/[^.!?]*$/u,'').trim()||text;
  });
  const technical=uniqueBenefitPoints([...points,...cooling,
    ...(build.suggestedUpgrade?.comparison?[build.suggestedUpgrade.comparison]:[])]).slice(short.length);
  const line=text=>`<li>${escapeHTML(text)}</li>`;
  const personal=text=>'<li class="consultant-point"><strong>'+escapeHTML(titles.get(text)||benefitHeading(text))+'</strong>'+escapeHTML(text)+'</li>';
  const items=[...short.map(build.consultantPoints?personal:line),...comparisons,...uniqueBenefitPoints(readiness).map(line)];
  const game=build.gameBenchmark||build.performanceEvidence?.gameBenchmark;
  if(game?.source==='Tom’s Hardware'&&Number.isFinite(game.averageFps)&&/^https:\/\/www\.tomshardware\.com\//.test(game.url)){
    const fps=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:1}).format(game.averageFps);
    items.push(`<li class="benefit-detail"><details><summary>Тест видеокарты · ${escapeHTML(game.title)} ${escapeHTML(game.resolution)}</summary><p>${fps} FPS в среднем на высоких настройках со стендовым ${escapeHTML(game.testCpu)}. FPS этой сборки зависит от процессора и настроек. <a href="${escapeHTML(game.url)}" target="_blank" rel="noopener noreferrer">Tom’s Hardware</a></p></details></li>`);
  }
  if(technical.length)items.push('<li class="benefit-detail"><details><summary>Технические детали</summary>'+
    technical.map(text=>`<p>${escapeHTML(text)}</p>`).join('')+'</details></li>');
  const title=build.consultantPoints?'Что Вы получаете за свои деньги':'Преимущества этой сборки';
  return items.length?'<div class="build-advantages"><h4>'+title+'</h4><ul>'+items.join('')+'</ul></div>':'';
}
function caseChoicesMarkup(original,selected){
  const meta=selected.caseAppearance;
  const replacements=original.caseOptions||[];
  if(!meta)return '';
  const labels={mesh:'Сетчатый',panoramic:'Панорамный',vented:'С вентиляционными секциями',combined:'С комбинированной передней панелью'};
  const type=box=>box.frontPanel==='Комбинированная'?labels.combined:
    box.label||labels[box.kind]||(box.frontPanel==='Сплошная'?'Со сплошной панелью':null);
  const buttons=replacements.length?[original,...replacements].map(option=>{
    const box=option.caseAppearance;
    const benefits=option.caseUpgradeBenefits;
    const upgrade=Array.isArray(benefits)&&benefits.length>0;
    const label=upgrade?'Корпус получше':type(box)||'Исходный';
    const active=box.sku===meta.sku;
    const delta=option.total-original.total;
    const price=delta===0?(option===original?'Исходная цена':'Та же цена'):
      (delta>0?'Доплата ':'Экономия ')+money(Math.abs(delta));
    const excess=option.total-(original.effectiveBudget??original.budget);
    const [width,,depth]=box.dimensions||[];
    const footprint=width&&depth?`<small>На столе ${Number(width)} × ${Number(depth)} мм</small>`:'';
    const details=upgrade?`<small>${escapeHTML(benefits.join(' · '))}</small>`:'';
    return `<button type="button"${upgrade?' class="case-switch-upgrade"':''} data-case-sku="${escapeHTML(box.sku)}" aria-pressed="${active}"><strong>${escapeHTML(box.name||label)}</strong><small>${escapeHTML(label)} · ${price}${upgrade?' · Срок тот же':''}</small><strong>Итого ${money(option.total)}</strong>${excess>0?'<small>Выше бюджета на '+money(excess)+'</small>':''}${footprint}${details}</button>`;
  }).join(''):'';
  const dimensions=meta.dimensions?.length===3?` · ${meta.dimensions.map(escapeHTML).join(' × ')} мм (Ш × В × Г)`:'';
  const installed=installedCaseFans(meta);
  const fans=installed?`<span>Штатные вентиляторы · ${escapeHTML(installed)}</span>`:'';
  const ready=selected.readyDate?`<span>Ориентир готовности · ${escapeHTML(selected.readyDate.split('-').reverse().join('.'))}</span>`:'';
  const legend=meta.matchesRequestedStyle?'Панорамный корпус с ARGB':'Вид корпуса';
  const label=!buttons&&!meta.matchesRequestedStyle&&type(meta);
  return `<fieldset class="case-switch"><legend>${legend}</legend>${buttons?'<div class="case-switch-options">'+buttons+'</div>':''}<div class="case-switch-summary" aria-live="polite"><strong>${escapeHTML(meta.name)}</strong>${label?`<span>${escapeHTML(label)}</span>`:''}<span>${money(selected.total)}${dimensions}</span>${fans}${ready}</div></fieldset>`;
}
const deliveryDateFormat=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',timeZone:'UTC'});
const formatDeliveryDate=date=>deliveryDateFormat.format(new Date(date+'T00:00:00Z'));
const quoteLocalDate=new Intl.DateTimeFormat('sv-SE',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'Asia/Almaty'});
const workingDays=days=>`${days} ${days%10===1&&days%100!==11?'рабочего дня':'рабочих дней'}`;
function assemblyTiming(build,intercity=false){
  const days=build.assemblyBusinessDays??2;
  if(days===0||build.sameDayAssembly===true){
    const ready=build.pickupBranch?.readyDate||build.readyDate;
    if(ready?ready===quoteLocalDate.format(new Date()):build.maxTransferBusinessDays===0||build.sameDayAssembly===true)
      return 'Сборка — сегодня.';
    if(ready&&build.maxTransferBusinessDays===0)return `Сборка — ${formatDeliveryDate(ready)}.`;
    return 'Сборка — в день поступления комплектующих.';
  }
  return intercity?`Сборка — до ${workingDays(days)} после поступления деталей.`:`На сборку потребуется до ${workingDays(days)}.`;
}
function transferTiming(build,intercity=false){
  if(build.arrivalDeferred&&build.arrivalDate)return `Ожидаем комплектующие ${formatDeliveryDate(build.arrivalDate)}.`;
  const days=build.maxTransferBusinessDays;
  if(days===0)return intercity?'Все комплектующие есть в филиале.':'Комплектующие в наличии.';
  if(!Number.isInteger(days))return '';
  const label=intercity?'Перемещение комплектующих':'Доставка комплектующих';
  return `${label} — до ${workingDays(days)}.`;
}
const deliveryDateMarkup=(date,label='Ориентир готовности')=>date
  ?`<div class="delivery-date-highlight"><span>${label}</span><strong>${formatDeliveryDate(date)}</strong></div>`:'';

async function offerDeliveryDates(requested,currentGeneration=generation,changeRequest=null){
  const source=state.currentBuild;
  if(isIntercityDelivery(state)){
    const ready=source?.readyDate;
    const terms=usesManagerDelivery()?managerDeliveryTerms:'Срок и стоимость доставки уточнит продавец.';
    bot(`<p>${ready?`Ориентир готовности к отправке — ${formatDeliveryDate(ready)}. `:''}${terms}</p>`);
    return;
  }
  const ownsBusy=!busy;
  if(ownsBusy)busy=true;
  const waiting=bot('<p>Проверяю возможные сроки готовности…</p>',true);
  try{
    const response=await fetch(apiUrl('api/pc-build'),{method:'POST',
      headers:{'Content-Type':'application/json','X-Build-Delivery-Dates':'1'},
      signal:AbortSignal.timeout(15000),
      body:JSON.stringify({sessionId:state.sessionId,variantQuoteDate:state.variantQuoteDate})});
    if(currentGeneration!==generation||source!==state.currentBuild)return;
    if(response.status===409){
      bot('<p>Срок действия расчёта истёк. Обновите предложение, чтобы проверить сроки.</p>');
      return;
    }
    if(!response.ok)throw Error('delivery_dates_unavailable');
    const {dates,today,tomorrow}=await response.json();
    if(currentGeneration!==generation||source!==state.currentBuild)return;
    removeMessage(waiting);
    const deadline=resolveDeliveryDate(requested,today,tomorrow);
    if(deadline){
      await loadProposal(currentGeneration,changeRequest,null,Date.now(),null,null,deadline);
      return;
    }
    if(requested&&requested!=='dates')bot('<p>Уточните дату готовности или выберите подходящую дату ниже.</p>');
    if(!dates.length){bot('<p>В каталоге пока нет подтверждённых сроков получения в Вашем городе.</p>');return;}
    const box=bot('<p>К какой дате нужна сборка? Проверю наличие в Вашем городе и подберу в пределах Вашего бюджета.</p>');
    const group=document.createElement('div');group.className='choices delivery-options';
    for(const option of dates){
      const button=document.createElement('button');
      button.type='button';button.className='choice';
      button.textContent=option.label?`${option.label} · ${formatDeliveryDate(option.date)}`:`До ${formatDeliveryDate(option.date)}`;
      button.addEventListener('click',()=>{
        if(button.disabled||busy||currentGeneration!==generation||state.step!=='proposal'||source!==state.currentBuild)return;
        user(button.textContent);
        void loadProposal(currentGeneration,changeRequest,null,Date.now(),null,null,option.date);
      });
      messageActions.add(button);
      group.append(button);
    }
    box.append(group);
  }catch{
    if(currentGeneration===generation)bot('<p>Не удалось проверить сроки готовности. Попробуйте спросить ещё раз.</p>');
  }finally{
    removeMessage(waiting);
    if(ownsBusy&&currentGeneration===generation){busy=false;saveChat();}
  }
}

let assemblyEditor=null;
let editorDraftQuote=null;
const savedEditorDrafts=new Map();
const editorQuantityCategories=new Set([
  'Оперативная память','Твердотельные диски (SSD)','Жесткие диски 3.5" (для ПК)','Охлаждение для корпусов ПК'
]);
const editorAddCategories=[
  {category:'Жесткие диски 3.5" (для ПК)',label:'Жёсткий диск (HDD)'},
  {category:'Видеокарты',label:'Видеокарта'},
  {category:'Охлаждение для корпусов ПК',label:'Корпусные вентиляторы'}
];
const editorCompatibilityLabels={
  compatible:'Совместимо',conflict:'Нужны изменения',review:'Требуется проверка',pending:'Проверяем…'
};
function editorCompatibilityBadge(value){
  const status=Object.hasOwn(editorCompatibilityLabels,value)?value:'review';
  return `<small class="editor-badge is-${status}">${editorCompatibilityLabels[status]}</small>`;
}

function renderEditorAddMenu(){
  const edit=assemblyEditor;
  $('#editor-draft').hidden=true;
  $('#editor-picker').hidden=true;
  $('#editor-add-menu').hidden=false;
  $('#editor-add').hidden=true;
  $('#editor-title').textContent='Добавить комплектующую';
  $('#editor-back').textContent='К составу';
  const menu=edit.addMenu;
  const options=$('#editor-add-options');
  const categories=editorAddCategories.filter(({category})=>menu.categories?.includes(category)&&
    !edit.parts.some(part=>part.category===category));
  options.replaceChildren();
  $('#editor-add-status').textContent=menu.error?'Не удалось проверить доступные категории.':
    !menu.categories?'Проверяю доступные категории…':categories.length?'':'Для этой сборки пока нет других категорий с совместимыми деталями.';
  if(menu.error)options.append(editorButton('Повторить',()=>void openEditorAddMenu()));
  for(const {category,label} of categories){
    const option=editorButton('',()=>{
      if(assemblyEditor===edit&&edit.addMenu===menu)void openEditorPicker(edit.parts.length,category);
    });
    option.className='choice';
    option.innerHTML=`<span>${label}</span>${icon('arrow-up-right')}`;
    options.append(option);
  }
}

async function openEditorAddMenu(){
  const edit=assemblyEditor;
  if(!canEditDraft(edit))return;
  const menu={categories:null};
  edit.addMenu=menu;
  renderEditorAddMenu();
  $('#editor-title').focus();
  try{
    const {status,result}=await editorRequest(edit,'add-categories',{});
    if(status!==200||!Array.isArray(result.categories))throw Error('editor_categories_unavailable');
    menu.categories=result.categories;
  }catch{
    menu.error=true;
  }
  if(assemblyEditor===edit&&edit.addMenu===menu)renderEditorAddMenu();
}

function editorApprovedStatus(warnings){
  return warnings.length?'Сборку можно оформить с учётом замечаний ниже.':'Совместимость подтверждена.';
}

function canEditDraft(edit){
  return Boolean(edit?.eligible&&(!edit.checking||edit.draftCheck?.background));
}

function openBuildEditor(upgrade=null){
  const source=state.currentBuild;
  if(!source?.parts?.length||busy)return;
  trackCalculationStep('editing');
  noInput();
  const request={sessionId:state.sessionId,quoteDate:state.variantQuoteDate,variant:state.variantIndex??0,
    caseSku:state.caseSelections?.[state.variantIndex??0]};
  const quote=JSON.stringify([request.sessionId,request.quoteDate]);
  if(editorDraftQuote!==quote){
    savedEditorDrafts.clear();
    editorDraftQuote=quote;
  }
  const key=JSON.stringify([request.variant,request.caseSku]);
  const draft=savedEditorDrafts.get(key);
  const eligible=Boolean(request.sessionId&&request.quoteDate&&Date.parse(source.expiresAt)>Date.now());
  const warnings=eligible&&Array.isArray(source.warnings)?source.warnings:[];
  assemblyEditor={
    source,key,parts:draft?.parts??source.parts.map(part=>({...part})),history:draft?.history??[],
    allowedQuantities:null,quantityLimits:[],quantityState:'idle',partCompatibility:[],
    inStockOnly:draft?.inStockOnly??false,addMenu:false,originalReadyDate:source.pickupBranch?.readyDate||source.readyDate,
    keepReadyDate:draft?.keepReadyDate??false,requireReadyDate:draft?.requireReadyDate??false,request,
    eligible,approved:eligible?(draft?draft.approved:source):null,checking:false,draftCheck:null,hints:draft?[]:warnings,retry:false,
    status:eligible?editorApprovedStatus(warnings):'Обновите расчёт, чтобы изменить комплектующие.'
  };
  $('#build-editor').hidden=false;
  $('#editor-draft-scroll').scrollTop=0;
  if(upgrade&&eligible){
    const edit=assemblyEditor;
    const slot=edit.parts.findIndex(p=>p.skuOver===upgrade.from);
    if(slot>=0){
      edit.history.push({slot,part:edit.parts[slot],requireReadyDate:edit.requireReadyDate});
      edit.parts[slot]={skuOver:upgrade.skuOver,category:upgrade.category,name:upgrade.name,
        price:upgrade.price,quantity:upgrade.quantity};
      edit.keepReadyDate=edit.requireReadyDate=true;
      void checkEditorDraft({upgrade});
    }else{
      edit.status='В черновике эта деталь уже изменена. Проверьте выбранную модель.';
      if(draft)void checkEditorDraft({keepPreviousTotal:true});
      else renderEditorDraft();
    }
  }
  else if(draft&&eligible)void checkEditorDraft({keepPreviousTotal:true});
  else{
    renderEditorDraft();
    void loadEditorQuantities(assemblyEditor);
  }
  $('#editor-title').focus();
}

function editorButton(label,handler){
  const button=document.createElement('button');
  button.type='button';
  button.className='quiet';
  button.textContent=label;
  button.addEventListener('click',handler);
  return button;
}

function editorTransfer(days,inCity){
  if(days===0)return inCity===false?'До филиала сегодня':'В наличии';
  return Number.isInteger(days)?`Доставка до ${days} раб. дн.`:'Срок уточняется';
}

function partProductUrl(part){
  return typeof part.productUrl==='string'&&/^https:\/\//i.test(part.productUrl)?part.productUrl:null;
}

function productNameMarkup(part){
  const url=partProductUrl(part),name=escapeHTML(part.name);
  return url?`<a href="${escapeHTML(url)}" target="_blank" rel="noopener noreferrer">${name}</a>`:name;
}

function editorUnitPrice(part){
  return Number.isFinite(part.unitPrice)?part.unitPrice:
    Number.isFinite(part.price)&&part.quantity>0?Math.round(part.price/part.quantity*100)/100:null;
}

function editorQuantityControl(edit,part,hint){
  const allowed=edit.allowedQuantities?.[part.index]||[];
  const quantity=part.quantity;
  const options=[...new Set([...allowed,quantity])].sort((a,b)=>a-b);
  if(options.length<2){
    const limit=edit.quantityLimits[part.index];
    if(limit&&editorQuantityCategories.has(part.category)){
      hint.textContent=limit;
      const label=allowed.length?`${quantity} шт. · макс. ${allowed[0]}`:`${quantity} шт.`;
      const count=editorButton(label,()=>{
        hint.hidden=!hint.hidden;
        count.setAttribute('aria-expanded',String(!hint.hidden));
      });
      count.className='quiet editor-quantity-limit';
      count.setAttribute('aria-label','Ограничение количества · '+part.category);
      count.setAttribute('aria-expanded','false');
      count.setAttribute('aria-controls',hint.id);
      return count;
    }
    const count=document.createElement('span');
    count.className='editor-fixed-quantity';
    count.textContent=`${quantity} шт.`;
    return count;
  }
  const select=document.createElement('select');
  select.className='editor-quantity';
  select.setAttribute('aria-label','Количество · '+part.category);
  select.setAttribute('title','Проверено до '+Math.max(...allowed)+' шт.');
  for(const count of options){
    const option=document.createElement('option');
    option.value=String(count);
    option.textContent=`${count} шт.`;
    option.disabled=!allowed.includes(count);
    select.append(option);
  }
  select.value=String(quantity);
  select.disabled=!edit.eligible||edit.checking;
  select.addEventListener('change',()=>void changeEditorQuantity(edit,part.index,Number(select.value)));
  return select;
}

function renderEditorQuantityStatus(edit){
  const status=$('#editor-quantity-status');
  status.textContent=edit.quantityState==='loading'?'Проверяю доступное количество…':
    edit.quantityState==='error'&&!edit.retry?'Не удалось загрузить доступное количество.':'';
  $('#editor-quantity-retry').hidden=edit.quantityState!=='error'||edit.retry||!edit.eligible||edit.checking;
}

async function loadEditorQuantities(edit){
  if(!edit||assemblyEditor!==edit||!edit.eligible||edit.checking||edit.picker||edit.allowedQuantities||edit.quantityState==='loading'||
     !edit.parts.some(part=>editorQuantityCategories.has(part.category)))return;
  edit.quantityState='loading';
  renderEditorQuantityStatus(edit);
  const revision=(edit.quantityRevision||0)+1;
  edit.quantityRevision=revision;
  try{
    const {status,result}=await editorRequest(edit,'quantities',{keepReadyDate:edit.requireReadyDate});
    if(assemblyEditor!==edit||edit.quantityRevision!==revision)return;
    if(status!==200||!Array.isArray(result.allowedQuantities)||result.allowedQuantities.length!==edit.parts.length)
      throw Error('editor_quantities_unavailable');
    edit.allowedQuantities=result.allowedQuantities;
    edit.quantityLimits=result.quantityLimits||[];
    if(Array.isArray(result.productUrls))
      edit.parts=edit.parts.map((part,index)=>({...part,productUrl:result.productUrls[index]||part.productUrl}));
    edit.quantityState='ready';
  }catch{
    if(assemblyEditor!==edit||edit.quantityRevision!==revision)return;
    edit.quantityState='error';
  }
  if(!edit.picker&&!edit.addMenu)renderEditorDraft();
}

function renderEditorDraft(){
  const edit=assemblyEditor;
  $('#editor-draft').hidden=false;
  $('#editor-picker').hidden=true;
  $('#editor-add-menu').hidden=true;
  $('#editor-add').hidden=false;
  $('#editor-add').disabled=!canEditDraft(edit);
  $('#editor-back').textContent='К расчёту';
  $('#editor-title').textContent='Редактор сборки';
  $('#editor-back').disabled=Boolean(edit.committing);
  $('#editor-status').textContent=edit.status;
  renderEditorQuantityStatus(edit);
  const issues=$('#editor-issues');
  issues.replaceChildren();
  for(const text of edit.hints){
    const li=document.createElement('li');
    li.textContent=text;
    issues.append(li);
  }
  issues.hidden=!edit.hints.length;
  const parts=$('#editor-parts');
  parts.replaceChildren();
  const indexed=edit.parts.map((part,index)=>({...part,index}));
  for(const part of orderedQuoteParts(indexed)){
    const li=document.createElement('li');
    const title=document.createElement('div');
    title.className='editor-part-title';
    const category=document.createElement('span');
    category.className='editor-part-category';
    const status=edit.checking?'pending':edit.approved?'compatible':edit.partCompatibility[part.index];
    category.innerHTML=escapeHTML(part.category)+' '+editorCompatibilityBadge(status);
    const price=document.createElement('strong');
    price.textContent=Number.isFinite(part.price)?money(part.price):'Уточняется';
    const name=document.createElement('span');
    name.className='editor-part-name';
    if(partProductUrl(part))name.innerHTML=productNameMarkup(part);
    else name.textContent=part.name;
    title.append(category,price,name);
    const meta=document.createElement('div');
    meta.className='editor-part-meta';
    const delivery=document.createElement('span');
    const unit=editorUnitPrice(part);
    delivery.textContent=[part.quantity>1&&unit!==null?money(unit)+'/шт.':'',
      editorTransfer(part.transferBusinessDays,part.inCity)].filter(Boolean).join(' · ');
    const controls=document.createElement('div');
    controls.className='editor-part-controls';
    const button=editorButton('Изменить',()=>void openEditorPicker(part.index));
    button.className='quiet editor-part-change';
    button.setAttribute('aria-label','Изменить · '+part.category);
    button.disabled=!canEditDraft(edit);
    const quantityHint=document.createElement('p');
    quantityHint.id='editor-quantity-hint-'+part.index;
    quantityHint.className='editor-quantity-hint';
    quantityHint.hidden=true;
    controls.append(editorQuantityControl(edit,part,quantityHint),button);
    meta.append(delivery,controls);
    li.append(title,meta,quantityHint);
    parts.append(li);
  }
  const priced=edit.approved||edit.previousApproval;
  const current=priced?.total;
  const delta=(Math.round(current*100)-Math.round(edit.source.total*100))/100;
  const difference=delta>0?'Доплата '+money(delta):delta<0?'Экономия '+money(-delta):'';
  const ready=priced?.pickupBranch?.readyDate||priced?.readyDate;
  $('#editor-total').textContent=Number.isFinite(current)?`Итого ${money(current)}${difference?' · '+difference:''}`:'';
  $('#editor-baseline').textContent=difference?'Первоначальный расчёт — '+money(edit.source.total):'';
  $('#editor-ready').textContent=ready?(isIntercityDelivery(edit.source)?'Готовность к отправке — ':'Ориентировочная готовность — ')+formatDeliveryDate(ready):'';
  $('#editor-retry').hidden=!edit.retry;
  const undo=$('#editor-undo');
  undo.hidden=!edit.history.length;
  undo.disabled=!canEditDraft(edit);
  const checkout=$('#editor-checkout');
  checkout.textContent=isIntercityDelivery(edit.source)&&!usesManagerDelivery()?'Согласовать доставку':'Оформить';
  checkout.disabled=edit.checking||!edit.approved||!(Date.parse(edit.approved.expiresAt)>Date.now());
}

async function editorRequest(edit,action,details){
  const controller=new AbortController();
  const controllerKey=action==='check'?'checkController':action==='quantities'?'quantitiesController':'controller';
  edit[controllerKey]=controller;
  try{
    const response=await fetch(apiUrl('api/pc-build'),{
      method:'POST',headers:{'Content-Type':'application/json','X-Build-Editor':action},
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(action==='quantities'?32000:22000)]),
      body:JSON.stringify({...edit.request,skus:edit.parts.map(part=>part.skuOver),
        quantities:edit.parts.map(part=>part.quantity),
        addedCategories:edit.parts.slice(edit.source.parts.length).map(part=>part.category),...details})
    });
    return {status:response.status,result:await response.json()};
  }finally{
    if(edit[controllerKey]===controller)edit[controllerKey]=null;
  }
}

async function openEditorPicker(slot,addCategory){
  const edit=assemblyEditor;
  if(!canEditDraft(edit))return;
  edit.addMenu=false;
  edit.picker={slot,addCategory,offset:0,query:'',items:[],compatibleOnly:Boolean(addCategory),requestVersion:0,sort:'asc',minPrice:null,maxPrice:null};
  $('#editor-draft').hidden=true;
  $('#editor-add').hidden=true;
  $('#editor-add-menu').hidden=true;
  $('#editor-picker').hidden=false;
  $('#editor-title').textContent=addCategory?editorAddCategories.find(item=>item.category===addCategory).label:edit.parts[slot].category;
  $('#editor-back').textContent=addCategory?'К добавлению':'К составу';
  $('#editor-query').value='';
  $('#editor-price-sort').value='asc';
  $('#editor-price-range').hidden=true;
  $('#editor-compatible').checked=edit.picker.compatibleOnly;
  $('#editor-in-stock').checked=edit.inStockOnly;
  $('#editor-date-filter').hidden=!edit.originalReadyDate;
  $('#editor-keep-date').checked=edit.keepReadyDate;
  $('#editor-date-limit').textContent=edit.originalReadyDate?'До '+formatDeliveryDate(edit.originalReadyDate)+' включительно':'';
  $('#editor-picker-scroll').scrollTop=0;
  $('#editor-title').focus();
  await loadEditorChoices();
}

function updateEditorPriceRange(picker,bounds){
  if(bounds){picker.priceBounds=bounds;}
  const range=picker.priceBounds;
  $('#editor-price-range').hidden=!range;
  if(!range)return;
  const from=$('#editor-min-price'),to=$('#editor-max-price');
  const lower=Math.max(range.min,Math.min(range.max,picker.minPrice??range.min));
  const upper=Math.max(lower,Math.min(range.max,picker.maxPrice??range.max));
  for(const handle of [from,to]){
    handle.min=String(range.min);
    handle.max=String(range.max);
    handle.disabled=range.min===range.max;
  }
  from.value=String(lower);
  to.value=String(upper);
  from.setAttribute('aria-valuetext',money(lower));
  to.setAttribute('aria-valuetext',money(upper));
  $('#editor-price-from').textContent='От '+money(lower);
  $('#editor-price-to').textContent='До '+money(upper);
  const width=range.max-range.min||1;
  const sliders=$('#editor-sliders');
  sliders.style?.setProperty('--range-start',`${(lower-range.min)*100/width}%`);
  sliders.style?.setProperty('--range-end',`${(upper-range.min)*100/width}%`);
  if(from.style)from.style.zIndex=lower===upper&&lower!==range.min?'2':'1';
}

function scheduleEditorSearch(){
  const edit=assemblyEditor,picker=edit?.picker;
  if(!picker)return;
  edit.controller?.abort();
  picker.requestVersion++;
  clearTimeout(picker.timer);
  picker.timer=setTimeout(()=>{
    if(assemblyEditor===edit&&edit.picker===picker)void loadEditorChoices();
  },220);
}

function moveEditorPrice(event){
  const picker=assemblyEditor?.picker;
  const bounds=picker?.priceBounds;
  if(!bounds)return;
  const value=Number(event.currentTarget.value);
  if(event.currentTarget.id==='editor-min-price'){
    const bounded=Math.min(value,picker.maxPrice??bounds.max);
    picker.minPrice=bounded===bounds.min?null:bounded;
  }else{
    const bounded=Math.max(value,picker.minPrice??bounds.min);
    picker.maxPrice=bounded===bounds.max?null:bounded;
  }
  updateEditorPriceRange(picker);
  scheduleEditorSearch();
}

async function loadEditorChoices(append=false){
  const edit=assemblyEditor;
  const picker=edit?.picker;
  if(!picker)return;
  edit.controller?.abort();
  clearTimeout(picker.timer);
  picker.timer=null;
  const requestVersion=++picker.requestVersion;
  if(!append){picker.offset=0;picker.items=[];}
  const body={slot:picker.slot,addCategory:picker.addCategory,query:picker.query,offset:picker.offset,
    compatibleOnly:picker.compatibleOnly,keepReadyDate:edit.keepReadyDate,inStockOnly:edit.inStockOnly,
    sort:picker.sort,minPrice:picker.minPrice,maxPrice:picker.maxPrice};
  const status=$('#editor-picker-status');
  status.textContent='Загружаю комплектующие…';
  const list=$('#editor-options');
  if(!append)list.replaceChildren();
  $('#editor-more').hidden=true;
  try{
    const {status:code,result}=await editorRequest(edit,'catalog',body);
    if(assemblyEditor!==edit||edit.picker!==picker||picker.requestVersion!==requestVersion)return;
    if(code!==200){
      status.textContent=result.error==='editor_ready_date_unavailable'?'Исходная дата готовности недоступна. Снимите фильтр по дате.':code===409?'Срок расчёта истёк. Вернитесь к расчёту и обновите его.':'Каталог пока недоступен. Попробуйте поиск ещё раз.';
      return;
    }
    updateEditorPriceRange(picker,result.priceBounds);
    picker.items.push(...result.items);
    picker.offset=result.nextOffset??picker.offset+result.items.length;
    status.textContent=picker.items.length?'':edit.inStockOnly
      ?'Подходящих деталей в наличии нет. Снимите фильтр, чтобы посмотреть варианты с доставкой.'
      :edit.keepReadyDate?'К исходной дате подходящих деталей нет. Снимите фильтр по дате, чтобы посмотреть другие варианты.'
      :picker.compatibleOnly?'Совместимых деталей для текущего состава не найдено. Снимите фильтр, чтобы посмотреть другие варианты.'
      :'Подходящих по поиску деталей нет.';
    for(const item of result.items){
      const button=editorButton('Выбрать',()=>void chooseEditorPart(edit,picker,item));
      button.className='quiet editor-option-select';
      button.setAttribute('aria-label','Выбрать · '+item.name);
      const readiness=item.readyDate?` · ${isIntercityDelivery(edit.source)?'К отправке':'К выдаче'} ${formatDeliveryDate(item.readyDate)}`:'';
      const timing=Number.isInteger(item.transferBusinessDays)
        ?`<small class="editor-option-date">${editorTransfer(item.transferBusinessDays,item.inCity)}${readiness}</small>`
        :readiness?`<small class="editor-option-date">${readiness.slice(3)}</small>`:'';
      const quantity=item.quantity??edit.parts[picker.slot]?.quantity??1;
      const unitPrice=editorUnitPrice({...item,quantity});
      const subtotal=quantity>1?`<small>${money(item.price)} за ${quantity} шт.</small>`:'';
      const row=document.createElement('div');
      row.className='editor-option';
      const label=document.createElement('div');
      label.className='editor-option-label';
      label.innerHTML=`<span>${productNameMarkup(item)} ${editorCompatibilityBadge(item.compatibility)}</span>${timing}`;
      const actions=document.createElement('div');
      actions.className='editor-option-actions';
      const price=document.createElement('span');
      price.className='editor-option-price';
      price.innerHTML=`<strong>${money(unitPrice??item.price)}</strong>${subtotal}`;
      actions.append(price,button);
      row.append(label,actions);
      list.append(row);
    }
    $('#editor-more').hidden=!result.more;
  }catch(error){
    if(error.name!=='AbortError'&&assemblyEditor===edit&&edit.picker===picker&&picker.requestVersion===requestVersion)
      status.textContent='Каталог пока недоступен. Попробуйте поиск ещё раз.';
  }
}

async function chooseEditorPart(edit,picker,item){
  if(assemblyEditor!==edit||!canEditDraft(edit)||edit.picker!==picker||picker.timer)return;
  const current=edit.parts[picker.slot];
  if(current?.skuOver!==item.skuOver)
    edit.history.push({slot:picker.slot,part:current??null,requireReadyDate:edit.requireReadyDate});
  edit.parts[picker.slot]={...current,...item,quantity:item.quantity??current?.quantity??1};
  edit.requireReadyDate=edit.keepReadyDate;
  edit.picker=null;
  await checkEditorDraft();
}

async function changeEditorQuantity(edit,slot,quantity){
  if(assemblyEditor!==edit||!edit.eligible||edit.checking||!edit.allowedQuantities?.[slot]?.includes(quantity))return;
  const part=edit.parts[slot];
  if(quantity===part.quantity)return;
  edit.history.push({slot,part,requireReadyDate:edit.requireReadyDate});
  edit.parts[slot]={...part,quantity,price:undefined,transferBusinessDays:undefined};
  await checkEditorDraft();
}

async function undoEditorReplacement(){
  const edit=assemblyEditor;
  if(!canEditDraft(edit)||edit.picker||!edit.history.length)return;
  const previous=edit.history.pop();
  if(previous.part)edit.parts[previous.slot]=previous.part;
  else edit.parts.splice(previous.slot,1);
  edit.requireReadyDate=previous.requireReadyDate;
  await checkEditorDraft();
}

async function checkEditorDraft({keepPreviousTotal=false,upgrade=null}={}){
  const edit=assemblyEditor;
  if(!canEditDraft(edit))return;
  const previousCheck=edit.draftCheck;
  const draftCheck={background:keepPreviousTotal,request:null};
  edit.draftCheck=draftCheck;
  const current=()=>assemblyEditor===edit&&edit.draftCheck===draftCheck;
  edit.controller?.abort();
  edit.quantitiesController?.abort();
  edit.quantityRevision=(edit.quantityRevision||0)+1;
  edit.quantityState='idle';edit.allowedQuantities=null;edit.quantityLimits=[];
  edit.previousApproval=keepPreviousTotal?edit.approved:null;
  edit.checking=true;edit.approved=null;edit.hints=[];edit.partCompatibility=[];edit.retry=false;edit.status='Проверяю совместимость, цены и наличие…';
  renderEditorDraft();
  try{
    // The server stages one replacement per chat. A new selection may be
    // shown immediately, but its check must stage after the previous one.
    if(previousCheck?.request)await previousCheck.request.catch(()=>{});
    if(!current())return;
    draftCheck.request=editorRequest(edit,'check',{keepReadyDate:edit.requireReadyDate,...calculationReference()});
    const {status,result}=await draftCheck.request;
    if(!current())return;
    if(Array.isArray(result.allowedQuantities)){
      edit.allowedQuantities=result.allowedQuantities;
      edit.quantityLimits=result.quantityLimits||[];
      edit.quantityState='ready';
    }
    if(Array.isArray(result.partCompatibility))edit.partCompatibility=result.partCompatibility;
    if(status===200&&result.replacementId){
      if(Array.isArray(result.parts))edit.parts=edit.parts.map((part,index)=>({...part,...result.parts[index],unitPrice:undefined}));
      edit.approved=result;
      edit.hints=Array.isArray(result.warnings)?[...result.warnings]:[];
      if(result.total>edit.source.budget)
        edit.hints.push('Сборка дороже вашего бюджета на '+money(result.total-edit.source.budget)+'.');
      if(edit.originalReadyDate&&result.readyDate>edit.originalReadyDate)
        edit.hints.push('Срок увеличился. Новая дата готовности — '+formatDeliveryDate(result.readyDate)+'.');
      edit.status=editorApprovedStatus(edit.hints);
      if(!Number.isFinite(result.total)||result.total<=0){
        edit.approved=null;
        edit.status='Не удалось проверить стоимость сборки. Повторите проверку.';
      }else if(upgrade&&!edit.hints.length){
        edit.status=result.total===upgrade.total?'Деталь заменена. Проверьте состав перед оформлением.':
          'С учётом текущих цен и изменений итог составляет '+money(result.total)+'.';
      }
    }else if(status===422){
      edit.status='Сборку пока нельзя оформить.';
      edit.hints=result.hints?.length?result.hints:['Выберите другие комплектующие и повторите проверку.'];
    }else if(status===409){
      edit.status='Срок расчёта истёк. Вернитесь к расчёту и обновите его.';
      edit.eligible=false;
    }else throw Error('editor_check_failed');
  }catch{
    if(!current())return;
    edit.status='Проверка временно недоступна.';
    edit.retry=true;
  }finally{
    if(current()){
      edit.previousApproval=null;
      edit.checking=false;
      edit.draftCheck=null;
      if(!edit.eligible){
        edit.controller?.abort();
        clearTimeout(edit.picker?.timer);
        edit.picker=null;
        edit.addMenu=false;
      }
      if(!edit.picker&&!edit.addMenu)renderEditorDraft();
    }
  }
}

function closeBuildEditor(){
  assemblyEditor?.controller?.abort();
  assemblyEditor?.checkController?.abort();
  assemblyEditor?.quantitiesController?.abort();
  clearTimeout(assemblyEditor?.picker?.timer);
  assemblyEditor=null;
  $('#build-editor').hidden=true;
}

function backFromBuildEditor(){
  const edit=assemblyEditor;
  if(!edit||edit.committing)return;
  if(edit.picker){
    edit.controller?.abort();
    clearTimeout(edit.picker.timer);
    const fromAdd=Boolean(edit.picker.addCategory);
    edit.picker=null;
    if(fromAdd)openEditorAddMenu();
    else{
      renderEditorDraft();
      void loadEditorQuantities(edit);
      $('#editor-title').focus();
    }
    return;
  }
  if(edit.addMenu){
    edit.controller?.abort();
    edit.addMenu=false;
    renderEditorDraft();
    void loadEditorQuantities(edit);
    $('#editor-title').focus();
    return;
  }
  const {key,parts,history,inStockOnly,keepReadyDate,requireReadyDate}=edit;
  if(history.length)savedEditorDrafts.set(key,{parts,history,inStockOnly,keepReadyDate,requireReadyDate,
    approved:edit.approved||edit.previousApproval||null});
  else savedEditorDrafts.delete(key);
  closeBuildEditor();
  trackCalculationStep('proposal');
  if(!activeChoice)offerCheckout();
}

async function checkoutFromBuildEditor(){
  const edit=assemblyEditor;
  if(!edit?.approved||edit.checking||!(Date.parse(edit.approved.expiresAt)>Date.now()))return;
  const replacementId=edit.approved.replacementId;
  if(replacementId){
    edit.checking=true;edit.committing=true;
    renderEditorDraft();
    try{
      const response=await fetch(apiUrl('api/pc-build'),{
        method:'POST',headers:{'Content-Type':'application/json','X-Build-Confirm-Replacement':'1'},
        signal:AbortSignal.timeout(15000),body:JSON.stringify({sessionId:state.sessionId,replacementId,...calculationReference()})
      });
      if(assemblyEditor!==edit)return;
      if(!response.ok)throw Error('editor_confirmation_failed');
      const result=await response.json();
      if(assemblyEditor!==edit)return;
      closeBuildEditor();
      if(!await loadProposal(generation,null,null,Date.now(),null,result,null,{showCheckoutPrompt:false}))return;
    }catch{
      if(assemblyEditor!==edit)return;
      edit.approved=null;edit.checking=false;edit.committing=false;edit.retry=true;
      edit.status='Расчёт изменился. Проверьте состав ещё раз.';
      renderEditorDraft();
      return;
    }
  }else closeBuildEditor();
  await confirmCurrentBuild();
}

$('#editor-back').addEventListener('click',backFromBuildEditor);
$('#editor-add').addEventListener('click',openEditorAddMenu);
$('#editor-checkout').addEventListener('click',()=>void checkoutFromBuildEditor());
$('#editor-retry').addEventListener('click',()=>void checkEditorDraft());
$('#editor-quantity-retry').addEventListener('click',()=>void loadEditorQuantities(assemblyEditor));
$('#editor-undo').addEventListener('click',()=>void undoEditorReplacement());
$('#editor-search').addEventListener('submit',event=>{
  event.preventDefault();
  void loadEditorChoices();
});
$('#editor-query').addEventListener('input',event=>{
  if(!assemblyEditor?.picker)return;
  assemblyEditor.picker.query=event.currentTarget.value.trim();
  scheduleEditorSearch();
});
$('#editor-price-sort').addEventListener('change',event=>{
  if(!assemblyEditor?.picker)return;
  assemblyEditor.picker.sort=event.currentTarget.value;
  void loadEditorChoices();
});
$('#editor-min-price').addEventListener('input',moveEditorPrice);
$('#editor-max-price').addEventListener('input',moveEditorPrice);
$('#editor-compatible').addEventListener('change',event=>{
  if(!assemblyEditor?.picker)return;
  assemblyEditor.picker.compatibleOnly=event.currentTarget.checked;
  void loadEditorChoices();
});
$('#editor-in-stock').addEventListener('change',event=>{
  if(!assemblyEditor?.picker)return;
  assemblyEditor.inStockOnly=event.currentTarget.checked;
  void loadEditorChoices();
});
$('#editor-keep-date').addEventListener('change',event=>{
  if(!assemblyEditor?.picker)return;
  assemblyEditor.keepReadyDate=event.currentTarget.checked;
  void loadEditorChoices();
});
$('#editor-more').addEventListener('click',()=>void loadEditorChoices(true));

function offerCheckout(current=()=>state.currentBuild){
  trackCalculationStep('proposal');
  if(isIntercityDelivery(state)||isIntercityDelivery(current())){
    const label=usesManagerDelivery()?'Оформить с доставкой':'Согласовать доставку';
    choices('Подходит эта сборка?', [{label,value:'delivery',checkout:true}, {label:'Изменить сборку',value:'edit',silent:true}], value=>{
      if(state.currentBuild!==current()||state.step!=='proposal')return;
      if(value==='delivery')void confirmCurrentBuild();
      else openBuildEditor();
    });
    return;
  }
  choices('Готовы перейти к оформлению?', [{label:'Перейти к оформлению',value:'accept',checkout:true}, {label:'Изменить сборку',value:'edit',silent:true}], value=>{
    if(state.currentBuild!==current()||state.step!=='proposal')return;
    if(value==='accept')void confirmCurrentBuild();
    else openBuildEditor();
  });
}

function presentReplacement(result,requestGeneration){
  const {build,replacement}=result;
  const list=parts=>parts.map(part=>escapeHTML(part.name)+(part.quantity>1?` × ${part.quantity}`:'')).join(', ');
  const delta=build.total-replacement.previousTotal;
  const price=delta>0?`Доплата ${money(delta)}`:delta<0?`Экономия ${money(-delta)}`:'Цена прежняя';
  const ready=deliveryDateMarkup(build.readyDate);
  const deadline=replacement.deliveryDeadline;
  const heading=deadline?'Предпросмотр сборки по сроку':'Предпросмотр замены';
  const noFit=deadline&&build.readyDate>deadline
    ?`<p>К ${formatDeliveryDate(deadline)} не удалось подтвердить сборку в Вашем городе и бюджете. Ниже ближайший проверенный вариант.</p>`:'';
  const changes=replacement.removed.length||replacement.added.length
    ?`<p>${list(replacement.removed)} → ${list(replacement.added)}</p>`:'';
  const cpu=replacement.cpuUpgrade;
  const evidence=cpu?.source==='PassMark'&&Number.isFinite(cpu.single)&&Number.isFinite(cpu.multi)
    ?`<p>В тестах процессора PassMark прирост около ${Math.round(cpu.single*100)}% в одном потоке и ${Math.round(cpu.multi*100)}% в многопоточном тесте.</p>`:
    cpu&&Number.isFinite(cpu.gain)?`<p>В сопоставимом тесте процессоров ${escapeHTML(cpu.source)} прирост около ${Math.round(cpu.gain*100)}%.</p>`:'';
  const caseNotice=replacement.caseConflict?'<p>В замену включён другой корпус, чтобы видеокарта проходила проверку по длине.</p>':'';
  const box=bot(`<p><strong>${heading}</strong></p>${noFit}${changes}${caseNotice}${evidence}<p>${price}. Итого ${money(build.total)}.</p>${ready}`);
  const buttons=document.createElement('div');buttons.className='choices';
  const confirm=document.createElement('button');confirm.type='button';confirm.className='choice';confirm.textContent=deadline?'Выбрать эту сборку':'Подтвердить замену';
  const cancel=document.createElement('button');cancel.type='button';cancel.className='choice';cancel.textContent='Оставить прежнюю сборку';
  buttons.append(confirm,cancel);box.append(buttons);
  const previous=state.currentBuild;
  messageActions.add(confirm);messageActions.add(cancel);
  const valid=()=>!busy&&requestGeneration===generation&&state.step==='proposal'&&state.currentBuild===previous;
  const decline=()=>{
    if(!valid())return;
    pendingProposalAction=null;
    buttons.remove();bot('<p>Оставил прежнюю сборку.</p>');offerCheckout();
  };
  const accept=async()=>{
    if(!valid())return;
    pendingProposalAction=null;
    busy=true;confirm.disabled=true;cancel.disabled=true;
    try{
      const response=await fetch(apiUrl('api/pc-build'),{method:'POST',
        headers:{'Content-Type':'application/json','X-Build-Confirm-Replacement':'1'},
        body:JSON.stringify({sessionId:state.sessionId,replacementId:replacement.id,...calculationReference()})});
      if(requestGeneration!==generation)return;
      if(response.status===409){buttons.remove();bot('<p>Предпросмотр устарел. Запросите замену ещё раз.</p>');offerCheckout();return;}
      if(!response.ok)throw Error('replacement_confirmation_failed');
      const committed=await response.json();
      if(requestGeneration!==generation)return;
      buttons.remove();
      busy=false;
      await loadProposal(requestGeneration,null,null,Date.now(),null,committed);
    }catch{
      if(requestGeneration!==generation)return;
      bot('<p>Не удалось подтвердить замену. Попробуйте ещё раз.</p>');
      confirm.disabled=false;cancel.disabled=false;
      messageActions.add(confirm);messageActions.add(cancel);
      pendingProposalAction={accept,decline,build:previous};
    }finally{
      if(requestGeneration===generation){busy=false;saveChat();}
    }
  };
  cancel.addEventListener('click',()=>{if(!cancel.disabled)decline();});
  confirm.addEventListener('click',()=>{if(!confirm.disabled)void accept();});
  pendingProposalAction={accept,decline,build:previous};
}
async function waitForQueuedBuild(request,signal,pending,waiting,notice){
  const identity={sessionId:request.sessionId,requestId:request.requestId};
  let accepted=pending.admitted===true,admissionRetried=false;
  let failures=0;
  while(!signal.aborted){
    let delay=4500;
    try{
      const response=await fetch(apiUrl('api/pc-build'),{method:'POST',
        headers:{'Content-Type':'application/json','X-Build-Job':accepted?'status':'enqueue'},
        signal:AbortSignal.any([signal,AbortSignal.timeout(12000)]),body:clientPayload(accepted?identity:request)});
      const data=await response.json();
      if(!accepted&&[408,502,503,504].includes(response.status))throw Error('queue_transport');
      if(!accepted&&!admissionRetried&&response.status===429&&data.retryAfter>0&&data.retryAfter<=15){
        admissionRetried=true;
        delay=data.retryAfter*1000;
      }else if(accepted&&[408,429,502,503,504].includes(response.status)){
        const retry=Number(response.headers?.get('Retry-After'));
        delay=Math.max(delay,retry>0?Math.min(60000,retry*1000):6000);
      }else if(!response.ok){
        return {status:response.status,data};
      }else{
        accepted=true;
        failures=0;
        if(!pending.admitted){pending.admitted=true;saveChat();}
        if(data.state==='done'&&data.result)return {status:data.result.status,data:data.result.payload};
        if(!['waiting','running'].includes(data.state))throw Error('invalid_queue_response');
        showBuildProgress(waiting,data);
        if(data.state==='waiting')delay=data.phase==='queued'?8500:15000;
        const number=waiting.querySelector('.build-queue-number');
        if(number&&data.number)number.textContent='Расчёт № '+data.number;
        if(notice&&!notice.dataset.checked&&data.botAliases?.length){
          notice.dataset.checked='1';
          void offerBuildNotification(notice,{jobIdentity:identity,botAliases:data.botAliases});
        }
      }
    }catch(error){
      if(signal.aborted||++failures>=4)throw error;
      delay=Math.min(15000,4500*failures);
      showBuildProgress(waiting,{phase:'reconnecting'});
    }
    await new Promise(resolve=>setTimeout(resolve,document.hidden?Math.max(delay,10000):delay));
  }
  throw Error('queue_wait_interrupted');
}

async function loadProposal(requestGeneration=generation,changeRequest=null,originalMessage=null,selectionStartedAt=Date.now(),resumeRequest=null,savedQuote=null,deliveryDeadline=null,{showCheckoutPrompt=true}={}) {
  if(!resumeRequest&&!savedQuote&&isBelowMinimumBudget(state.budget)){askForMinimumBudget(state.budget);return;}
  if((!state.budget&&!state.partPreferences?.minimumCost)||!state.cpu||!state.city||!state.purpose)return;
  const ownsBusy=!busy;
  if(ownsBusy){busy=true;input.readOnly=true;form.querySelector('button').disabled=true;}
  if(!savedQuote&&catalogState==='ready')showSelectionStatus(noAiMode||state.catalogOnly||resumeRequest?.buildEngine==='local');
  const criteria=buildCriteriaKey();
  // Count from the first attempt with these conditions, including automatic recovery.
  deliveryDeadline=resumeRequest?.deliveryDeadline||deliveryDeadline;
  const attemptKey=JSON.stringify([criteria,changeRequest||null,deliveryDeadline]);
  const previousAttempt=state.unfinishedBuild;
  const continuing=!savedQuote&&previousAttempt?.key===attemptKey&&Number.isFinite(previousAttempt.startedAt)&&previousAttempt.startedAt<=selectionStartedAt;
  if(continuing)selectionStartedAt=previousAttempt.startedAt;
  if(!savedQuote&&state.firstSelectionStartedAt===undefined)state.firstSelectionStartedAt=selectionStartedAt;
  if(!savedQuote)state.unfinishedBuild={key:attemptKey,startedAt:selectionStartedAt};
  const waiting=bot(pcAssemblyLoader(continuing||resumeRequest?'Продолжаем расчёт':undefined),true);
  const elapsed=document.createElement('span');elapsed.className='pc-loading-label pc-loading-elapsed';
  waiting.querySelector('.pc-loading')?.append(elapsed);
  const updateElapsed=()=>{const seconds=Math.max(0,Math.floor((Date.now()-selectionStartedAt)/1000));elapsed.textContent=`Прошло ${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;};
  const previewReplacement=resumeRequest?.previewReplacement??Boolean(changeRequest&&state.sessionId&&state.variantQuoteDate&&!noAiMode);
  const notice=!previewReplacement&&!deliveryDeadline&&buildNotificationCard(waiting);
  scrollLatest(true);
  updateElapsed();const elapsedTimer=setInterval(updateElapsed,1000);
  let controller=new AbortController();
  let requestTimer,preservePendingBuild=false;
  try{
    if((calculationTrackingEnabled||state.calculationId)&&!resumeRequest&&!savedQuote&&!previewReplacement&&!deliveryDeadline){
      state.calculationId??=Array.from(crypto.getRandomValues(new Uint8Array(24)),b=>b.toString(16).padStart(2,'0')).join('');
      state.calculationAttempt=(state.calculationAttempt||0)+1;
      state.calculationLastStep=null;
    }
    const request=resumeRequest||{sessionId:state.sessionId,city:state.city,purpose:state.purpose,budget:state.budget,cpu:state.cpu,tasks:state.tasks||'',
        requestId:globalThis.crypto?.getRandomValues?Array.from(crypto.getRandomValues(new Uint8Array(24)),b=>b.toString(16).padStart(2,'0')).join(''):undefined,
        ...(!previewReplacement&&!deliveryDeadline?calculationReference():{}),
        graphicsPreference:state.graphicsPreference||null,partPreferences:state.partPreferences||null,
        buildEngine:noAiMode?'local':'ai',
        ...(state.budgetPayment?{budgetPayment:state.budgetPayment}:{}),
        ...(noAiMode&&state.catalogFallbackToken?{catalogFallbackToken:state.catalogFallbackToken}:{}),
        ...(isIntercityDelivery(state)?{intercityDelivery:true}:{}),...(state.deliveryCity?{deliveryCity:state.deliveryCity}:{}),
        ...(state.catalogOnly?{catalogOnly:true}:{}),
        ...(deliveryDeadline?{deliveryDeadline,selectedVariant:state.variantIndex||0,variantQuoteDate:state.variantQuoteDate,
          caseSku:state.caseSelections?.[state.variantIndex||0]}:{}),
        ...(changeRequest?{changeRequest,selectedVariant:state.variantIndex||0,variantQuoteDate:state.variantQuoteDate,
          ...(previewReplacement?{previewReplacement:true}:{}),
          ...(noAiMode&&catalogBuildChange(changeRequest)?.fasterCpu&&state.currentBuild?{
            replacementSourceParts:state.currentBuild.parts.map(({skuOver,quantity})=>({skuOver,quantity})),
            replacementSourceBranch:state.currentBuild.pickupBranch?.code||state.currentBuild.pickupOptions?.find(option=>
              option.total===state.currentBuild.total&&option.readyDate===state.currentBuild.readyDate)?.code
          }:{}),
          caseSku:state.caseSelections?.[state.variantIndex||0]}:{})};
    const useQueue=(resumeRequest?.customerQueue===true||customerBuildQueue&&!resumeRequest&&
      request.buildEngine==='ai'&&!changeRequest&&!deliveryDeadline&&Boolean(request.sessionId&&request.requestId))&&!savedQuote;
    if(useQueue){
      request.customerQueue=true;
      const number=document.createElement('span');number.className='pc-loading-label build-queue-number';
      waiting.querySelector('.pc-loading')?.append(number);
    }
    if(!resumeRequest&&!savedQuote)delete state.catalogOnly;
    if(!savedQuote&&request.requestId){
      const admitted=state.pendingBuild?.request?.requestId===request.requestId&&state.pendingBuild.admitted;
      state.pendingBuild={request,startedAt:selectionStartedAt,journeyStartedAt:state.journeyStartedAt,
        firstSelectionStartedAt:state.firstSelectionStartedAt,...(admitted?{admitted:true}:{})};saveChat();
    }
    let resumeOnly=Boolean(resumeRequest);
    const armResponseTimeout=()=>{
      clearTimeout(requestTimer);
      requestTimer=setTimeout(()=>controller.abort(),noAiMode?90000:1140000);
    };
    const readCalculation=async()=>{
      armResponseTimeout();
      const response=await fetch(apiUrl('api/pc-build'),{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/x-ndjson',...(resumeOnly?{'X-Build-Resume':'1'}:{}),...(telegramLaunch?{'X-Build-Notification':'telegram'}:{})},
        signal:controller.signal,body:clientPayload(request)});
      return readBuildResponse(response,event=>{
        showBuildProgress(waiting,event);
        if(notice&&event.phase==='queued'&&!notice.classList.contains('subscribed')&&(event.notificationTicket||!notice.dataset.checked)){
          notice.dataset.checked='1';void offerBuildNotification(notice,event);
        }
      },noAiMode?armResponseTimeout:undefined);
    };
    let received=savedQuote?{status:200,data:savedQuote}:null;
    if(useQueue){
      preservePendingBuild=true;
      aiController=controller;
      const ticket=state.pendingBuild;
      received=await waitForQueuedBuild(request,controller.signal,ticket,waiting,notice);
      if(requestGeneration===generation&&ticket.admitted)state.latestQueuedBuild=ticket;
      preservePendingBuild=false;
    }
    let delayMs=0,localReconnectAttempts=0;
    while(!received&&requestGeneration===generation){
      try{
        const response=await readCalculation();
        if(!noAiMode&&resumeOnly&&response.data?.error==='build_receipt_not_found'){
          // The original POST never reached the server. Submit the same ID once.
          resumeOnly=false;
        }else if(response.status===202&&response.data?.status==='build_pending')resumeOnly=true;
        else{received=response;break;}
      }catch(error){
        if(!request.requestId||(!noAiMode&&!request.sessionId)||requestGeneration!==generation)throw error;
        if(noAiMode&&localReconnectAttempts++>=4){
          preservePendingBuild=true;
          throw error;
        }
        // Reconnect to the same request after a transport interruption.
        resumeOnly=true;
        if(controller.signal.aborted)controller=new AbortController();
      }
      clearTimeout(requestTimer);
      if(delayMs)await new Promise(resolve=>setTimeout(resolve,delayMs));
      showBuildProgress(waiting,{phase:'build_pending'});
      delayMs=Math.min(30000,delayMs?delayMs*2:2000);
    }
    if(!received)return;
    const {status,data:result}=received;
    if(requestGeneration!==generation){removeMessage(waiting);return;}
    if(result?.build)showSelectionStatus(noAiMode||result.catalogFallback||result.build.catalogFallback,result.build.wishesChecked);
    else if(result?.catalogFallback)showCatalogBuildStatus();
    if(status>=400){
      removeMessage(waiting);
      if(customerBuildQueue&&['ai_provider_unavailable','ai_funds_exhausted'].includes(result.error)){
        if(result.catalogFallbackToken)state.catalogFallbackToken=result.catalogFallbackToken;
        offerCatalogFallback(result.error,{sessionId:request.sessionId,requestId:request.requestId});
        return;
      }
      if(result.error==='catalog_fallback_not_available'){
        noAiMode=false;delete state.catalogMode;delete state.catalogFallbackReason;aiFallbackReason=null;
        showSelectionStatus(false);
        choices('ИИ снова доступен. Можно отправить Ваши условия на подбор с ИИ.', ['Продолжить с ИИ'],()=>chooseCpu(state.cpu));
        return;
      }
      if(['build_queue_full','build_queue_expired','build_timeout','invalid_build_profile'].includes(result.error)){
        if(result.error==='invalid_build_profile'){
          state.aiSelectionSent=false;state.sessionId=null;
          choices('Нужно повторно сверить условия расчёта.', ['Сверить условия'],()=>chooseCpu(state.cpu));
        }else showUnavailableProposal(changeRequest,result.error);
        return;
      }
      if(['build_rate_limited','build_client_busy'].includes(result.error)){
        preservePendingBuild=resumeOnly;
        showUnavailableProposal(changeRequest,result.error);
        return;
      }
      if(result.error==='intercity_assembly_changed'){
        bot('<p>Филиал для междугородних сборок изменился. Нажмите «Начать заново», чтобы выбрать город и рассчитать сборку по актуальным условиям.</p>');
        noInput();
        return;
      }
      if(result.error==='intercity_delivery_unavailable'){
        intercityAssembly=null;
        choices('Междугородняя доставка пока недоступна.', ['Выбрать город самовывоза'],()=>askCity());
        return false;
      }
      if(deliveryDeadline&&(!changeRequest||!result.error?.startsWith('part_request_'))){
        const message=result.error==='delivery_deadline_no_build'?'К выбранной дате и позже не удалось подтвердить подходящую сборку в Вашем городе и бюджете.':
          result.error==='replacement_source_expired'?'Обновите исходный расчёт, чтобы проверить сроки.':
          'Не удалось подтвердить готовность к выбранной дате. Проверьте сроки ещё раз.';
        bot(`<p>${message} Исходное предложение доступно в чате.</p>`);
        return;
      }
      if(result.error==='session_expired'){state.sessionId=null;state.aiSelectionSent=false;}
      if(result.error==='requirements_unmet'){
        const missing=(result.reasons||[]).map(item=>'<li>'+escapeHTML(item)+'</li>').join('');
        bot('<p>'+(request.budget?'В пределах '+money(request.budget)+' не удалось':'Не удалось')+' подтвердить сборку со всеми обязательными параметрами.</p><ul>'+
          missing+'</ul><p>Какие условия можно изменить? Укажите допустимую замену или новый бюджет.</p>');
        textMode('Уточните условия…','Заменим комплектующие только с Вашего согласия.');
        return;
      }
      if(result.error==='budget_too_low'){
        showBudgetIssue(request.budget,result.priceFloor);
        return;
      }
      if(result.error==='office_budget_example'&&Number.isFinite(result.exampleTotal)&&
        Number.isFinite(result.budgetLimit)&&result.exampleTotal>result.budgetLimit){
        state.budget=null;
        state.currentBuild=null;
        delete state.unfinishedBuild;
        askBudget(`<p>За ${money(result.budgetLimit)} не удалось подтвердить офисную сборку. По каталогу есть совместимый вариант за ${money(result.exampleTotal)}. Для него потребуется ещё ${money(result.exampleTotal-result.budgetLimit)}.</p>`,
          'Укажите новый бюджет, чтобы продолжить.');
        refreshBrief();
        return;
      }
      if(result.error==='catalog_fallback_no_build'||(noAiMode&&result.error==='build_request_interrupted')){
        showUnavailableProposal(changeRequest,result.error);return;
      }
      if(status>=500||status===429||['session_expired','build_request_interrupted','request_conflict',
        'ai_audit_incomplete','ai_quality_unresolved','ai_build_unavailable','needs_review'].includes(result.error)){
        showUnavailableProposal(changeRequest,result.error,result.reasons);
        return;
      }
      if(changeRequest){
        const candidates=Array.isArray(result.candidates)?result.candidates.slice(0,8):[];
        state.pendingCheaper=result.error==='cheaper_category_required';
        state.pendingCooler=result.error==='cooler_type_required';
        const needsExplanation=!result.error?.startsWith('part_request_')||
          (result.error==='part_request_not_found'&&originalMessage);
        if(needsExplanation&&!candidates.length&&!state.pendingCheaper&&!state.pendingCooler&&
            !isCatalogBuildChange(changeRequest)&&await explainFailedChange(requestGeneration,originalMessage||changeRequest))return;
        const messages={
          cooler_type_required:'Какое охлаждение Вы хотите вместо текущего: воздушный кулер или СЖО? Модель указывать не обязательно.',
          cheaper_category_required:'Какую комплектующую хотите заменить на более дешёвую? Например, видеокарту, SSD или корпус.',
          cheaper_build_unavailable:'Не удалось повторно проверить исходную сборку для сравнения цен. Попробуйте обновить предложение.',
          cheaper_part_not_in_build:'Этой комплектующей нет в текущей сборке. Укажите другую деталь.',
          cheaper_part_unavailable:'Для этой детали нет более дешёвого варианта.',
          cheaper_part_no_build:'Не нашёл более дешёвую совместимую замену, которая снизит итоговую цену сборки.',
          part_request_incompatible:'Этот SSD не подходит к текущей плате. Сначала выберем подходящий вариант.',
          part_request_needs_review:'Для этого SSD не подтверждено крепление на текущей плате.',
          part_request_options:'Предлагаю сначала варианты, подходящие к текущей плате.',
          part_request_ambiguous:'Найдено несколько исполнений. Уточните подходящий вариант или артикул.',
          part_request_not_found:'Не удалось применить изменение к доступным товарам. Опишите, какого результата Вы хотите добиться.',
          part_request_category_mismatch:'Название товара не совпадает с указанным типом комплектующей.',
          larger_ssd_baseline_unknown:'Не удалось подтвердить объём текущего SSD или характеристики платы. Укажите желаемый объём, например «Поставь SSD на 2 ТБ».',
          larger_ssd_unavailable:'В каталоге сейчас нет SSD большего объёма с подтверждённой совместимостью с текущей платой.',
          faster_cpu_baseline_unknown:'Не удалось сверить процессор в исходном предложении. Обновите расчёт перед заменой.',
          faster_cpu_unavailable:'Среди доступных процессоров нет модели, которую удалось подтвердить как более быструю по сопоставимым тестам в заданных условиях.',
          faster_cpu_incompatible:'Более быстрые процессоры из каталога требуют изменения других деталей этой сборки.',
          replacement_source_expired:'Исходное предложение устарело. Обновите расчёт перед заменой.',
          replacement_quote_changed:'Цена, наличие или совместимость изменились во время проверки. Запросите замену ещё раз.',
          replacement_scope_required:'Для этого изменения нужно уточнить, какие детали можно менять.',
          replacement_no_fit:'Не нашёл замену, которую можно проверить с остальными деталями текущей сборки.',
          replacement_over_budget:`Совместимая замена увеличит итог до ${money(result.minimumTotal)}. Увеличьте бюджет, если такая сумма подходит.`,
          quiet_build_unavailable:'Не удалось проверить текущую сборку для сравнения уровня шума.',
          quiet_baseline_unknown:'Для вентилятора в текущей сборке нет подтверждённого уровня шума в дБ(A), поэтому сравнить его с заменой пока нельзя.',
          quiet_part_no_build:`Паспортный шум выбранного охлаждения — ${Number.isFinite(result.referenceNoiseDba)?`${escapeHTML(result.referenceNoiseDba)} дБ(A)`:'неизвестен'}. Более тихую совместимую замену с подтверждённым показателем сейчас не нашёл.`,
          invalid_memory_request:'Укажите объём оперативной памяти от 8 до 128 ГБ.',
          requested_part_unavailable:'Запрошенная деталь сейчас недоступна для подбора в Вашем городе.',
          requested_part_no_build:'С запрошенной деталью не удалось собрать проверенный совместимый вариант.',
          resolution_requirement_unmet:`Запрошенная деталь не подходит под выбранное разрешение ${escapeHTML(result.resolution||'')}. Нужна видеокарта с подтверждённым результатом от ${escapeHTML(result.minimumReferenceFps||'заданного минимума')} FPS в контрольных тестах и памятью от ${escapeHTML(result.minimumVramGB||'')} ГБ.`,
          resolution_budget_unmet:`При выбранном разрешении минимальная подходящая сборка стоит ${Number.isFinite(result.minimumTotal)?money(result.minimumTotal):'дороже допустимого бюджета'}. Текущий бюджет с допуском 5% — ${Number.isFinite(result.budgetLimit)?money(result.budgetLimit):'недостаточен'}.`
        };
        const box=bot(`<p>${messages[result.error]||'Не удалось проверить изменение. Уточните, какую комплектующую хотите изменить.'}</p>${!candidates.length&&Array.isArray(result.reasons)?`<ul>${result.reasons.map(r=>`<li>${escapeHTML(r)}</li>`).join('')}</ul>`:''}<p class="muted">Предыдущее предложение остаётся без изменений.</p>`);
        if(candidates.length){
          const currentBuild=state.currentBuild;
          const chooseCandidate=candidate=>{
            if(busy||state.step!=='proposal'||state.currentBuild!==currentBuild)return;
            pendingProposalAction=null;
            void loadProposal(generation,candidate.changeRequest||`Заменить на ${candidate.skuOver}`,null,Date.now(),null,null,deliveryDeadline);
          };
          const offerCandidates=(host)=>{
          const options=document.createElement('div');options.className='choices';
          for(const candidate of candidates){
            const button=document.createElement('button');
            button.type='button';button.className='choice';
            button.textContent=`${candidate.name} · ${money(candidate.price)}`;
            button.addEventListener('click',()=>{
              if(button.disabled||busy||state.step!=='proposal'||state.currentBuild!==currentBuild)return;
              user(candidate.name);
              chooseCandidate(candidate);
            });
            messageActions.add(button);
            options.append(button);
          }
          host.append(options);
          pendingProposalAction={build:currentBuild,candidates,chooseCandidate,
            accept:()=>{if(candidates.length===1)chooseCandidate(candidates[0]);else offerCandidates(bot('<p>Какой вариант выбрать?</p>'));},
            decline:()=>{bot('<p>Оставил прежнюю сборку.</p>');offerCheckout();}};
          };
          offerCandidates(box);
        }
        textMode('Уточните пожелание…',state.pendingCheaper?'Например: видеокарту или SSD.':
          state.pendingCooler?'Воздушный кулер или СЖО?':'Опишите желаемое изменение.');
        return;
      }
      state.currentBuild=null;
      state.buildCriteria=criteria;
      if(result.error==='resolution_budget_unmet'||result.error==='resolution_requirement_unmet'){
        const detail=result.error==='resolution_budget_unmet'
          ? `Для выбранного разрешения ${escapeHTML(result.resolution||'')} не нашёл подходящую сборку в бюджете или в пределах +5%. Минимальная стоимость по текущему каталогу — ${Number.isFinite(result.minimumTotal)?money(result.minimumTotal):'неизвестна'}.`
          : `Для выбранного разрешения ${escapeHTML(result.resolution||'')} нет подходящей доступной видеокарты с подтверждённым результатом от ${escapeHTML(result.minimumReferenceFps||'заданного минимума')} FPS в контрольных тестах и от ${escapeHTML(result.minimumVramGB||'')} ГБ видеопамяти.`;
        bot(`<p>${detail}</p><p>Можно увеличить бюджет или выбрать другое разрешение. Сборку, не соответствующую Вашему выбору, не предлагаю.</p>`);
        textMode('Изменить пожелания…','Измените бюджет или разрешение.');
        return;
      }
      showUnavailableProposal(changeRequest);
      return;
    }
    removeMessage(waiting);
    if(!result?.build)throw new Error('invalid_build_response');
    if(noAiMode&&typeof result.sessionId==='string')state.sessionId=result.sessionId;
    if(result.replacement){
      delete state.unfinishedBuild;
      presentReplacement(result,requestGeneration);
      return true;
    }
    state.partPreferences=result.partPreferences||state.partPreferences;
    state.pendingCheaper=false;state.pendingCooler=false;
    delete state.unfinishedBuild;
    state.currentBuild=result.build;
    if(isIntercityDelivery(result.build))state.intercityDelivery=true;
    if(result.build.deliveryCity&&!state.deliveryCity)state.deliveryCity=result.build.deliveryCity;
    state.buildCriteria=buildCriteriaKey();
    const originals=[result.build,...(result.build.variants||[])];
    const previousSelections=state.variantQuoteDate===result.build.createdAt?state.caseSelections:null;
    const selections={};
    const visible=distinctCaseQuotes(originals,previousSelections||{});
    const offers=visible.map(({index,quote})=>{
      if(quote.caseAppearance)selections[index]=quoteCaseSku(quote);
      return quote;
    });
    state.caseSelections=selections;
    const restoredIndex=visible.findIndex(o=>o.index===state.variantIndex);
    let active=savedQuote&&state.variantQuoteDate===result.build.createdAt?Math.max(0,restoredIndex):0;
    const shareCalculation=sharePdfAction('calculation',()=>({caseSelections:selections,variantQuoteDate:result.build.createdAt}),
      ()=>quoteActions===proposalMessage);
    const renderOffer=build=>{
    const city=build.city;
    const delivery=isIntercityDelivery(state);
    const address=pickupAddress(build.pickupBranch);
    const shipping=delivery&&(address||state.deliveryCity)?`<p class="note">${address?`Филиал сборки — ${escapeHTML(address)}. `:''}${state.deliveryCity?` Город доставки — <strong>${escapeHTML(state.deliveryCity)}</strong>.`:''}</p>`:'';
    const hasBonusPrice=part=>Number.isFinite(part.bonusPrice)&&part.bonusPrice>0;
    const clubPricing=clubQuotePricing(build);
    const bonusTotal=clubPricing?.total??null;
    const clubSavings=(clubPricing?.promotion?' · экономия к рассрочке '+money(clubPricing.discount?.amount??0):clubSavingsMarkup(clubPricing))
      +promotionMarkup(clubPricing?.promotion);
    const rows=orderedQuoteParts(build.parts).map(part=>{
      const name=productNameMarkup(part);
      const quantity=part.quantity>1?`${part.quantity} шт. × `:'';
      const paymentPrice=build.budgetPayment==='full'? (part.loanPrice>0?`В рассрочку: ${money(part.loanPrice)}<br>`:''):
        hasBonusPrice(part)?`Клубная цена: ${money(part.bonusPrice)}<br>`:'';
      const stock=(part.inCity??part.transferBusinessDays===0)?`Есть в наличии в ${escapeHTML(city)}`:
        `Перемещение до ${escapeHTML(city)} — ${part.transferBusinessDays} раб. дн.`;
      return `<div class="part"><span>${escapeHTML(part.category)}</span><strong>${money(part.price)}</strong><span class="part-name">${quantity}${name}</span><small class="part-details">${paymentPrice}${stock}</small></div>`;
    }).join('');
    const readiness=readinessBenefits(offers,active);
    const advantages=offerBenefits(offers,active,readiness,offers.length===originals.length&&offers.every((offer,i)=>offer===originals[i]));
    const usbWarnings=Array.isArray(build.warnings)?build.warnings.filter(value=>typeof value==='string'&&!(build.minimumEstimate&&build.overBudget&&value.startsWith('Для минимального подходящего варианта не хватает '))).map(value=>`<p class="budget-alert">${escapeHTML(value)}</p>`).join(''):'';
    const urgent=build.urgency;
    const urgentBranch=build.pickupOptions?.find(branch=>branch.code===urgent?.branchCode);
    const urgentAddress=pickupAddress(urgentBranch||build.pickupBranch||{code:urgent?.branchCode});
    const urgentNote=urgent&&build.readyDate?[
      urgentAddress&&!delivery?`Выдача: ${escapeHTML(urgentAddress)}.`:'',
      urgent.mode==='local'?(build.sameDayAssembly?'Все детали есть в филиале.':'Все детали есть в городе.'):
        `Нужно привезти: ${(urgent.transfers||[]).map(part=>escapeHTML(part.name)+(part.quantity>1?` × ${part.quantity}`:'')).join(', ')}.`,
      build.assemblyBusinessDays===0||build.sameDayAssembly===true?assemblyTiming(build):''
    ].filter(Boolean).join(' '):null;
    const timing=delivery?`${transferTiming(build,true)} ${assemblyTiming(build,true)}`:
      urgentNote??(build.pickupOptions?.length>1?'Срок зависит от филиала. При выборе филиала покажем дату и стоимость.':`${transferTiming(build)} ${assemblyTiming(build)}`);
    const deliveryTerms=delivery?usesManagerDelivery()?`<p class="note">${managerDeliveryTerms}</p>`:
      deliveryTermsMarkup(build.deliveryPolicy||intercityAssembly?.delivery):'';
    const noise=result.noiseComparison;
    const noiseNote=noise&&Number.isFinite(noise.previousDba)&&Number.isFinite(noise.selectedDba)
      ? `<p>По паспортным данным вентилятора: ${escapeHTML(noise.previousName)} — ${noise.previousDba} дБ(A), ${escapeHTML(noise.selectedName)} — ${noise.selectedDba} дБ(A). Это сравнение деталей, а не измерение шума всего ПК.</p>`:'';
    const fpsEstimate=build.fpsEstimate;
    const fpsEstimateNote=fpsEstimate?.source==='pc-builds.com'&&
      /^https:\/\/pc-builds\.com\/fps-calculator\/result\//.test(fpsEstimate.url)&&
      Number.isFinite(fpsEstimate.averageFps)
      ? `<p class="note"><a href="${escapeHTML(fpsEstimate.url)}" target="_blank" rel="noopener noreferrer">Оценка pc-builds.com</a> для ${escapeHTML(fpsEstimate.game)} при ${fpsEstimate.resolution==='4K'?'4K':'QHD'} и средних настройках: около ${escapeHTML(fpsEstimate.averageFps)} FPS. Это расчёт сайта для модели CPU и GPU, не измерение предложенной сборки; он не влияет на подбор.${fpsEstimate.resolution==='4K'&&fpsEstimate.averageFps<60?' До 60 FPS на этих настройках оценка не дотягивает.':''}</p>`:'';
    const budgetDetails=(build.budgetComparisons||[]).map(c=>`<details><summary>${money(c.total)} · ${c.total>=build.total?'доплата':'экономия'} ${money(Math.abs(c.total-build.total))}</summary><p>${escapeHTML(c.reason)}</p><ul>${orderedQuoteParts(c.parts).map(p=>`<li>${escapeHTML(p.name)}${p.quantity>1?' × '+p.quantity:''}</li>`).join('')}</ul></details>`).join('');
    const heading=build.minimumEstimate&&build.overBudget
      ?(build.catalogFallback&&build.preferenceNotes?.length?'Минимальная сборка по каталогу':'Минимальная подходящая сборка')
      :'Подбор системного блока';
    return `<div class="proposal"><div class="pdf-share-heading"><h3>${heading} · ${money(build.total)}</h3>${shareIcon('Поделиться PDF расчёта')}</div><small class="pdf-share-status" role="status"></small>${offers.length>1?'<div class="offer-switch" role="group" aria-label="Варианты сборки">'+offers.map((o,i)=>`<button type="button" data-offer="${i}" aria-pressed="${i===active}">${offerSwitchLabel(o,i,offers[0])}</button>`).join('')+'</div>':''}<p class="note">Город сборки: ${escapeHTML(city)} · ${!state.budget&&state.partPreferences?.minimumCost?'Минимальная стоимость':'Ваш бюджет: '+money(build.budget)}</p>${shipping}${deliveryDateMarkup(build.readyDate,delivery?'Ориентир готовности к отправке':undefined)}${build.overBudget?`<p class="budget-alert">Доплата к бюджету <strong>${money(build.budgetDeficit??(build.total-(build.effectiveBudget??build.budget)))}</strong></p>`:''}${(build.preferenceNotes||[]).map(note=>`<p class="budget-alert">${escapeHTML(note)}</p>`).join("")}${advantages}${upgradeMarkup(build,originals[visible[active].index])}${caseChoicesMarkup(originals[visible[active].index],build)}${rows}${usbWarnings}<div class="part"><span>Сборка компьютера</span><strong>Бесплатно</strong></div><div class="total"><span>Итого</span><span>${money(build.total)}</span></div>${build.budgetPayment==='full'?`<p class="note">Итог при полной оплате${clubSavings}</p>`:bonusTotal!==null?`<p class="note">Клубная цена (при оплате сразу): <strong>${money(bonusTotal)}</strong>${clubSavings}</p>`:''}<p class="note">${timing}</p>${deliveryTerms}${fpsEstimateNote}<p class="note">${clubPricing?.promotion?'Цена действует до '+new Date(build.expiresAt).toLocaleString('ru-RU',{timeZone:'Asia/Almaty',dateStyle:'short',timeStyle:'short'})+' по времени Астаны.':'Цена действительна один день с момента этого предложения.'}</p>${noiseNote}${budgetDetails?'<h4>Что даёт доплата в пределах бюджета</h4>'+budgetDetails:''}</div>`;};
    let build=offers[active];state.currentBuild=build;
    state.variantIndex=visible[active].index;state.variantQuoteDate=result.build.createdAt;
    const proposalMessage=bot(renderOffer(build));
    const proposalTranscript=transcript.at(-1);
    proposalMessage.addEventListener('click',event=>{
      const share=event.target.closest?.('.pdf-share');
      if(share&&quoteActions===proposalMessage&&state.step==='proposal'&&state.currentBuild===build&&!busy){
        void shareCalculation(share,proposalMessage.querySelector('.pdf-share-status'));return;
      }
      const upgradeButton=event.target.closest?.('button[data-upgrade]');
      if(upgradeButton&&quoteActions===proposalMessage&&state.step==='proposal'&&state.currentBuild===build&&!busy){
        const suggestion=upgradeFor(build,originals[visible[active].index]);
        if(suggestion&&!suggestion.caseSku)openBuildEditor(suggestion);
        else upgradeButton.textContent='Обновите расчёт';
        return;
      }
      const button=event.target.closest?.('button[data-case-sku]')||event.target.closest?.('button[data-offer]');
      if(!button||button.disabled||busy||quoteActions!==proposalMessage||state.step!=='proposal'||state.currentBuild!==build)return;
      const sku=button.dataset.caseSku;
      if(sku){
        const index=visible[active].index;
        const original=originals[index];
        const selected=original.caseAppearance?.sku===sku?original:original.caseOptions?.find(o=>o.caseAppearance.sku===sku);
        if(!selected||selected===build)return;
        if(state.calculationId&&state.sessionId){
          const body={action:'track_case_choice',...calculationReference(),sessionId:state.sessionId,
            quoteDate:state.variantQuoteDate,variant:index,caseSku:sku,previousSku:build.caseAppearance?.sku};
          void fetch(apiUrl('api/orders'),{method:'POST',headers:{'Content-Type':'application/json'},
            keepalive:true,body:JSON.stringify(body)}).catch(()=>{});
        }
        offers[active]=selected;
        selections[index]=sku;
      }else active=Number(button.dataset.offer);
      build=offers[active];state.currentBuild=build;
      state.variantIndex=visible[active].index;state.variantQuoteDate=result.build.createdAt;
      const html=renderOffer(build);
      proposalMessage.querySelector('.proposal').outerHTML=html;
      proposalMessage.querySelector(sku?'[data-case-sku][aria-pressed="true"]':'[data-offer][aria-pressed="true"]')?.focus({preventScroll:true});
      if(proposalTranscript)proposalTranscript.html=html;
      saveChat();
    });
    const proposedAt=Date.now();
    if(state.firstOfferMs===undefined&&Number.isSafeInteger(state.firstSelectionStartedAt))
      state.firstOfferMs=Math.max(0,proposedAt-state.firstSelectionStartedAt);
    proposalMessage.querySelector('.proposal')?.setAttribute('data-calculation-ms',String(Math.max(0,proposedAt-selectionStartedAt)));
    if(showCheckoutPrompt)offerCheckout(()=>build);
    quoteActions=proposalMessage;
    refreshBrief();
    return true;
  }catch{
    if(requestGeneration!==generation){removeMessage(waiting);return;}
    removeMessage(waiting);
    if(preservePendingBuild){
      const pending=state.pendingBuild;
      choices('Связь с сервером прервалась. Проверьте результат, когда соединение восстановится.', ['Проверить результат'],()=>{
        if(busy||requestGeneration!==generation||state.pendingBuild!==pending)return;
        void loadProposal(generation,changeRequest,originalMessage,pending.startedAt,pending.request);
      });
    }else if(deliveryDeadline)bot('<p>Не удалось проверить выбранный срок. Попробуйте ещё раз.</p>');
    else showUnavailableProposal(changeRequest);
  }finally{
    clearTimeout(requestTimer);clearInterval(elapsedTimer);
    if(requestGeneration===generation){
      if(!preservePendingBuild)delete state.pendingBuild;
      saveChat();
    }
    if(ownsBusy&&requestGeneration===generation){
      busy=false;input.readOnly=false;form.querySelector('button').disabled=false;saveChat();
    }
  }
}
function choices(question, options, next, grid = false, preface = '') {
  noInput();
  const box = bot(`${preface}<p>${question}</p>`);
  return appendChoices(box,question,options,next,grid,preface);
}
function clarificationButtons(box,details){
  const options=details.answers.map(label=>({label,silent:true,value:details.video?'Исходные видео для монтажа — '+label:label}));
  if(state.tasks)options.push({label:'Не знаю, подберите сами',silent:true,value:false});
  if(options.length)appendChoices(box,details.question,options,value=>{
    if(busy)return;
    delete state.clarification;
    if(value===false){
      user('Не знаю, подберите сами');
      if(!state.cpu)state.cpu='На усмотрение специалиста';
      state.skippedTaskQuestions='Без уточнений';
      continueIntake();
      refreshBrief();
      return;
    }
    submit(value);
  },false,'');
  textMode('Или напишите свой ответ…',options.length?'Выберите вариант или ответьте своими словами.':'Ответьте своими словами.',false,false,false);
}
function appendChoices(box,question,options,next,grid,preface){
  const choice=activeChoice={question,options,grid,preface,step:state.step};
  const group = document.createElement('div');
  group.className = 'choices' + (grid ? ' grid' : '');
  for (const option of options) {
    const item = typeof option === 'string' ? {label:option} : option;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'choice';
    if(item.checkout)button.classList.add('choice-checkout');
    button.disabled = !!item.disabled;
    button.innerHTML = `<span>${escapeHTML(item.label)}</span>${item.disabled?'<small>Позже</small>':icon('arrow-up-right')}`;
    button.addEventListener('click',()=>{
      if(button.disabled||activeChoice!==choice||state.step!==choice.step)return;
      if(!item.silent)button.classList.add('selected');
      if(item.checkout)disableMessageActions();
      else if(!item.silent)user(button.querySelector('span').textContent);
      next(item.value ?? item.label);
      refreshBrief();
    });
    messageActions.add(button);
    group.append(button);
  }
  box.append(group);
  if(['city','cpu','budget-payment','build-ready'].includes(state.step)&&canInterpretIntake())
    textMode('Или задайте вопрос…','Ответы для подбора сохранятся.',false,false,false);
  scrollLatest();
  return group;
}
function askCity(opening=false) {
  state.step=opening?'intake':'city';
  if(!demoMode && organizationCities===null){
    noInput('Загружаем города организации…');
    const currentGeneration=generation;
    void (statusPromise || updateStatus()).then(()=>{
      if(currentGeneration!==generation||state.step!==(opening?'intake':'city'))return;
      if(organizationCities?.length)askCity(opening);
      else choices('Города получения пока недоступны.', ['Повторить загрузку'], ()=>{statusPromise=updateStatus();askCity(opening);});
    });return;
  }
  const cities=demoMode?['Павлодар','Алматы','Астана']:organizationCities;
  if(!cities?.length){choices('Нет активных филиалов получения.', ['Повторить загрузку'], ()=>{organizationCities=null;statusPromise=updateStatus();askCity(opening);});return;}
  const cityQuestion='В каком городе Вам нужен системный блок?';
  let question=cityQuestion;
  if(opening){
    const telegram=telegramLaunch?window.Telegram?.WebApp:null;
    const firstName=telegram?.initData?telegram.initDataUnsafe?.user?.first_name:null;
    const name=typeof firstName==='string'?firstName.trim().slice(0,100):'';
    const greeting=name?`Здравствуйте, ${escapeHTML(name)}!`:'Здравствуйте!';
    question=canInterpretIntake()?`${greeting} Чем могу помочь? Напишите вопрос или выберите город для подбора нового ПК.`:`${greeting} ${cityQuestion}`;
  }
  const options=intercityAssembly?[...cities,'Другой город']:cities;
  choices(question,options,chooseCity,true);
  if(opening&&!demoMode)textMode('Напишите вопрос или опишите задачу…','Можно указать город, задачи, комплектующие и бюджет.',false,false,false);
}

function publicDeliveryUrl(value){
  try{
    const url=new URL(value);
    return url.protocol==='https:'&&!url.username&&!url.password?url:null;
  }catch{return null;}
}
function deliveryTermsMarkup(policy){
  if(!policy?.terms)return '';
  const terms=publicDeliveryUrl(policy.terms_url);
  return `<p class="note"><strong>Доставка в другой город</strong><br>${escapeHTML(policy.terms).replace(/\r?\n/g,'<br>')}${terms?`<br><a href="${escapeHTML(terms.href)}" target="_blank" rel="noopener noreferrer">Подробные условия доставки</a>`:''}</p>`;
}
function intercityContact(city,build){
  const contact=publicDeliveryUrl((build?.deliveryPolicy||intercityAssembly?.delivery)?.contact_url);
  if(!contact)return '';
  const whatsapp=['wa.me','api.whatsapp.com'].includes(contact.hostname);
  if(whatsapp){
    const message=['Здравствуйте! Подскажите, пожалуйста, срок и стоимость доставки системного блока.',`Город доставки — ${city}.`];
    if(build){
      const assembly=pickupAddress(build.pickupBranch);
      message.push(`Расчёт — ${money(build.total)}.`);
      if(assembly)message.push(`Филиал сборки — ${assembly}.`);
      const readyDate=build.readyDate||build.pickupBranch?.readyDate;
      if(readyDate)message.push(`Ориентир готовности к отправке — ${formatDeliveryDate(readyDate)}.`);
      if(build.parts?.length){
        message.push('','Комплектующие');
        for(const part of orderedQuoteParts(build.parts))message.push(`• ${part.name} · арт. ${part.skuOver} · ${part.quantity} шт.`);
      }
    }
    contact.searchParams.set('text',message.join('\n'));
  }
  return `<br><a href="${escapeHTML(contact.href)}" target="_blank" rel="noopener noreferrer">${whatsapp?'Написать менеджеру в WhatsApp':'Связаться с продавцом по доставке'}</a>`;
}

function askDeliveryCity(){
  if(!state.currentBuild)return;
  if(Date.parse(state.currentBuild.expiresAt)<=Date.now()){
    bot('<p>Срок действия цены истёк. Проверю актуальные цены и наличие.</p>');
    state.step='proposal';
    void loadProposal();
    return;
  }
  state.step='deliverycity';
  choices('В какой город или населённый пункт нужна доставка?', ['К расчёту'],returnToDeliveryQuote);
  textMode('Введите город или населённый пункт','Например, Шымкент');
  input.maxLength=120;
}
function returnToDeliveryQuote(){
  state.step='proposal';
  offerCheckout();
}
function showDeliveryContact(){
  state.step='delivery';
  const city=state.deliveryCity;
  const ready=state.currentBuild?.readyDate;
  const date=ready?` Ориентир готовности к отправке — ${formatDeliveryDate(ready)}.`:'';
  choices(`Город доставки — <strong>${escapeHTML(city)}</strong>.${date}${intercityContact(city,state.currentBuild)}`,
    [{label:'Изменить город доставки',value:'city'}, {label:'К расчёту',value:'back'}],
    action=>action==='city'?askDeliveryCity():returnToDeliveryQuote());
}
async function saveDeliveryCity(city){
  state.deliveryCity=city;
  showDeliveryContact();
  if(!state.sessionId||!state.variantQuoteDate)return;
  try{
    await fetch(apiUrl('api/pc-build'),{method:'POST',signal:AbortSignal.timeout(5000),
      headers:{'Content-Type':'application/json','X-Build-Delivery-City':'1'},
      body:JSON.stringify({sessionId:state.sessionId,variantQuoteDate:state.variantQuoteDate,deliveryCity:city})});
  }catch{/* The destination is still available to the customer and the seller's contact link. */}
}
const purposeQuestion='Для каких целей нужен компьютер?';
const purposeOptions=['Для игр','Для офиса','Для работы и творчества'];
const taskPrompts={
  'Для игр':{
    question:'Для каких игр и других занятий Вы подбираете компьютер?',
    hint:'Например, любимые игры, высокие настройки графики или стримы.'
  },
  'Для работы и творчества':{
    question:'С какими рабочими или творческими задачами должен справляться компьютер?',
    hint:'Например, монтаж видео, обработка фото, дизайн, музыка или 3D.'
  }
};

function canInterpretIntake(){
  return !demoMode&&!noAiMode&&(aiAvailable||customerBuildQueue&&!aiFallbackReason);
}
function collectIntake(text,interpret=false){
  const cities=demoMode?['Павлодар','Алматы','Астана']:organizationCities||[];
  const {gamingResolution,urgent,localStock,...profile}=parseBuildIntake(text,cities);
  const answers=intakeChoices(text);
  if(interpret)delete profile.budget;
  if(answers.budgetPayment)state.budgetPayment=answers.budgetPayment;
  if(answers.minimumCost||answers.memory)state.partPreferences={skus:{},...state.partPreferences,
    ...(answers.minimumCost?{minimumCost:true}:{}),...(answers.memory?{memoryLayout:answers.memory}:{})};
  for(const [key,value] of Object.entries(profile))if(key==='budget'||!state[key])state[key]=value;
  if(gamingResolution&&!/исходные видео для монтажа/iu.test(text)&&profile.purpose!=='Для работы и творчества'&&(!state.partPreferences?.gamingResolution||interpret))
    state.partPreferences={skus:{},...state.partPreferences,gamingResolution};
  if(urgent!==undefined||localStock)state.partPreferences={skus:{},...state.partPreferences,...(urgent!==undefined?{urgent}:{}),...(localStock?{localStock}: {})};
  state.intakeText=[state.intakeText,text].filter(Boolean).join('\n').slice(0,1900);
}
function askBudgetPayment(preface=''){
  state.step='budget-payment';
  const prices={'Полная оплата':'full','В рассрочку':'installment'};
  choices(state.budget?'По каким ценам подобрать сборку в рамках бюджета?':'Как планируете оплатить ПК?',Object.keys(prices),label=>{
    state.budgetPayment=prices[label];
    continueIntake();
  },false,preface);
}
function continueIntake(preface=''){
  if(isBelowMinimumBudget(state.budget)){askForMinimumBudget(state.budget);return;}
  if(state.pendingIntake&&state.city&&state.purpose&&canInterpretIntake()){
    const message=state.pendingIntake;delete state.pendingIntake;
    state.step='tasks';void aiTurn(message);return;
  }
  if(state.partPreferences?.minimumCost&&!state.budget)state.budget=null;
  if(hasBuildBrief(state)||state.skippedTaskQuestions)state.cpu||='На усмотрение специалиста';
  const question=nextBuildQuestion(state);
  if(!demoMode&&organizationId===1&&!state.budgetPayment&&question==='build'){
    askBudgetPayment(preface);
    return;
  }
  switch(question){
    case 'city':askCity();break;
    case 'purpose':
      state.step='purpose';
      choices(purposeQuestion,purposeOptions,choosePurpose);
      if(!demoMode)textMode('Или напишите пожелания…','Можно сразу перечислить все требования.',false,false,false);
      break;
    case 'tasks': {
      state.step='tasks';
      const prompt=taskPrompts[state.purpose];
      const box=bot(`<p>${prompt?.question||'С какими программами Вы работаете?'} </p><p class="muted">Можно указать любые пожелания к ПК. Диалог сохранится с расчётом. Не указывайте контакты в сообщении.</p>`);
      const skip=document.createElement('button');
      skip.type='button';skip.className='task-skip';skip.textContent='Сразу к расчёту';
      skip.addEventListener('click',()=>{
        if(skip.disabled||busy||state.step!=='tasks')return;
        submit('Без уточнений');
      });
      messageActions.add(skip);
      box.querySelector('p:last-child').append(skip);
      textMode(prompt?'Опишите задачи…':'Игры или рабочие программы…',prompt?.hint||'Опишите задачи своими словами');
      break;
    }
    case 'resolution':
      state.partPreferences={skus:{},...state.partPreferences,gamingResolution:'1080p'};
      continueIntake(preface);break;
    case 'budget':askBudget(preface);break;
    case 'build':chooseCpu(state.cpu||'На усмотрение специалиста');break;
  }
}
function choosePurpose(value){
  state.purpose=value;
  continueIntake();
}
function chooseCity(value){
  if(value==='Другой город'){
    if(!intercityAssembly){
      choices('Междугородний расчёт пока недоступен.', ['К списку городов'],()=>askCity());
      return;
    }
    state.intercityDelivery=true;
    state.city=intercityAssembly.city;
  }else{
    delete state.intercityDelivery;
    delete state.deliveryCity;
    state.city=value;
  }
  input.maxLength=chatMessageLimit;
  continueIntake();
}
function showBuildReady(){
  state.step='build-ready';
  const details=[isIntercityDelivery(state)?'Доставка в другой город':state.city,state.purpose,
    state.tasks,state.budget?money(state.budget):'Минимальная стоимость',state.cpu].filter(Boolean);
  noInput();
  const buttonLabel='Рассчитать';
  choices('Условия для расчёта собраны.', [buttonLabel],()=>{
    if(state.step!=='build-ready'||busy)return;
    if(!noAiMode&&!state.sessionId){chooseCpu(state.cpu);return;}
    state.step='proposal';
    noInput('Ожидаем расчёт');
    void loadProposal();
  },false,`<p>${details.map(escapeHTML).join(' · ')}</p>`);
}
function offerCatalogFallback(reason,identity=null){
  state.step='build-ready';state.catalogFallbackReason=reason;state.catalogFallbackJob=identity;
  const text=reason==='ai_temporarily_limited'?'Достигнут лимит запросов. Можно продолжить без ИИ по тем же условиям.':reason==='ai_funds_exhausted'
    ?'Средства на API ИИ закончились. Можно продолжить подбор по каталогу с Вашими условиями.'
    :'ИИ недоступен. Можно продолжить подбор по каталогу с Вашими условиями.';
  noInput();
  choices(text,['Подобрать по каталогу'],()=>{
    if(busy)return;
    noAiMode=true;state.catalogMode=true;state.sessionId=null;state.aiSelectionSent=false;
    delete state.pendingAI;
    showCatalogBuildStatus();
    continueIntake();
  });
}
function chooseCpu(value){
        state.cpu=value;
        if(demoMode)showProposal();
        else {
          state.step='proposal';state.currentBuild=null;
          textMode('Обсудить пожелания…','Собираю проверенный вариант…',false,false,false);
          if(customerBuildQueue&&!noAiMode&&aiFallbackReason){
            if(aiFallbackToken)state.catalogFallbackToken=aiFallbackToken;
            offerCatalogFallback(aiFallbackReason);return;
          }
          if(customerBuildQueue&&noAiMode){
            showBuildReady();return;
          }
          const useDialogue=(customerBuildQueue&&!noAiMode)||aiAvailable||Boolean(state.skippedTaskQuestions&&!noAiMode);
          if(!useDialogue){busy=true;input.readOnly=true;form.querySelector('button').disabled=true;}
          const proposalGeneration=generation;
          void (useDialogue?aiTurn(state.skippedTaskQuestions||state.intakeText||value,{budget:state.budget,cpu:state.cpu},'initial_build'):loadProposal(proposalGeneration)).finally(()=>{
            if(proposalGeneration!==generation)return;
            busy=false;input.readOnly=false;form.querySelector('button').disabled=false;
            focusAnswer();
          });
        }
}
function showProposal() {
  state.step='proposal';
  state.currentBuild={maxTransferBusinessDays:5,expiresAt:new Date(Date.now()+86400000).toISOString()};
  const city=state.city==='Другой город'?'Алматы':state.city;
  // Explicitly fictional line items for layout review; not generated recommendations.
  const parts=[['Процессор','Модель будет определена при подборе','85 000 ₸'],['Охлаждение процессора','Модель будет определена при подборе','20 000 ₸'],['Материнская плата','Модель будет определена при подборе','65 000 ₸'],['Оперативная память','Модель будет определена при подборе','35 000 ₸'],['Видеокарта','Модель будет определена при подборе','160 000 ₸'],['SSD-накопитель','Модель будет определена при подборе','30 000 ₸'],['Блок питания','Модель будет определена при подборе','30 000 ₸'],['Корпус','Модель будет определена при подборе','25 000 ₸']];
  bot(`<p>Вот как будет выглядеть предложение сборки.</p><div class="proposal"><div class="demo-label">ПРИМЕР ОФОРМЛЕНИЯ · Условные суммы, не данные p1. Этот пример не рассчитан под Ваш бюджет и задачи.</div><h3>Ваш системный блок</h3><p class="note">Город сборки: ${escapeHTML(city)} · Ваш бюджет: ${money(state.budget)}</p>${parts.map(([name,detail,price],i)=>`<div class="part"><span>${name}</span><strong>${price}</strong><small>${detail}<br>${i===1?'Пример: перемещение — 5 рабочих дней':'Пример: в городе сборки · без перемещения'}</small></div>`).join('')}<div class="part"><span>Сборка компьютера</span><strong>Бесплатно</strong></div><div class="total"><span>Итого в примере</span><span>450 000 ₸</span></div><p class="note">Пример срока: максимум 5 рабочих дней на перемещение + 2 рабочих дня на сборку. Проверка совместимости будет подключена вместе с AI и базой характеристик.</p></div><p>Что Вы хотели бы изменить? Если всё устраивает, напишите об этом — выберем филиал получения и способ оплаты.</p>`);
  textMode('Обсудить сборку…','Для просмотра следующего этапа напишите «Сборка устраивает». Изменения пока не рассчитываются.');
  refreshBrief();
}
function askPayment(fromCalculation=false) {
  if(!state.currentBuild){bot('<p>Не могу перейти к оплате, пока нет рассчитанной и проверенной сборки.</p>');return;}
  if(!demoMode&&!state.currentBuild.pickupBranch){askPickup();return;}
  state.step='payment';
  trackCalculationStep('payment');
  $('#order-panel').hidden=true;
  bot(`<p>Сборка согласована. ${transferTiming(state.currentBuild)} ${assemblyTiming(state.currentBuild)}</p>`);
  const full=paymentPricedBuild(state.currentBuild,'Полная оплата');
  const installment=paymentPricedBuild(state.currentBuild,'В рассрочку');
  if(!demoMode&&(state.currentBuild.paymentPricing==='p1'||state.currentBuild.parts?.some(part=>part.bonusPrice>0))){
    if(full||installment)bot(full?promotionMarkup(clubQuotePricing(full)?.promotion)+`<p>Полная оплата — <strong>${money(full.total)}</strong>. ${installment?`В рассрочку — <strong>${money(installment.total)}</strong>.`:'Для этой сборки цена в рассрочку недоступна.'}</p>`:
      '<p>Для части деталей нет клубной цены. Для этой сборки доступна рассрочка.</p>');
  }
  const methods=[...(full?['Полная оплата']:[]),...(installment?['В рассрочку']:[])];
  if(!methods.length){
    bot('<p>Цена оплаты пока недоступна. Обновите расчёт или начните новый подбор.</p>');
    noInput('');
    return;
  }
  const select=method=>{
    finish(method,fromCalculation);
    if(fromCalculation)void startOrder();
  };
  choices('Как Вам удобнее оплатить?', methods, value=>{
    state.payment=value;
    if(value==='В рассрочку') select(value);
    else {
      state.step='method';
      choices('Выберите способ оплаты', ['Удалённая оплата Kaspi','Удалённая оплата картой'], select);
    }
  });
}
function askPickup() {
  state.step='pickup';
  const options=state.currentBuild?.pickupOptions || [];
  if(!options.length){
    bot('<p>Нет подтверждённых вариантов получения. Нужно обновить подбор.</p>');
    state.step='proposal';textMode('Обсудить сборку…','Попросите обновить предложение.');return;
  }
  trackCalculationStep('pickup');
  choices('Где Вам удобно получить компьютер?', options.map(branch=>({
    value:branch.code,
    label:`${pickupAddress(branch)||'Адрес уточняется'} · готовность ${branch.readyDate.split('-').reverse().join('.')} · ${money(branch.total)}`,
  })), code=>{void selectPickup(code);});
}
async function selectPickup(code) {
  const currentGeneration=generation;
  const original=state.currentBuild;
  busy=true;noInput('Проверяем выбранный филиал…');
  try{
    const skus=Object.fromEntries(original.parts.filter(part=>original.parts.filter(other=>other.category===part.category).length===1)
      .map(part=>[part.category,String(part.skuOver)]));
    const response=await fetch(apiUrl('api/pc-build'),{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({sessionId:state.sessionId,city:state.city,purpose:state.purpose,budget:state.budget,cpu:state.cpu,
        tasks:state.tasks||'',graphicsPreference:state.graphicsPreference||null,pickupBranch:code,...calculationReference(),
        buildEngine:noAiMode?'local':'ai',...(original.budgetPayment?{budgetPayment:original.budgetPayment}:{}),
        proposalParts:original.parts.map(({skuOver,quantity})=>({skuOver,quantity})),
        partPreferences:{...state.partPreferences,skus:{...state.partPreferences?.skus,...skus}}})});
    const result=await response.json();
    if(currentGeneration!==generation)return;
    const build=result?.build;
    if(!response.ok||build?.pickupBranch?.code!==code){
      bot('<p>Наличие или маршрут изменились. Обновлю предложение и варианты получения.</p>');
      state.step='proposal';await loadProposal(currentGeneration);return;
    }
    const composition=b=>JSON.stringify(b.parts.map(p=>[p.skuOver,p.category,p.quantity]).sort(([a],[b])=>a.localeCompare(b)));
    if(composition(build)!==composition(original)){
      bot('<p>Состав сборки изменился. Покажу новое предложение для согласования.</p>');
      state.step='proposal';await loadProposal(currentGeneration);return;
    }
    if(noAiMode&&typeof result.sessionId==='string')state.sessionId=result.sessionId;
    state.currentBuild=build;
    const branch=build.pickupBranch;
    bot(`<p>Получение: <strong>${escapeHTML(pickupAddress(branch)||'Адрес уточняется')}</strong>. Готовность: ${branch.readyDate.split('-').reverse().join('.')}. Стоимость: ${money(build.total)}.</p>`);
    const quoted=original.pickupOptions.find(b=>b.code===code);
    if(build.total!==original.total||!quoted||quoted.readyDate!==branch.readyDate||quoted.total!==build.total){
      choices('Подтверждаете стоимость и срок для этого филиала?', ['Подтвердить','Выбрать другой филиал'], value=>{
        if(value==='Подтвердить')askPayment();else {state.currentBuild.pickupBranch=null;askPickup();}
      });
    }else askPayment();
  }catch{
    if(currentGeneration===generation){bot('<p>Не удалось проверить филиал. Выберите его ещё раз.</p>');askPickup();}
  }finally{if(currentGeneration===generation){busy=false;refreshBrief();}}
}
function explicitlyAcceptsBuild(text) {
  const affirmative=/сборк[ау]\s+(меня\s+)?устраивает|всё\s+устраивает|мне\s+подходит\s+сборка|этот\s+вариант\s+(мне\s+)?подходит|принимаю\s+(эту\s+)?сборку|согласен|согласна/i.test(text);
  const negative=/не\s+(?:устраивает|подходит|согласен|согласна)/i.test(text);
  const edit=/[?？]|(?<!\p{L})(?:но|если|пока)(?!\p{L})|с\s+ценой|по\s+цене|замен|измен|поменя|хочу|нужно|добав|убер|дорог|дешев/iu.test(text);
  return affirmative&&!negative&&!edit;
}
function buildFingerprint(build){
  return JSON.stringify({rulesVersion:build.rulesVersion||null,...(build.urgency||build.manualEdit?{readyDate:build.readyDate}:{}),calendarVersion:build.calendarVersion||0,total:build.total,
    parts:(build.parts||[]).map(part=>[part.skuOver,part.category,part.name,
      part.quantity,part.price,part.bonusPrice??null,part.loanPrice??null,part.transferBusinessDays]).sort(([a],[b])=>a.localeCompare(b))});
}
async function confirmCurrentBuild(){
  if(busy||!state.currentBuild)return;
  const original=state.currentBuild;
  const intercity=isIntercityDelivery(state)||isIntercityDelivery(original);
  if(intercity&&!usesManagerDelivery()){askDeliveryCity();return;}
  disableMessageActions();
  if(Date.now()>=Date.parse(original.expiresAt||0)){
    state.currentBuild=null;
    bot('<p>Срок действия цены истёк. Проверю актуальные цены и наличие, затем покажу предложение для подтверждения.</p>');
    await loadProposal();return;
  }
  // An explicit acceptance approves this displayed total, not a silent budget
  // waiver. Revalidate the exact parts without another AI selection.
  const acceptedBudget=Math.max(state.budget,Math.ceil(original.total));
  const acceptedPreferences={...state.partPreferences,
    ...(Number.isFinite(state.partPreferences?.maxTotal)&&state.partPreferences.maxTotal<original.total?{maxTotal:Math.ceil(original.total)}:{})};
  const currentGeneration=generation;
  busy=true;input.readOnly=true;form.querySelector('button').disabled=true;
  try{
    const response=await fetch(apiUrl('api/pc-build'),{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({sessionId:state.sessionId,city:state.city,purpose:state.purpose,budget:acceptedBudget,cpu:state.cpu,
        tasks:state.tasks||'',graphicsPreference:state.graphicsPreference||null,...calculationReference(),
        ...(intercity?{intercityDelivery:true,pickupBranch:original.pickupBranch?.code}:{}),
        buildEngine:noAiMode?'local':'ai',...(original.budgetPayment?{budgetPayment:original.budgetPayment}:{}),
        proposalParts:original.parts.map(({skuOver,quantity})=>({skuOver,quantity})),
        partPreferences:acceptedPreferences})});
    const result=await response.json();
    if(currentGeneration!==generation)return;
    if(!response.ok||!result?.build){
      state.currentBuild=null;
      bot('<p>Не удалось повторно подтвердить состав, цену и наличие. Обновлю предложение перед согласованием.</p>');
      await loadProposal(currentGeneration);return;
    }
    if(buildFingerprint(result.build)!==buildFingerprint(original)||
       intercity&&(!isIntercityDelivery(result.build)||!result.build.pickupBranch?.code||
         original.pickupBranch?.code&&result.build.pickupBranch.code!==original.pickupBranch.code)){
      state.currentBuild=null;
      bot('<p>Состав, условия или правила подбора изменились. Покажу актуальное предложение; для него потребуется новое согласие.</p>');
      await loadProposal(currentGeneration);return;
    }
    state.budget=acceptedBudget;state.partPreferences=acceptedPreferences;
    if(noAiMode&&typeof result.sessionId==='string')state.sessionId=result.sessionId;
    state.currentBuild=result.build;state.buildCriteria=buildCriteriaKey();
    if(intercity)askPayment();
    else askPickup();
  }catch{
    if(currentGeneration===generation){
      bot('<p>Повторная проверка сейчас недоступна. Попробуйте подтвердить сборку позже.</p>');
      offerCheckout();
    }
  }finally{
    if(currentGeneration===generation){busy=false;input.readOnly=false;form.querySelector('button').disabled=false;}
  }
}
function usesManagerDelivery(){
  return !demoMode&&organizationId===1;
}
function finish(method,calculationOnly=false) {
  state.method=method;
  if(demoMode){state.step='finished';bot('<p>Демонстрация завершена. Реальная заявка не отправлена.</p>');noInput();refreshBrief();return;}
  if(!state.currentBuild?.pickupBranch){bot('<p>Сначала выберите филиал получения.</p>');askPickup();return;}
  const intercity=isIntercityDelivery(state.currentBuild);
  const priced=paymentPricedBuild(state.currentBuild,method);
  if(!priced){bot('<p>Клубная цена недоступна. Выберите рассрочку или обновите расчёт.</p>');askPayment();return;}
  state.step=calculationOnly?'calculation':'order';
  if(!calculationOnly)trackCalculationStep('review');
  $('#order-title').textContent=calculationOnly?'Расчёт завершён':'Расчёт стоимости готов';
  $('#order-form').hidden=true;$('#order-actions').hidden=calculationOnly;$('#order-calculation-actions').hidden=!calculationOnly;
  $('#order-download-calculation').disabled=false;$('#order-calculation-only').disabled=false;
  $('#order-calculation-note').hidden=!calculationOnly;
  $('#order-calculation-status').textContent=calculationOnly?calculationSaveNote():'';
  const orderStart=$('#order-start');
  orderStart.textContent='Оформить заказ';
  orderStart.disabled=false;
  const orderHandoff=$('#order-handoff-calculation');
  orderHandoff.hidden=!calculationOnly;
  orderHandoff.disabled=false;
  $('#order-calculation-pdf').hidden=true;$('#order-pdf-error').hidden=true;
  const shareHost=$('#checkout-share');
  shareHost.innerHTML=shareIcon('Поделиться PDF выбранной сборки');
  const shareButton=shareHost.querySelector('button'),shareSelected=sharePdfAction('selected');
  $('#checkout-share-status').textContent='';
  shareButton.addEventListener('click',()=>shareSelected(shareButton,$('#checkout-share-status')));
  const summary=$('#order-summary');
  summary.replaceChildren();
  for(const part of orderedQuoteParts(priced.parts)){
    const item=document.createElement('li');
    item.textContent=part.name+(part.quantity>1?' — '+part.quantity+' шт.':'');
    const fans=quotePartInstalledFans(part,state.currentBuild.caseAppearance);
    if(fans){
      const detail=document.createElement('small');
      detail.className='order-case-fans';
      detail.textContent='Штатные вентиляторы: '+fans;
      item.append(detail);
    }
    summary.append(item);
  }
  const terms=$('#order-terms');
  terms.replaceChildren();
  const branch=state.currentBuild.pickupBranch;
  const pricing=clubQuotePricing(priced);
  const club=method===null?pricing:null;
  const promo=['В рассрочку','Рассрочка Kaspi'].includes(method)?null:pricing?.promotion;
  for(const [label,value] of [
    ['Итого',money(priced.total)],
    ...(club&&club.total!==priced.total?[['Клубная цена',money(club.total)]]:[]),
    ...(promo?[['Акция',promotionText(promo)]]:[]),
    [intercity?'Филиал сборки':'Получение',pickupAddress(branch)||'Адрес уточняется'],
    ...(intercity?[['Город доставки',priced.deliveryCity||'Укажете в заявке']]:[]),
    [intercity?'Ориентировочная готовность к отправке':'Ориентировочная дата готовности',branch.readyDate.split('-').reverse().join('.')],
    ...(method?[['Способ оплаты',method]]:[])
  ]){
    const row=document.createElement('div');
    const term=document.createElement('dt');
    const detail=document.createElement('dd');
    term.textContent=label;
    detail.textContent=value;
    row.append(term,detail);
    terms.append(row);
  }
  const identity=paymentQuoteIdentity(state.currentBuild,method);
  const key=JSON.stringify([method,identity,branch.code,intercity]);
  if(state.orderQuoteKey!==key||!state.orderRequestId){
    state.orderQuoteKey=key;state.orderRequestId=Array.from(crypto.getRandomValues(new Uint8Array(24)),b=>b.toString(16).padStart(2,'0')).join('');
  }
  noInput('');
  clearOrderContact();$('#order-name').value='';$('#order-error').textContent='';$('#order-site-error').textContent='';$('#order-panel').hidden=false;
  refreshBrief();saveChat();
}
function showOrderReceipt(){
  const cancelled=state.orderStatus==='cancelled';
  const siteOrder=state.method===null;
  const title=cancelled?'Заявка отменена.':siteOrder?'Заявка сохранена':'Ваша заявка принята.';
  const total=state.orderTotal??state.currentBuild?.total;
  const date=state.currentBuild?.pickupBranch?.readyDate||state.currentBuild?.readyDate;
  const terms=[
    Number.isFinite(total)?['Стоимость сборки',money(total)]:null,
    !cancelled&&/^\d{4}-\d{2}-\d{2}$/.test(date)?
      [isIntercityDelivery(state.currentBuild)?'Готовность к отправке':'Дата получения',date.split('-').reverse().join('.')]:null,
  ].filter(Boolean);
  const card=document.createElement('section');
  card.className='order-receipt';
  const receiptNote=siteOrder?'Расчёт можно открыть заново и оформить через менеджера.':
    'В рабочее время с вами свяжется наш менеджер и согласует способ оплаты и варианты получения заказа.';
  card.innerHTML=`<h3>${title}</h3><p class="order-receipt-number">Заявка №${escapeHTML(state.orderId)}</p>${cancelled?'':'<p>'+receiptNote+'</p>'}${terms.length?'<dl>'+terms.map(([label,value])=>`<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')+'</dl>':''}`;
  bot('',true).append(card);
  noInput('');
  if(cancelled)return null;
  const pdf=document.createElement('button');
  pdf.type='button';pdf.className='primary order-receipt-download';
  pdf.textContent='Скачать PDF заявки';
  const status=document.createElement('p');
  status.className='order-receipt-pdf-status';status.setAttribute('role','status');
  const receiptGeneration=generation;
  const active=()=>receiptGeneration===generation&&!pdf.disabled;
  const request=savedCalculationRequest()||{sessionId:state.sessionId,requestId:state.orderRequestId,preview:false,...calculationReference()};
  if(siteOrder){
    const reopen=editorButton('Продолжить оформление',async()=>{
      if(reopen.disabled||receiptGeneration!==generation)return;
      reopen.disabled=true;
      status.textContent='Открываем расчёт…';
      try{
        let token=request.resumeToken;
        if(!token){
          const response=await fetch(apiUrl('api/orders'),{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({action:'resume_legacy',...request})});
          if(!response.ok)throw Error('saved_calculation_unavailable');
          token=(await response.json()).resume_token;
        }
        if(receiptGeneration!==generation)return;
        if(!savedTokenPattern.test(token||''))throw Error('saved_calculation_unavailable');
        status.textContent='';
        await openSavedCalculation(token,{explicit:true});
      }catch{if(receiptGeneration===generation)status.textContent='Не удалось открыть расчёт. Попробуйте ещё раз.';}
      finally{if(receiptGeneration===generation)reopen.disabled=false;}
    });
    reopen.className='choice choice-checkout order-receipt-site';
    card.append(reopen);
    messageActions.add(reopen);
  }
  card.append(pdf,status);
  messageActions.add(pdf);
  const fileName=`${appName} — заявка ${state.orderId}.pdf`;
  let loading=false,downloadLink=null;
  const download=async()=>{
    if(loading||!active())return;
    loading=true;pdf.setAttribute('aria-busy','true');status.textContent='Готовим PDF…';
    try{
      if(telegramLaunch&&window.location.protocol==='https:'){
        if(!downloadLink||Date.now()>=downloadLink.validUntil){
          const {url}=await requestPdfLink(request);
          downloadLink={url,validUntil:Date.now()+4*60000};
        }
        if(!active())return;
        const telegram=window.Telegram?.WebApp;
        if(telegram?.isVersionAtLeast?.('8.0')&&typeof telegram.downloadFile==='function'){
          try{telegram.downloadFile({url:downloadLink.url,file_name:fileName});}
          catch{startPdfDownload(downloadLink.url,fileName);}
        }else startPdfDownload(downloadLink.url,fileName);
      }else await downloadPdfFile(request,fileName,active);
      if(active())status.textContent='';
    }catch{
      if(active())status.textContent='Не удалось скачать PDF. Нажмите кнопку ещё раз.';
    }finally{loading=false;pdf.removeAttribute('aria-busy');}
  };
  pdf.addEventListener('click',download);
  return download;
}
let orderTelegramPermission;
async function orderTelegramDelivery(){
  const telegram=telegramLaunch&&window.Telegram?.WebApp;
  const initData=telegram?.initData;
  if(typeof initData!=='string'||!initData||initData.length>8192)return {};
  if(!telegram.initDataUnsafe?.user?.allows_write_to_pm&&telegram.isVersionAtLeast?.('6.9')!==false&&typeof telegram.requestWriteAccess==='function'){
    orderTelegramPermission??=new Promise(resolve=>{
      const timeout=setTimeout(()=>resolve(false),12000);
      const done=allowed=>{clearTimeout(timeout);resolve(allowed===true);};
      try{telegram.requestWriteAccess(done);}catch{done(false);}
    });
    if(!await orderTelegramPermission)return {};
  }
  const alias=new URLSearchParams(window.location.search).get('bot');
  return {telegramDelivery:{initData,...(alias?{alias}:{})}};
}
async function sendOrder(event){
  event?.preventDefault();
  if(busy||state.step!=='order'||!state.method||!state.currentBuild?.pickupBranch||$('#order-form').hidden)return;
  const button=$('#order-confirm'),error=$('#order-error');
  const name=$('#order-name').value.trim(),contact=$('#order-contact').value.trim();
  if(!name||!contact){
    error.textContent='Укажите имя и телефон или email для менеджера.';
    if(!name)editOrderName();else showManualOrderContact();
    return;
  }
  const intercity=isIntercityDelivery(state.currentBuild),destination=$('#order-delivery-city');
  const deliveryCity=intercity?destination.value.trim():null;
  if(intercity&&!deliveryCity){
    error.textContent='Укажите город или населённый пункт доставки.';
    destination.focus();
    return;
  }
  const contactDetails={name,contact,consent:true,...(deliveryCity?{deliveryCity}:{})};
  const currentGeneration=generation,buttonText=button.textContent;
  busy=true;button.disabled=true;error.textContent='';
  button.textContent='Сохраняем заявку…';
  button.setAttribute('aria-busy','true');
  try{
    const telegram=await orderTelegramDelivery();
    if(currentGeneration!==generation)return;
    const resumed=Boolean(savedCalculationRequest());
    const request={
      ...(resumed?{action:'resume_checkout',resumeToken:state.resumeToken,confirmation:state.resumeConfirmation}:
        {sessionId:state.sessionId,requestId:state.orderRequestId,...calculationReference()}),
      ...contactDetails,buildConsent:true,consentVersion:'order-contact-v2',paymentMethod:state.method,quote:paymentQuoteIdentity(state.currentBuild,state.method),
      journey:journeyData()
    };
    const response=await fetch(apiUrl('api/orders'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...request,...telegram})});
    const result=await response.json();if(currentGeneration!==generation)return;
    if(resumed&&response.ok&&(result.completed||result.checkout_url)){
      $('#order-panel').hidden=true;state.step='finished';
      bot(`<p>${result.completed?'Заказ по этому расчёту уже оформлен на сайте OVER.':'По этому расчёту уже был переход на сайт OVER.'}</p>`);
      noInput('');return;
    }
    if(resumed&&response.ok&&result.build&&typeof result.confirmation==='string'){
      state.currentBuild=result.build;state.resumeConfirmation=result.confirmation;
      finish(state.method);
      busy=false;
      await startOrder(contactDetails);
      if(currentGeneration===generation)error.textContent='Проверьте актуальные цену и срок, затем подтвердите заявку.';
      return;
    }
    if(resumed&&!response.ok){
      error.textContent=response.status===404?'Сохранённый расчёт недоступен.':
        result.error==='saved_parts_unavailable'?'Эту комплектацию сейчас нельзя собрать. Чтобы подобрать замену, начните новый расчёт.':
        result.error==='invalid_contact'?'Укажите корректное имя и телефон или email.':
        result.error==='invalid_delivery_city'?'Проверьте название города или населённого пункта.':
        result.error==='payment_price_unavailable'?'Клубная цена недоступна. Откройте расчёт заново и выберите способ оплаты.':
        'Не удалось проверить условия. Попробуйте ещё раз.';
      return;
    }
    if(!response.ok||!Number.isSafeInteger(result.id)){
      error.textContent=result.error==='quote_changed'?'Цена, наличие или срок изменились. Обновите расчёт и подтвердите условия заново.':result.error==='payment_price_unavailable'?'Клубная цена недоступна. Обновите расчёт или выберите рассрочку.':result.error==='invalid_contact'?'Укажите корректное имя и телефон или email.':result.error==='delivery_confirmation_required'?'Проверьте название города или населённого пункта.':result.error==='confirmed_quote_required'?'Сеанс предложения истёк. Обновите расчёт перед оформлением.':'Не удалось сохранить заявку. Повторите отправку — дубликат не создастся.';
      if(['quote_changed','confirmed_quote_required','payment_price_unavailable'].includes(result.error)){
        $('#order-panel').hidden=true;clearOrderContact();state.step='proposal';state.currentBuild=null;
        bot('<p>Перед отправкой заявки нужно обновить предложение.</p>');textMode('Обновить расчёт…','Напишите «Обновить расчёт».');
      }
      return;
    }
    state.orderId=result.id;state.orderTotal=paymentPricedBuild(state.currentBuild,state.method)?.total;state.step='finished';$('#order-panel').hidden=true;$('#order-name').value='';clearOrderContact();
    state.orderStatus=result.status;
    try{localStorage.removeItem(savedCalculationKey());}catch{}
    const download=showOrderReceipt();
    refreshBrief();saveChat();
    if(download)await download();
  }catch{if(currentGeneration===generation)error.textContent='Не удалось получить подтверждение. Повторите отправку — дубликат не создастся.';}
  finally{
    if(currentGeneration===generation){
      busy=false;button.disabled=false;
      button.textContent=buttonText;button.removeAttribute('aria-busy');
    }
  }
}
const shareGlyph='<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m8.7 10.5 6.6-4m-6.6 7 6.6 4"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="5" r="3"/><circle cx="18" cy="19" r="3"/></svg>';
function shareIcon(label){
  return '<button type="button" class="pdf-share" aria-label="'+label+'" title="'+label+'">'+shareGlyph+'</button>';
}
async function requestPdfLink({preview=true,...payload}){
  const response=await fetch(apiUrl('api/orders/pdf'),{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({...payload,preview,downloadLink:true})});
  if(!response.ok)throw Error(response.status===409?'pdf_quote_expired':'pdf_unavailable');
  const {token,messageId}=await response.json();
  if(typeof token!=='string'||!/^[a-f0-9]{48}$/.test(token))throw Error('pdf_unavailable');
  const url=new URL(apiUrl('api/orders/pdf'),window.location.href);
  url.searchParams.set('token',token);
  return {url:url.href,messageId};
}
function showPdfDownload(status,url){
  const link=document.createElement('a');
  link.href=url;link.target='_blank';link.rel='noopener noreferrer';link.textContent='Скачать PDF';
  status.textContent='PDF готов. ';
  status.append(link);
}
function sharePdfAction(scope,extra=()=>({}),isActive=()=>true){
  let file,cachedRequest;
  return async(button,status)=>{
    if(button.disabled)return;
    button.disabled=true;status.textContent='Готовлю PDF…';
    try{
      const fileName=scope==='selected'?'Сборка.pdf':'Расчёт.pdf';
      const request=(scope==='selected'&&state.step==='calculation'&&savedCalculationRequest())||
        {sessionId:state.sessionId,requestId:state.orderRequestId,preview:true,scope,paymentMethod:state.method,...extra()};
      if(telegramLaunch&&window.location.protocol==='https:'){
        const telegram=window.Telegram?.WebApp||await telegramReady;
        const nativeShare=telegram?.initData&&telegram.isVersionAtLeast?.('8.0')&&typeof telegram.shareMessage==='function';
        const alias=new URLSearchParams(window.location.search).get('bot');
        const shareAsLink=/^web/i.test(telegram?.platform||'')||(window.parent&&window.parent!==window);
        const {url,messageId}=await requestPdfLink({...request,shareLink:true,
          ...(nativeShare?{telegramShare:{initData:telegram.initData,alias,...(shareAsLink?{asLink:true}:{})}}:{})});
        if(!isActive())return;
        showPdfDownload(status,url);
        const shareUrl=new URL('https://t.me/share/url');
        shareUrl.searchParams.set('url',url);
        shareUrl.searchParams.set('text','Расчёт ПК в PDF. Ссылка действует один час.');
        const shareLink=document.createElement('a');
        shareLink.href=shareUrl.href;shareLink.target='_blank';shareLink.rel='noopener noreferrer';
        shareLink.textContent='Поделиться в Telegram';status.append(shareLink);
        if(nativeShare&&messageId){
          try{telegram.shareMessage(messageId);return;}catch{/* Keep the download link available. */}
        }
        if(typeof telegram?.openTelegramLink==='function'){
          try{telegram.openTelegramLink(shareUrl.href);return;}catch{/* Keep the download link available. */}
        }
        if(telegram?.isVersionAtLeast?.('8.0')){
          try{telegram.downloadFile?.({url,file_name:fileName});}catch{/* The client can use the HTTPS link. */}
        }
        return;
      }
      const payload=JSON.stringify(request);
      if(!file||cachedRequest!==payload){
        const response=await fetch(apiUrl('api/orders/pdf'),{method:'POST',headers:{'Content-Type':'application/json'},
          body:payload});
        if(!response.ok)throw Error();
        file=new File([await response.blob()],fileName,{type:'application/pdf'});
        cachedRequest=payload;
      }
      if(navigator.canShare?.({files:[file]})&&navigator.share){
        if(navigator.userActivation?.isActive===false){status.textContent='PDF готов. Коснитесь значка, чтобы выбрать приложение.';return;}
        await navigator.share({files:[file]});
        status.textContent='';
      }else{
        const url=URL.createObjectURL(file),link=document.createElement('a');
        link.href=url;link.download=file.name;link.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
        status.textContent='PDF скачан. Его можно отправить из загрузок.';
      }
    }catch(error){
      if(error.name==='AbortError')status.textContent='';
      else status.textContent=error.message==='pdf_quote_expired'?'Срок расчёта истёк. Обновите предложение.':'Не удалось подготовить PDF. Попробуйте ещё раз.';
    }
    finally{button.disabled=!isActive();}
  };
}
function startPdfDownload(url,fileName){
  const link=document.createElement('a');
  link.href=url;link.download=fileName;link.referrerPolicy='no-referrer';link.click();
}
async function downloadPdfFile(request,fileName,active=()=>true){
  const response=await fetch(apiUrl('api/orders/pdf'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request)});
  if(!response.ok)throw Error('pdf_unavailable');
  const file=await response.blob();
  if(!active())return;
  const url=URL.createObjectURL(file);
  try{startPdfDownload(url,fileName);}
  finally{setTimeout(()=>URL.revokeObjectURL(url),60000);}
}
async function downloadClientPdf(preview,active=()=>true){
  $('#order-pdf-error').hidden=true;
  try{
    const request=savedCalculationRequest()||{sessionId:state.sessionId,requestId:state.orderRequestId,preview,paymentMethod:state.method,
      scope:'selected',
      caseSelections:state.caseSelections,variantQuoteDate:state.variantQuoteDate};
    await downloadPdfFile(request,`${appName} — расчёт.pdf`,active);
    return true;
  }catch{
    if(!active())return false;
    if(!$('#order-panel').hidden){
      $('#order-pdf-error').textContent='Не удалось скачать PDF. Попробуйте ещё раз.';$('#order-pdf-error').hidden=false;
    }else{bot('<p>Не удалось скачать PDF. Попробуйте ещё раз.</p>');choices('Документ по сборке',['Скачать PDF'],()=>{void downloadClientPdf(preview);});}
    return false;
  }
}
function clearOrderContact(){
  orderContactVersion++;
  $('#order-delivery-city').value='';$('#order-delivery-city').required=false;
  $('#order-contact').value='';$('#order-contact').required=true;
  $('#order-contact-entry').hidden=false;$('#order-telegram-contact').hidden=true;
  $('#order-share-phone').disabled=false;$('#order-share-phone').hidden=false;
  $('#order-manual-contact').hidden=true;$('#order-contact-status').textContent='';
}
function editOrderName(){
  $('#order-name-summary').hidden=true;$('#order-name-entry').hidden=false;
  $('#order-name').focus();
}
function showManualOrderContact(){
  $('#order-contact-entry').hidden=false;$('#order-contact').required=true;
  $('#order-manual-contact').hidden=true;$('#order-contact').focus();
}
async function startOrder(draft={}){
  if(busy||!['order','calculation'].includes(state.step)||!$('#order-form').hidden)return;
  if(!state.method){askPayment(state.step==='calculation');return;}
  if(state.step==='calculation')finish(state.method);
  const version=orderContactVersion;
  const telegram=telegramLaunch?(window.Telegram?.WebApp||await telegramReady):null;
  if(version!==orderContactVersion||busy||state.step!=='order'||!$('#order-form').hidden)return;
  const profile=telegram?.initData?telegram.initDataUnsafe?.user:null;
  const name=$('#order-name');
  if(draft.name)name.value=draft.name;
  if(!name.value.trim()&&profile){
    name.value=[profile.first_name,profile.last_name].map(value=>typeof value==='string'?value.trim():'').filter(Boolean).join(' ').slice(0,100);
  }
  const hasName=Boolean(name.value.trim());
  $('#order-name-preview').textContent=name.value;
  $('#order-name-summary').hidden=!hasName;$('#order-name-entry').hidden=hasName;
  const canShare=!draft.contact&&Boolean(telegram?.initData&&telegram.isVersionAtLeast?.('6.9')&&typeof telegram.requestContact==='function');
  if(draft.contact)$('#order-contact').value=draft.contact;
  $('#order-telegram-contact').hidden=!canShare;$('#order-manual-contact').hidden=!canShare;
  $('#order-contact-entry').hidden=canShare;$('#order-contact').required=!canShare;
  const intercity=isIntercityDelivery(state.currentBuild);
  $('#order-delivery-city-entry').hidden=!intercity;
  const destination=$('#order-delivery-city');
  destination.required=intercity;
  if(intercity)destination.value=draft.deliveryCity||state.currentBuild.deliveryCity||'';
  $('#order-form').hidden=false;$('#order-actions').hidden=true;
  trackCalculationStep('contact');
  $('#order-calculation-note').hidden=true;$('#order-pdf-error').hidden=true;
  (hasName?(canShare?$('#order-share-phone'):$('#order-contact')):name).focus();
}
function shareOrderPhone(){
  const telegram=window.Telegram?.WebApp,button=$('#order-share-phone');
  if(busy||state.step!=='order'||$('#order-form').hidden||$('#order-telegram-contact').hidden||button.disabled)return;
  const version=orderContactVersion,status=$('#order-contact-status'),contact=$('#order-contact');
  button.disabled=true;status.textContent='';
  function received(shared,result){
    if(version!==orderContactVersion||state.step!=='order'||$('#order-form').hidden)return;
    button.disabled=false;
    const phone=result?.responseUnsafe?.contact?.phone_number;
    const number=typeof phone==='string'?phone.trim().replace(/^\+?/,'+'):'';
    if(shared&&/^\+\d{10,15}$/.test(number)){
      if(!contact.value.trim())contact.value=number;
      if(contact.value===number){
        $('#order-error').textContent='';
        status.textContent='Номер из Telegram: '+number;
        if($('#order-contact-entry').hidden){
          button.hidden=true;
          $('#order-confirm').focus();
        }
      }
    }else if(!contact.value.trim()){
      status.textContent=shared?'Telegram не передал номер. Укажите контакт вручную.':'Укажите телефон или email вручную.';
      showManualOrderContact();
    }
  }
  try{telegram.requestContact(received);}catch{received(true);}
}
function calculationSaveNote(){
  return savedCalculationRequest()||state.savedCalculationId===state.orderRequestId&&state.savedCalculationId?'Расчёт сохранён.':'Заявка не отправлена.';
}
async function keepCalculationOnly(){
  if(busy||state.step!=='order'||!state.currentBuild?.pickupBranch)return;
  const button=$('#order-calculation-only'),progress=$('#order-calculation-status'),note=$('#order-calculation-note');
  const error=$($('#order-form').hidden?'#order-site-error':'#order-error');
  const currentGeneration=generation;
  busy=true;button.disabled=true;clearOrderContact();error.textContent='';
  $('#order-form').hidden=true;$('#order-actions').hidden=false;note.hidden=false;
  progress.textContent='Сохраняем расчёт…';
  try{
    const telegram=await orderTelegramDelivery();
    if(currentGeneration!==generation)return;
    const response=await fetch(apiUrl('api/orders'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      action:'calculation_only',sessionId:state.sessionId,requestId:state.orderRequestId,buildConsent:true,...calculationReference(),
      paymentMethod:state.method,quote:paymentQuoteIdentity(state.currentBuild,state.method),journey:journeyData(),...telegram
    })});
    const result=await response.json();
    if(currentGeneration!==generation)return;
    if(!response.ok||!Number.isSafeInteger(result.id)){
      progress.textContent=['quote_changed','confirmed_quote_required','payment_price_unavailable'].includes(result.error)?
        'Расчёт устарел. Начните новый расчёт, чтобы получить актуальные условия.':
        'Не удалось сохранить расчёт. Нажмите «Пока только расчёт» ещё раз.';
      return;
    }
    state.savedCalculationId=state.orderRequestId;
    rememberCalculation(result.resume_token);
    finish(state.method,true);
    $('#order-title').focus();
  }catch{
    if(currentGeneration===generation)progress.textContent='Не удалось сохранить расчёт. Нажмите «Пока только расчёт» ещё раз.';
  }finally{
    if(currentGeneration===generation){busy=false;button.disabled=false;}
  }
  if(currentGeneration===generation&&state.step==='calculation')return downloadCalculationPdf();
}
async function downloadCalculationPdf(){
  const complete=state.step==='calculation';
  if(busy||(!complete&&state.step!=='order'))return;
  const button=$(complete?'#order-download-calculation':'#order-calculation-only');
  const link=$('#order-calculation-pdf'),status=$('#order-calculation-status');
  if(button.disabled)return;
  $('#order-form').hidden=true;$('#order-actions').hidden=complete;$('#order-calculation-note').hidden=false;
  $('#order-error').textContent='';clearOrderContact();
  button.disabled=true;link.hidden=true;link.removeAttribute('href');$('#order-pdf-error').hidden=true;
  const savedNote=calculationSaveNote();
  status.textContent='Готовим PDF. '+savedNote;
  $('#order-calculation-note').scrollIntoView({block:'nearest'});
  const version=orderContactVersion;
  const active=()=>version===orderContactVersion;
  try{
    if(!telegramLaunch||window.location.protocol!=='https:'){
      const downloaded=await downloadClientPdf(true,active);
      if(active())status.textContent=downloaded?savedNote+' Цена действует до срока, указанного в PDF.':savedNote;
      return;
    }
    const request=savedCalculationRequest()||{sessionId:state.sessionId,requestId:state.orderRequestId,paymentMethod:state.method,
      scope:'selected',
      caseSelections:state.caseSelections,variantQuoteDate:state.variantQuoteDate};
    const {url}=await requestPdfLink(request);
    if(version!==orderContactVersion||!$('#order-form').hidden)return;
    link.href=url;link.hidden=false;
    status.textContent=savedNote+' Цена действует до срока, указанного в PDF.';
    const telegram=window.Telegram?.WebApp;
    if(telegram?.isVersionAtLeast?.('8.0')){
      try{telegram.downloadFile?.({url,file_name:'Расчёт.pdf'});}catch{/* The download link remains available. */}
    }
  }catch{
    if(version===orderContactVersion)status.textContent=savedNote+' Не удалось подготовить PDF. Попробуйте ещё раз.';
  }finally{button.disabled=false;}
}
$('#order-start').addEventListener('click',()=>{void startOrder();});
$('#order-handoff-calculation').addEventListener('click',()=>{void startOrder();});
$('#order-calculation-only').addEventListener('click',()=>{if(!$('#order-actions').hidden)return keepCalculationOnly();});
$('#order-download-calculation').addEventListener('click',()=>void downloadCalculationPdf());
$('#order-new-calculation').addEventListener('click',()=>{if(state.step==='calculation')reset(true);});
$('#order-back-to-calculation').addEventListener('click',()=>{
  if(busy||$('#order-form').hidden)return;
  if(savedCalculationRequest()){finish(state.method,true);return;}
  return keepCalculationOnly();
});
$('#order-edit-name').addEventListener('click',editOrderName);
$('#order-share-phone').addEventListener('click',shareOrderPhone);
$('#order-manual-contact').addEventListener('click',showManualOrderContact);
$('#order-contact').addEventListener('input',()=>{$('#order-contact-status').textContent='';});
$('#order-form').addEventListener('keydown',event=>{
  if(event.key==='Enter'&&!event.isComposing&&['order-name','order-contact'].includes(event.target.id))event.preventDefault();
});
$('#order-form').addEventListener('submit',sendOrder);

function submit(text) {
  if(busy)return;
  text=text.trim();
  if(!text) return;
  if(state.step==='deliverycity'){
    text=text.replace(/\s+/gu,' ');
    if(text.length>120||!/\p{L}/u.test(text)||!/^[\p{L}\p{M}\p{N} .,ʼ’'‑–-]+$/u.test(text)){
      $('#input-hint').textContent='Укажите название города или населённого пункта.';
      input.setAttribute('aria-invalid','true');
      return;
    }
  }
  if(state.step==='budget') {
    const digits=text.replace(/[\s\u00a0\u202f]/g,'');
    if(canInterpretIntake()&&/\p{L}/u.test(text)&&!state.currentBuild){
      input.removeAttribute('aria-invalid');
      user(text);input.value='';resizeAnswer();
      state.intakeStep='budget';
      state.step='tasks';
      void aiTurn(text);
      return;
    }
    const amount=/^\d+$/.test(digits)?Number(digits):parseBuildIntake(text).budget;
    if(!Number.isSafeInteger(amount)||amount<=0) {
      $('#input-hint').textContent='Введите положительную целую сумму в тенге, например 500 000.';
      input.setAttribute('aria-invalid','true');
      return;
    }
    if(isBelowMinimumBudget(amount)){
      input.removeAttribute('aria-invalid');
      user(text);input.value='';resizeAnswer();
      askForMinimumBudget(amount);
      return;
    }
    state.budget=amount;
  }
  if(state.step==='proposal'){
    const digits=text.replace(/\s/g,'');
    const amount=/^\d+$/.test(digits)?Number(digits):parseBuildIntake(text).budget;
    if(isBelowMinimumBudget(amount)){
      user(text);input.value='';resizeAnswer();
      askForMinimumBudget(amount);
      return;
    }
  }
  input.removeAttribute('aria-invalid');
  const pending=state.step==='proposal'&&pendingProposalAction?.build===state.currentBuild?pendingProposalAction:null;
  pendingProposalAction=null;
  user(text);input.value='';resizeAnswer();
  if(pending){
    const ordinal=/^(?:вариант\s+)?([1-8])[.!]?$/iu.exec(text);
    const selected=ordinal&&pending.candidates?.[Number(ordinal[1])-1]||pending.candidates?.find(candidate=>
      [candidate.name,candidate.article,candidate.skuOver].some(value=>value&&value.toLowerCase()===text.toLowerCase()));
    if(selected){pending.chooseCandidate(selected);return;}
    if(/^(?:да(?:[,\s]+(?:подойд[её]т|подходит|давайте))?|подойд[её]т|подходит|соглас(?:ен|на)|подтверждаю)[.!]?$/iu.test(text)){
      void pending.accept();return;
    }
    if(/^(?:нет|оставь(?:те)? прежн\p{L}*\s+сборку|отмена)[.!]?$/iu.test(text)){pending.decline();return;}
  }
  if(['intake','purpose','tasks'].includes(state.step)&&skipsTaskQuestions(text)){
    collectIntake(text);
    state.pendingAI=null;
    state.skippedTaskQuestions=text;
    if(!state.purpose)state.purpose='Для офиса';
    if(state.budget&&!isBelowMinimumBudget(state.budget))bot(`<p>Подберу сборку под бюджет ${money(state.budget)}.</p>`);
    continueIntake();
    refreshBrief();
    return;
  }
  if(canInterpretIntake()&&['intake','city','purpose','tasks','budget-payment','cpu','build-ready'].includes(state.step)){
    state.intakeStep||=state.step;
    state.step='tasks';
    void aiTurn(text);
    return;
  }
  switch(state.step) {
    case 'deliverycity':
      void saveDeliveryCity(text);
      break;
    case 'intake':
    case 'purpose':
      input.maxLength=chatMessageLimit;
      collectIntake(text);
      continueIntake();
      break;
    case 'tasks':
      collectIntake(text);
      if(isBelowMinimumBudget(state.budget)){
        state.tasks=parseBuildIntake(text).tasks||state.tasks;
        askForMinimumBudget(state.budget);
        break;
      }
      if(demoMode||!aiAvailable&&(!customerBuildQueue||aiFallbackReason||noAiMode)){state.tasks=text;continueIntake();}
      else void aiTurn(text);
      break;
    case 'budget':
      continueIntake();
      break;
    case 'proposal':
      {
      const delivery=!demoMode&&state.currentBuild&&state.sessionId&&state.variantQuoteDate&&deliveryQuestion(text);
      if(delivery){
        void offerDeliveryDates(delivery,generation,deliveryChangeRequest(text));
        break;
      }
      if(state.currentBuild&&explicitlyAcceptsBuild(text)){
        if(Date.now()>=Date.parse(state.currentBuild.expiresAt||0)){
          state.currentBuild=null;bot('<p>Срок действия цены истёк. Сначала проверю актуальные цены и наличие, затем попрошу Вас подтвердить обновлённый вариант.</p>');
          loadProposal();break;
        }
        if(demoMode)askPayment();else void confirmCurrentBuild();break;
      }
      if(!demoMode){
        const answersCoolerQuestion=state.pendingCooler&&/воздушн|башн|сжо|водян|жидкостн/i.test(text)&&
          componentTypes(text).every(type=>type==='cooling');
        const answersPriceQuestion=state.pendingCheaper&&isPartCategory(text);
        state.pendingCooler=false;
        state.pendingCheaper=false;
        if(answersCoolerQuestion){
          void loadProposal(generation,`Замените кулер на ${text}`);
          break;
        }
        if(state.currentBuild&&(isCatalogBuildChange(text)||splitPartChanges(text).length>1)){
          void loadProposal(generation,text);
          break;
        }
        if(answersPriceQuestion){
          void loadProposal(generation,`Поставьте дешевле ${/^бп[.!]?$/iu.test(text)?'блок питания':text}`);
          break;
        }
        if(aiAvailable||(!noAiMode&&(customerBuildQueue||state.currentBuild))){void aiTurn(text);break;}
        if(isPartChange(text)){
          void loadProposal(generation,text);
          break;
        }
        const amount=parseBuildIntake(text).budget;
        if(amount)state.budget=amount;
        else if(/^(AMD|Intel)$/i.test(text))state.cpu=text.toUpperCase()==='AMD'?'AMD':'Intel';
        else state.tasks=text;
        bot('<p>Обновлю подбор по Вашим условиям без AI.</p>');
        void loadProposal();
        break;
      }
      if(/^(сборка устраивает|меня всё устраивает|меня все устраивает|согласен|согласна)[.!]?$/i.test(text)) askPayment();
      else {
        bot('<p>Это сообщение останется в диалоге. После подключения AI здесь появятся уточнения и обновлённая сборка с учётом Ваших пожеланий.</p><p>Сейчас можно продолжить обсуждение для проверки интерфейса или написать «Сборка устраивает», чтобы посмотреть этап оплаты.</p>');
        textMode('Напишите пожелания…','Прототип не распознаёт изменения и не пересчитывает комплектующие.');
      }
      break;
      }
  }
  refreshBrief();
}
async function openTelegramOffer(params,savedChat){
  const telegram=window.Telegram?.WebApp||await telegramReady;
  try{
    const variant=Number(params.get('variant')),action=params.get('action');
    const caseSku=action==='case'?params.get('caseSku'):null;
    if(!telegram?.initData||!['choose','edit','case'].includes(action)||!Number.isInteger(variant)||variant<0||
      (action==='case'&&!caseSku))throw Error();
    const r=await fetch(apiUrl('api/build-notification'),{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({offer:params.get('offer'),alias:params.get('bot'),variant,caseSku,initData:telegram.initData})});
    if(!r.ok)throw Error();
    const data=await r.json();
    const previous=savedChat?.state?.sessionId===data.sessionId?savedChat.state:null;
    state={...data.profile,sessionId:data.sessionId,step:'proposal',aiSelectionSent:true,partPreferences:data.partPreferences,
      calculationId:data.calculationId,calculationAttempt:data.calculationAttempt,
      journeyStartedAt:previous?.journeyStartedAt,firstSelectionStartedAt:previous?.firstSelectionStartedAt,firstOfferMs:previous?.firstOfferMs,
      ...(isIntercityDelivery(data.build)?{intercityDelivery:true}:{}),...(data.build.deliveryCity?{deliveryCity:data.build.deliveryCity}:{}),
      variantIndex:variant,variantQuoteDate:data.build.createdAt,...(caseSku?{caseSelections:{[variant]:caseSku}}:{})};
    messages.replaceChildren();transcript=[];
    if(!await loadProposal(generation,null,null,Date.now(),null,data))return;
    const clean=new URL(window.location.href);
    for(const key of ['offer','action','variant','caseSku'])clean.searchParams.delete(key);
    history.replaceState(null,'',clean.href);
    if(action==='choose'&&(!isIntercityDelivery(data.build)||usesManagerDelivery()))await confirmCurrentBuild();
    else if(action==='edit')openBuildEditor();
  }catch{bot('<p>Предложение недоступно. Проверьте, что открыли его в том же аккаунте Telegram и срок расчёта ещё действует.</p>');}
}
async function openSavedCalculation(token,{explicit=false}={}){
  const currentGeneration=generation;
  openingSavedCalculation=true;
  updateWelcomeStart();
  try{
    const response=await fetch(apiUrl('api/orders'),{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:'resume_view',resumeToken:token})});
    if(currentGeneration!==generation)return;
    if(response.status===404){
      try{localStorage.removeItem(savedCalculationKey());}catch{}
      if(explicit)bot('<p>Сохранённый расчёт недоступен. Можно начать новый подбор.</p>');
      return;
    }
    if(!response.ok)throw Error('saved_calculation_unavailable');
    const result=await response.json();
    if(currentGeneration!==generation)return;
    if(result.completed||result.manager_submitted){
      try{localStorage.removeItem(savedCalculationKey());}catch{}
      if(result.completed){bot('<p>Заказ по этому расчёту уже оформлен на сайте OVER.</p>');return;}
      state.method=result.payment_method;
      state.orderId=result.id;state.orderStatus=result.status;
      state.step='finished';state.resumeToken=token;
      showOrderReceipt();refreshBrief();return;
    }
    if(typeof result.build?.pickupBranch?.readyDate!=='string'||!Array.isArray(result.build.parts))throw Error('missing_calculation');
    rememberCalculation(token);
    if(explicit&&globalThis.history){
      const clean=new URL(window.location.href);
      clean.hash='';
      globalThis.history.replaceState(null,'',clean.href);
    }
    state.currentBuild=result.build;
    finish(result.paymentMethod||null,true);
    $('#order-calculation-status').textContent='Расчёт сохранён. Перед оформлением проверим цену, наличие и срок.';
  }catch{
    if(currentGeneration===generation&&explicit)
      choices('Не удалось открыть сохранённый расчёт.', ['Попробовать ещё раз'],()=>void openSavedCalculation(token,{explicit}));
  }finally{
    if(currentGeneration===generation){openingSavedCalculation=false;updateWelcomeStart();}
  }
}
function reset(clearSavedCalculation=false) {
  openingSavedCalculation=false;
  closeBuildEditor();
  savedEditorDrafts.clear();
  editorDraftQuote=null;
  $('#order-panel').hidden=true;clearOrderContact();$('#order-name').value='';
  transcript=[];pendingProposalAction=null;disableMessageActions();input.maxLength=chatMessageLimit;
  try{
    sessionStorage.removeItem(chatStorageKey());
    localStorage.removeItem(queuedBuildStorageKey());
    if(clearSavedCalculation)localStorage.removeItem(savedCalculationKey());
    const key=telegramChatStorageKey();
    if(key){sessionStorage.removeItem(key);localStorage.removeItem(key);}
  }catch{}
  generation++;aiController?.abort();busy=false;input.disabled=false;input.readOnly=false;form.querySelector('button').disabled=false;
  if(customerBuildQueue)noAiMode=false;
  if(!demoMode&&catalogState==='ready'){
    aiAvailable=!noAiMode&&dialogueReady;
    showDialogueConnection(aiAvailable);
    showSelectionStatus(noAiMode);
  }
  state={step:'welcome',partPreferences:{coolerType:null,skus:{}}};messages.replaceChildren();noInput('Нажмите «Старт» — обсудим Ваши задачи');
  input.removeAttribute('aria-invalid');
  const box=bot('<h1 id="welcome-heading">'+(brandingReady?welcomeHeading():'')+'</h1><div id="welcome-season">'+holidayBanner()+'</div><p class="muted welcome-copy">Поможем выбрать то, что подходит именно Вам. Расскажите о своих задачах — найдём решение вместе.</p><div class="welcome-meta"><span>'+icon('arrow-up-right')+' Быстрый подбор</span><span>'+icon('check')+' Понятные рекомендации</span></div>');
  const start=document.createElement('button');start.className='primary start';start.innerHTML='<span class="start-copy"><strong>Старт</strong><small>Начнём с Ваших задач</small></span><img class="catalog-loading-icon" src="corelab-logo.png?v=over-chip" alt="" width="42" height="42"><span class="start-arrow">'+icon('arrow-right')+'</span>';
  welcomeStart=start;updateWelcomeStart();
  start.addEventListener('click',()=>{
    if(state.step!=='welcome'||start!==welcomeStart||openingSavedCalculation||!brandingReady||catalogState==='loading')return;
    if(catalogState==='unavailable'){statusPromise=updateStatus();return;}
    start.disabled=true;state.journeyStartedAt=Date.now();user('Старт');askCity(true);refreshBrief();});
  box.append(start);scrollLatest();refreshBrief();
}
form.addEventListener('submit',event=>{
  event.preventDefault();
  if(form.hidden)return;
  if(touchInput())input.blur();
  submit(input.value);
});
input.addEventListener('paste',event=>{
  if(input.maxLength!==chatMessageLimit||!event.clipboardData)return;
  const pasted=event.clipboardData.getData('text/plain').replace(/\r\n?/g,'\n');
  const size=input.value.length-(input.selectionEnd-input.selectionStart)+pasted.length;
  if(size<=chatMessageLimit)return;
  event.preventDefault();
  $('#input-hint').textContent='Текст не вставлен. Сократите сообщение на '+(size-chatMessageLimit)+' симв. или отправьте его частями (до '+chatMessageLimit+' символов).';
});
input.addEventListener('keydown',event=>{
  if(event.key!=='Enter'||event.shiftKey||event.isComposing||event.keyCode===229)return;
  event.preventDefault();
  if(!form.hidden)form.requestSubmit();
});
input.addEventListener('input',()=>{
  resizeAnswer();
  saveChat();
});
$('#restart').addEventListener('click',()=>$('#reset-dialog').showModal());
$('#cancel-reset').addEventListener('click',()=>$('#reset-dialog').close());
$('#confirm-reset').addEventListener('click',()=>{$('#reset-dialog').close();reset(true);});
let initialChat;
if(demoMode&&new URLSearchParams(window.location.search).get('preview')==='telegram'){
  state={step:'proposal'};
  messages.replaceChildren();
  const waiting=bot(pcAssemblyLoader('Сравниваем варианты'),true);
  buildNotificationCard(waiting);
  noInput('Предпросмотр экрана ожидания');
  $('#restart').hidden=true;
}else initialChat=(async()=>{
  if(telegramReady)await telegramReady;
  const savedChat=readChat();
  reset();
  const launch=new URLSearchParams(window.location.search);
  const fromLink=new URLSearchParams((window.location.hash||'').slice(1)).get('resume');
  let recent=['calculation','order','payment','method'].includes(savedChat?.state?.step)?savedChat.state.resumeToken:null;
  if(!savedChat)try{recent=localStorage.getItem(savedCalculationKey());}catch{}
  if(!demoMode&&savedTokenPattern.test(fromLink||''))void openSavedCalculation(fromLink,{explicit:true});
  else if(launch.has('offer'))void openTelegramOffer(launch,savedChat);
  else if(!demoMode&&savedTokenPattern.test(recent||''))void openSavedCalculation(recent);
  else restoreChat(savedChat);
  globalThis.addEventListener?.('pagehide',saveChat);
})();
const initialBranding=loadBranding();
function showDialogueConnection(connected,label=connected?'Диалог подключён':'Диалог выключен'){
  const element=$('#connection-status').querySelector?.('.ai-connection');
  if(element){element.className='ai-connection'+(connected?'':' is-off');element.innerHTML='<b>AI</b> '+escapeHTML(label);}
}
function showSelectionStatus(catalogOnly,reviewed=false){
  const element=$('#connection-status').querySelector?.('.selection-status');
  if(!element||demoMode||catalogState!=='ready')return;
  element.className='selection-status is-active';
  if(catalogOnly)element.textContent=reviewed?'Каталог · проверено ИИ':'Подбор по каталогу · без ИИ';
  else element.innerHTML='<i aria-hidden="true"></i>Подбор активен';
}
function showCatalogBuildStatus(){showSelectionStatus(true);}
async function fetchStatusWithRetry({attempts=3,delayMs=1500,timeoutMs=12000}={}){
  for(let attempt=0;attempt<attempts;attempt++){
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),timeoutMs);
    try{
      const response=await fetch(apiUrl('api/status'),{cache:'no-store',signal:controller.signal});
      if(response.ok===false){
        const error=new Error('status_unavailable');
        error.permanent=response.status>=400&&response.status<500&&![408,429].includes(response.status);
        throw error;
      }
      return await response.json();
    }catch(error){
      if(error.permanent||attempt===attempts-1)throw error;
    }finally{clearTimeout(timer);}
    $('#connection-status').innerHTML='<span class="ai-connection is-off"><b>AI</b> Переподключаемся…</span><span class="selection-status">Повторяем загрузку каталога</span>';
    await new Promise(resolve=>setTimeout(resolve,delayMs*(attempt+1)));
  }
}
async function updateStatus(){
  if(demoMode){$('#connection-status').innerHTML='<span>ПРОТОТИП</span> Демонстрация интерфейса · AI не используется';return;}
  catalogState='loading';updateWelcomeStart();
  try{
    const status=await fetchStatusWithRetry();
    organizationCities=Array.isArray(status.cities)?status.cities.filter(city=>typeof city==='string'&&city.trim()):[];
    intercityAssembly=organizationCities.includes(status.intercityAssembly?.city)&&typeof status.intercityAssembly?.delivery?.terms==='string'&&status.intercityAssembly.delivery.terms.trim()?status.intercityAssembly:null;
    customerBuildQueue=status.customerBuildQueue===true;
    calculationTrackingEnabled=status.calculationTracking===true;
    aiFallbackReason=status.aiFallbackReason||null;
    aiFallbackToken=status.catalogFallbackToken||null;
    if(customerBuildQueue)noAiMode=state?.catalogMode===true;
    dialogueReady=status.ready===true;
    aiAvailable=!noAiMode&&dialogueReady;
    const loaded=status.catalogLoaded===true;
    const active=loaded&&status.builderAvailable===true;
    catalogState=active&&organizationCities.length?'ready':'unavailable';
    $('#connection-status').innerHTML=`<span class="ai-connection ${aiAvailable?'':'is-off'}"><b>AI</b> ${aiAvailable?'Диалог подключён':'Диалог выключен'}</span><span class="selection-status ${active?'is-active':''}" title="${loaded?'Каталог загружен':'Не удалось загрузить каталог'}"><i aria-hidden="true"></i>${active?'Подбор активен':loaded?'Подбор недоступен':'Каталог недоступен'}</span>`;
    if(active)showSelectionStatus(noAiMode||state?.currentBuild?.catalogFallback,state?.currentBuild?.wishesChecked);
  }catch{catalogState='unavailable';aiAvailable=false;$('#connection-status').innerHTML='<span class="ai-connection is-off"><b>AI</b> Нет подключения</span><span class="selection-status"><i aria-hidden="true"></i>Каталог недоступен</span>';}
  updateWelcomeStart();
}
statusPromise=updateStatus();
void Promise.allSettled([initialChat,initialBranding,statusPromise]).then(()=>globalThis.corelabTheme?.finishLaunch());
