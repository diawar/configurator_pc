// Interaction checks with a minimal DOM adapter; not a browser/layout test.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const {createServer} = require('../tools/preview-app.cjs');
const {buildEditor} = require('../tools/build-editor.cjs');
function prototype({search='?demo=1',fetcher,storage,touch=false,telegram,location={}}={}) {
  class Element {
    constructor(){
      this.children=[];this.events={};this.attrs={};this.dataset={};this.value='';this.className='';
      this.classList={add:name=>{this.className+=' '+name;},contains:name=>this.className.split(/\s+/).includes(name)};
    }
    append(...items){for(const item of items){item.parent=this;this.children.push(item);}}
    remove(){const siblings=this.parent?.children;if(siblings?.includes(this))siblings.splice(siblings.indexOf(this),1);}
    insertAdjacentHTML(position,html){this.innerHTML+=html;}
    replaceChildren(){this.children=[];}
    addEventListener(event,handler){this.events[event]=handler;}
    querySelectorAll(){return this.children;}
    querySelector(){return this.button || (this.button=new Element());}
    setAttribute(key,value){this.attrs[key]=value;}
    removeAttribute(key){delete this.attrs[key];}
    focus(){this.focusCount=(this.focusCount||0)+1;} blur(){this.blurCount=(this.blurCount||0)+1;} scrollIntoView(){} showModal(){} close(){}
    scrollTo(options){this.scrollTop=options.top;this.scrollBehavior=options.behavior;}
    get lastElementChild(){return this.children.at(-1);}
  }
  const elements = new Map();
  const context = vm.createContext({crypto:require('node:crypto').webcrypto,sessionStorage:storage,window:{location:{search,...location},Telegram:telegram&&{WebApp:telegram}},URL,URLSearchParams,fetch:fetcher,AbortController,AbortSignal,setTimeout,clearTimeout,setInterval,clearInterval,TextDecoder,Uint8Array,document:{title:'',documentElement:{style:{setProperty(){}},classList:{toggle(){}}},querySelectorAll:()=>[],querySelector:key=>{if(!elements.has(key))elements.set(key,new Element());return elements.get(key);},createElement:()=>new Element()},Intl,cancelAnimationFrame:()=>{},requestAnimationFrame:cb=>cb(),matchMedia:query=>({matches:touch&&query==='(pointer: coarse)'})});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../app/lucide-icons.js'),'utf8'),context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../app/quote-part-order.js'),'utf8'),context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../app/build-intake.js'),'utf8'),context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../app/app.js'),'utf8'),context);
  const run = code=>vm.runInContext(code,context);
  function choose(label) {
    const group=elements.get('#messages').lastElementChild.lastElementChild;
    const button=group.children.find(b=>b.innerHTML.includes(`<span>${label}</span>`));
    assert.ok(button,`Button exists: ${label}`);assert.ok(!button.disabled);
    button.events.click();
  }
  function start(){elements.get('#messages').lastElementChild.lastElementChild.events.click();}
  return {run,choose,start,elements};
}
test('status recovers cities and catalog after transient tunnel failures without calling AI',async()=>{
 let calls=0;
 const p=prototype({fetcher:async url=>{
  if(!url.startsWith('api/status'))return {ok:true,json:async()=>({})};
  calls++;if(calls===1)return {ok:false,status:502};
  if(calls===2)throw new TypeError('network interruption');
  return {ok:true,json:async()=>({cities:['Павлодар'],catalogLoaded:true,builderAvailable:true})};
 }});
 const status=await p.run('fetchStatusWithRetry({delayMs:0})');
 assert.equal(calls,3);assert.equal(status.cities[0],'Павлодар');assert.equal(status.catalogLoaded,true);
});
test('restart clears the previous catalog badge and keeps a game description with an open CPU choice',async()=>{
 const requests=[];
 const p=prototype({search:'',fetcher:async(url,options)=>{
   if(url.startsWith('api/status'))return {ok:true,json:async()=>({ready:true,catalogLoaded:true,builderAvailable:true,
     cities:['Алматы'],customerBuildQueue:true})};
   if(url.startsWith('api/chat')){
     const body=JSON.parse(options.body);
     requests.push(body);
     return {ok:true,json:async()=>({profile:{...body.profile,budget:700000,cpu:'На усмотрение специалиста'},
       sessionId:'b'.repeat(48),tasksClear:true,partPreferences:{skus:{},gamingResolution:'1080p'},
       action:{kind:'rebuild'},reply:'Готово'})};
   }
   return {ok:true,json:async()=>({})};
 }});
 await p.run('statusPromise');
 const badge={};
 p.elements.get('#connection-status').querySelector=selector=>selector==='.selection-status'?badge:{};
 p.run('noAiMode=true;state.catalogMode=true;aiAvailable=false;showCatalogBuildStatus()');
 assert.match(badge.textContent,/без ИИ/);
 p.run('reset(true)');
 assert.match(badge.innerHTML,/Подбор активен/);
 assert.equal(p.run('noAiMode'),false);
 assert.equal(p.run('aiAvailable'),true);
 p.run('showSelectionStatus(true,true)');
 assert.match(badge.textContent,/проверено ИИ/);
 p.run('state.step="intake";submit("Я из Алматы, кс2, тысяч до 700 в рассрочку. Интел или амд без разницы.")');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(p.run('state.budget'),700000);
 assert.equal(p.run('state.budgetPayment'),'installment');
 assert.equal(requests[0]?.stage,'tasks');
 assert.equal(requests[0].buildEngine,'ai');
});

test('status retries are bounded and permanent organization errors are not retried',async()=>{
 for(const [status,expected] of [[502,3],[404,1]]){
  let calls=0;const p=prototype({fetcher:async url=>{
   if(!url.startsWith('api/status'))return {ok:true,json:async()=>({})};
   calls++;return {ok:false,status};
  }});
  await assert.rejects(p.run('fetchStatusWithRetry({delayMs:0})'),/status_unavailable/);
  assert.equal(calls,expected);
 }
});
test('temporary chat limit retries once, preserves payment and offers catalogue on repeated failure',async()=>{
  for(const recover of [false,true]){
    const calls=[];
    const profile={city:'Павлодар',purpose:'Для игр',tasks:'Без уточнений',budget:600000,cpu:'AMD',graphicsPreference:null};
    const p=prototype({search:'',fetcher:async(url,options)=>{
      if(url.startsWith('api/status'))return {ok:true,json:async()=>({ready:true,catalogLoaded:true,builderAvailable:true,cities:['Павлодар'],customerBuildQueue:true})};
      if(url.startsWith('api/chat')){
        calls.push(JSON.parse(options.body));
        if(recover&&calls.length===2)return {ok:true,json:async()=>({profile,sessionId:'b'.repeat(48),reply:'Готово',action:{kind:'rebuild'}})};
        return {status:429,ok:false,headers:{get:()=>1},json:async()=>({error:'ai_rate_limited',limitSource:'client',catalogFallbackToken:'approved'})};
      }
      return {ok:true,json:async()=>({})};
    }});
    await p.run('statusPromise');
    p.run(`Object.assign(state,${JSON.stringify(profile)},{step:'proposal',budgetPayment:'installment'})`);
    await p.run("aiTurn('Без уточнений',{budget:600000,cpu:'AMD'},'initial_build')");
    assert.equal(calls.length,2);
    assert.equal(calls[0].requestId,calls[1].requestId);
    if(!recover){
      p.choose('Подобрать по каталогу');
      assert.equal(p.run('state.catalogMode'),true);
      assert.equal(p.run('state.catalogFallbackToken'),'approved');
    }
    assert.equal(p.run('state.budgetPayment'),'installment');
    assert.equal(p.run('state.step'),'build-ready');
    assert.doesNotMatch(p.run("messages.children.map(m=>m.innerHTML).join('')"),/Предыдущее предложение/);
  }
});
test('without AI a reference price alone prompts for a PC budget and a clear request skips the prompt',()=>{
  for(const [message,step] of [['Для CS2 показали сборку за 850 тысяч, это дорого','budget'],
    ['Для CS2 друзья скинули за 850 тысяч. Тысяч за 500 получится?','proposal'],
    ['Для CS2, 500 или 850 тысяч, пока думаю','budget']]){
    const p=prototype();p.start();p.choose('Алматы');p.choose('Для игр');
    p.run('submit('+JSON.stringify(message)+')');
    assert.equal(p.run('state.step'),step,message);
    if(step==='budget')p.run('submit("500000")');
    assert.equal(p.run('state.budget'),500000);
  }
});
test('upgrade directs the customer to the manager instead of requesting specs in chat',()=>{
  const p=prototype({search:''});
  const answer=p.run('consultationReply("RTX 3060 обычно можно оставить. Если пришлёте модели, помогу оценить варианты.","upgrade")');
  assert.equal(answer,'RTX 3060 обычно можно оставить.');
  const html=p.run('managerContact("RTX 3060 обычно можно оставить.","upgrade")');
  assert.match(html,/модернизации ПК обратитесь к нашему менеджеру в WhatsApp.*wa.me\/77710130020/);
  assert.match(p.run('managerContact("Возможность выезда нужно уточнить.","repair")'),/обратитесь к нашему менеджеру/);
});
test('repair before city, then a new PC, then a side question preserves the exact intake step',async()=>{
  const {createChatService}=require('../tools/corelab-ai.cjs');
  const turns=[],requests=[];
  const service=createChatService({config:()=>({}),minInterval:0,provider:async(_,input)=>{
    const turn=JSON.parse(input.at(-1).content);
    turns.push(turn);
    const build=turns.length===2;
    return {intent:build?'build':'repair',reply:build?'Учёл игры.':'По поводу выезда уточните у менеджера.',
      tasksClear:true,profile:build?{...turn.currentProfile,tasks:'Dota 2',budget:450000}:
        {city:'Астана',purpose:'Для офиса',tasks:'ремонт',budget:150000,cpu:'Intel'},
      action:{kind:'answer',platformSocket:null,changeRequest:null}};
  }});
  const p=prototype({search:'',fetcher:async(url,options)=>{
    if(url.startsWith('api/status'))return {ok:true,json:async()=>({ready:true,catalogLoaded:true,builderAvailable:true,
      cities:['Алматы','Павлодар'],customerBuildQueue:true})};
    if(url.startsWith('api/chat')){
      const body=JSON.parse(options.body);requests.push(body);
      return {ok:true,json:async()=>service.chat(body)};
    }
    return {ok:true,json:async()=>({})};
  }});
  await p.run('statusPromise');p.start();
  const send=async text=>{p.run('submit('+JSON.stringify(text)+')');await new Promise(setImmediate);};
  await send('А вы можете приехать домой, посмотреть мой компьютер? Он сильно шумит и выключается в играх.');
  assert.equal(requests[0].profile.city,null);
  assert.equal(p.run('state.step'),'tasks');
  assert.equal(p.run('state.budget??null'),null);
  assert.match(p.elements.get('#messages').lastElementChild.innerHTML,/выезда/);
  assert.ok(p.elements.get('#messages').lastElementChild.innerHTML.includes('href="https://wa.me/77710130020"'));
  assert.equal(p.run('managerContact("Подберу компьютер.","build")'),'');
  assert.ok(p.run('managerContact("Уточните у менеджера.","consultation")').includes('Написать менеджеру в WhatsApp'));
  assert.equal(prototype({search:'?organization_id=2'}).run('managerContact("Уточните у менеджера.","repair")'),'');
  p.run('reset(true)');p.start();p.choose('Павлодар');p.choose('Для игр');
  await send('Хочу новый компьютер для Dota 2 за 450 тысяч');

  assert.equal(p.run('state.step'),'budget-payment');
  assert.equal(p.run('form.hidden'),false);
  await send('А вы ремонтируете старый ПК? За ремонт просят 150 тысяч.');
  assert.equal(turns.at(-1).intakeStep,'budget-payment');
  p.choose('Вернуться к подбору');
  assert.equal(p.run('state.step'),'budget-payment');
  assert.equal(p.run('state.budget'),450000);
  assert.equal(p.run('state.tasks'),'Dota 2');
  assert.equal(p.run('state.city'),'Павлодар');
  assert.equal(p.run('state.purpose'),'Для игр');
  assert.equal(requests.length,3);
});

test('a complete workload only needs missing city and payment, regardless of a model follow-up',async()=>{
  for(const [purpose,tasks,cpu] of [
    ['Для игр','Cyberpunk 2077, монтаж видео, тихий белый компактный ПК без подсветки',null],
    ['Для офиса','Word и Excel','Intel'],
    ['Для работы и творчества','Монтаж в Premiere','AMD']
  ]){
    const {createChatService}=require('../tools/corelab-ai.cjs');
    let calls=0;
    const service=createChatService({config:()=>({}),minInterval:0,provider:async()=>{
      calls++;
      return {intent:'build',tasksClear:false,reply:'Какого разрешения исходные видео — Full HD или 4K?',
        profile:{city:null,purpose,tasks,budget:600000,cpu},
        action:{kind:'clarify',platformSocket:null,changeRequest:null}};
    }});
    const p=prototype({search:'',fetcher:async(url,options)=>{
      if(url.startsWith('api/status'))return {ok:true,json:async()=>({ready:true,catalogLoaded:true,builderAvailable:true,cities:['Алматы'],customerBuildQueue:true})};
      if(url.startsWith('api/chat'))return {ok:true,json:async()=>service.chat(JSON.parse(options.body))};
      return {ok:true,json:async()=>({})};
    }});
    await p.run('statusPromise');p.start();
    p.run('submit('+JSON.stringify(tasks+', до 600 тысяч'+(cpu?', процессор '+cpu:''))+')');
    await new Promise(setImmediate);
    assert.equal(p.run('state.step'),'city');
    p.choose('Алматы');
    assert.equal(p.run('state.step'),'budget-payment');
    p.choose('В рассрочку');
    await new Promise(setImmediate);
    assert.equal(p.run('state.step'),'build-ready');
    assert.equal(p.run('state.cpu'),cpu||'На усмотрение специалиста');
    assert.equal(p.run('state.budget'),600000);
    assert.equal(p.run('state.tasks'),tasks);
    assert.equal(calls,1);
    assert.doesNotMatch(p.run('JSON.stringify(transcript)'),/Какого разрешения|производителя процессора/);
  }
});

test('video clarification remains available while budget is unknown',async()=>{
  for(const answer of ['4K','Не знаю, подберите сами']){
    const {createChatService}=require('../tools/corelab-ai.cjs');
    let calls=0;
    const service=createChatService({config:()=>({}),minInterval:0,provider:async()=>({
      intent:'build',tasksClear:++calls>1,
      reply:calls===1?'Какого разрешения обычно исходные видео — Full HD или 4K?':'Подберу ПК.',
      profile:{city:null,purpose:'Для игр',tasks:'Cyberpunk 2077 и монтаж видео',budget:null,cpu:null},
      action:{kind:calls===1?'clarify':'answer',platformSocket:null,changeRequest:null}
    })});
    const p=prototype({search:'',fetcher:async(url,options)=>{
      if(url.startsWith('api/status'))return {ok:true,json:async()=>({ready:true,catalogLoaded:true,builderAvailable:true,cities:['Алматы'],customerBuildQueue:true})};
      if(url.startsWith('api/chat'))return {ok:true,json:async()=>service.chat(JSON.parse(options.body))};
      return {ok:true,json:async()=>({})};
    }});
    await p.run('statusPromise');p.start();
    p.run('submit("Хочу небольшой белый тихий компьютер для Cyberpunk и монтажа видео")');
    await new Promise(setImmediate);
    const box=p.elements.get('#messages').lastElementChild;
    assert.match(box.innerHTML,/<strong>В каком разрешении вы снимаете видео/);
    assert.ok(box.lastElementChild.children.some(b=>b.innerHTML.includes('Full HD')));
    p.choose(answer);await new Promise(setImmediate);
    assert.equal(p.run('state.step'),'city');
    assert.equal(p.run('state.budget'),null);
    assert.equal(p.run('state.partPreferences.gamingResolution'),'1080p');
    assert.equal(calls,answer==='4K'?2:1);
  }
});

test('AI clarifies games, UI asks for missing budget and accepts a conversational answer',async()=>{
  const {createChatService}=require('../tools/corelab-ai.cjs');
  let calls=0;
  const service=createChatService({config:()=>({}),minInterval:0,provider:async()=>{
    calls++;
    return {profile:{city:'Алматы',purpose:'Для игр',tasks:calls===2?'Dota 2':'',
      budget:calls===3?450000:null,cpu:null,graphicsPreference:null},
      tasksClear:calls>1,reply:calls===1?'В какие игры Вы играете?':'Учёл Ваш ответ.',
      action:{kind:calls===1?'clarify':'answer',platformSocket:null,changeRequest:null}};
  }});
  const p=prototype({search:'',fetcher:async(url,options)=>{
    if(url.startsWith('api/status'))return {ok:true,json:async()=>({ready:true,catalogLoaded:true,
      builderAvailable:true,cities:['Алматы'],customerBuildQueue:true})};
    if(url.startsWith('api/chat'))return {ok:true,json:async()=>service.chat(JSON.parse(options.body))};
    return {ok:true,json:async()=>({})};
  }});
  await p.run('statusPromise');p.start();p.choose('Алматы');p.choose('Для игр');
  const send=async text=>{p.run('submit('+JSON.stringify(text)+')');await new Promise(setImmediate);};
  await send('Хочу поиграть после работы');
  assert.equal(p.run('state.step'),'tasks');
  await send('Играю в Dota 2');
  assert.equal(p.run('state.step'),'budget');
  await send('Друг собрал за 900 тысяч, я могу потратить половину этой суммы');
  assert.equal(p.run('state.budget'),450000);
  assert.equal(p.run('state.tasks'),'Dota 2');
  assert.equal(p.run('state.step'),'budget-payment');
  assert.equal(calls,3);
});

test('a parent quoting a more expensive PC sends the requested budget through chat and into the queue',async()=>{
  const message='Здравствуйте, подскажите по компу. Сын просит на день рождения игровой, скинул мне какой-то за 850 тысяч, говорит дешевле смысла нет брать 😅 Я сам в этом вообще не разбираюсь. Он в раст играет, кс, еще что-то там с друзьями. Хотелось бы конечно подешевле, но чтоб через год опять не пришлось что-то менять. Тысяч за 500 реально что-то хорошее взять? Монитор у него есть, не знаю правда подойдет ли.';
  const {createChatService}=require('../tools/corelab-ai.cjs');
  const requests=[],builds=[];
  const service=createChatService({config:()=>({}),minInterval:0,provider:async()=>({
    profile:{city:null,purpose:'Для игр',tasks:'Rust, CS2',budget:850000,cpu:'На усмотрение специалиста',graphicsPreference:null},
    tasksClear:true,reply:'Подберу за 850 тысяч.',action:{kind:'answer',platformSocket:null,changeRequest:null}
  })});
  const p=prototype({search:'',fetcher:async(url,options)=>{
    if(url.startsWith('api/status'))return {ok:true,json:async()=>({ready:true,catalogLoaded:true,builderAvailable:true,
      cities:['Алматы'],customerBuildQueue:true})};
    if(url.startsWith('api/chat')){
      const body=JSON.parse(options.body);requests.push(body);
      return {ok:true,json:async()=>service.chat(body)};
    }
    if(url.startsWith('api/pc-build')){
      builds.push(JSON.parse(options.body));
      return {ok:true,status:200,json:async()=>({state:'done',result:{status:422,payload:{error:'budget_too_low'}}})};
    }
    return {ok:true,json:async()=>({})};
  }});
  await p.run('statusPromise');p.start();
  p.run('submit('+JSON.stringify(message)+')');
  assert.equal(p.run('state.budget??null'),null);
  await new Promise(setImmediate);
  p.choose('Алматы');
  await new Promise(setImmediate);
  if(p.run('state.step')==='budget-payment')p.choose('Полная оплата');

  await new Promise(setImmediate);
  assert.equal(p.run('state.step'),'build-ready');
  assert.equal(p.run('state.budget'),500000);
  assert.equal(requests[0].profile.budget,null);
  assert.equal(requests.at(-1).selection.budget,500000);
  assert.doesNotMatch(p.elements.get('#messages').children.map(m=>m.innerHTML).join(' '),/Подберу за 850/);
  assert.equal(builds.length,0);
  p.choose('Рассчитать');
  await new Promise(setImmediate);
  assert.deepEqual(builds.map(b=>b.budget),[500000]);
});
test('AI intake asks for confirmation before the customer enters the durable queue',async()=>{
  const builds=[];
  const profile={city:'Павлодар',purpose:'Для игр',tasks:'Fallout 4',budget:600000,cpu:'AMD',graphicsPreference:null};
  const p=prototype({search:'',fetcher:async(url,options)=>{
    if(url.startsWith('api/status'))return {ok:true,json:async()=>({ready:true,catalogLoaded:true,builderAvailable:true,cities:['Павлодар'],customerBuildQueue:true})};
    if(url.startsWith('api/chat'))return {ok:true,json:async()=>({profile:{...profile},sessionId:'b'.repeat(48),reply:'Условия учтены',action:{kind:'rebuild'},partPreferences:{coolerType:null,skus:{}}})};
    if(url.startsWith('api/pc-build')){
      builds.push({headers:options.headers,body:JSON.parse(options.body)});
      return {ok:true,status:200,json:async()=>({state:'done',result:{status:422,payload:{error:'budget_too_low',priceFloor:{minimumTotal:700000}}}})};
    }
    return {ok:true,json:async()=>({})};
  }});
  await p.run('statusPromise');
  p.run(`Object.assign(state,${JSON.stringify(profile)},{step:'cpu'});chooseCpu('AMD')`);
  await new Promise(setImmediate);
  assert.equal(p.run('state.step'),'build-ready');
  assert.equal(builds.length,0);
  p.choose('Рассчитать');
  await new Promise(setImmediate);
  assert.equal(builds.length,1);
  assert.equal(builds[0].headers['X-Build-Job'],'enqueue');
  assert.equal(builds[0].body.buildEngine,'ai');
  assert.equal(builds[0].body.tasks,'Fallout 4');
});
test('consecutive assistant replies merge, but calculations and user turns separate them',()=>{
  const p=prototype();
  p.run('messages.replaceChildren();bot("<p>Пояснение</p>");bot("<p>Вопрос</p>")');
  let rows=p.elements.get('#messages').children;
  assert.equal(rows.length,1);
  assert.ok(rows[0].innerHTML.includes('Пояснение</p><p>Вопрос'));
  p.run('bot(\'<div class="proposal">Расчёт</div>\');bot("<p>Обсуждение</p>");bot("<p>Уточнение</p>")');
  assert.equal(rows.length,3);
  p.run('user("Ответ");bot("<p>Следующий вопрос</p>")');
  assert.equal(rows.length,5);
  p.run('const loader=bot("Ожидание",true);removeMessage(loader);bot("<p>Продолжение</p>")');
  assert.equal(rows.length,5);
});

function toProposal(p, city='Алматы') {
  p.start();
  p.choose(city);p.choose('Для игр');
  p.run('submit("Игры и работа в QHD")');p.run('submit("-1")');
  assert.equal(p.run('state.step'),'budget');
  assert.equal(p.run('state.partPreferences.gamingResolution'),'1440p');
  p.run('submit("500 000")');
  assert.equal(p.run('state.step'),'proposal');assert.equal(p.run('state.budget'),500000);
}

function chatStorage(){
  const values=new Map();return {getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
}
test('one-click upgrade stages the quoted kit in the editor, warns about a price change over budget and allows undo',async()=>{
 const upgrade={from:'101',skuOver:'102',name:'Netac <CL16>',category:'Оперативная память',quantity:1,
   price:104184,total:494184,readyDate:'2030-01-01',reason:'Меньше задержка.'};
 const source={city:'Алматы',budget:500000,total:490000,maxTransferBusinessDays:0,assemblyBusinessDays:1,
   readyDate:upgrade.readyDate,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString(),
   consultantPoints:[{title:'Для игр',text:'Проверенное сравнение.'}],suggestedUpgrade:upgrade,
   parts:[{skuOver:'101',category:upgrade.category,name:'Hiksemi',quantity:2,price:100000}]};
 const calls=[];
 const p=prototype({search:'',fetcher:async(url,options)=>{
   if(options?.headers?.['X-Build-Editor']!=='check')return {ok:true,json:async()=>({})};
   const body=JSON.parse(options.body);
   calls.push(body);
   return {status:200,json:async()=>({replacementId:'r',total:calls.length===1?501000:490000,
     expiresAt:source.expiresAt,readyDate:calls.length===1?'2030-01-03':source.readyDate,warnings:[]})};
 }});
 await p.run('statusPromise');
 p.run("Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для игр',budget:500000,cpu:'AMD',sessionId:'a'.repeat(48)})");
 await p.run('loadProposal(generation,null,null,Date.now(),null,{build:'+JSON.stringify(source)+'})');
 const html=p.run('transcript.find(row=>row.html?.includes("data-upgrade"))?.html');
 assert.match(html,/Что Вы получаете за свои деньги/);
 assert.match(html,/Что можно улучшить в рамках Вашего бюджета/);
 assert.match(html,/Netac &lt;CL16&gt;/);
 assert.match(html,/Доплата 4\s184/);
 assert.match(html,/Итого 494\s184/);
 p.run('quoteActions.events.click({target:{closest:s=>s==="button[data-upgrade]"?{}:null}})');
 await new Promise(setImmediate);
 assert.deepEqual(calls[0].skus,['102']);
 assert.deepEqual(calls[0].quantities,[1]);
 assert.equal(calls[0].keepReadyDate,true);
 assert.equal(p.elements.get('#editor-checkout').disabled,false);
 assert.match(p.elements.get('#editor-issues').children[0].textContent,/дороже вашего бюджета/);
 assert.match(p.elements.get('#editor-issues').children[1].textContent,/Срок увеличился/);
 await p.run('undoEditorReplacement()');
 assert.deepEqual(calls[1].skus,['101']);
 assert.deepEqual(calls[1].quantities,[2]);
 assert.equal(p.elements.get('#editor-checkout').disabled,false);
 assert.equal(p.run('upgradeMarkup({...state.currentBuild,budget:490001})'),'');
 assert.equal(p.run('upgradeMarkup({...state.currentBuild,readyDate:"2029-01-01"})'),'');
});
test('the edit button opens the build editor and checkout stays disabled until the edited parts pass',async()=>{
  const today=new Intl.DateTimeFormat('sv-SE',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'Asia/Almaty'}).format(new Date());
  const source={
    city:'Алматы',total:490000,maxTransferBusinessDays:0,assemblyBusinessDays:0,readyDate:today,
    createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString(),
    parts:[{skuOver:'101',category:'Процессоры',name:'Ryzen 5',quantity:1,price:100000},
      {skuOver:'102',category:'Материнские платы',name:'Плата AM4',quantity:1,price:70000}]
  };
  const requests=[];
  let finishCheck;
  const p=prototype({search:'',fetcher:async(url,options)=>{
    if(!url.startsWith('api/pc-build'))return {ok:true,json:async()=>({})};
    const request=JSON.parse(options.body),action=options.headers['X-Build-Editor'];
    requests.push({action,request});
    if(action==='catalog')return {status:200,json:async()=>({items:request.slot===0?
      (request.compatibleOnly?[]:[{skuOver:'103',name:'Ryzen 7',category:'Процессоры',price:150000,compatibility:'conflict'}]):
      [{skuOver:'104',name:'Плата AM5',category:'Материнские платы',price:90000,compatibility:'compatible'}],more:false})};
    if(request.skus[1]==='102')return new Promise(resolve=>{finishCheck=()=>resolve({status:422,json:async()=>({
      hints:['Выберите материнскую плату с сокетом для этого процессора.']})});});
    return {status:200,json:async()=>({replacementId:'b'.repeat(48),total:560000,readyDate:today,expiresAt:source.expiresAt})};
  }});
  await p.run('statusPromise');
  p.run("Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для офиса',budget:500000,cpu:'AMD',sessionId:'a'.repeat(48)})");
  await p.run(`loadProposal(generation,null,null,Date.now(),null,{build:${JSON.stringify(source)}})`);
  assert.ok(p.run('transcript.some(row=>row.html?.includes("Комплектующие в наличии. Сборка — сегодня."))'));
  p.choose('Изменить сборку');
  assert.equal(p.run('form.hidden'),true);
  assert.equal(p.elements.get('#build-editor').hidden,false);
  assert.equal(p.elements.get('#editor-parts').children.length,2);
  assert.equal(p.elements.get('#editor-checkout').disabled,false);
  await p.run('openEditorPicker(0)');
  assert.match(p.elements.get('#editor-options').children[0].children[0].innerHTML,/Нужны изменения/);
  const filter=p.elements.get('#editor-compatible');
  filter.events.change({currentTarget:{checked:true}});
  await new Promise(setImmediate);
  assert.equal(requests.at(-1).request.compatibleOnly,true);
  assert.equal(p.elements.get('#editor-options').children.length,0);
  filter.events.change({currentTarget:{checked:false}});
  await new Promise(setImmediate);
  const first=p.elements.get('#editor-options').children[0];
  first.children[1].children[1].events.click();
  assert.equal(p.elements.get('#editor-checkout').disabled,true);
  await p.run('checkoutFromBuildEditor()');
  assert.equal(requests.filter(row=>row.action==='check').length,1);
  assert.ok(requests.every(row=>['catalog','check'].includes(row.action)));
  finishCheck();await new Promise(setImmediate);
  assert.equal(p.elements.get('#editor-checkout').disabled,true);
  assert.match(p.elements.get('#editor-issues').children[0].textContent,/сокетом/);
  assert.equal(p.run('assemblyEditor.parts[0].skuOver'),'103');
  await p.run('openEditorPicker(1)');
  p.elements.get('#editor-options').children[0].children[1].children[1].events.click();
  await new Promise(setImmediate);
  assert.equal(p.elements.get('#editor-checkout').disabled,false);
  assert.match(p.elements.get('#editor-total').textContent,/Доплата/);
  assert.match(p.elements.get('#editor-ready').textContent,/готовность/);
  assert.deepEqual(requests.at(-1).request.skus,['103','104']);
});

test('the ready-date filter stays on and undo rechecks the previous draft',async()=>{
  const ready='2026-12-03',later='2026-12-07';
  const source={
    city:'Алматы',total:120000,maxTransferBusinessDays:0,assemblyBusinessDays:2,readyDate:ready,
    createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString(),
    parts:[{skuOver:'101',category:'Корпуса',name:'Исходный корпус',quantity:1,price:20000}]
  };
  const inTime={skuOver:'102',category:'Корпуса',name:'Корпус вовремя',price:25000,compatibility:'compatible',readyDate:ready};
  const delayed={skuOver:'103',category:'Корпуса',name:'Корпус позже',price:24000,compatibility:'compatible',readyDate:later};
  const requests=[];
  let completeUndo;
  const p=prototype({search:'',fetcher:async(url,options)=>{
    if(!url.startsWith('api/pc-build'))return {ok:true,json:async()=>({})};
    const body=JSON.parse(options.body),action=options.headers['X-Build-Editor'];
    requests.push({action,body});
    if(action==='catalog')return {status:200,json:async()=>({items:body.keepReadyDate?[inTime]:[inTime,delayed],more:false})};
    const quote=(total,date)=>({status:200,json:async()=>({
      replacementId:'b'.repeat(48),total,readyDate:date,expiresAt:source.expiresAt
    })});
    if(body.skus[0]==='101')return new Promise(resolve=>{completeUndo=()=>resolve(quote(source.total,ready));});
    return quote(source.total+5000,ready);
  }});
  await p.run('statusPromise');
  p.run("Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для офиса',budget:150000,cpu:'AMD',sessionId:'a'.repeat(48)})");
  await p.run(`loadProposal(generation,null,null,Date.now(),null,{build:${JSON.stringify(source)}})`);
  p.choose('Изменить сборку');
  const undo=p.elements.get('#editor-undo');
  assert.equal(undo.hidden,true);
  await p.run('openEditorPicker(0)');
  const options=p.elements.get('#editor-options');
  assert.equal(options.children.length,2);
  assert.match(options.children[1].children[0].innerHTML,/К выдаче 7 декабря/);
  const dateFilter=p.elements.get('#editor-keep-date');
  dateFilter.events.change({currentTarget:{checked:true}});
  await new Promise(setImmediate);
  assert.equal(requests.at(-1).body.keepReadyDate,true);
  assert.equal(options.children.length,1);
  options.children[0].children[1].children[1].events.click();
  await new Promise(setImmediate);
  assert.equal(p.run('assemblyEditor.parts[0].skuOver'),'102');
  assert.equal(requests.at(-1).body.keepReadyDate,true);
  assert.equal(undo.hidden,false);
  await p.run('openEditorPicker(0)');
  assert.equal(dateFilter.checked,true);
  p.run('backFromBuildEditor()');
  undo.events.click();
  assert.equal(p.run('assemblyEditor.parts[0].skuOver'),'101');
  assert.equal(p.elements.get('#editor-checkout').disabled,true);
  assert.equal(requests.at(-1).body.keepReadyDate,false);
  completeUndo();
  await new Promise(setImmediate);
  assert.equal(p.elements.get('#editor-checkout').disabled,false);
  assert.equal(undo.hidden,true);
});


test('restored drafts can browse and replace parts while checkout waits for the newest check',async()=>{
  const source={city:'Павлодар',total:60000,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString(),
    readyDate:'2026-12-12',parts:[{skuOver:'101',name:'Исходный корпус',category:'Корпуса',price:60000,quantity:1}]};
  const options=['102','103'].map((skuOver,index)=>({...source.parts[0],skuOver,name:'Корпус '+skuOver,price:61000+index*1000,
    compatibility:'compatible'}));
  const approvals=[];
  const p=prototype({search:'?no_ai=1',fetcher:async(url,opts)=>{
    if(!url.startsWith('api/pc-build'))return {ok:true,json:async()=>({})};
    if(opts.headers['X-Build-Editor']==='catalog')return {status:200,json:async()=>({items:options,more:false})};
    if(opts.headers['X-Build-Editor']==='check'){
      const sku=JSON.parse(opts.body).skus[0],part=options.find(item=>item.skuOver===sku);
      return new Promise(resolve=>approvals.push({sku,allow:()=>resolve({status:200,json:async()=>({
        replacementId:sku.repeat(16),total:part.price,expiresAt:source.expiresAt,readyDate:source.readyDate,parts:[part]
      })})}));
    }
    throw Error('Unexpected request');
  }});
  const settle=()=>new Promise(setImmediate);
  p.run("Object.assign(state,{step:'proposal',city:'Павлодар',purpose:'Для игр',budget:90000,cpu:'AMD',sessionId:'a'.repeat(48)})");
  await p.run(`loadProposal(generation,null,null,Date.now(),null,{build:${JSON.stringify(source)}})`);
  p.choose('Изменить сборку');
  await p.run('openEditorPicker(0)');
  const select=index=>p.elements.get('#editor-options').children[index].children[1].children[1].events.click();
  select(0);
  assert.equal(approvals[0].sku,'102');
  approvals[0].allow();await settle();

  p.run('backFromBuildEditor();openBuildEditor()');
  assert.equal(p.run('assemblyEditor.parts[0].skuOver'),'102');
  assert.equal(p.elements.get('#editor-add').disabled,false);
  const editButton=p.elements.get('#editor-parts').children[0].children[1].children[1].children[1];
  assert.equal(editButton.disabled,false);
  assert.equal(p.elements.get('#editor-checkout').disabled,true);
  await p.run('openEditorPicker(0)');
  assert.equal(p.elements.get('#editor-picker').hidden,false);
  approvals[1].allow();await settle();
  assert.equal(p.elements.get('#editor-picker').hidden,false);
  assert.equal(p.elements.get('#editor-options').children.length,2);
  p.run('backFromBuildEditor();backFromBuildEditor();openBuildEditor()');
  await p.run('openEditorPicker(0)');
  select(1);
  assert.equal(approvals.length,3);
  assert.equal(p.run('assemblyEditor.parts[0].skuOver'),'103');
  assert.equal(p.elements.get('#editor-checkout').disabled,true);
  approvals[2].allow();await settle();
  assert.equal(approvals[3].sku,'103');
  assert.equal(p.run('assemblyEditor.parts[0].skuOver'),'103');
  assert.equal(p.elements.get('#editor-checkout').disabled,true);
  approvals[3].allow();await settle();
  assert.equal(p.elements.get('#editor-checkout').disabled,false);
  assert.equal(p.run('assemblyEditor.approved.total'),62000);
});

test('editor quantity, live search and price range recheck the selected composition',async()=>{
  const received=[];
  const source={city:'Алматы',total:10000,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString(),
    readyDate:'2026-12-06',maxTransferBusinessDays:2,parts:[
      {skuOver:'201',category:'Оперативная память',name:'RAM',quantity:1,price:10000,transferBusinessDays:2}
    ]};
  const p=prototype({search:'',fetcher:async(url,options)=>{
    if(!url.startsWith('api/pc-build'))return {ok:true,json:async()=>({})};
    const body=JSON.parse(options.body),action=options.headers['X-Build-Editor'];
    received.push({action,body});
    if(action==='quantities')return {status:200,json:async()=>({allowedQuantities:[[1,2]]})};
    if(action==='catalog')return {status:200,json:async()=>({
      priceBounds:{min:1000,max:90000},items:[{skuOver:'202',name:'RAM 2',category:'Оперативная память',
        price:25000,unitPrice:12500,transferBusinessDays:1,compatibility:'compatible'}],more:false
    })};
    return {status:200,json:async()=>({allowedQuantities:[[1,2]],parts:[{...source.parts[0],quantity:2,price:21000,transferBusinessDays:4}],
      replacementId:'b'.repeat(48),total:21000,readyDate:source.readyDate,expiresAt:source.expiresAt})};
  }});
  await p.run('statusPromise');
  p.run("Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для офиса',budget:150000,cpu:'AMD',sessionId:'a'.repeat(48)})");
  await p.run(`loadProposal(generation,null,null,Date.now(),null,{build:${JSON.stringify(source)}})`);
  p.choose('Изменить сборку');
  await new Promise(setImmediate);
  const row=()=>p.elements.get('#editor-parts').children[0];
  const qty=row().children[1].children[1].children[0];
  assert.deepEqual(qty.children.map(option=>option.value),['1','2']);
  qty.value='2';qty.events.change();
  await new Promise(setImmediate);
  assert.deepEqual(received.at(-1).body.quantities,[2]);
  assert.match(row().children[0].children[1].textContent,/21\s000/);
  assert.match(row().children[1].children[0].textContent,/4 раб\. дн\./);

  await p.run('openEditorPicker(0)');
  const query=p.elements.get('#editor-query'),price=p.elements.get('#editor-min-price');
  query.events.input({currentTarget:{value:'KING'}});
  price.events.input({currentTarget:{id:'editor-min-price',value:'5000'}});
  await new Promise(resolve=>setTimeout(resolve,260));
  assert.equal(received.at(-1).body.query,'KING');
  assert.equal(received.at(-1).body.minPrice,5000);
  p.elements.get('#editor-price-sort').events.change({currentTarget:{value:'desc'}});
  await new Promise(setImmediate);
  assert.equal(received.at(-1).body.sort,'desc');
  assert.deepEqual(received.at(-1).body.quantities,[2]);
});

test('editor retries a failed quantity check and retains results while the replacement list is open',async()=>{
  const memory='Оперативная память',ssd='Твердотельные диски (SSD)';
  const now=new Date().toISOString(),expiresAt=new Date(Date.now()+60000).toISOString();
  const source={city:'Алматы',total:55000,createdAt:now,expiresAt,readyDate:'2026-12-08',
    parts:[{skuOver:'101',category:memory,name:'Модуль RAM',quantity:1,price:20000},
      {skuOver:'102',category:ssd,name:'SSD',quantity:1,price:35000}]};
  let calls=0,finishQuantities,quantitySignal;
  const reason='Выберите плату, на которой можно установить все выбранные SSD M.2.';
  const p=prototype({search:'',fetcher:async(url,options)=>{
    if(!url.startsWith('api/pc-build'))return {ok:true,json:async()=>({})};
    if(options.headers['X-Build-Editor']==='catalog')return {status:200,json:async()=>({items:[],more:false})};
    calls++;
    if(calls===1)return {status:503,json:async()=>({error:'unavailable'})};
    quantitySignal=options.signal;
    return new Promise(resolve=>{finishQuantities=()=>resolve({status:200,json:async()=>({
      allowedQuantities:[[1,2],[1]],quantityLimits:[null,reason]
    })});});
  }});
  await p.run('statusPromise');
  p.run("Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для офиса',budget:150000,cpu:'AMD',sessionId:'a'.repeat(48)})");
  await p.run(`loadProposal(generation,null,null,Date.now(),null,{build:${JSON.stringify(source)}})`);
  p.choose('Изменить сборку');
  const retry=p.elements.get('#editor-quantity-retry');
  await new Promise(setImmediate);
  assert.equal(retry.hidden,false);
  retry.events.click();
  assert.match(p.elements.get('#editor-quantity-status').textContent,/Проверяю/);
  await p.run('openEditorPicker(0)');
  assert.equal(quantitySignal.aborted,false);
  finishQuantities();
  await new Promise(setImmediate);
  assert.equal(p.elements.get('#editor-picker').hidden,false);
  p.run('backFromBuildEditor()');
  assert.equal(calls,2);
  const [ramRow,ssdRow]=p.elements.get('#editor-parts').children;
  const select=ramRow.children[1].children[1].children[0];
  assert.deepEqual(select.children.map(option=>option.value),['1','2']);
  const cap=ssdRow.children[1].children[1].children[0];
  assert.match(cap.textContent,/макс\. 1/);
  const hint=ssdRow.children[2];
  assert.equal(hint.hidden,true);
  cap.events.click();
  assert.equal(hint.hidden,false);
  assert.equal(hint.textContent,reason);
});

test('the editor adds HDD from the in-stock list and removes it on undo',async()=>{
  const hdd='Жесткие диски 3.5" (для ПК)';
  const ready='2026-12-08',expiresAt=new Date(Date.now()+60000).toISOString();
  const casePart={skuOver:'101',category:'Корпуса',name:'Корпус',quantity:1,price:20000,transferBusinessDays:0};
  const local={skuOver:'201',category:hdd,name:'Диск из наличия',quantity:1,price:30000,unitPrice:30000,inCity:true,transferBusinessDays:0,compatibility:'compatible'};
  const remote={...local,skuOver:'202',name:'Диск под заказ',inCity:false,transferBusinessDays:4};
  const source={city:'Алматы',total:20000,createdAt:new Date().toISOString(),expiresAt,readyDate:ready,
    maxTransferBusinessDays:0,parts:[casePart]};
  const requests=[];
  const p=prototype({search:'',fetcher:async(url,options)=>{
    if(!url.startsWith('api/pc-build'))return {ok:true,json:async()=>({})};
    const body=JSON.parse(options.body),action=options.headers['X-Build-Editor'];
    requests.push({body,action});
    if(action==='add-categories')return {status:200,json:async()=>({categories:[hdd,'Видеокарты']})};
    if(action==='catalog')return {status:200,json:async()=>({items:body.inStockOnly?[local]:[local,remote],more:false})};
    return {status:200,json:async()=>({replacementId:'b'.repeat(48),total:body.addedCategories.length?50000:20000,
      readyDate:ready,expiresAt,parts:body.addedCategories.length?[casePart,local]:[casePart],allowedQuantities:body.addedCategories.length?[[1],[1,2]]:[[1]]})};
  }});
  await p.run('statusPromise');
  p.run("Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для офиса',budget:100000,cpu:'AMD',sessionId:'a'.repeat(48)})");
  await p.run(`loadProposal(generation,null,null,Date.now(),null,{build:${JSON.stringify(source)}})`);
  p.choose('Изменить сборку');
  const rows=p.elements.get('#editor-parts');
  const heading=rows.children[0].children[0];
  assert.match(heading.children[0].innerHTML,/Корпуса.*Совместимо/);
  assert.equal(heading.children[2].textContent,'Корпус');
  p.elements.get('#editor-add').events.click();
  const menu=p.elements.get('#editor-add-options');
  await new Promise(setImmediate);
  assert.equal(menu.children.length,2);
  assert.match(menu.children[1].innerHTML,/Видеокарта/);
  assert.equal(p.elements.get('#editor-back').textContent,'К составу');
  menu.children[0].events.click();
  await new Promise(setImmediate);
  assert.equal(requests.at(-1).body.addCategory,hdd);
  assert.equal(requests.at(-1).body.slot,1);
  const filter=p.elements.get('#editor-in-stock');
  filter.events.change({currentTarget:{checked:true}});
  await new Promise(setImmediate);
  assert.equal(requests.at(-1).body.inStockOnly,true);
  const options=p.elements.get('#editor-options');
  assert.equal(options.children.length,1);
  options.children[0].children[1].children[1].events.click();
  await new Promise(setImmediate);
  assert.deepEqual(requests.at(-1).body.addedCategories,[hdd]);
  assert.deepEqual(requests.at(-1).body.skus,['101','201']);
  assert.equal(rows.children.length,2);
  const total=p.elements.get('#editor-total');
  assert.match(total.textContent,/Итого 50\s000 ₸ · Доплата 30\s000 ₸/);
  assert.match(p.elements.get('#editor-baseline').textContent,/Первоначальный расчёт — 20\s000 ₸/);
  p.run('backFromBuildEditor()');
  assert.equal(p.run('state.currentBuild.parts.length'),1);
  p.choose('Изменить сборку');
  assert.equal(rows.children.length,2);
  assert.match(total.textContent,/Доплата 30\s000 ₸/);
  assert.equal(p.elements.get('#editor-checkout').disabled,true);
  await new Promise(setImmediate);
  assert.equal(p.elements.get('#editor-checkout').disabled,false);
  assert.equal(requests.at(-1).action,'check');
  assert.deepEqual(requests.at(-1).body.skus,['101','201']);
  p.elements.get('#editor-add').events.click();
  await new Promise(setImmediate);
  assert.equal(menu.children.length,1);
  assert.match(menu.children[0].innerHTML,/Видеокарта/);
  p.run('backFromBuildEditor()');
  await p.run('undoEditorReplacement()');
  assert.deepEqual(requests.at(-1).body.addedCategories,[]);
  assert.equal(rows.children.length,1);
  assert.equal(p.elements.get('#editor-checkout').disabled,false);
});

test('the editor verifies appended HDD and fans and filters stock in the selected city',async()=>{
  const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
  const hdd='Жесткие диски 3.5" (для ПК)',fan='Охлаждение для корпусов ПК';
  const rows=createBuildFixture().getBuildCandidates().filter(row=>row.category!=='Видеокарты');
  const board=rows.find(row=>row.category==='Материнские платы');
  board.component.facts.motherboardSpecifications.value.fanHeaders=2;
  const box=rows.find(row=>row.category==='Корпуса');
  Object.assign(box.component.facts.caseSpecifications.value,{
    preinstalledFans:'Front: 2 x 120 mm; Rear: 1 x 120 mm',
    fanMounts:['front: 3 x 120 mm','rear: 1 x 120 mm']
  });
  const now=new Date().toISOString(),expiresAt=new Date(Date.now()+60000).toISOString();
  const source={createdAt:now,expiresAt,city:'Павлодар',total:240000,readyDate:'2099-12-31',
    pickupOptions:[{code:'PAV'}],parts:rows.map(row=>({skuOver:row.skuOver,category:row.category,quantity:1}))};
  const newRow=(skuOver,category,name,supplier,local,days,fact,value)=>({
    skuOver,category,product:{skuOver,name},offer:{price:10000,quantity:3,days,supplier,local},
    component:{facts:{[fact]:{value}}}
  });
  const disk={capacityGB:1000,formFactor:'3.5"',interface:'SATA',connection:'SATA'};
  rows.push(newRow('71',hdd,'Локальный HDD','OVER PAV',true,0,'hardDriveSpecifications',disk),
    newRow('72',hdd,'HDD с доставкой','Azerti',false,3,'hardDriveSpecifications',disk),
    newRow('73',fan,'Вентилятор 120 мм','OVER PAV',true,0,'caseFanSpecifications',
      {size:'120 mm',connector:[{kind:'fan_pwm_4pin',count:1,current_a:.15}]}));
  const branch={code:'PAV',name:'OVER PAV',city:'Павлодар',active:true,kind:'branch',source_label:'OVER PAV'};
  const operations={branches:[branch,{code:'AZ',name:'Azerti',city:'Алматы',active:true,source_label:'Azerti'}],
    routes:[{from_branch:'AZ',to_branch:'PAV',workdays:3}]};
  const data={getBuildCandidates:()=>rows,getBranches:()=>[branch],getOperations:()=>operations,getRulesVersion:()=>null};
  const profile={city:'Павлодар',purpose:'Для офиса',tasks:'',cpu:'AMD',budget:450000,graphicsPreference:null};
  let staged;
  const dependencies={organizationId:1,loadData:async()=>data,chatService:{
    recordedCheckout:()=>({build:source,quotedOffers:[source],profile,localCheckout:true,
      partPreferences:{coolerType:null,skus:{},includeHdd:false,includeCaseFans:false}}),
    stageReplacement:(_id,_request,result)=>{staged=result;return {...result,replacement:{id:'b'.repeat(48)}};}
  }};
  const base={sessionId:'a'.repeat(48),quoteDate:now,variant:0,
    skus:source.parts.map(part=>part.skuOver),quantities:source.parts.map(part=>part.quantity)};
  const catalog={...base,addCategory:hdd,slot:base.skus.length,query:'',offset:0,compatibleOnly:true};
  const categories=await buildEditor('add-categories',base,dependencies);
  assert.deepEqual(categories.payload.categories,[hdd,fan]);
  const withoutMounts=box.component.facts.caseSpecifications.value;
  const originalMounts=withoutMounts.fanMounts;
  withoutMounts.fanMounts=['front: 2 x 120 mm','rear: 1 x 120 mm'];
  assert.deepEqual((await buildEditor('add-categories',base,dependencies)).payload.categories,[hdd]);
  withoutMounts.fanMounts=originalMounts;
  const all=await buildEditor('catalog',catalog,dependencies);
  assert.equal(all.status,200);
  assert.deepEqual(all.payload.items.map(item=>item.skuOver).sort(),['71','72']);
  const inStock=await buildEditor('catalog',{...catalog,inStockOnly:true},dependencies);
  assert.deepEqual(inStock.payload.items.map(item=>item.skuOver),['71']);
  const draft={...base,addedCategories:[hdd,fan],skus:[...base.skus,'71','73']};
  assert.deepEqual((await buildEditor('add-categories',{...draft,quantities:[...base.quantities,1,1]},dependencies)).payload.categories,[]);
  const invalid=await buildEditor('check',{...draft,quantities:[...base.quantities,1,2]},dependencies);
  assert.equal(invalid.status,422,JSON.stringify(invalid.payload));
  assert.equal(invalid.payload.partCompatibility.at(-1),'conflict');
  assert.match(invalid.payload.hints.join(' '),/креплен/);
  assert.equal(staged,undefined);
  const valid=await buildEditor('check',{...draft,quantities:[...base.quantities,1,1]},dependencies);
  assert.equal(valid.status,200,JSON.stringify(valid.payload));
  assert.deepEqual(valid.payload.parts.slice(-2).map(part=>part.skuOver),['71','73']);
  assert.deepEqual(valid.payload.allowedQuantities.at(-1),[1]);
  assert.match(valid.payload.quantityLimits.at(-1),/свободных креплений/);
  assert.equal(staged.partPreferences.includeHdd,true);
  assert.equal(staged.partPreferences.includeCaseFans,true);

  const gpu='Видеокарты';
  const graphics=createBuildFixture().getBuildCandidates().find(row=>row.category===gpu);
  graphics.component.facts.graphicsCardSpecifications.value.color='Белый';
  rows.push(graphics);
  assert.deepEqual((await buildEditor('add-categories',base,dependencies)).payload.categories,[hdd,gpu,fan]);
  const gpuDraft={...base,addedCategories:[gpu],skus:[...base.skus,graphics.skuOver],quantities:[...base.quantities,1]};
  const withGpu=await buildEditor('check',gpuDraft,dependencies);
  assert.equal(withGpu.status,200,JSON.stringify(withGpu.payload));
  assert.equal(staged.partPreferences.includeGpu,true);
});

test('SKU XML links reach the compact quote and editor without replacing the select action',async()=>{
  const quoteURL='https://over-shop.kz/catalog/komplektuyushchie_pk/operativnaya_pamyat/70202/';
  const alternativeURL='https://over-shop.kz/catalog/komplektuyushchie_pk/operativnaya_pamyat/56588/';
  const now=new Date().toISOString(),expiresAt=new Date(Date.now()+60000).toISOString();
  const source={city:'Алматы',total:42000,createdAt:now,expiresAt,readyDate:'2026-12-08',maxTransferBusinessDays:2,
    parts:[{skuOver:'101',category:'Оперативная память',name:'Память 16 ГБ',quantity:1,price:42000,bonusPrice:40000,
      transferBusinessDays:2,productUrl:quoteURL}]};
  const p=prototype({search:'',fetcher:async(url,request)=>{
    if(!url.startsWith('api/pc-build'))return {ok:true,json:async()=>({})};
    const action=request.headers['X-Build-Editor'];
    if(action==='quantities')return {status:200,json:async()=>({allowedQuantities:[[1]],productUrls:[quoteURL]})};
    if(action==='catalog')return {status:200,json:async()=>({items:[
      {skuOver:'102',category:'Оперативная память',name:'Память 32 ГБ',price:50000,
        quantity:1,transferBusinessDays:0,compatibility:'compatible',productUrl:alternativeURL}
    ],more:false})};
    return {status:200,json:async()=>({replacementId:'b'.repeat(48),total:50000,readyDate:source.readyDate,expiresAt})};
  }});
  await p.run('statusPromise');
  p.run("Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для офиса',budget:150000,cpu:'AMD',sessionId:'a'.repeat(48)})");
  await p.run(`loadProposal(generation,null,null,Date.now(),null,{build:${JSON.stringify(source)}})`);
  const quote=p.run('transcript.find(row=>row.html?.includes("part-name")).html');
  assert.ok(quote.includes(`<span class="part-name"><a href="${quoteURL}"`));
  assert.match(quote,/<small class="part-details">Клубная цена/);
  p.choose('Изменить сборку');
  await new Promise(setImmediate);
  const name=p.elements.get('#editor-parts').children[0].children[0].children[2];
  assert.ok(name.innerHTML.includes(`href="${quoteURL}"`));
  await p.run('openEditorPicker(0)');
  const option=p.elements.get('#editor-options').children[0];
  const [label,actions]=option.children;
  const select=actions.children[1];
  assert.ok(label.innerHTML.includes(`<a href="${alternativeURL}" target="_blank" rel="noopener noreferrer">Память 32 ГБ</a>`));
  assert.equal(select.textContent,'Выбрать');
  assert.equal(select.attrs['aria-label'],'Выбрать · Память 32 ГБ');
  assert.equal(option.events.click,undefined);
  assert.equal(p.run('assemblyEditor.parts[0].skuOver'),'101');
  select.events.click();
  await new Promise(setImmediate);
  assert.equal(p.run('assemblyEditor.parts[0].skuOver'),'102');
});

test('club price shows the saving against the same build in installments',async()=>{
  const p=prototype({search:'',fetcher:async()=>({ok:true,json:async()=>({})})});
  await p.run('statusPromise');
  const base={city:'Алматы',budget:800000,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString(),
    parts:[{skuOver:'101',category:'Корпуса',name:'Корпус',quantity:1,price:789020,bonusPrice:750700,transferBusinessDays:0}]};
  for(const [price,extra,hasSaving] of [
    [789020,{},true], [750700,{budgetPayment:'full',loanPrice:789020},true],
    [750700,{},false], [749000,{},false], [750700,{budgetPayment:'full'},false]
  ]){
    const {budgetPayment,loanPrice}=extra;
    const build={...base,total:price,...(budgetPayment?{budgetPayment}:{}),
      parts:base.parts.map(part=>({...part,price,...(loanPrice?{loanPrice}:{})}))};
    p.run("Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для офиса',budget:800000,cpu:'AMD'})");
    await p.run(`loadProposal(generation,null,null,Date.now(),null,{build:${JSON.stringify(build)}})`);
    const html=p.run('transcript.filter(row=>row.html?.startsWith(\'<div class="proposal">\')).at(-1).html');
    if(hasSaving)assert.match(html,/скидка <strong>4,86\s*%<\/strong> · экономия <strong>38\s320 ₸<\/strong>/);
    else assert.doesNotMatch(html,/скидка <strong>/);
  }
});

test('editor reports limitations alongside a valid quote and keeps checkout available',async()=>{
  const warning='Для подсветки охлаждения нужен автономный ARGB-контроллер.';
  const build={city:'Алматы',total:60000,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString(),
    parts:[{skuOver:'10',category:'Корпуса',name:'Корпус',quantity:1,price:60000}],warnings:[warning]};
  const p=prototype({search:'',fetcher:async()=>({ok:true,json:async()=>({})})});
  await p.run('statusPromise');
  p.run("Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для офиса',budget:150000,cpu:'AMD',sessionId:'a'.repeat(48)})");
  await p.run(`loadProposal(generation,null,null,Date.now(),null,{build:${JSON.stringify(build)}})`);
  p.choose('Изменить сборку');
  assert.match(p.elements.get('#editor-status').textContent,/Можно оформить с учётом замечаний/i);
  assert.equal(p.elements.get('#editor-issues').children[0].textContent,warning);
  assert.equal(p.elements.get('#editor-checkout').disabled,false);
});


test('editor HTTP actions share one current catalog per organization',async()=>{
  const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
  const fixture=createBuildFixture();
  const branch={code:'PAV',name:'OVER PAV',city:'Павлодар',active:true,kind:'branch',source_label:'OVER PAV'};
  const data={...fixture,getBranches:()=>[branch],getOperations:()=>({branches:[branch],routes:[]}),getRulesVersion:()=>null};
  const parts=fixture.getBuildCandidates().filter(row=>row.category!=='Видеокарты')
    .map(row=>({skuOver:row.skuOver,category:row.category,quantity:1}));
  const source={city:branch.city,parts,total:240000,createdAt:new Date().toISOString(),
    expiresAt:new Date(Date.now()+60000).toISOString(),readyDate:'2099-12-31',pickupOptions:[{code:branch.code}]};
  const profile={city:branch.city,purpose:'Для офиса',tasks:'',cpu:'AMD',budget:450000,graphicsPreference:null};
  const loads=[];
  const server=createServer({buildDataProvider:async org=>{loads.push(org);return data;},chatService:{
    recordedCheckout:()=>({build:source,quotedOffers:[source],profile,localCheckout:true,partPreferences:{}}),
    stageReplacement:(_id,_req,out)=>({...out,replacement:{id:'b'.repeat(48)}})
  }});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  const body={sessionId:'a'.repeat(48),quoteDate:source.createdAt,variant:0,skus:parts.map(p=>p.skuOver)};
  const send=async(action,details={},org=1)=>{
    const response=await fetch(`${base}/api/pc-build?organization_id=${org}`,{method:'POST',
      headers:{Origin:base,'Content-Type':'application/json','X-Build-Editor':action},body:JSON.stringify({...body,...details})});
    const value=await response.json();
    assert.equal(response.status,200,JSON.stringify(value));
    return value;
  };
  try{
    const [amounts,alternatives,verified]=await Promise.all([
      send('quantities'),send('catalog',{slot:0,query:'',offset:0,compatibleOnly:false}),send('check')
    ]);
    assert.equal(amounts.allowedQuantities.length,parts.length);
    assert.ok(alternatives.items.length);
    assert.ok(verified.replacementId);
    await send('add-categories');
    assert.deepEqual(loads,[1]);
    await send('quantities',{},2);
    assert.deepEqual(loads,[1,2]);
  }finally{await new Promise(resolve=>server.close(resolve));}
});

test('editor refuses to validate or publish an unknown saved quote',async()=>{
  const result=await buildEditor('check',{sessionId:'a'.repeat(48),variant:0,skus:[]},{
    organizationId:1,chatService:{recordedCheckout:()=>null},
    loadData:()=>{throw Error('Must not load the catalog for an invalid quote');}
  });
  assert.equal(result.status,409);
  assert.equal(result.payload.error,'editor_source_expired');
});

test('zero assembly time follows component arrival and the branch calendar',()=>{
  const p=prototype({fetcher:async()=>({ok:true,json:async()=>({})})});
  assert.equal(p.run('assemblyTiming({assemblyBusinessDays:0,maxTransferBusinessDays:3,readyDate:"2099-12-08"})'),
    'Сборка — в день поступления комплектующих.');
  assert.match(p.run('assemblyTiming({assemblyBusinessDays:0,maxTransferBusinessDays:0,readyDate:"2099-12-08"})'),/8 декабря/);
});
test('the checkout button starts pickup without adding a customer message',async()=>{
  const build={city:'Алматы',budget:500000,total:490000,parts:[],maxTransferBusinessDays:0,
    expiresAt:new Date(Date.now()+60000).toISOString(),
    pickupOptions:[{code:'al',name:'Алматы',readyDate:'2026-12-04',total:490000}]};
  let confirmations=0;
  const p=prototype({search:'',fetcher:async(url,options)=>{
    if(url.startsWith('api/pc-build')&&options?.method==='POST')confirmations++;
    return {ok:true,json:async()=>({build})};
  }});
  await p.run('statusPromise');
  p.run("intercityAssembly={code:'al',city:'Алматы',delivery:{terms:'Доставка в другие города',contact_url:'https://wa.me/77710130020'}}; Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для офиса',budget:500000,cpu:'AMD'})");
  assert.equal(await p.run(`loadProposal(generation,null,null,Date.now(),null,{build:${JSON.stringify(build)}})`),true);
  assert.doesNotMatch(p.elements.get('#messages').children.map(message=>message.innerHTML).join(''),/Согласовать доставку|Доставка в другой город|WhatsApp/);
  const userMessages=()=>p.run('transcript.filter(row=>row.role==="user").length');
  const before=userMessages();
  p.choose('Перейти к оформлению');
  for(let i=0;i<10&&p.run('busy');i++)await new Promise(setImmediate);
  assert.equal(confirmations,1);
  assert.equal(p.run('state.step'),'pickup');
  assert.equal(userMessages(),before);
});
test('an edited build goes straight to pickup after checkout in the editor',async()=>{
  const createdAt=new Date().toISOString(),expiresAt=new Date(Date.now()+60000).toISOString();
  const source={city:'Павлодар',budget:700000,total:600000,createdAt,expiresAt,readyDate:'2026-12-09',
    parts:[{skuOver:'101',category:'Корпуса',name:'Старый корпус',quantity:1,price:600000}]};
  const replacement={...source.parts[0],skuOver:'102',name:'Новый корпус',price:618115,compatibility:'compatible',
    productUrl:'https://over-shop.kz/catalog/komplektuyushchie_pk/korpusa/74002/'};
  const edited={...source,createdAt:'2026-12-01T05:00:00Z',manualEdit:true,total:618115,parts:[replacement],
    pickupOptions:[{code:'PAV',name:'OVER Павлодар',readyDate:source.readyDate,total:618115}]};
  const calls=[],submissions=[],storage=chatStorage();
  const p=prototype({search:'',storage,fetcher:async(url,request)=>{
    if(url.startsWith('api/orders?')){
      submissions.push(JSON.parse(request.body));
      return submissions.length===1?{ok:false,json:async()=>({error:'order_store_unavailable'})}:
        {ok:true,json:async()=>({id:42,status:'new'})};
    }
    if(!url.startsWith('api/pc-build'))return {ok:true,json:async()=>({})};
    const action=request.headers['X-Build-Editor'];
    if(action==='catalog')return {status:200,json:async()=>({items:[replacement],more:false})};
    if(action==='check')return {status:200,json:async()=>({...edited,replacementId:'b'.repeat(48)})};
    const body=JSON.parse(request.body);
    calls.push({headers:request.headers,body});
    return {ok:true,json:async()=>({build:body.pickupBranch?{...edited,pickupBranch:edited.pickupOptions[0]}:edited})};
  }});
  await p.run('statusPromise');
  p.run("Object.assign(state,{step:'proposal',city:'Павлодар',purpose:'Для игр',budget:700000,cpu:'AMD',sessionId:'a'.repeat(48)})");
  await p.run(`loadProposal(generation,null,null,Date.now(),null,{build:${JSON.stringify(source)}})`);
  p.choose('Изменить сборку');
  await p.run('openEditorPicker(0)');
  await p.run('chooseEditorPart(assemblyEditor,assemblyEditor.picker,assemblyEditor.picker.items[0])');
  await p.run('checkoutFromBuildEditor()');
  assert.equal(p.run('state.step'),'pickup');
  assert.equal(p.run('state.currentBuild.total'),618115);
  assert.equal(p.run('transcript.filter(row=>row.html?.includes("Готовы перейти к оформлению?")).length'),1);
  assert.ok(p.run('transcript.some(row=>row.html?.includes("Новый корпус"))'));
  assert.equal(calls[0].headers['X-Build-Confirm-Replacement'],'1');
  assert.deepEqual(calls[1].body.proposalParts,[{skuOver:'102',quantity:1}]);
  await p.run("selectPickup('PAV')");
  assert.equal(p.run('state.step'),'payment');
  p.choose('В рассрочку');
  await p.run('startOrder()');
  assert.equal(p.elements.get('#order-form').hidden,false);
  p.elements.get('#order-name').value='Алия';
  p.elements.get('#order-contact').value='buyer@example.invalid';
  await p.run('sendOrder()');
  assert.match(p.elements.get('#order-error').textContent,/Не удалось сохранить заявку/);
  await p.run('sendOrder()');
  assert.equal(p.run('state.orderId'),42);
  assert.equal(p.run('state.step'),'finished');
  assert.equal(submissions.length,2);
  assert.deepEqual(submissions[0],submissions[1]);
  assert.equal(submissions[1].paymentMethod,'В рассрочку');
  assert.deepEqual(submissions[1].quote.parts,[['102',1,618115]]);
  const restored=prototype({search:'',storage,fetcher:async()=>({ok:true,json:async()=>({})})});
  assert.equal(restored.run('state.step'),'finished');
  assert.equal(restored.run('state.orderId'),42);
  const card=restored.elements.get('#messages').lastElementChild.lastElementChild;
  assert.match(card.innerHTML,/Ваша заявка принята.*Заявка №42/);
  assert.equal(card.children[0].textContent,'Скачать PDF заявки');
});

test('a calculation retry and its checkout steps keep the same calculation identity',async()=>{
  const requests=[],steps=[];
  const quote={city:'Павлодар',budget:700000,total:600000,createdAt:new Date().toISOString(),
    expiresAt:new Date(Date.now()+60000).toISOString(),readyDate:'2026-12-09',
    parts:[{skuOver:'101',category:'Корпуса',name:'Корпус',quantity:1,price:600000}]};
  const p=prototype({search:'?no_ai=1',fetcher:async(url,options)=>{
    if(url.startsWith('api/pc-build')){
      requests.push(JSON.parse(options.body));
      return requests.length===1?{status:503,ok:false,json:async()=>({error:'corelab_catalog_unavailable'})}:
        {status:200,ok:true,json:async()=>({build:quote})};
    }
    if(url.startsWith('api/orders?'))steps.push(JSON.parse(options.body));
    return {ok:true,json:async()=>({})};
  }});
  await p.run('statusPromise');
  p.run("calculationTrackingEnabled=true;Object.assign(state,{step:'proposal',city:'Павлодар',purpose:'Для игр',budget:700000,cpu:'AMD',sessionId:'a'.repeat(48)})");
  await p.run('loadProposal()');
  await p.run('loadProposal()');
  assert.match(requests[0].calculationId,/^[a-f0-9]{48}$/);
  assert.equal(requests[1].calculationId,requests[0].calculationId);
  assert.deepEqual(requests.map(request=>request.calculationAttempt),[1,2]);
  assert.deepEqual(steps.map(({action,step,calculationId,calculationAttempt})=>
    ({action,step,calculationId,calculationAttempt})),[{
    action:'track_calculation_step',step:'proposal',calculationId:requests[0].calculationId,calculationAttempt:2,
  }]);
});

test('calculation-only finishes the OVER flow and restores the PDF and restart actions',async()=>{
  const storage=chatStorage(),calls=[],redirects=[];
  const fetcher=async (url,request)=>{
    if(!url.startsWith('api/orders'))return {ok:true,json:async()=>({})};
    calls.push(JSON.parse(request.body));
    if(url.startsWith('api/orders/pdf'))return {ok:true,json:async()=>({token:'b'.repeat(48)})};
    return {ok:true,json:async()=>({id:38,status:'new'})};
  };
  const telegram={initData:'test',downloadFile(){},openLink:url=>redirects.push(url),isVersionAtLeast:()=>true};
  const options={search:'',storage,telegram,location:{href:'https://mini.example/mini-app/',protocol:'https:'},fetcher};
  const p=prototype(options);
  await p.run('statusPromise');
  await p.run(`Object.assign(state,{sessionId:'a'.repeat(48),currentBuild:{paymentPricing:'p1',total:618115,
    expiresAt:new Date(Date.now()+60000).toISOString(),
    pickupBranch:{code:'PAV',name:'OVER Павлодар',readyDate:'2026-12-09'},
    parts:[{category:'Корпуса',name:'Корпус',skuOver:'74002',quantity:1,price:618115,
      productUrl:'https://over-shop.kz/catalog/case/74002/'}]}});
    finish('В рассрочку');keepCalculationOnly();`);
  assert.equal(p.run('state.step'),'calculation');
  assert.equal(p.elements.get('#order-title').textContent,'Расчёт завершён');
  assert.equal(p.elements.get('#order-actions').hidden,true);
  assert.equal(p.elements.get('#order-calculation-actions').hidden,false);
  assert.equal(calls.length,2);
  assert.equal(calls[0].action,'calculation_only');
  for(const key of ['name','contact','consent'])assert.ok(!(key in calls[0]));
  const restored=prototype(options);
  assert.equal(restored.run('state.step'),'calculation');
  assert.equal(restored.elements.get('#order-title').textContent,'Расчёт завершён');
  await restored.elements.get('#order-download-calculation').events.click();
  await new Promise(setImmediate);
  assert.equal(calls.length,3);
  assert.equal(calls[2].scope,'selected');
  assert.equal(calls[2].preview,true);
  assert.equal(restored.elements.get('#order-handoff-calculation').hidden,false);
  assert.deepEqual(redirects,[]);
});

test('a historical site receipt restores its calculation in the Mini App',async()=>{
  const token='a'.repeat(32)+'.'+'b'.repeat(32);
  const requestId='b'.repeat(48);
  const requests=[];
  const build={paymentPricing:'p1',total:180000,expiresAt:'2026-12-09T00:00:00Z',
    pickupBranch:{code:'OVER_PAV',name:'OVER PAV',readyDate:'2026-12-09'},
    parts:[{skuOver:'123',category:'Корпуса',name:'Корпус',quantity:1,price:180000}]};
  const p=prototype({search:'',fetcher:async(url,options)=>{
    if(!url.startsWith('api/orders'))return {ok:true,json:async()=>({})};
    const body=JSON.parse(options.body);requests.push(body);
    return {ok:true,json:async()=>body.action==='resume_legacy'?{resume_token:token}:{id:12,build,paymentMethod:null}};
  }});
  await p.run('statusPromise');
  p.run(`window.location.assign=()=>{throw Error('Unexpected site redirect')};
    Object.assign(state,{step:'finished',method:null,orderStatus:'new',orderId:12,sessionId:'a'.repeat(48),
      orderRequestId:'${requestId}',orderSiteUrl:'https://over-shop.kz/konfigurator/?b=case-123'});
    showOrderReceipt();`);
  const card=p.elements.get('#messages').lastElementChild.lastElementChild;
  assert.equal(card.children[0].textContent,'Продолжить оформление');
  await card.children[0].events.click();
  assert.deepEqual(requests.map(body=>body.action),['resume_legacy','resume_view']);
  assert.equal(requests[0].requestId,requestId);
  assert.equal(requests[1].resumeToken,token);
  assert.equal(p.run('state.step'),'calculation');
  assert.equal(p.elements.get('#order-start').textContent,'Оформить заказ');
  await p.run('startOrder()');
  assert.equal(p.run('state.step'),'payment');
  p.choose('В рассрочку');
  await new Promise(setImmediate);
  assert.equal(p.elements.get('#order-form').hidden,false);
});

test('opening a saved calculation in a new session shows an updated price before sending a manager request',async()=>{
  const token='b'.repeat(32)+'.'+'c'.repeat(32);
  const previous={paymentPricing:'p1',total:100,expiresAt:'2020-01-01',parts:[
    {skuOver:'74002',name:'Корпус',category:'Корпуса',quantity:1,price:100,productUrl:'https://over-shop.kz/catalog/case/74002/'}
  ],pickupBranch:{code:'PAV',name:'OVER PAV',readyDate:'2026-12-09'}};
  const updated={...previous,total:150,parts:[{...previous.parts[0],price:150}]};
  const calls=[];
  const href='https://mini.example/mini-app/#resume='+token;
  const p=prototype({search:'',location:{href,hash:'#resume='+token,protocol:'https:'},fetcher:async(url,opts)=>{
    if(!url.startsWith('api/orders?'))return {ok:true,json:async()=>({})};
    const body=JSON.parse(opts.body);calls.push(body);
    return {ok:true,json:async()=>body.action==='resume_view'?{id:42,build:previous,paymentMethod:'В рассрочку'}:
      body.confirmation?{id:42,status:'new'}:{id:42,build:updated,confirmation:'a'.repeat(64)}};
  }});
  await new Promise(setImmediate);
  assert.equal(p.run('state.step'),'calculation');
  assert.equal(p.run('state.currentBuild.total'),100);
  p.run('var navigated;window.location.assign=url=>{navigated=url}');
  await p.run('startOrder()');
  p.elements.get('#order-name').value='Алия';
  p.elements.get('#order-contact').value='buyer@example.invalid';
  await p.run('sendOrder()');
  assert.equal(p.run('state.currentBuild.total'),150);
  assert.equal(p.run('navigated'),undefined);
  await p.run('sendOrder()');
  assert.equal(p.run('navigated'),undefined);
  assert.equal(p.run('state.orderId'),42);
  assert.equal(calls[2].contact,'buyer@example.invalid');
  assert.equal(calls[2].resumeToken,token);
  assert.equal(calls[2].confirmation,'a'.repeat(64));
});

test('OVER checkout transfers supported quantities and identifies components to add at the shop',()=>{
  const p=prototype();
  p.run(`var handoff=overShopConfiguration([
    {category:'Оперативная память',name:'Память',quantity:2,productUrl:'https://over-shop.kz/catalog/ram/123/'},
    {category:'Охлаждение для корпусов ПК',name:'Вентилятор',quantity:3,productUrl:'https://over-shop.kz/catalog/fans/456/'},
    {category:'Корпуса',name:'Корпус',quantity:1,productUrl:'https://example.invalid/catalog/case/789/'}
  ])`);
  assert.equal(p.run('handoff.url.href'),'https://over-shop.kz/konfigurator/?b=ram-123.fans-456.fans_n-3');
  assert.equal(p.run('handoff.remaining.join(", ")'),'Память × 1, Корпус × 1');
});

test('older message buttons are disabled when a new choice appears at the same step',()=>{
  const p=prototype();
  p.run(`var oldSelections=0;var newSelections=0;
    var oldChoice=choices('Предыдущий вопрос',['Старый вариант'],()=>{oldSelections++});
    choices('Новый вопрос',['Текущий вариант'],()=>{newSelections++});`);
  assert.equal(p.run('oldChoice.children[0].disabled'),true);
  p.run('oldChoice.children[0].events.click()');
  assert.equal(p.run('oldSelections'),0);
  p.choose('Текущий вариант');
  assert.equal(p.run('newSelections'),1);
});

test('specific dates, multi-part changes and conditional consent take the correct route',async()=>{
  const requests=[];
  const build={city:'Алматы',budget:500000,total:490000,parts:[],maxTransferBusinessDays:0,
    createdAt:'2026-11-26T01:00:00Z',expiresAt:new Date(Date.now()+60000).toISOString()};
  const p=prototype({search:'',fetcher:async(url,opts)=>{
    if(!opts?.body)return {ok:true,json:async()=>({})};
    const body=JSON.parse(opts.body);requests.push({url,body});
    if(opts.headers['X-Build-Delivery-Dates']==='1')return {ok:true,json:async()=>({today:'2026-11-26',tomorrow:'2026-11-27',dates:[]})};
    return {ok:true,json:async()=>({build,replacement:{id:'pending',removed:[],added:[],previousTotal:490000}})};
  }});
  await p.run('statusPromise');
  p.run("Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для офиса',budget:500000,cpu:'AMD',sessionId:'test'})");
  await p.run(`loadProposal(generation,null,null,Date.now(),null,{build:${JSON.stringify(build)}})`);
  for(const [message,change,deadline] of [
    ['Согласен, но можно завтра?',undefined,'2026-11-27'],
    ['Можно к 5 декабря?',undefined,'2026-12-05'],
    ['Поменяй корпус, чтобы собрать завтра','Поменяй корпус','2026-11-27'],
    ['SSD 2 ТБ и 32 ГБ ОЗУ, чтобы забрать завтра','SSD 2 ТБ и 32 ГБ ОЗУ','2026-11-27'],
    ['SSD 2 ТБ до 35 тысяч и 32 ГБ ОЗУ','SSD 2 ТБ до 35 тысяч и 32 ГБ ОЗУ',undefined],
  ]){
    p.run(`submit(${JSON.stringify(message)})`);
    for(let i=0;i<15&&p.run('busy');i++)await new Promise(setImmediate);
    const {body,url}=requests.at(-1);
    assert.match(url,/^api\/pc-build/);
    assert.equal(body.proposalParts,undefined);
    assert.equal(body.changeRequest,change);
    assert.equal(body.deliveryDeadline,deadline);
  }
});

test('one suggested compatible part accepts a short yes, and declining keeps a new checkout button',async()=>{
  const requests=[];
  const build={city:'Алматы',budget:500000,total:490000,parts:[],maxTransferBusinessDays:0,
    createdAt:'2026-11-26T01:00:00Z',expiresAt:new Date(Date.now()+60000).toISOString()};
  const p=prototype({search:'',fetcher:async(url,opts)=>{
    if(!opts?.body)return {ok:true,json:async()=>({})};
    assert.match(url,/^api\/pc-build/);
    const body=JSON.parse(opts.body);requests.push(body);
    if(requests.length===1)return {ok:false,status:422,json:async()=>({error:'part_request_options',
      candidates:[{skuOver:'ssd-2tb',name:'SSD 2 ТБ',price:34000,changeRequest:'SSD 2 ТБ и 32 ГБ ОЗУ'}]})};
    return {ok:true,json:async()=>({build:{...build,total:494000},replacement:{id:'pending',removed:[],added:[],previousTotal:490000}})};
  }});
  await p.run('statusPromise');
  p.run("Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для офиса',budget:500000,cpu:'AMD',sessionId:'test'})");
  await p.run(`loadProposal(generation,null,null,Date.now(),null,{build:${JSON.stringify(build)}})`);
  const oldCheckout=p.elements.get('#messages').lastElementChild.lastElementChild.children[0];
  p.run('submit("SSD 2 ТБ")');
  for(let i=0;i<15&&p.run('busy');i++)await new Promise(setImmediate);
  p.run('submit("Да, подойдёт")');
  for(let i=0;i<15&&p.run('busy');i++)await new Promise(setImmediate);
  assert.equal(requests[1].changeRequest,'SSD 2 ТБ и 32 ГБ ОЗУ');
  const preview=p.elements.get('#messages').lastElementChild.lastElementChild;
  preview.children[1].events.click();
  assert.equal(oldCheckout.disabled,true);
  const current=p.elements.get('#messages').lastElementChild.lastElementChild.children[0];
  assert.match(current.innerHTML,/Перейти к оформлению/);
  assert.doesNotMatch(current.innerHTML,/₸/);
  assert.equal(current.disabled,false);
  assert.equal(p.run('state.currentBuild.total'),490000);
});
test('the quote highlights readiness and fetches alternative dates only after a customer asks',async()=>{
  let requested=0;
  const p=prototype({search:'',fetcher:async(url,options)=>{
    if(options?.headers?.['X-Build-Delivery-Dates']==='1'){
      requested++;
      return {ok:true,json:async()=>({dates:[{date:'2026-11-27',label:'Завтра'},{date:'2026-12-04',label:null}]})};
    }
    return {ok:true,json:async()=>({})};
  }});
  await p.run('statusPromise');
  p.run("Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для офиса',budget:500000,cpu:'AMD',sessionId:'s'})");
  await p.run(`loadProposal(generation,null,null,Date.now(),null,{build:{
    city:'Алматы',budget:500000,total:490000,parts:[],maxTransferBusinessDays:0,
    readyDate:'2026-12-04',createdAt:'2026-11-26T06:00:00Z'
  }})`);
  assert.equal(requested,0);
  assert.ok(p.run('transcript.some(row=>row.html?.includes(\'class="delivery-date-highlight"\'))'));
  p.run('submit("Когда можно забрать?")');
  for(let i=0;i<10&&p.run('busy');i++)await new Promise(setImmediate);
  assert.equal(requested,1);
  const menu=p.elements.get('#messages').lastElementChild.lastElementChild;
  assert.deepEqual(menu.children.map(button=>button.textContent),['Завтра · 27 ноября','До 4 декабря']);
});
test('a Telegram case link opens the requested saved case without starting checkout',async()=>{
  const meta=sku=>({sku,name:sku});
  const quote=(sku,total)=>({city:'Алматы',budget:500000,total,parts:[],maxTransferBusinessDays:0,
    createdAt:'2026-11-26T06:00:00Z',caseAppearance:meta(sku)});
  let opened;
  const p=prototype({search:'',telegram:{initData:'test'},fetcher:async(url,opts)=>{
    if(!url.startsWith('api/build-notification'))return {ok:true,json:async()=>({})};
    opened=JSON.parse(opts.body);
    return {ok:true,json:async()=>({sessionId:'test',profile:{city:'Алматы',purpose:'Для игр',budget:500000,cpu:'AMD'},
      build:{...quote('base',480000),variants:[{...quote('other',485000),caseOptions:[quote('shared',490000)]}]}})};
  }});
  await p.run('statusPromise');
  p.run("window.location.href='https://example.org/mini-app/?variant=1&action=case&caseSku=shared'; globalThis.history={replaceState(){}}");
  await p.run("openTelegramOffer(new URLSearchParams('offer=key&bot=shop&variant=1&action=case&caseSku=shared'))");
  assert.equal(opened.caseSku,'shared');
  assert.equal(p.run('state.variantIndex'),1);
  assert.equal(p.run('state.currentBuild.caseAppearance.sku'),'shared');
  assert.equal(p.run('state.step'),'proposal');
  assert.equal(p.run('form.hidden'),true);
});
test('reload restores the price choice before queue status arrives',async()=>{
  const storage=chatStorage();
  const options={storage,search:'',fetcher:async url=>({ok:true,json:async()=>url.startsWith('api/status')
    ?{ready:true,catalogLoaded:true,builderAvailable:true,cities:['Астана'],customerBuildQueue:true}:{}})};
  const p=prototype(options);
  await p.run('statusPromise');
  p.run("Object.assign(state,{city:'Астана',purpose:'Для игр',tasks:'Fortnite',budget:450000,cpu:null});continueIntake();refreshBrief()");
  assert.equal(p.run('state.step'),'budget-payment');
  const resumed=prototype(options);
  await resumed.run('statusPromise');
  assert.equal(resumed.run('state.step'),'budget-payment');
  assert.equal(resumed.run('state.budget'),450000);
  assert.equal(resumed.run('state.tasks'),'Fortnite');
  resumed.choose('Полная оплата');
  assert.equal(resumed.run('state.budgetPayment'),'full');
  assert.equal(resumed.run('state.step'),'proposal');
});
test('reload restores conversation, draft and pending budget without replaying submissions',()=>{
  const storage=chatStorage();const p=prototype({storage});
  p.start();p.choose('Алматы');p.choose('Для офиса');
  p.run('submit("Word");input.value="Черновик";saveChat()');
  const next=prototype({storage});
  assert.equal(next.run('state.step'),'budget');assert.equal(next.run('state.city'),'Алматы');
  assert.equal(next.run('input.value'),'Черновик');
  next.run('submit("150000")');assert.equal(next.run('state.step'),'proposal');
  assert.ok(next.run('transcript.some(row=>row.text==="Word")'));
});
test('reload keeps old quote as history but clears acceptance and requires recalculation',()=>{
  const storage=chatStorage();const p=prototype({storage});toProposal(p);
  p.run('state.step="payment";state.payment="Полная оплата";saveChat()');
  const next=prototype({storage});
  assert.equal(next.run('state.step'),'proposal');assert.equal(next.run('state.currentBuild'),null);
  assert.equal(next.run('state.payment'),undefined);
  next.choose('Обновить расчёт');assert.ok(next.run('state.currentBuild'));
});
test('reload skips the former name question and opens the city options',()=>{
  const storage=chatStorage();
  storage.setItem('corelab-chat-v1:1:demo',JSON.stringify({
    version:1,savedAt:Date.now(),state:{step:'name',partPreferences:{}},draft:'Старый черновик имени',
    transcript:[{role:'user',text:'Старт'},{role:'assistant',html:'<p>Здравствуйте!</p><p>Как к Вам обращаться?</p>'}]
  }));
  const p=prototype({storage});
  assert.equal(p.run('state.step'),'intake');
  assert.equal(p.run('input.value'),'');
  const prompt=p.elements.get('#messages').lastElementChild.innerHTML;
  assert.match(prompt,/В каком городе Вам нужен системный блок/);
  assert.doesNotMatch(prompt,/Как к Вам обращаться/);
  p.choose('Алматы');
  assert.equal(p.run('state.city'),'Алматы');
});
test('snapshots isolate organization and mode, reset clears and malformed data is ignored',()=>{
  const storage=chatStorage();const p=prototype({storage});p.start();p.run('saveChat()');
  assert.equal(prototype({storage,search:'?demo=1&organization_id=2'}).run('state.step'),'welcome');
  p.run('reset()');assert.equal(prototype({storage}).run('state.step'),'welcome');
  storage.setItem('corelab-chat-v1:1:demo','broken');assert.equal(prototype({storage}).run('state.step'),'welcome');
});
test('restored markup cannot execute handlers or unsafe links; safe product links survive',()=>{
  const p=prototype();
  const markup=p.run(`restoredMarkup('<img src=x onerror=alert(1)><p onclick="bad()">Hello</p><a href="javascript:bad()">bad</a><a href="https://example.com/a">product</a>')`);
  assert.doesNotMatch(markup,/onerror|onclick|javascript:|<img/);
  assert.match(markup,/href="https:\/\/example.com\/a"/);
});
test('restored quote keeps variant cards and readiness as styled, noninteractive history',()=>{
  const p=prototype();
  const original='<div class="proposal"><div class="offer-switch" role="group">'+
    '<button type="button" data-offer="0" aria-pressed="false"><span>Вариант 1</span><strong>789 020 ₸</strong></button>'+
    '<button type="button" data-offer="1" aria-pressed="true" onclick="bad()"><span>Вариант 2</span><strong>761 309 ₸</strong></button>'+
    '</div><div class="delivery-date-highlight"><span>Ориентир готовности</span><strong>9 декабря</strong></div></div>';
  const restored=p.run('restoredMarkup('+JSON.stringify(original)+')');
  assert.match(restored,/<div class="offer-switch"><div class="offer-option"><span>Вариант 1<\/span><strong>789 020 ₸<\/strong><\/div>/);
  assert.match(restored,/<div class="offer-option is-selected"><span>Вариант 2<\/span><strong>761 309 ₸<\/strong><\/div>/);
  assert.match(restored,/<div class="delivery-date-highlight">/);
  assert.doesNotMatch(restored,/<button|onclick|data-offer/);
});
test('interrupted request restores a retry draft without repeating a provider call',()=>{
  const storage=chatStorage();const p=prototype({storage});
  p.start();p.choose('Павлодар');p.choose('Для офиса');
  p.run('user("Photoshop");busy=true;input.value="";saveChat()');
  const next=prototype({storage});
  assert.equal(next.run('busy'),false);assert.equal(next.run('input.value'),'Photoshop');
  assert.ok(next.elements.get('#messages').children.some(row=>row.innerHTML?.includes('во время запроса')));
});
test('an exhausted dialogue response preserves the draft across reload without another request',async()=>{
  const storage=chatStorage();
  let chatCalls=0;
  const p=prototype({storage,fetcher:async url=>{
    if(!url.startsWith('api/chat'))return {ok:true,json:async()=>({})};
    chatCalls++;
    return {ok:false,json:async()=>({error:'ai_output_limit'})};
  }});
  p.run('state.step="tasks";state.city="Павлодар";state.purpose="Для офиса";user("Word и 1С")');
  await p.run('aiTurn("Word и 1С")');
  assert.equal(p.run('input.value'),'Word и 1С');
  assert.equal(p.run('state.pendingAI'),null);
  assert.match(p.run('transcript.at(-1).html'),/ИИ не завершил ответ/);
  assert.equal(JSON.parse(storage.getItem('corelab-chat-v1:1:demo')).interrupted,false);
  const next=prototype({storage});
  assert.equal(next.run('input.value'),'Word и 1С');
  assert.equal(chatCalls,1);
});
test('expired browser context starts clean and inaccessible storage does not break chat',()=>{
  const storage=chatStorage();const p=prototype({storage});p.start();p.run('saveChat()');
  const key='corelab-chat-v1:1:demo',saved=JSON.parse(storage.getItem(key));
  saved.savedAt=Date.now()-86400001;storage.setItem(key,JSON.stringify(saved));
  assert.equal(prototype({storage}).run('state.step'),'welcome');
  const blocked={getItem(){throw Error('blocked');},setItem(){throw Error('blocked');},removeItem(){throw Error('blocked');}};
  const next=prototype({storage:blocked});next.start();assert.equal(next.run('state.step'),'intake');
});

test('pickup is chosen after consent and changed terms require confirmation before payment',async()=>{
  const option={code:'B',name:'Южный филиал',address:'Тестовая, 2',city:'Караганда',readyDate:'2026-11-05',total:490000,maxTransferBusinessDays:1};
  const original={city:'Караганда',budget:500000,total:490000,parts:[{skuOver:'1',category:'Процессоры',name:'CPU',quantity:1,price:490000,transferBusinessDays:1}],
    maxTransferBusinessDays:1,pickupOptions:[option],pickupBranch:null,expiresAt:new Date(Date.now()+86400000).toISOString()};
  const bodies=[];
  const p=prototype({search:'?no_ai=1',fetcher:async(url,init)=>{
    if(url.startsWith('api/status'))return {ok:true,json:async()=>({catalogLoaded:true,builderAvailable:true,ready:false,cities:['Караганда']})};
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'Тест'})};
    const body=JSON.parse(init.body);bodies.push(body);
    return {ok:true,json:async()=>({build:body.pickupBranch?{...original,total:495000,
      parts:original.parts.map(p=>({...p,price:495000})),pickupBranch:{...option,total:495000},
      pickupOptions:[{...option,total:495000}]}:original})};
  }});
  await new Promise(setImmediate);
  p.run(`Object.assign(state,${JSON.stringify({step:'proposal',city:'Караганда',purpose:'Для офиса',budget:500000,cpu:'AMD',currentBuild:original})})`);
  p.run('submit("Сборка устраивает")');await new Promise(setImmediate);
  assert.equal(p.run('state.step'),'pickup');
  assert.equal(p.run('state.currentBuild.pickupBranch'),null);
  p.choose('Тестовая, 2 · готовность 05.11.2026 · 490\u00a0000 ₸');
  await new Promise(setImmediate);
  assert.equal(bodies.at(-1).pickupBranch,'B');
  assert.equal(bodies.at(-1).partPreferences.skus['Процессоры'],'1');
  assert.match(p.run('JSON.stringify(transcript)'),/Получение: <strong>Тестовая, 2<\/strong>/);
  assert.doesNotMatch(p.run('JSON.stringify(transcript)'),/Южный филиал/);
  assert.equal(p.run('state.step'),'pickup');
  p.choose('Подтвердить');
  assert.equal(p.run('state.step'),'payment');
  assert.equal(p.run('state.currentBuild.pickupBranch.code'),'B');
});

test('city buttons use the organization directory and do not substitute Almaty',async()=>{
  const p=prototype({search:'?no_ai=1&organization_id=2',fetcher:async url=>({ok:true,json:async()=>url.startsWith('api/status')?
    {catalogLoaded:true,builderAvailable:true,ready:false,cities:['Караганда']}:{short_name:'Тест'}})});
  await p.run('statusPromise');p.start();
  await new Promise(setImmediate);
  assert.match(p.elements.get('#messages').lastElementChild.innerHTML,/<p>Здравствуйте! В каком городе Вам нужен системный блок\?<\/p>/);
  const buttons=p.elements.get('#messages').lastElementChild.lastElementChild.children;
  assert.equal(buttons.length,1);
  p.choose('Караганда');
  assert.equal(p.run('state.city'),'Караганда');
});

for(const edit of [false,true])test('OVER sends an intercity '+(edit?'edited':'initial')+' build to the manager with the delivery city',async()=>{
  const expiresAt=new Date(Date.now()+60000).toISOString();
  const part={category:'Корпуса',skuOver:'101',name:'Исходный корпус',quantity:1,price:400000,
    productUrl:'https://over-shop.kz/catalog/case/74001/'};
  const replacement={...part,skuOver:'102',name:'Новый корпус',compatibility:'compatible',price:420000,
    productUrl:'https://over-shop.kz/catalog/case/74002/'};
  const branch={code:'OVER_ALP',name:'OVER Алматы',readyDate:'2026-12-09'};
  const source={city:'Алматы',budget:450000,total:400000,intercityDelivery:true,paymentPricing:'p1',
    createdAt:new Date().toISOString(),expiresAt,readyDate:branch.readyDate,pickupBranch:branch,parts:[part],
    deliveryPolicy:{terms:'Согласуйте доставку с менеджером.'}};
  const edited={...source,total:420000,manualEdit:true,parts:[replacement]};
  const chosen=edit?edited:source;
  const saved=[];
  let confirm;
  const p=prototype({search:'?no_ai=1',fetcher:async(url,request)=>{
    if(url.startsWith('api/orders?')){
      saved.push(JSON.parse(request.body));
      return {ok:true,json:async()=>({id:81,status:'new'})};
    }
    if(!url.startsWith('api/pc-build'))return {ok:true,json:async()=>({})};
    const action=request.headers['X-Build-Editor'];
    if(action==='catalog')return {status:200,json:async()=>({items:[replacement],more:false})};
    if(action==='check')return {status:200,json:async()=>({...edited,replacementId:'b'.repeat(48)})};
    if(request.headers['X-Build-Confirm-Replacement'])return {ok:true,json:async()=>({build:edited})};
    confirm=JSON.parse(request.body);
    return {ok:true,json:async()=>({build:chosen})};
  }});
  await p.run('statusPromise');
  p.run("Object.assign(state,{step:'proposal',city:'Алматы',intercityDelivery:true,purpose:'Для игр',budget:450000,cpu:'AMD',sessionId:'a'.repeat(48)})");
  await p.run(`loadProposal(generation,null,null,Date.now(),null,{build:${JSON.stringify(source)}})`);
  if(edit){
    p.choose('Изменить сборку');
    assert.equal(p.elements.get('#editor-checkout').textContent,'Оформить');
    await p.run('openEditorPicker(0)');
    await p.run('chooseEditorPart(assemblyEditor,assemblyEditor.picker,assemblyEditor.picker.items[0])');
    await p.run('checkoutFromBuildEditor()');
  }else{
    p.choose('Оформить с доставкой');
    await new Promise(setImmediate);
  }
  assert.equal(p.run('state.step'),'payment');
  p.choose('В рассрочку');
  assert.equal(p.run('state.step'),'order');
  assert.equal(confirm.intercityDelivery,true);
  assert.equal(confirm.pickupBranch,branch.code);
  assert.equal(confirm.deliveryCity,undefined);
  assert.equal(confirm.proposalParts[0].skuOver,chosen.parts[0].skuOver);
  assert.equal(p.elements.get('#order-start').textContent,'Оформить заказ');
  const terms=p.elements.get('#order-terms').children;
  assert.equal(terms.find(row=>row.children[0].textContent==='Город доставки').children[1].textContent,'Укажете в заявке');
  assert.equal(terms.find(row=>row.children[0].textContent==='Филиал сборки').children[1].textContent,
    'г. Алматы, проспект Абылай хана, 7 (вход со стороны ул. Тузова)');
  assert.doesNotMatch(p.run('JSON.stringify(transcript)'),/OVER Алматы/);
  assert.doesNotMatch(p.run('JSON.stringify(transcript)'),/В какой город или населённый пункт|Согласуйте доставку с менеджером/);
  p.run("var redirected;window.location.assign=url=>{redirected=url}");
  await p.run('startOrder()');
  assert.equal(p.elements.get('#order-form').hidden,false);
  assert.equal(p.elements.get('#order-delivery-city').required,true);
  p.elements.get('#order-name').value='Алия';
  p.elements.get('#order-contact').value='buyer@example.invalid';
  p.elements.get('#order-delivery-city').value='Шымкент';
  await p.run('sendOrder()');
  assert.equal(p.run('redirected'),undefined);
  assert.equal(saved.length,1);
  assert.equal(saved[0].paymentMethod,'В рассрочку');
  assert.equal(saved[0].consentVersion,'order-contact-v2');
  assert.equal(saved[0].deliveryCity,'Шымкент');
  assert.equal(saved[0].quote.parts[0][0],chosen.parts[0].skuOver);
});

for(const telegramLaunch of [false,true])test('OVER pickup sends the manager a request from '+(telegramLaunch?'Telegram':'a browser'),async()=>{
  const opened=[],sent=[];
  let confirmOrder;
  const p=prototype({search:telegramLaunch?'':'?no_ai=1',
    telegram:telegramLaunch?{initData:'telegram-launch',openLink:url=>opened.push(url),
      requestContact(){assert.fail('Checkout requested a phone number');}}:undefined,
    fetcher:async(url,request)=>{
      if(!url.startsWith('api/orders?'))return {ok:true,json:async()=>({})};
      sent.push(JSON.parse(request.body));
      return new Promise(resolve=>{confirmOrder=()=>resolve({ok:true,json:async()=>({id:12,status:'new'})});});
    }});
  p.run(`window.location.assign=url=>{window.redirected=url;};
    Object.assign(state,{sessionId:'a'.repeat(48),currentBuild:{
      paymentPricing:'p1',total:100000,pickupBranch:{code:'OVER_PAV',name:'OVER PAV',readyDate:'2026-12-09'},
      parts:[{category:'Процессоры',skuOver:'1234',name:'Ryzen',quantity:1,price:100000,
        productUrl:'https://over-shop.kz/catalog/cpu/73210/'}]
    }});
    finish('В рассрочку');`);
  await p.run('startOrder()');
  assert.equal(p.elements.get('#order-form').hidden,false);
  assert.equal(p.elements.get('#order-delivery-city-entry').hidden,true);
  p.elements.get('#order-name').value='Алия';
  p.elements.get('#order-contact').value='buyer@example.invalid';
  const submission=p.run('sendOrder()');
  await new Promise(setImmediate);
  assert.equal(p.elements.get('#order-confirm').textContent,'Сохраняем заявку…');
  await p.run('sendOrder()');
  assert.equal(sent.length,1);
  assert.equal(sent[0].consentVersion,'order-contact-v2');
  assert.equal(sent[0].telegramDelivery?.initData,telegramLaunch?'telegram-launch':undefined);
  assert.equal(sent[0].contact,'buyer@example.invalid');
  assert.equal(sent[0].deliveryCity,undefined);
  confirmOrder();
  await submission;
  assert.equal(p.run('state.orderId'),12);
  assert.deepEqual(opened,[]);
  assert.equal(p.run('window.redirected'),undefined);
});

test('saving a calculation goes ahead if the user declines Telegram write access',async()=>{
 const sent=[];
 const p=prototype({search:'?bot=over_test_bot',telegram:{initData:'signed-session',
  requestWriteAccess:resolve=>resolve(false)},
  fetcher:async(url,request)=>{
   if(url.startsWith('api/orders?'))sent.push(JSON.parse(request.body));
   return {ok:true,json:async()=>({id:12,status:'new'})};
  }});
 p.run(`Object.assign(state,{sessionId:'a'.repeat(48),currentBuild:{paymentPricing:'p1',total:100000,
  parts:[{skuOver:'1234',quantity:1,price:100000,name:'CPU'}],
  pickupBranch:{code:'OVER_PAV',name:'OVER PAV',readyDate:'2026-12-09'}}});finish(null);`);
 await p.run('keepCalculationOnly()');
 assert.equal(sent.length,1);
 assert.equal(sent[0].action,'calculation_only');
 assert.equal(sent[0].telegramDelivery,undefined);
 assert.equal(p.run('state.step'),'calculation');
});

test('a legacy delivery policy asks for the destination and restores the delivery details',async()=>{
  const storage=chatStorage();
  const requests=[];
  const delivery={terms:'Доставка JetLogistic. Срок и стоимость согласует менеджер.',terms_url:'https://over-shop.kz/help/delivery/',contact_url:'https://wa.me/77710130020'};
  const branch={code:'OVER_ALP',name:'OVER ALP',city:'Алматы',address:'г. Алматы, проспект Абылай хана, 7',readyDate:'2026-12-03',total:400000,delivery};
  const fetcher=async (url,options)=>{
    if(url.startsWith('api/status'))return {ok:true,json:async()=>({
      ready:false,catalogLoaded:true,builderAvailable:true,cities:['Павлодар','Алматы'],intercityAssembly:branch})};
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'OVER'})};
    requests.push({body:JSON.parse(options.body),headers:options.headers});
    if(options.headers['X-Build-Delivery-City'])return {ok:true,json:async()=>({deliveryCity:'Шымкент'})};
    return {ok:true,json:async()=>({build:{city:branch.city,intercityDelivery:true,deliveryPolicy:delivery,budget:450000,total:400000,
      readyDate:branch.readyDate,pickupBranch:branch,pickupOptions:[branch],parts:[
        {category:'Оперативная память',skuOver:'12345',name:'Тестовая память',quantity:2,price:70000,transferBusinessDays:1},
      ],maxTransferBusinessDays:1,assemblyBusinessDays:2,
      createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString()}})};
  };
  const p=prototype({search:'?no_ai=1&organization_id=2',storage,fetcher});
  await p.run('statusPromise');
  p.start();
  p.choose('Другой город');
  assert.equal(p.run('state.step'),'purpose');
  assert.equal(p.run('state.city'),'Алматы');
  assert.equal(p.run('state.deliveryCity'),undefined);
  p.choose('Для офиса');
  p.run('submit("Word и Excel");submit("450000");state.sessionId="test-session"');

  for(let i=0;i<10&&p.run('busy');i++)await new Promise(setImmediate);
  assert.equal(requests[0].body.intercityDelivery,true);
  assert.equal(requests[0].body.deliveryCity,undefined);
  const quote=p.elements.get('#messages').children.map(element=>element.innerHTML).join('');
  assert.match(quote,/Перемещение комплектующих — до 1 рабочего дня/);
  assert.match(quote,/Филиал сборки — г\. Алматы, проспект Абылай хана, 7/);
  assert.doesNotMatch(quote,/OVER ALP/);
  assert.match(quote,/Сборка — до 2 рабочих дней после поступления деталей/);
  assert.match(quote,/Ориентир готовности к отправке/);
  assert.match(quote,/Доставка JetLogistic/);
  assert.doesNotMatch(quote,/В какой город или населённый пункт нужна доставка/);

  p.choose('Согласовать доставку');
  assert.equal(p.run('state.step'),'deliverycity');
  assert.match(p.elements.get('#messages').lastElementChild.innerHTML,/В какой город или населённый пункт нужна доставка/);
  p.run('submit("123")');
  assert.equal(p.elements.get('#answer').attrs['aria-invalid'],'true');
  p.run('submit("Шымкент")');
  assert.equal(requests.length,2);
  assert.equal(requests[1].headers['X-Build-Delivery-City'],'1');
  assert.equal(requests[1].body.deliveryCity,'Шымкент');
  assert.equal(p.run('state.currentBuild.total'),400000);

  const restored=prototype({search:'?no_ai=1&organization_id=2',storage,fetcher});
  await restored.run('statusPromise');
  const message=restored.elements.get('#messages').lastElementChild.innerHTML;
  assert.match(message,/<strong>Шымкент<\/strong>/);
  const contact=new URL(message.match(/href="(https:\/\/wa\.me\/[^"]+)"/)[1].replaceAll('&amp;','&'));
  assert.equal(contact.pathname,'/77710130020');
  assert.match(contact.searchParams.get('text'),/^Город доставки — Шымкент\.$/m);
  assert.match(contact.searchParams.get('text'),/^Филиал сборки — г\. Алматы, проспект Абылай хана, 7\.$/m);
  assert.match(contact.searchParams.get('text'),/^Ориентир готовности к отправке — 3 декабря\.$/m);
  assert.match(contact.searchParams.get('text'),/Тестовая память · арт\. 12345 · 2 шт\./);
  assert.equal(restored.run('form.hidden'),true);
  restored.choose('Изменить город доставки');
  assert.equal(restored.run('form.hidden'),false);
  assert.equal(restored.run('state.step'),'deliverycity');
});

test('Telegram Start greets the customer by first name and asks for the city in the same reply',()=>{
  const storage=chatStorage();
  const telegram={initData:'telegram-launch',initDataUnsafe:{user:{first_name:'  Алия & Ко  ',last_name:'Тестова'}}};
  const p=prototype({storage,telegram});
  p.start();
  const expected=/<p>Здравствуйте, Алия &amp; Ко! В каком городе Вам нужен системный блок\?<\/p>/;
  assert.match(p.elements.get('#messages').lastElementChild.innerHTML,expected);
  const restored=prototype({storage,telegram});
  assert.match(restored.elements.get('#messages').lastElementChild.innerHTML,expected);
  assert.equal(restored.elements.get('#messages').children.filter(row=>row.innerHTML?.includes('Здравствуйте,')).length,1);
  restored.choose('Алматы');
  assert.equal(restored.run('state.city'),'Алматы');
});

test('an organization without delivery terms offers only its pickup cities',async()=>{
  const p=prototype({search:'?no_ai=1',fetcher:async url=>({ok:true,json:async()=>url.startsWith('api/status')?
    {cities:['Алматы'],catalogLoaded:true,builderAvailable:true,intercityAssembly:{code:'ALP',city:'Алматы'}}:{short_name:'OVER'}})});
  await p.run('statusPromise');
  p.start();
  assert.deepEqual(Array.from(p.run('activeChoice.options')),['Алматы']);
});

test('another seller can calculate a delivery quote from the branch in its only city',async()=>{
  const requests=[];
  const branch={code:'KRG',city:'Караганда',name:'Филиал Караганды',address:'г. Караганда, ул. Тестовая, 3',readyDate:'2026-12-10',total:250000,
    delivery:{terms:'Курьерская доставка по тарифу перевозчика.'}};
  const p=prototype({search:'?no_ai=1&organization_id=2',fetcher:async(url,options)=>{
    if(url.startsWith('api/status'))return {ok:true,json:async()=>({cities:[branch.city],intercityAssembly:branch,catalogLoaded:true,builderAvailable:true})};
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'Продавец'})};
    requests.push(JSON.parse(options.body));
    return {ok:true,json:async()=>({build:{city:branch.city,intercityDelivery:true,budget:300000,total:250000,
      readyDate:branch.readyDate,pickupBranch:branch,pickupOptions:[branch],parts:[],maxTransferBusinessDays:0,
      expiresAt:new Date(Date.now()+60000).toISOString()}})};
  }});
  await p.run('statusPromise');
  p.start();
  p.choose('Другой город');
  p.choose('Для офиса');
  p.run('submit("Word и Excel");submit("300000")');

  for(let i=0;i<10&&p.run('busy');i++)await new Promise(setImmediate);
  assert.equal(requests[0].city,'Караганда');
  assert.equal(requests[0].intercityDelivery,true);
  assert.equal(requests[0].deliveryCity,undefined);
  const markup=p.elements.get('#messages').children.map(element=>element.innerHTML).join('\n');
  assert.match(markup,/Филиал сборки — г\. Караганда, ул\. Тестовая, 3/);
  assert.doesNotMatch(markup,/Город доставки —/);
  assert.match(markup,/Ориентир готовности к отправке/);
  assert.match(markup,/Курьерская доставка по тарифу перевозчика/);
  assert.doesNotMatch(markup,/JetLogistic|wa\.me|Оформим эту сборку/);
  await p.run('confirmCurrentBuild()');
  assert.equal(requests.length,1);
});

test('readiness checks branches outside Almaty and returns only configured cities',async()=>{
  const rows=['Процессоры','Материнские платы','Оперативная память','Блоки питания','Корпуса','Твердотельные диски (SSD)','Кулеры для процессоров'].map(category=>({category}));
  const server=createServer({chatService:{status:()=>({ready:false})},buildDataProvider:async()=>({
    status:()=>({buildEngineReady:true}),getBranches:()=>[{code:'K1',city:'Караганда'},{code:'K2',city:'Караганда'}],
    getBuildCandidates:(city,code)=>city==='Караганда'&&code==='K2'?rows:[],
  })});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const result=await (await fetch(`http://127.0.0.1:${server.address().port}/api/status`)).json();
    assert.equal(result.builderAvailable,true);
    assert.deepEqual(result.cities,['Караганда']);
  }finally{await new Promise(resolve=>server.close(resolve));}
});
test('new build flow, budget validation and explicit consent',()=>{
  const p=prototype();toProposal(p);
  p.run('submit("Не согласен, замените корпус")');assert.equal(p.run('state.step'),'proposal');
  p.run('submit("всё устраивает, но поменяйте процессор")');assert.equal(p.run('state.step'),'proposal');
  p.run('submit("Сборка устраивает")');p.choose('Полная оплата');p.choose('Удалённая оплата картой');
  assert.equal(p.run('state.step'),'finished');assert.equal(p.run('state.method'),'Удалённая оплата картой');
});
test('installment automatically selects Kaspi and reset removes brief',()=>{
  const p=prototype();toProposal(p,'Алматы');p.run('submit("Согласна")');p.choose('В рассрочку');
  assert.equal(p.run('state.method'),'В рассрочку');assert.equal(p.run('state.step'),'finished');
  p.run('reset()');assert.equal(p.run('state.step'),'welcome');assert.equal(p.run('state.city'),undefined);
});
test('full payment Kaspi branch',()=>{
  const p=prototype();toProposal(p,'Павлодар');p.run('submit("согласен")');p.choose('Полная оплата');p.choose('Удалённая оплата Kaspi');
  assert.equal(p.run('state.method'),'Удалённая оплата Kaspi');
});
test('preview serves interface and denies repository files',async()=>{
  const server=createServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  try{
    for(const target of ['/','/style.css','/mobile.css','/app.js','/build-intake.js','/viewport.js','/lucide-icons.js'])assert.equal((await fetch(base+target)).status,200);
    for(const target of ['/data/p1-catalog.json','/.secrets/p1.credentials.json','/PROJECT.md'])assert.equal((await fetch(base+target)).status,404);
  }finally{await new Promise(resolve=>server.close(resolve));}
});
test('winter expires in an open Mini App even if branding is stale',async()=>{
  const theme={until:Math.floor(Date.now()/1000)+3600,end:'2026-12-30',name:'Зима & OVER',percent:7};
  const p=prototype({search:'',fetcher:async url=>({ok:true,json:async()=>url.startsWith('api/branding')
    ?{short_name:'OVER',welcome_headline:['Раз','Два','Три'],new_year:theme}
    :{catalogLoaded:true,cities:['Алматы'],ready:true,builderAvailable:true}})});
  await p.run('initialBranding');
  assert.match(p.run('welcomeHeading()'),/Новый год/);
  assert.match(p.run('holidayBanner()'),/Зима &amp; OVER/);
  assert.match(p.run('holidayBanner()'),/−7%/);
  assert.match(p.run('holidayBanner()'),/30\.12\.2026 включительно/);
  theme.end_time='19:00';
  await p.run('refreshHoliday()');
  assert.match(p.run('holidayBanner()'),/До 30\.12\.2026 19:00 по времени Астаны/);
  assert.match(p.run('promotionText(holiday)'),/до 30\.12\.2026 19:00 по времени Астаны/);
  theme.until=1;
  await p.run('refreshHoliday()');
  assert.equal(p.run('holidayBanner()'),'');
  assert.equal(p.run('welcomeHeading()'),'Раз<br>Два<br><em>Три</em>');
});

test('AI asks clarification, proceeds only when ready, escapes response and keeps payment closed',async()=>{
  let turn=0;
  const p=prototype({search:'',fetcher:async(url,opts)=>{
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'Shop One',primary_color:'#2563eb',logo_url:null})};
    if(url.startsWith('api/status'))return {json:async()=>({catalogLoaded:true,cities:['Алматы','Астана','Павлодар'],ready:true,builderAvailable:true})};
    if(url.startsWith('api/pc-build'))return {ok:true,json:async()=>({build:{city:'Астана',budget:500000,total:490000,overBudget:false,parts:[],maxTransferBusinessDays:0,assemblyCalendarDays:2,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+86400000).toISOString(),priceValidDays:1}})};
    const body=JSON.parse(opts.body);turn++;
    return {ok:true,json:async()=>({sessionId:'test-session',reply:'<img src=x> Уточним задачи.',tasksClear:turn>1,profile:{...body.profile,tasks:'CS2',...(body.selection||{})},buildsReady:false})};
  }});
  await p.run('statusPromise');p.start();await new Promise(setImmediate);p.choose('Астана');p.choose('Для игр');
  p.run('submit("Игры")');await new Promise(setImmediate);assert.equal(p.run('state.step'),'tasks');
  assert.ok(p.elements.get('#messages').lastElementChild.innerHTML.includes('&lt;img'));
  p.run('submit("CS2")');await new Promise(setImmediate);assert.equal(p.run('state.partPreferences.gamingResolution'),'1080p');
  assert.equal(p.run('state.step'),'budget');
  p.run('submit("500000")');p.choose('В рассрочку');await new Promise(setImmediate);
  assert.equal(p.run('state.step'),'proposal');
  p.run('submit("Сборка устраивает")');await new Promise(setImmediate);
  assert.equal(p.run('state.step'),'proposal');assert.equal(p.run('state.method'),undefined);
});
test('requesting AM5 after a proposal sends the socket preference to one new build',async()=>{
  const builds=[];const chatBodies=[];
  const p=prototype({search:'',fetcher:async(url,opts)=>{
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'Shop One'})};
    if(url.startsWith('api/status'))return {json:async()=>({catalogLoaded:true,cities:['Алматы','Астана','Павлодар'],ready:true,builderAvailable:true})};
    if(url.startsWith('api/pc-build')){
      const body=JSON.parse(opts.body);builds.push(body);
      const socket=body.partPreferences?.platformPreference||'AM4';
      return {ok:true,json:async()=>({build:{city:'Алматы',budget:1200000,total:1100000,
        parts:[{category:'Процессоры',name:`CPU ${socket}`,skuOver:socket,quantity:1,price:100000,transferBusinessDays:0}],
        maxTransferBusinessDays:0,expiresAt:new Date(Date.now()+86400000).toISOString()}})};
    }
    const body=JSON.parse(opts.body);chatBodies.push(body);
    return {ok:true,json:async()=>({sessionId:'session',reply:'Условия изменены. Проверю комплектующие.',
      tasksClear:true,profile:{...body.profile,tasks:'Игры',...(body.selection||{}),cpu:'AMD'},
      action:{kind:body.stage==='discussion'?'rebuild':'answer',
        platformSocket:body.stage==='discussion'?'AM5':null,changeRequest:null},
      partPreferences:body.stage==='discussion'?
        {coolerType:null,skus:{},platformPreference:'AM5'}:body.partPreferences})};
  }});
  await p.run('statusPromise');p.start();
  await new Promise(setImmediate);p.choose('Алматы');p.choose('Для игр');p.run('submit("Игры, разрешение пока не знаю")');await new Promise(setImmediate);
  assert.equal(p.run('state.partPreferences.gamingResolution'),'unknown');
  assert.equal(p.run('state.cpu'),'AMD');
  p.run('submit("1200000")');
  p.choose('В рассрочку');
  for(let i=0;i<10&&p.run('busy');i++)await new Promise(setImmediate);
  assert.equal(builds.length,1);
  assert.deepEqual(chatBodies.find(body=>body.stage==='initial_build').selection,{budget:1200000,cpu:'AMD'});
  assert.ok(!chatBodies.some(body=>body.stage==='build_review'));
  p.run('submit("Подбери на AM5")');await new Promise(setImmediate);
  const followup=chatBodies.find(body=>body.stage==='discussion');
  assert.equal(followup.selection,undefined);
  assert.equal(followup.message,'Подбери на AM5');
  assert.equal(builds.length,2);
  assert.equal(builds[1].partPreferences.platformPreference,'AM5');
  assert.equal(p.run('state.currentBuild.parts[0].name'),'CPU AM5');
});
test('AI action routes a part replacement through the verified builder',async()=>{
  const builds=[];const chats=[];
  const p=prototype({search:'',fetcher:async(url,opts)=>{
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'Shop One'})};
    if(url.startsWith('api/status'))return {json:async()=>({catalogLoaded:true,cities:['Алматы','Астана','Павлодар'],ready:true,builderAvailable:true})};
    if(url.startsWith('api/pc-build')){
      const body=JSON.parse(opts.body);builds.push(body);
      return {ok:true,json:async()=>({build:{city:'Алматы',budget:500000,total:490000,
        parts:[],maxTransferBusinessDays:0,expiresAt:new Date(Date.now()+86400000).toISOString()}})};
    }
    const body=JSON.parse(opts.body);chats.push(body);
    return {ok:true,json:async()=>({sessionId:'session',reply:'Проверю замену',tasksClear:true,
      profile:{...body.profile,tasks:'Игры',...(body.selection||{})},
      partPreferences:body.partPreferences,
      action:{kind:body.stage==='discussion'?'change_part':'answer',platformSocket:null,
        changeRequest:body.stage==='discussion'?'Замените кулер на воздушный':null}})};
  }});
  await p.run('statusPromise');p.start();
  await new Promise(setImmediate);p.choose('Алматы');p.choose('Для игр');p.run('submit("Игры")');await new Promise(setImmediate);assert.equal(p.run('state.partPreferences.gamingResolution'),'1080p');
  p.run('submit("500000")');p.choose('В рассрочку');await new Promise(setImmediate);
  p.run('submit("Замени кулер")');await new Promise(setImmediate);
  assert.equal(chats.findLast(body=>body.stage==='discussion').message,'Замени кулер');
  assert.equal(builds.at(-1).changeRequest,'Замените кулер на воздушный');
});
test('after a second build, a rejected part change is explained by AI instead of an article template',async()=>{
  const turns=[],builds=[];
  const p=prototype({search:'',fetcher:async(url,opts)=>{
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'Shop One'})};
    if(url.startsWith('api/status'))return {json:async()=>({catalogLoaded:true,cities:['Алматы','Астана','Павлодар'],ready:true,builderAvailable:true})};
    if(url.startsWith('api/pc-build')){
      builds.push(JSON.parse(opts.body));
      if(builds.length===2)return {ok:false,status:422,json:async()=>({error:'part_request_not_found'})};
      return {ok:true,json:async()=>({build:{city:'Алматы',budget:1200000,total:1100000,
        parts:[],maxTransferBusinessDays:0,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+86400000).toISOString()}})};
    }
    const body=JSON.parse(opts.body);turns.push(body);
    const discussions=turns.filter(turn=>turn.stage==='discussion').length;
    return {ok:true,json:async()=>({sessionId:'session',reply:body.stage==='build_feedback'
      ?'Не удалось определить желаемую замену. Что хотите улучшить в работе ПК?':'Проверю изменение.',
      tasksClear:true,profile:body.profile||{city:'Алматы',purpose:'Для игр',tasks:'Игры',budget:1200000,cpu:'AMD'},
      action:{kind:body.stage==='build_feedback'?'answer':discussions===1?'rebuild':'change_part',
        platformSocket:null,changeRequest:discussions===2?'Замените процессор':null},
      partPreferences:body.partPreferences})};
  }});
  p.run("Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для игр',tasks:'Игры',budget:1200000,cpu:'AMD',sessionId:'session',aiSelectionSent:true,currentBuild:{total:1100000}})");
  p.run('state.buildCriteria=buildCriteriaKey()');
  p.run('submit("Пересчитай сборку")');
  for(let i=0;i<10&&p.run('busy');i++)await new Promise(setImmediate);
  p.run('submit("Компьютер тормозит при запуске игр")');
  for(let i=0;i<10&&p.run('busy');i++)await new Promise(setImmediate);
  assert.deepEqual(turns.map(turn=>turn.stage),['discussion','discussion','build_feedback']);
  assert.equal(turns.at(-1).message,'Компьютер тормозит при запуске игр');
  assert.equal(builds.length,2);
  assert.equal(builds.at(-1).previewReplacement,true);
  assert.equal(p.run('state.currentBuild.total'),1100000);
  const messages=p.elements.get('#messages').children.map(item=>item.innerHTML).join(' ');
  assert.match(messages,/Что хотите улучшить в работе ПК/);
  assert.doesNotMatch(messages,/Укажите точное название или артикул/);
});
test('AI failure preserves the previous build and permits a retry',async()=>{
  let builds=0;
  const p=prototype({search:'',fetcher:async(url)=>{
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'Shop One'})};
    if(url.startsWith('api/status'))return {json:async()=>({catalogLoaded:true,cities:['Алматы','Астана','Павлодар'],ready:true,builderAvailable:true})};
    if(url.startsWith('api/pc-build')){builds++;throw Error('old build must not be recalculated');}
    return {ok:false,json:async()=>({error:'ai_unavailable'})};
  }});
  p.run("Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для игр',budget:1200000,cpu:'AMD',sessionId:'session',currentBuild:{total:1100000}})");
  p.run('submit("посчитай на AM5")');await new Promise(setImmediate);
  assert.equal(builds,0);
  assert.equal(p.run('state.currentBuild.total'),1100000);
  assert.equal(p.run('aiAvailable'),true);
});
test('proposal keeps a stable animation while consuming streamed progress',async()=>{
  let streamController;
  const stream=new ReadableStream({start(controller){streamController=controller;}});
  const p=prototype({search:'?no_ai=1',fetcher:async url=>{
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'Shop One'})};
    if(url.startsWith('api/status'))return {json:async()=>({catalogLoaded:true,cities:['Алматы','Астана','Павлодар'],ready:false,builderAvailable:true})};
    return new Response(stream,{headers:{'Content-Type':'application/x-ndjson'}});
  }});
  p.run("Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для игр',budget:1200000,cpu:'AMD'})");
  const pending=p.run('loadProposal()');
  streamController.enqueue(Buffer.from(JSON.stringify({type:'progress',phase:'compare',completed:2,total:4})+'\n'));
  await new Promise(setImmediate);
  assert.match(p.elements.get('#messages').lastElementChild.innerHTML,/pc-loading-scene/);
  assert.equal(p.elements.get('#messages').lastElementChild.button.textContent,'Сравниваем варианты…');
  assert.doesNotMatch(p.elements.get('#messages').lastElementChild.innerHTML,/2 из 4 процессоров/);
  assert.equal(p.elements.get('#conversation').scrollBehavior,'smooth');
  streamController.enqueue(Buffer.from('{"type":"heartbeat"}\n'));
  await new Promise(setImmediate);
  assert.equal(p.elements.get('#messages').lastElementChild.button.textContent,'Сравниваем варианты…');
  assert.equal(Boolean(p.run('state.currentBuild')),false);
  streamController.enqueue(Buffer.from(JSON.stringify({type:'result',status:200,payload:{build:{
    city:'Алматы',budget:1200000,total:1100000,parts:[],maxTransferBusinessDays:0,
    expiresAt:new Date(Date.now()+86400000).toISOString()}}})+'\n'));
  streamController.close();
  await pending;
  assert.equal(p.run('state.currentBuild.total'),1100000);
});
test('changed rule version requires a new proposal and a second explicit consent',async()=>{
  let version='v1';
  const p=prototype({search:'',fetcher:async(url,opts)=>{
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'Shop One',logo_url:null})};
    if(url.startsWith('api/status'))return {json:async()=>({catalogLoaded:true,cities:['Алматы','Астана','Павлодар'],ready:true,builderAvailable:true})};
    if(url.startsWith('api/pc-build'))return {ok:true,json:async()=>({build:{city:'Алматы',budget:500000,total:490000,
      rulesVersion:version,pickupOptions:[{code:'ALP',name:'Филиал',city:'Алматы',address:'Адрес',total:490000,readyDate:'2026-11-05'}],parts:[{skuOver:'1',quantity:1,price:490000,transferBusinessDays:0,
        category:'Процессоры',name:'Verified CPU'}],maxTransferBusinessDays:0,
      expiresAt:new Date(Date.now()+86400000).toISOString()}})};
    const body=JSON.parse(opts.body);
    return {ok:true,json:async()=>({sessionId:'session',reply:'Готово',tasksClear:true,
      profile:{...body.profile,tasks:'CS2',...(body.selection||{})}})};
  }});
  await p.run('statusPromise');p.start();
  await new Promise(setImmediate);p.choose('Алматы');p.choose('Для игр');p.run('submit("CS2")');await new Promise(setImmediate);assert.equal(p.run('state.partPreferences.gamingResolution'),'1080p');
  p.run('submit("500000")');p.choose('В рассрочку');await new Promise(setImmediate);
  assert.equal(p.run('state.currentBuild.rulesVersion'),'v1');
  version='v2';p.run('submit("Сборка устраивает")');await new Promise(setImmediate);
  assert.equal(p.run('state.step'),'proposal');
  assert.equal(p.run('state.currentBuild.rulesVersion'),'v2');
  p.run('submit("Сборка устраивает")');await new Promise(setImmediate);
  assert.equal(p.run('state.step'),'pickup');
});
test('without AI the customer still reaches a calculated build',async()=>{
  let chats=0,builds=0;
  const p=prototype({search:'?no_ai=1',fetcher:async url=>{
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'Shop One',primary_color:'#2563eb',logo_url:null})};
    if(url.startsWith('api/status'))return {ok:true,json:async()=>({catalogLoaded:true,cities:['Алматы','Астана','Павлодар'],ready:true,builderAvailable:true})};
    if(url.startsWith('api/chat')){chats++;throw new Error('Paid AI must not be called');}
    if(url.startsWith('api/pc-build')){builds++;return {ok:true,json:async()=>({build:{
      city:'Алматы',budget:500000,total:490000,parts:[],maxTransferBusinessDays:0,
      expiresAt:new Date(Date.now()+86400000).toISOString()}})};}
    throw new Error(`Unexpected request: ${url}`);
  }});
  await p.run('statusPromise');p.start();await new Promise(setImmediate);p.choose('Алматы');p.choose('Для офиса');
  p.run('submit("Документы")');assert.equal(p.run('state.step'),'budget');
  p.run('submit("500000")');p.choose('В рассрочку');await new Promise(setImmediate);
  assert.equal(p.run('state.step'),'proposal');assert.equal(p.run('state.currentBuild.total'),490000);
  assert.equal(chats,0);assert.equal(builds,1);
});
test('straight to calculation with AI explains the budget refusal and accepts a new amount',async()=>{
  const requests=[];
  const p=prototype({search:'',fetcher:async(url,opts)=>{
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'OVER'})};
    if(url.startsWith('api/status'))return {ok:true,json:async()=>({catalogLoaded:true,cities:['Павлодар'],ready:true,builderAvailable:true})};
    const body=JSON.parse(opts.body);
    requests.push({url,body});
    if(url.startsWith('api/chat'))return {ok:true,json:async()=>({sessionId:'test-session',reply:'Учёл Ваши ответы.',
      profile:{...body.profile,...body.selection},action:{kind:'rebuild'}})};
    const result=body.budget<175204?{status:422,payload:{error:'budget_too_low',priceFloor:175204}}:
      {status:200,payload:{build:{city:body.city,total:500000,budget:body.budget,parts:[],
        maxTransferBusinessDays:0,expiresAt:new Date(Date.now()+86400000).toISOString()}}};
    return new Response(JSON.stringify({type:'result',...result})+'\n',
      {headers:{'Content-Type':'application/x-ndjson'}});
  }});
  await p.run('statusPromise');p.start();await new Promise(setImmediate);
  p.choose('Павлодар');p.choose('Для игр');p.run('submit("Без уточнений")');
  p.run('submit("111111")');p.choose('В рассрочку');await new Promise(setImmediate);
  assert.equal(p.run('state.step'),'budget');
  const refusal=p.elements.get('#messages').lastElementChild.innerHTML;
  assert.match(refusal,/Игровая сборка не укладывается в бюджет 111\s*111/);
  assert.match(refusal,/175\s*204/);
  assert.match(refusal,/Введите новый бюджет/);
  p.run('submit("650000")');await new Promise(setImmediate);
  assert.equal(p.run('state.currentBuild.total'),500000);
  assert.deepEqual(requests.map(({body})=>body.selection?.budget??body.budget),[111111,111111,650000,650000]);
  assert.ok(requests.every(({body})=>body.buildEngine==='ai'));
});

test('a budget below 100,000 is corrected before any calculation',async()=>{
  const requests=[];
  const p=prototype({search:'',fetcher:async(url,opts)=>{
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'OVER'})};
    if(url.startsWith('api/status'))return {ok:true,json:async()=>({catalogLoaded:true,cities:['Павлодар'],ready:true,builderAvailable:true})};
    const body=JSON.parse(opts.body);
    requests.push(body.selection?.budget??body.budget);
    if(url.startsWith('api/chat'))return {ok:true,json:async()=>({sessionId:'test-session',
      profile:{...body.profile,...body.selection},action:{kind:'rebuild'}})};
    return new Response(JSON.stringify({type:'result',status:422,payload:{error:'budget_too_low',priceFloor:120000}})+'\n',
      {headers:{'Content-Type':'application/x-ndjson'}});
  }});
  await p.run('statusPromise');p.start();await new Promise(setImmediate);
  p.choose('Павлодар');p.choose('Для офиса');p.run('submit("Без уточнений")');
  for(const input of ['720','1000','1200','99 999']){
    p.run(`submit(${JSON.stringify(input)})`);
    assert.equal(p.run('state.step'),'budget');
    assert.match(p.elements.get('#messages').lastElementChild.innerHTML,/Укажите бюджет на системный блок от 100\s*000/);
  }
  assert.deepEqual(requests,[]);
  p.run('submit("100 000")');p.choose('В рассрочку');await new Promise(setImmediate);
  assert.deepEqual(requests,[100000,100000]);
});

test('an unconfirmed office build shows the catalog example and asks for a new budget',async()=>{
  const p=prototype({search:'',fetcher:async(url,opts)=>{
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'OVER'})};
    if(url.startsWith('api/status'))return {ok:true,json:async()=>({catalogLoaded:true,cities:['Павлодар'],ready:true,builderAvailable:true})};
    const body=JSON.parse(opts.body);
    if(url.startsWith('api/chat'))return {ok:true,json:async()=>({sessionId:'test-session',
      profile:{...body.profile,...body.selection},action:{kind:'rebuild'}})};
    return new Response(JSON.stringify({type:'result',status:422,payload:{
      error:'office_budget_example',budgetLimit:130000,exampleTotal:150141}})+'\n',
      {headers:{'Content-Type':'application/x-ndjson'}});
  }});
  await p.run('statusPromise');p.start();await new Promise(setImmediate);
  p.choose('Павлодар');p.choose('Для офиса');p.run('submit("Без уточнений")');
  p.run('submit("130000")');p.choose('В рассрочку');await new Promise(setImmediate);
  assert.equal(p.run('state.step'),'budget');
  assert.equal(p.run('state.currentBuild'),null);
  const refusal=p.elements.get('#messages').lastElementChild.innerHTML;
  assert.match(refusal,/150\s*141/);
  assert.match(refusal,/20\s*141/);
  assert.match(refusal,/Укажите новый бюджет/);
});

test('a repeated low gaming budget can be corrected in the same dialogue',async()=>{
  const requests=[];
  const p=prototype({search:'?no_ai=1',fetcher:async(url,opts)=>{
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'Shop One'})};
    if(url.startsWith('api/status'))return {ok:true,json:async()=>({catalogLoaded:true,cities:['Алматы'],ready:false,builderAvailable:true})};
    if(url.startsWith('api/pc-build')){
      const body=JSON.parse(opts.body);requests.push(body);
      if(body.budget<300000)return {ok:false,status:422,json:async()=>({error:'budget_too_low',priceFloor:300000})};
      return {ok:true,json:async()=>({build:{city:body.city,budget:body.budget,total:390000,parts:[],
        maxTransferBusinessDays:0,expiresAt:new Date(Date.now()+86400000).toISOString()}})};
    }
    throw Error(`Unexpected request: ${url}`);
  }});
  await p.run('statusPromise');p.start();
  await new Promise(setImmediate);p.choose('Алматы');p.choose('Для игр');p.run('submit("Dota 2")');
  assert.equal(p.run('state.partPreferences.gamingResolution'),'1080p');
  p.run('submit("110000")');p.choose('В рассрочку');
  await new Promise(setImmediate);
  assert.equal(p.run('state.step'),'budget');
  assert.match(p.elements.get('#messages').lastElementChild.innerHTML,/300\s*000/);
  p.run('submit("120000")');await new Promise(setImmediate);
  assert.equal(p.run('state.step'),'budget');
  p.run('submit("400000")');await new Promise(setImmediate);
  assert.equal(p.run('state.currentBuild.total'),390000);
  assert.deepEqual(requests.map(({city,tasks,budget,cpu,budgetPayment,partPreferences})=>
    [city,tasks,budget,cpu,budgetPayment,partPreferences.gamingResolution]),
    [110000,120000,400000].map(budget=>['Алматы','Dota 2',budget,'На усмотрение специалиста','installment','1080p']));
});

test('unaffordable 4K keeps consent closed and explains the minimum cost',async()=>{
  const p=prototype({search:'?no_ai=1',fetcher:async(url)=>{
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'Shop One'})};
    if(url.startsWith('api/status'))return {ok:true,json:async()=>({catalogLoaded:true,cities:['Алматы','Астана','Павлодар'],ready:false,builderAvailable:true})};
    if(url.startsWith('api/pc-build'))return {ok:false,status:422,
      json:async()=>({error:'resolution_budget_unmet',resolution:'4K',
        minimumTotal:1206905,budgetLimit:945000})};
    throw Error(`Unexpected request: ${url}`);
  }});
  await p.run('statusPromise');p.start();
  await new Promise(setImmediate);p.choose('Алматы');p.choose('Для игр');p.run('submit("Cyberpunk 2077 в 4K")');
  assert.equal(p.run('state.partPreferences.gamingResolution'),'4K');
  p.run('submit("900000")');p.choose('В рассрочку');
  await new Promise(setImmediate);
  assert.equal(p.run('state.currentBuild'),null);
  assert.match(p.elements.get('#messages').lastElementChild.innerHTML,/1\s*206\s*905/);
  p.run('submit("Сборка устраивает")');
  assert.equal(p.run('state.step'),'proposal');
});

test('customer part change updates the proposal and a rejected change keeps the last build',async()=>{
  const requests=[];
  const p=prototype({search:'?no_ai=1',fetcher:async(url,opts)=> {
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'Shop One'})};
    if(url.startsWith('api/status'))return {ok:true,json:async()=>({catalogLoaded:true,cities:['Алматы','Астана','Павлодар'],ready:false,builderAvailable:true})};
    if(url.startsWith('api/pc-build')){
      const body=JSON.parse(opts.body);requests.push(body);
      if(body.changeRequest==='Замените кулер')
        return {ok:false,json:async()=>({error:'cooler_type_required'})};
      if(body.changeRequest==='Сделайте дешевле')
        return {ok:false,json:async()=>({error:'cheaper_category_required'})};
      return {ok:true,json:async()=>({partPreferences:body.changeRequest?
        {coolerType:'air',skus:{}}:{coolerType:null,skus:{}},
        build:{city:'Алматы',budget:500000,total:body.changeRequest?480000:490000,
          parts:[],maxTransferBusinessDays:0,
          expiresAt:new Date(Date.now()+86400000).toISOString()}})};
    }
    throw Error(`Unexpected request: ${url}`);
  }});
  await p.run('statusPromise');p.start();
  await new Promise(setImmediate);p.choose('Алматы');p.choose('Для офиса');p.run('submit("Документы")');
  p.run('submit("500000")');p.choose('В рассрочку');await new Promise(setImmediate);
  assert.equal(p.run('state.currentBuild.total'),490000);
  p.run('submit("Замените СЖО на воздушный кулер")');await new Promise(setImmediate);
  assert.equal(requests.at(-1).changeRequest,'Замените СЖО на воздушный кулер');
  assert.equal(p.run('state.partPreferences.coolerType'),'air');
  assert.equal(p.run('state.currentBuild.total'),480000);
  p.run('submit("Хочу больше оперативной памяти")');await new Promise(setImmediate);
  assert.equal(requests.at(-1).changeRequest,'Хочу больше оперативной памяти');
  p.run('submit("Замените кулер")');await new Promise(setImmediate);
  assert.equal(p.run('state.currentBuild.total'),480000);
  assert.equal(p.run('state.partPreferences.coolerType'),'air');
  assert.equal(p.run('state.pendingCooler'),true);
  p.run('submit("воздушный")');await new Promise(setImmediate);
  assert.equal(requests.at(-1).changeRequest,'Замените кулер на воздушный');
  assert.equal(p.run('state.pendingCooler'),false);
  p.run('submit("Сделайте дешевле")');await new Promise(setImmediate);
  assert.equal(p.run('state.pendingCheaper'),true);
  p.run('submit("корпус")');await new Promise(setImmediate);
  assert.equal(requests.at(-1).changeRequest,'Поставьте дешевле корпус');
  assert.equal(p.run('state.pendingCheaper'),false);
});

test('AI failure preserves the task step instead of silently calculating without requirements',async()=>{
  let builds=0;
  const p=prototype({search:'',fetcher:async url=>{
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'Shop One'})};
    if(url.startsWith('api/status'))return {ok:true,json:async()=>({catalogLoaded:true,cities:['Алматы','Астана','Павлодар'],ready:true,builderAvailable:true})};
    if(url.startsWith('api/chat'))return {ok:false,json:async()=>({error:'ai_unavailable'})};
    if(url.startsWith('api/pc-build')){builds++;return {ok:true,json:async()=>({build:{
      city:'Алматы',budget:500000,total:480000,parts:[],maxTransferBusinessDays:0,
      expiresAt:new Date(Date.now()+86400000).toISOString()}})};}
    throw new Error(`Unexpected request: ${url}`);
  }});
  await p.run('statusPromise');p.start();await new Promise(setImmediate);p.choose('Алматы');p.choose('Для офиса');
  p.run('submit("Документы")');await new Promise(setImmediate);
  assert.equal(p.run('state.step'),'tasks');
  assert.equal(builds,0);
});

test('disabled AI status uses the local builder path',async()=>{
  let chats=0,builds=0;
  const p=prototype({search:'',fetcher:async url=>{
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'Shop One'})};
    if(url.startsWith('api/status'))return {ok:true,json:async()=>({catalogLoaded:true,cities:['Алматы','Астана','Павлодар'],ready:false,builderAvailable:true})};
    if(url.startsWith('api/chat')){chats++;throw new Error('AI should stay disabled');}
    if(url.startsWith('api/pc-build')){builds++;return {ok:true,json:async()=>({build:{
      city:'Алматы',budget:500000,total:470000,parts:[],maxTransferBusinessDays:0,
      expiresAt:new Date(Date.now()+86400000).toISOString()}})};}
    throw new Error(`Unexpected request: ${url}`);
  }});
  await new Promise(setImmediate);
  await p.run('statusPromise');p.start();await new Promise(setImmediate);p.choose('Алматы');p.choose('Для офиса');
  p.run('submit("Документы")');p.run('submit("500000")');p.choose('В рассрочку');await new Promise(setImmediate);
  assert.equal(p.run('state.currentBuild.total'),470000);
  assert.equal(chats,0);assert.equal(builds,1);
});

test('touch flow does not reopen keyboard automatically and blurs it when sending',()=>{
 const p=prototype({touch:true});p.start();
 assert.equal(p.elements.get('#composer').hidden,true);
 assert.equal(p.elements.get('#answer').focusCount,undefined);
 p.choose('Алматы');p.choose('Для офиса');
 assert.equal(p.elements.get('#composer').hidden,false);
 p.elements.get('#answer').value='Word и Excel';
 p.elements.get('#composer').events.submit({preventDefault(){}});
 assert.equal(p.elements.get('#answer').blurCount,1);
 assert.equal(p.run('state.step'),'budget');
 assert.equal(p.elements.get('#composer').hidden,false);
 assert.equal(p.elements.get('#answer').focusCount,undefined);
 const desktop=prototype();desktop.start();
 assert.equal(desktop.elements.get('#answer').focusCount,undefined);
 desktop.choose('Алматы');desktop.choose('Для офиса');
 assert.equal(desktop.elements.get('#answer').focusCount,1);
});
test('an above-budget quote closes through explicit price acceptance, exact revalidation, pickup and payment',async()=>{
 const bodies=[];
 const quote={city:'Алматы',budget:130000,total:167784,overBudget:true,minimumEstimate:true,budgetDeficit:37784,
  warnings:['Для минимального подходящего варианта не хватает 37784 ₸ относительно запрошенного лимита. Расчёт требует увеличения бюджета.'],
  rulesVersion:'v1',maxTransferBusinessDays:0,assemblyBusinessDays:2,expiresAt:new Date(Date.now()+86400000).toISOString(),
  parts:[{skuOver:'1',category:'Процессоры',name:'CPU',quantity:1,price:167784,transferBusinessDays:0}],
  pickupOptions:[{code:'ALP',name:'Филиал Алматы',address:'Адрес',total:167784,readyDate:'2026-11-18'}]};
 const p=prototype({search:'',fetcher:async(url,opts)=>{
  if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'Shop'})};
  if(url.startsWith('api/status'))return {ok:true,json:async()=>({cities:['Алматы'],ready:true,builderAvailable:true})};
  assert.ok(url.startsWith('api/pc-build'),'checkout does not call AI dialogue');
  const body=JSON.parse(opts.body);bodies.push(body);
  return {ok:true,json:async()=>({build:body.proposalParts?{...quote,budget:body.budget,overBudget:false,minimumEstimate:undefined,warnings:[],...(body.pickupBranch?{pickupBranch:{...quote.pickupOptions[0]}}:{})}:quote})};
 }});
 await new Promise(setImmediate);
 p.run('Object.assign(state,{step:"proposal",city:"Алматы",purpose:"Для офиса",tasks:"Word и 1С",budget:130000,cpu:"На усмотрение специалиста",partPreferences:{coolerType:null,skus:{},maxTotal:130000}})');
 await p.run('loadProposal()');
 const html=p.elements.get('#messages').children.map(x=>x.innerHTML||'').join('');
 assert.ok(!html.includes('Указанного бюджета недостаточно'));assert.ok(!html.includes('Для минимального подходящего варианта не хватает'));
 assert.ok(html.includes('Доплата к бюджету <strong>'+p.run('money(37784)')+'</strong>'));assert.equal(p.run('state.budget'),130000);assert.equal(bodies.length,1);
 p.choose('Перейти к оформлению');await new Promise(setImmediate);
 assert.equal(bodies.length,2);assert.equal(bodies[1].budget,167784);assert.equal(bodies[1].partPreferences.maxTotal,167784);assert.ok(bodies[1].proposalParts);
 assert.equal(p.run('state.step'),'pickup');assert.equal(p.run('state.budget'),167784);
 p.choose('Адрес · готовность 18.11.2026 · '+p.run('money(167784)'));await new Promise(setImmediate);
 assert.equal(p.run('state.step'),'payment');assert.equal(bodies.length,3);assert.equal(bodies[2].budget,167784);assert.equal(bodies[2].pickupBranch,'ALP');
 p.run('finish("Удалённая оплата Kaspi")');
 const address=p.elements.get('#order-terms').children.find(row=>row.children[0].textContent==='Получение');
 assert.equal(address.children[1].textContent,'Адрес');
});

test('legacy checkout keeps anonymous calculations and only sends contacts on explicit submission',async()=>{
 const sent=[];const p=prototype({search:'',fetcher:async(url,opts)=>{
  if(url.startsWith('api/branding'))return {ok:true,json:async()=>({})};
  if(url.startsWith('api/status'))return {ok:true,json:async()=>({ready:true,cities:['Алматы']})};
  if(url.startsWith('api/orders/pdf'))return {ok:false,status:409};
  assert.ok(url.startsWith('api/orders'));sent.push(JSON.parse(opts.body));return {ok:true,json:async()=>({id:42,status:'new'})};
 }});
 await new Promise(setImmediate);
 p.run('Object.assign(state,{sessionId:"a".repeat(48),currentBuild:{total:167784,parts:[{skuOver:"1",quantity:1,price:167784,name:"CPU"}],pickupBranch:{code:"ALP",name:"Филиал",readyDate:"2026-11-20"}}});finish("Удалённая оплата Kaspi")');
 assert.equal(sent.length,0);assert.equal(p.run('state.step'),'order');
 await p.run('sendOrder({preventDefault(){}})');assert.equal(sent.length,0);
 await p.run('keepCalculationOnly()');assert.equal(sent.length,1);assert.equal(p.run('document.querySelector("#order-form").hidden'),true);
 assert.equal(sent[0].action,'calculation_only');assert.ok(!('contact' in sent[0]));
 await p.run('startOrder()');assert.equal(sent.length,1);assert.equal(p.run('document.querySelector("#order-form").hidden'),false);
 assert.equal(p.elements.get('#order-name-preview').textContent,'');
 assert.equal(p.elements.get('#order-name-summary').hidden,true);
 assert.equal(p.elements.get('#order-name-entry').hidden,false);
 assert.equal(p.elements.get('#order-name').focusCount,1);
 assert.equal(p.elements.get('#order-telegram-contact').hidden,true);
 assert.equal(p.elements.get('#order-contact-entry').hidden,false);
 await p.run('sendOrder({preventDefault(){}})');assert.equal(sent.length,1);
 p.run('document.querySelector("#order-name").value="Имя только для заявки";document.querySelector("#order-contact").value="private@example.invalid"');
 await p.run('keepCalculationOnly()');await p.run('sendOrder({preventDefault(){}})');assert.equal(sent.length,2);
 assert.deepEqual(sent[0],sent[1]);
 await p.run('startOrder()');
 p.run('document.querySelector("#order-name").value="Имя только для заявки";document.querySelector("#order-contact").value="private@example.invalid"');
 await p.run('sendOrder({preventDefault(){}})');
 assert.equal(sent.length,3);assert.equal(sent[2].buildConsent,true);assert.equal(sent[2].contact,'private@example.invalid');
 assert.equal(sent[2].requestId,sent[0].requestId);assert.equal(p.run('state.orderId'),42);
 assert.ok(!p.run('JSON.stringify(state)+JSON.stringify(transcript)').includes('private@example.invalid'));
 assert.ok(!p.run('JSON.stringify(state)+JSON.stringify(transcript)').includes('Имя только для заявки'));
});

for(const nativeDownload of [true,false])test('successful Telegram checkout starts the order PDF automatically '+(nativeDownload?'using Telegram':'using an HTTPS download'),async()=>{
 const downloads=[],calls=[],token='c'.repeat(48);
 const telegram={initData:'telegram-launch',isVersionAtLeast:()=>nativeDownload,downloadFile:params=>downloads.push(params.url)};
 const p=prototype({search:'',telegram,location:{href:'https://mini.example/mini-app/',protocol:'https:'},
   fetcher:async(url,options)=>{
    if(!url.startsWith('api/orders'))return {ok:true,json:async()=>({})};
    calls.push({url,body:JSON.parse(options.body)});
    return {ok:true,json:async()=>url.startsWith('api/orders/pdf')?{token}:{id:42,status:'new'}};
   }});
 p.run(`var pdfLinks=[]; var createElement=document.createElement;
   document.createElement=tag=>{const el=createElement(tag);if(tag==='a')el.click=()=>pdfLinks.push(el.href);return el;};
   Object.assign(state,{step:'order',sessionId:'a'.repeat(48),orderRequestId:'b'.repeat(48),method:'В рассрочку',
     currentBuild:{total:386080,readyDate:'2026-12-10',pickupBranch:{code:'PAV',readyDate:'2026-12-12'},parts:[]}});
   $('#order-form').hidden=false;$('#order-name').value='Клиент';$('#order-contact').value='private@example.invalid';`);
 await p.run('sendOrder({preventDefault(){}})');
 assert.equal(calls.length,2);
 assert.equal(calls[1].url.split('?')[0],'api/orders/pdf');
 assert.deepEqual(calls[1].body,{sessionId:'a'.repeat(48),requestId:'b'.repeat(48),preview:false,downloadLink:true});
 const expected='https://mini.example/mini-app/api/orders/pdf?organization_id=1&token='+token;
 const launched=()=>nativeDownload?downloads:Array.from(p.run('pdfLinks'));
 assert.deepEqual(launched(),[expected]);
 const card=p.elements.get('#messages').lastElementChild.lastElementChild;
 assert.match(card.innerHTML,/Ваша заявка принята.*Заявка №42.*В рабочее время с вами свяжется наш менеджер/);
 assert.match(card.innerHTML,/Стоимость сборки.*386\s080 ₸.*Дата получения.*12\.12\.2026/);
 const button=card.children[0];
 assert.match(button.className,/\bprimary\b/);
 assert.equal(button.textContent,'Скачать PDF заявки');
 await button.events.click();
 assert.equal(calls.length,2);
 assert.deepEqual(launched(),[expected,expected]);
});

function telegramCheckout(telegram){
 const submitted=[];
 const p=prototype({search:'',telegram,fetcher:async (url,opts)=>{
  if(url.startsWith('api/orders/pdf'))return {ok:false,status:409};
  if(url.startsWith('api/orders')){
   submitted.push(JSON.parse(opts.body));return {ok:true,json:async()=>({id:42,status:'new'})};
  }
  return {ok:true,json:async()=>({})};
 }});
 p.run(`Object.assign(state,{sessionId:'a'.repeat(48),currentBuild:{total:167784,
  parts:[{skuOver:'1',quantity:1,price:167784,name:'CPU'}],pickupBranch:{code:'ALP',name:'Филиал',readyDate:'2026-11-20'}}});
  finish('В рассрочку')`);
 return {...p,submitted};
}

test('Telegram contact prefills without a write and only the confirmed order carries the phone',async()=>{
 let receiveContact;
 const p=telegramCheckout({initData:'telegram-launch',initDataUnsafe:{user:{first_name:'Имя из Telegram'}},
  isVersionAtLeast:()=>true,requestContact:callback=>{receiveContact=callback;}});
 await p.run('startOrder()');
 assert.equal(p.elements.get('#order-name-preview').textContent,'Имя из Telegram');
 assert.equal(p.elements.get('#order-name-summary').hidden,false);
 assert.equal(p.elements.get('#order-name-entry').hidden,true);
 assert.equal(p.elements.get('#order-telegram-contact').hidden,false);
 assert.equal(p.elements.get('#order-contact-entry').hidden,true);
 p.elements.get('#order-share-phone').events.click();
 receiveContact(true,{responseUnsafe:{contact:{phone_number:'77000000000'}}});
 assert.equal(p.elements.get('#order-contact').value,'+77000000000');
 assert.equal(p.submitted.length,0);
 await p.elements.get('#order-form').events.submit({preventDefault(){}});
 assert.equal(p.submitted.length,1);
 assert.equal(p.submitted[0].contact,'+77000000000');
 assert.equal(p.submitted[0].name,'Имя из Telegram');
 assert.equal(p.submitted[0].consent,true);
 assert.equal(p.elements.get('#order-contact').value,'');
 assert.ok(!p.run('JSON.stringify(state)+JSON.stringify(transcript)').includes('77000000000'));
});

test('Telegram contact falls back to manual entry and ignores a response after choosing calculation only',async()=>{
 let receiveContact;
 const p=telegramCheckout({initData:'telegram-launch',initDataUnsafe:{user:{first_name:'Имя',last_name:'Профиля'}},
  isVersionAtLeast:()=>true,requestContact:callback=>{receiveContact=callback;}});
 await p.run('startOrder()');
 assert.equal(p.elements.get('#order-name-preview').textContent,'Имя Профиля');
 p.elements.get('#order-share-phone').events.click();receiveContact(false);
 assert.equal(p.elements.get('#order-contact-entry').hidden,false);
 assert.equal(p.elements.get('#order-contact').required,true);
 p.elements.get('#order-share-phone').events.click();receiveContact(true,{status:'sent'});
 assert.match(p.elements.get('#order-contact-status').textContent,/Укажите контакт вручную/);
 p.elements.get('#order-share-phone').events.click();
 assert.equal(p.elements.get('#order-actions').hidden,true);
 await p.elements.get('#order-calculation-only').events.click();
 assert.equal(p.elements.get('#order-form').hidden,false);
 await p.elements.get('#order-back-to-calculation').events.click();
 assert.equal(p.elements.get('#order-calculation-actions').hidden,false);
 receiveContact(true,{responseUnsafe:{contact:{phone_number:'77000000000'}}});
 assert.equal(p.elements.get('#order-contact').value,'');
 assert.equal(p.submitted.length,1);
 assert.equal(p.submitted[0].action,'calculation_only');
 assert.ok(!('contact' in p.submitted[0]));
});

test('checkout sends the edited Telegram name and keeps it out of the selection chat',async()=>{
 const p=telegramCheckout({initData:'telegram-launch',initDataUnsafe:{user:{first_name:' Алия ',last_name:'  Тест  '}}});
 await p.run('startOrder()');
 assert.equal(p.elements.get('#order-name-preview').textContent,'Алия Тест');
 p.elements.get('#order-edit-name').events.click();
 assert.equal(p.elements.get('#order-name-summary').hidden,true);
 assert.equal(p.elements.get('#order-name-entry').hidden,false);
 assert.equal(p.elements.get('#order-name').focusCount,1);
 p.elements.get('#order-name').value='Имя для менеджера';
 p.elements.get('#order-contact').value='test@example.invalid';
 await p.elements.get('#order-form').events.submit({preventDefault(){}});
 assert.equal(p.submitted[0].name,'Имя для менеджера');
 assert.doesNotMatch(p.run('JSON.stringify([state,transcript])'),/Имя для менеджера|Алия Тест/);
});

test('Telegram checkout requires a manual name when the profile contains no name',async()=>{
 const p=telegramCheckout({initData:'telegram-launch',initDataUnsafe:{user:{first_name:' ',username:'test'}}});
 await p.run('startOrder()');
 assert.equal(p.elements.get('#order-name-summary').hidden,true);
 assert.equal(p.elements.get('#order-name-entry').hidden,false);
 assert.equal(p.elements.get('#order-name').focusCount,1);
 p.elements.get('#order-contact').value='test@example.invalid';
 await p.elements.get('#order-form').events.submit({preventDefault(){}});
 assert.equal(p.submitted.length,0);
 p.elements.get('#order-name').value='Имя вручную';
 await p.elements.get('#order-form').events.submit({preventDefault(){}});
 assert.equal(p.submitted[0].name,'Имя вручную');
});

test('checkout PDF failure is visible in the checkout instead of the hidden conversation',async()=>{
 const p=prototype({fetcher:async url=>{
  if(url.startsWith('api/orders/pdf'))return {ok:false,status:409};
  return {ok:true,json:async()=>({})};
 }});
 await new Promise(setImmediate);
 p.run('document.querySelector("#order-panel").hidden=false');
 await p.run('downloadClientPdf(true)');
 assert.equal(p.run('document.querySelector("#order-pdf-error").hidden'),false);
 assert.match(p.run('document.querySelector("#order-pdf-error").textContent'),/Не удалось скачать PDF/);
});

test('calculation-only saves without contacts and downloads the preview PDF',async()=>{
 const requests=[];const p=prototype({search:'',fetcher:async(url,opts)=>{
  if(url.startsWith('api/branding')||url.startsWith('api/status'))return {ok:true,json:async()=>({})};
  requests.push({url,body:JSON.parse(opts.body)});
  return url.startsWith('api/orders/pdf')?{ok:true,blob:async()=>({type:'application/pdf'})}:
   {ok:true,json:async()=>({id:12,status:'new'})};
 }});
 await new Promise(setImmediate);
 p.run(`Object.assign(state,{sessionId:'a'.repeat(48),currentBuild:{total:100000,
  parts:[{skuOver:'1',quantity:1,price:100000,name:'CPU'}],pickupBranch:{code:'ALP',name:'Филиал',readyDate:'2026-11-20'}}});
 finish('Удалённая оплата Kaspi');
 document.querySelector('#order-panel').hidden=false;
 document.querySelector('#order-form').hidden=false;
 document.querySelector('#order-contact').value='unused@example.invalid';
 var downloaded=[];
 var originalCreateElement=document.createElement;
 document.createElement=tag=>{const el=originalCreateElement(tag);if(tag==='a')el.click=()=>downloaded.push({href:el.href,name:el.download});return el;};
 var URL={createObjectURL:()=> 'blob:test-preview',revokeObjectURL(){}};
 var originalSetTimeout=setTimeout;
 setTimeout=(fn,ms)=>ms===60000?0:originalSetTimeout(fn,ms);`);
 await p.elements.get('#order-calculation-only').events.click();
 assert.equal(requests.length,2);assert.equal(requests[0].body.action,'calculation_only');
 assert.equal(requests[1].body.preview,true);
 assert.ok(requests.every(request=>!('contact' in request.body)));
 assert.equal(p.run('downloaded.length'),1);assert.equal(p.run('downloaded[0].name'),'Over AI Конфигуратор ПК — расчёт.pdf');
 assert.equal(p.run('document.querySelector("#order-form").hidden'),true);
 assert.equal(p.run('document.querySelector("#order-contact").value'),'');
 assert.equal(p.run('state.step'),'calculation');assert.equal(p.run('state.orderId'),undefined);
});
test('Telegram calculation-only opens the native download and keeps an HTTPS PDF link',async()=>{
 const downloads=[],requests=[],token='c'.repeat(48);
 const p=prototype({search:'',location:{href:'https://mini.example/mini-app/',protocol:'https:'},
  telegram:{initData:'telegram-launch',isVersionAtLeast:version=>version==='8.0',downloadFile:params=>downloads.push(params)},
  fetcher:async(url,options)=>{
   if(!url.startsWith('api/orders'))return {ok:true,json:async()=>({})};
   requests.push(JSON.parse(options.body));
   return {ok:true,json:async()=>url.startsWith('api/orders/pdf')?{token}:{id:12,status:'new'}};
  }});
 p.run(`Object.assign(state,{sessionId:'a'.repeat(48),currentBuild:{total:100000,
  parts:[{skuOver:'1',quantity:1,price:100000,name:'CPU'}],pickupBranch:{code:'ALP',name:'Филиал',readyDate:'2026-11-20'}}});
  finish('В рассрочку');`);
 await p.elements.get('#order-calculation-only').events.click();
 assert.equal(requests.length,2);
 assert.equal(requests[0].action,'calculation_only');
 assert.equal(requests[1].preview,true);
 assert.equal(requests[1].downloadLink,true);
 assert.ok(requests.every(request=>!('contact' in request)));
 assert.equal(downloads.length,1);
 const link=p.elements.get('#order-calculation-pdf');
 assert.equal(link.hidden,false);
 assert.equal(link.href,`https://mini.example/mini-app/api/orders/pdf?organization_id=1&token=${token}`);
 assert.equal(downloads[0].url,link.href);
 assert.match(p.elements.get('#order-calculation-status').textContent,/Расчёт сохранён/);
});
test('the smaller Telegram PDF icon opens chat selection with a safe download fallback',async()=>{
 const posts=[],shared=[],downloads=[];
 const token='c'.repeat(48);
 const p=prototype({search:'?bot=over',location:{href:'https://mini.example/mini-app/',protocol:'https:'},
  telegram:{initData:'telegram-launch',isVersionAtLeast:version=>version==='8.0',shareMessage:id=>shared.push(id),
    downloadFile:options=>downloads.push(options)},fetcher:async(url,options)=>{
    if(!url.startsWith('api/orders/pdf'))return {ok:true,json:async()=>({})};
    posts.push(JSON.parse(options.body));
    return {ok:true,json:async()=>posts.length===1?{token,messageId:'prepared'}:{token}};
  }});
 p.run("state.sessionId='session'; var share=sharePdfAction('calculation'); var iconButton=document.createElement('button'); var status=document.createElement('small');");
 assert.match(p.run('shareIcon("Поделиться")'),/width="16" height="16"/);
 await p.run('share(iconButton,status)');
 assert.deepEqual(shared,['prepared']);
 assert.deepEqual(posts[0].telegramShare,{initData:'telegram-launch',alias:'over'});
 assert.equal(posts[0].downloadLink,true);
 assert.equal(p.run('status.children[0].textContent'),'Скачать PDF');
 assert.equal(p.run('status.lastElementChild.textContent'),'Поделиться в Telegram');
 await p.run('share(iconButton,status)');
 assert.equal(downloads.length,1);
 assert.equal(downloads[0].url,p.run('status.children[0].href'));
});
test('Telegram without inline sending can still share the temporary PDF link',async()=>{
 const shared=[],posts=[];
 const p=prototype({search:'',location:{href:'https://mini.example/mini-app/',protocol:'https:'},
  telegram:{platform:'weba',initData:'telegram-launch',isVersionAtLeast:()=>true,shareMessage:()=>assert.fail('No prepared message'),
    openTelegramLink:url=>shared.push(new URL(url))},
  fetcher:async(url,options)=>{
    if(url.startsWith('api/orders/pdf'))posts.push(JSON.parse(options.body));
    return {ok:true,json:async()=>({token:'d'.repeat(48)})};
  }});
 await p.run("sharePdfAction('calculation')(document.createElement('button'),document.createElement('small'))");
 assert.equal(posts[0].telegramShare.asLink,true);
 assert.equal(shared.length,1);
 assert.equal(shared[0].origin,'https://t.me');
 assert.equal(shared[0].pathname,'/share/url');
 assert.match(shared[0].searchParams.get('url'),/^https:\/\/mini\.example\/mini-app\/api\/orders\/pdf\?/);
});

test('a lost build response reconnects once with the identical receipt and recovers the quote',async()=>{
 const bodies=[];
 const p=prototype({search:'',fetcher:async(url,opts)=>{
  if(!url.startsWith('api/pc-build'))return {ok:true,json:async()=>({})};
  bodies.push(opts.body);
  if(bodies.length===1)throw new TypeError('connection lost');
  return {ok:true,json:async()=>({build:{city:'Алматы',budget:500000,total:490000,parts:[]}})};
 }});
 p.run("Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для игр',budget:500000,cpu:'AMD',sessionId:'test'})");
 await p.run('loadProposal()');
 assert.equal(p.run('state.currentBuild.total'),490000);
 assert.equal(bodies.length,2);assert.equal(bodies[0],bodies[1]);
 assert.match(JSON.parse(bodies[0]).requestId,/^[0-9a-f]{48}$/);
});

test('catalog builds reconnect with their original request even before having a chat session',async()=>{
 const calls=[];
 const p=prototype({search:'?no_ai=1',fetcher:async(url,opts)=>{
  if(!url.startsWith('api/pc-build'))return {ok:true,json:async()=>({})};
  calls.push({body:opts.body,resume:opts.headers['X-Build-Resume']});
  if(calls.length===1)return new Response('{"type":"progress","phase":"queued"}\n',
    {headers:{'Content-Type':'application/x-ndjson'}});
  return {status:200,json:async()=>({build:{city:'Павлодар',budget:430000,total:420000,parts:[]}})};
 }});
 p.run("Object.assign(state,{step:'proposal',city:'Павлодар',purpose:'Для игр',budget:430000,cpu:'AMD',sessionId:null})");
 await p.run('loadProposal()');
 assert.equal(p.run('state.currentBuild?.total'),420000);
 assert.equal(calls.length,2);
 assert.equal(calls[0].body,calls[1].body);
 assert.equal(calls[0].resume,undefined);assert.equal(calls[1].resume,'1');
 assert.equal(p.run('state.pendingBuild'),undefined);
});

test('a missing catalog receipt is displayed without submitting a duplicate',async()=>{
 const calls=[];
 const p=prototype({search:'?no_ai=1',fetcher:async(url,opts)=>{
  if(!url.startsWith('api/pc-build'))return {ok:true,json:async()=>({})};
  calls.push(opts.headers['X-Build-Resume']);
  if(calls.length===1)throw new TypeError('connection lost');
  return {status:409,json:async()=>({error:'build_request_interrupted'})};
 }});
 p.run("Object.assign(state,{step:'proposal',city:'Павлодар',purpose:'Для игр',budget:430000,cpu:'AMD',sessionId:null})");
 await p.run('loadProposal()');
 assert.deepEqual(calls,[undefined,'1']);
 assert.equal(p.run('state.pendingBuild'),undefined);
 assert.match(p.elements.get('#messages').lastElementChild.innerHTML,/Сервер не нашёл сохранённый расчёт/);
});


test('catalog queue heartbeats renew the browser inactivity timer',async()=>{
 const output={type:'result',status:200,payload:{build:{city:'Павлодар',budget:430000,total:420000,parts:[]}}};
 const p=prototype({search:'?no_ai=1',fetcher:async url=>{
  if(!url.startsWith('api/pc-build'))return {ok:true,json:async()=>({})};
  const events=[{type:'progress',phase:'queued'},{type:'heartbeat'},output];
  return new Response(new ReadableStream({start(stream){
    for(const event of events)stream.enqueue(Buffer.from(JSON.stringify(event)+'\n'));
    stream.close();
  }}),{headers:{'Content-Type':'application/x-ndjson'}});
 }});
 p.run(`var idleTimerArms=0;const originalSetTimeout=setTimeout;
   setTimeout=(fn,ms)=>{if(ms===90000)idleTimerArms++;return originalSetTimeout(fn,ms);};
   Object.assign(state,{step:'proposal',city:'Павлодар',purpose:'Для игр',budget:430000,cpu:'AMD',sessionId:null});`);
 await p.run('loadProposal()');
 assert.equal(p.run('idleTimerArms'),4);
 assert.equal(p.run('state.currentBuild?.total'),420000);
});

test('catalog reconnection stops after four attempts and the explicit check reuses its saved request',async()=>{
 const calls=[];
 const p=prototype({search:'?no_ai=1',fetcher:async(url,opts)=>{
  if(!url.startsWith('api/pc-build'))return {ok:true,json:async()=>({})};
  calls.push({body:opts.body,resume:opts.headers['X-Build-Resume']});
  if(calls.length<=5)throw new TypeError('connection lost');
  return {status:200,json:async()=>({build:{city:'Павлодар',budget:430000,total:420000,parts:[]}})};
 }});
 p.run(`const originalSetTimeout=setTimeout;
   setTimeout=(fn,ms)=>originalSetTimeout(fn,ms<30000?0:ms);
   Object.assign(state,{step:'proposal',city:'Павлодар',purpose:'Для игр',budget:430000,cpu:'AMD',sessionId:null});`);
 await p.run('loadProposal()');
 assert.equal(calls.length,5);
 assert.ok(p.run('state.pendingBuild?.request?.requestId'));
 p.choose('Проверить результат');
 await new Promise(setImmediate);
 assert.equal(calls.length,6);
 assert.equal(calls[0].resume,undefined);
 assert.ok(calls.slice(1).every(call=>call.resume==='1'&&call.body===calls[0].body));
 assert.equal(p.run('state.currentBuild?.total'),420000);
});

test('an internal audit failure preserves criteria without exposing diagnostics or starting a new calculation',async()=>{
 let calls=0;
 const p=prototype({search:'',fetcher:async url=>{
  if(!url.startsWith('api/pc-build'))return {ok:true,json:async()=>({})};
  calls++;
  return {status:503,json:async()=>({error:'ai_audit_context_unavailable',reasons:['internal diagnostics']})};
 }});
 p.run("Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для игр',budget:500000,cpu:'AMD',sessionId:'test'})");
 await p.run('loadProposal()');
 const html=p.elements.get('#messages').lastElementChild.innerHTML;
 assert.match(html,/Ваши условия сохранены/);assert.doesNotMatch(html,/аудит|internal diagnostics/i);
 assert.equal(calls,1);assert.equal(p.run('state.budget'),500000);
});
test('a terminal connection failure offers an explicit new calculation with the same preferences',async()=>{
 const requests=[];
 const p=prototype({search:'',fetcher:async(url,opts)=>{
  if(!url.startsWith('api/pc-build'))return {ok:true,json:async()=>({})};
  requests.push(JSON.parse(opts.body));
  return requests.length===1?{status:503,json:async()=>({error:'ai_response_lost'})}:
    {status:200,json:async()=>({build:{city:'Павлодар',budget:100000,total:99999,parts:[]}})};
 }});
 p.run("Object.assign(state,{step:'proposal',city:'Павлодар',purpose:'Для игр',tasks:'Dota 2, CS2',budget:100000,cpu:'AMD',sessionId:'test',partPreferences:{colorPreference:'white',colorScope:'visible'}})");
 await p.run('loadProposal()');
 assert.equal(requests.length,1);
 p.choose('Повторить расчёт');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(requests.length,2);assert.notEqual(requests[0].requestId,requests[1].requestId);
 assert.deepEqual({...requests[0],requestId:requests[1].requestId},requests[1]);
 assert.equal(p.run('state.currentBuild.total'),99999);
});
test('refresh restores the same build request, waiting card and elapsed time',async()=>{
 const storage=chatStorage(),requests=[];
 const state={step:'proposal',sessionId:'session',city:'Алматы',purpose:'Для офиса',budget:188000,cpu:'AMD'};
 const request={sessionId:state.sessionId,city:state.city,purpose:state.purpose,budget:state.budget,cpu:state.cpu,tasks:'Word',requestId:'1'.repeat(48),buildEngine:'ai'};
 state.pendingBuild={request,startedAt:Date.now()-172000};
 storage.setItem('corelab-chat-v1:1:ai',JSON.stringify({version:1,savedAt:Date.now(),state,transcript:[],interrupted:true}));
 let resolveBuild;
 const p=prototype({search:'',storage,fetcher:async(url,opts)=>{
  if(!url.startsWith('api/pc-build'))return {ok:true,json:async()=>({})};
  requests.push(opts);return new Promise(resolve=>{resolveBuild=resolve;});
 }});
 assert.deepEqual(JSON.parse(requests[0].body),request);
 assert.equal(requests[0].headers['X-Build-Resume'],'1');
 const waiting=p.elements.get('#messages').lastElementChild;
 assert.match(waiting.lastElementChild.innerHTML,/Уведомление в Telegram/);
 assert.match(waiting.button.children[0].textContent,/Прошло 2:5/);
 resolveBuild({ok:true,json:async()=>({build:{city:'Алматы',budget:188000,total:180000,parts:[]}})});
 await new Promise(setImmediate);
 assert.equal(p.run('state.currentBuild.total'),180000);assert.equal(p.run('state.pendingBuild'),undefined);
 assert.equal(requests.length,1);
});
test('restoring a failed conversation displays the quote later completed in that session without new generation',async()=>{
 const storage=chatStorage(),requests=[];
 const state={step:'proposal',sessionId:'saved',city:'Павлодар',purpose:'Для игр',tasks:'CS2',budget:1000000,cpu:'AMD'};
 storage.setItem('corelab-chat-v1:1:ai',JSON.stringify({version:1,savedAt:Date.now(),state,transcript:[]}));
 const p=prototype({search:'',storage,fetcher:async(url,opts)=>{
  if(!url.startsWith('api/pc-build?'))return {ok:true,json:async()=>({})};
  requests.push(opts);
  return {ok:true,json:async()=>({build:{city:'Павлодар',budget:1000000,total:976000,parts:[]}})};
 }});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(requests.length,1);assert.equal(requests[0].headers['X-Build-Saved'],'1');
 assert.equal(p.run('state.currentBuild.total'),976000);
});
test('reload replaces a saved generic refusal with the real budget error without recalculation',async()=>{
 const storage=chatStorage(),requests=[];
 const state={step:'proposal',sessionId:'saved',city:'Павлодар',purpose:'Для игр',budget:11111,cpu:'На усмотрение специалиста'};
 storage.setItem('corelab-chat-v1:1:ai',JSON.stringify({version:1,savedAt:Date.now(),state,transcript:[
   {role:'user',text:'11111'},{role:'assistant',html:'<p>Расчёт остановлен до подтверждения сборки. Ваши условия сохранены.</p>'}
 ]}));
 const p=prototype({search:'',storage,fetcher:async(url,opts)=>{
  if(!url.startsWith('api/pc-build?'))return {ok:true,json:async()=>({})};
  requests.push(opts);
  return {ok:false,status:422,json:async()=>({error:'budget_too_low',priceFloor:175204})};
 }});
 await new Promise(setImmediate);
 assert.equal(requests.length,1);
 assert.equal(requests[0].headers['X-Build-Saved'],'1');
 assert.equal(p.run('state.step'),'budget');
 assert.equal(p.run('state.city'),'Павлодар');
 const markup=p.elements.get('#messages').children.map(element=>element.innerHTML).join('\n');
 assert.match(markup,/11\s*111/);
 assert.match(markup,/175\s*204/);
 assert.match(markup,/Введите новый бюджет/);
 assert.doesNotMatch(markup,/Расчёт остановлен|Проверим актуальные цены/);
});
test('an interrupted build keeps its original client timer when retried with the same criteria',async()=>{
 const p=prototype({search:'',fetcher:async url=>url.startsWith('api/pc-build')?
   {status:422,json:async()=>({error:'ai_quality_unresolved'})}:{ok:true,json:async()=>({})}});
 p.run("Object.assign(state,{step:'proposal',city:'Павлодар',purpose:'Для игр',tasks:'Valorant, PUBG',budget:2000000,cpu:'AMD',sessionId:'test'})");
 const started=Date.now()-540000;
 await p.run('loadProposal(generation,null,null,'+started+')');
 await p.run('loadProposal()');
 assert.equal(p.run('state.unfinishedBuild.startedAt'),started);
 p.run('state.budget=1500000');
 await p.run('loadProposal()');
 assert.ok(p.run('state.unfinishedBuild.startedAt')>started);
});
test('switching a priced offer selects its own parts for confirmation without another selection',async()=>{
 const requests=[];
 const quote={city:'Алматы',budget:500000,total:490000,expiresAt:new Date(Date.now()+86400000).toISOString(),
   parts:[{skuOver:'first',category:'CPU',name:'First',quantity:1,price:490000,transferBusinessDays:0}],pickupOptions:[]};
 const alt={...quote,total:480000,parts:[{...quote.parts[0],skuOver:'second',name:'Second',price:480000}]};
 const p=prototype({search:'',fetcher:async(url,options)=>{
   if(!url.includes('pc-build'))return {ok:true,json:async()=>({})};
   const body=JSON.parse(options.body);requests.push(body);
   return {ok:true,json:async()=>({build:body.proposalParts?alt:{...quote,variants:[alt]}})};
 }});
 p.run("Object.assign(state,{step:'proposal',city:'Алматы',purpose:'Для игр',budget:500000,cpu:'AMD'})");
 await p.run('loadProposal()');
 const card=p.elements.get('#messages').children.find(e=>e.innerHTML?.includes('data-offer="1"'));
 assert.ok(card);assert.equal(requests[0].variantCount,undefined);
 card.events.click({target:{closest:selector=>selector==='button[data-offer]'?{dataset:{offer:'1'}}:null}});
 assert.equal(requests.length,1);assert.equal(p.run('state.currentBuild.total'),480000);
 await p.run('confirmCurrentBuild()');
 assert.deepEqual(requests[1].proposalParts,[{skuOver:'second',quantity:1}]);
});
test('the case section identifies the installed case when there is only one verified choice',()=>{
 const p=prototype();
 const build={total:849052,caseAppearance:{sku:'case',name:'Aerocool CS-105',kind:'vented',
   frontPanel:'Комбинированная',label:'С вентиляционными секциями'}};
 const markup=p.run('caseChoicesMarkup('+JSON.stringify(build)+','+JSON.stringify(build)+')');
 assert.match(markup,/Вид корпуса/);
 assert.match(markup,/Aerocool CS-105/);
 assert.match(markup,/С комбинированной передней панелью/);
 assert.doesNotMatch(markup,/С вентиляционными секциями/);
 assert.doesNotMatch(markup,/data-case-sku/);
});
test('the optional case upgrade identifies its model, premium and benefit before selection',()=>{
 const p=prototype();
 const original={budget:532000,total:530000,caseAppearance:{sku:'base',name:'Case A',kind:'mesh'}};
 const upgraded={total:536000,caseAppearance:{sku:'upgrade',name:'Case B',kind:'mesh'},
   caseUpgradeBenefits:['Вентиляторов в сборке — 3 вместо 2']};
 const render=selected=>p.run('caseChoicesMarkup('+JSON.stringify({...original,caseOptions:[upgraded]})+','+JSON.stringify(selected)+')');
 const base=render(original);
 assert.match(base,/data-case-sku="base" aria-pressed="true"/);
 assert.match(base,/data-case-sku="upgrade" aria-pressed="false"/);
 assert.match(base,/Корпус получше/);
 assert.match(base,/Доплата 6\s000\s₸ · Срок тот же/);
 assert.match(base,/Итого 536\s000\s₸/);
 assert.match(base,/Выше бюджета на 4\s000\s₸/);
 assert.match(base,/Case B[\s\S]*Вентиляторов в сборке — 3 вместо 2/);
 assert.match(render(upgraded),/data-case-sku="upgrade" aria-pressed="true"/);
});

test('the same case does not hide a different composition in the Mini App',async()=>{
 const caseAppearance={sku:'aquarium',name:'Aquarium',kind:'panoramic',matchesRequestedStyle:true,
   installedFans:'Side: 2 x 120 mm ARGB; Rear: 1 x 120 mm ARGB'};
 const enclosure={skuOver:'aquarium',category:'Корпуса',name:'Aquarium',quantity:1,price:17000,transferBusinessDays:0};
 const cpu={skuOver:'cpu-a',category:'Процессоры',name:'CPU A',quantity:1,price:50000,transferBusinessDays:0};
 const main={city:'Павлодар',budget:800000,total:67000,caseAppearance,parts:[cpu,enclosure],pickupOptions:[]};
 const second={...main,total:70000,parts:[{...cpu,skuOver:'cpu-b',name:'CPU B',price:53000},enclosure]};
 const p=prototype();
 p.run("Object.assign(state,{step:'proposal',city:'Павлодар',purpose:'Для игр',budget:800000,cpu:'AMD'})");
 await p.run('loadProposal(generation,null,null,Date.now(),null,'+JSON.stringify({build:{...main,variants:[second]}})+')');
 const card=p.elements.get('#messages').children.find(e=>e.innerHTML?.includes('data-offer="1"'));
 assert.ok(card);
 assert.match(card.innerHTML,/Панорамный корпус с ARGB/);
 assert.doesNotMatch(card.innerHTML,/data-case-sku/);
 card.events.click({target:{closest:selector=>selector==='button[data-offer]'?{dataset:{offer:'1'}}:null}});
 assert.equal(p.run('state.currentBuild.total'),70000);
 assert.equal(p.run('state.currentBuild.caseAppearance.sku'),'aquarium');
 assert.equal(p.run('state.currentBuild.parts[0].skuOver'),'cpu-b');
 delete caseAppearance.matchesRequestedStyle;
 await p.run('loadProposal(generation,null,null,Date.now(),null,'+JSON.stringify({build:{...main,variants:[second]}})+')');
 assert.ok(p.elements.get('#messages').children.at(-2).innerHTML.includes('data-offer="1"'));
});
test('one benefits section groups different ready dates and omits identical schedules',()=>{
 const p=prototype();
 const offers=[{readyDate:'2026-12-07'},{readyDate:'2026-11-30'},{readyDate:'2026-11-30'}];
 const render=(items,i)=>p.run('offerBenefits('+JSON.stringify(items)+','+i+')');
 assert.match(render(offers,0),/Преимущества этой сборки.*07\.12\.2026\. Варианты 2 и 3 — 30\.11\.2026/);
 assert.match(render(offers,1),/30\.11\.2026\. Вариант 1 — 07\.12\.2026/);
 assert.equal(render(offers.slice(1),0),'');
 assert.equal(render([{pickupOptions:[{code:'a',readyDate:'2026-12-07'}]},{pickupOptions:[{code:'b',readyDate:'2026-11-30'}]}],0),'');
});

test('the memory tradeoff appears in the same benefits block as audited comparisons',()=>{
 const p=prototype();
 const point='DDR4‑2400 экономит 41 420 ₸. Задержка CAS — 12,5 против 13,75 нс.';
 const offers=[{total:780503,choiceSummary:'32 ГБ ОЗУ для монтажа. Сборка учитывает параллельную работу с двумя проектами.',memoryTradeoff:point,
  coolingRecommendations:['Проверено подключение кулера.'],advantages:['32 ГБ ОЗУ для монтажа.','Свободных слотов для оперативной памяти — 2.','Портов USB4 — 2.','Вентиляторы уже в комплекте — базовое охлаждение корпуса не нужно покупать отдельно.',point]},
  {total:794899,advantages:['SSD на 2 ТБ для исходников.'],customerTradeoff:'Два накопителя разделяют исходники и медиакэш.'}];
 const rendered=p.run('offerBenefits('+JSON.stringify(offers)+',0)');
 assert.equal(rendered.match(/Преимущества этой сборки/g)?.length,1);
 assert.equal(rendered.match(/12,5 против 13,75 нс/g)?.length,1);
 assert.match(rendered,/<li>Сборка учитывает параллельную работу с двумя проектами\.<\/li>/);
 assert.match(rendered,/<li>DDR4.2400.*12,5 против 13,75 нс\.<\/li>/);
 assert.match(rendered,/<strong>Вариант 2 · доплата 14\s396 ₸<\/strong>.*Два накопителя разделяют исходники и медиакэш/);
 assert.doesNotMatch(rendered,/\d+\s*ГБ|USB4|Свободных слотов|Вентиляторы уже в комплекте/);
 assert.match(rendered,/<details><summary>Технические детали/);
 const alternative=p.run('offerBenefits('+JSON.stringify(offers)+',1)');
 assert.match(alternative,/На 14\s396 ₸ дороже варианта 1/);
 assert.doesNotMatch(alternative,/2 ТБ/);
 const restored=p.run('restoredMarkup('+JSON.stringify(`<div class="proposal">${rendered}</div>`)+')');
 assert.match(restored,/<li class="benefit-comparison">/);
 assert.match(restored,/<details><summary>Технические детали/);
});

test('catalog comparisons use actual prices and dates after a case switch',()=>{
 const p=prototype();
 const offers=[{total:480000,readyDate:'2026-12-01'},
  {total:500000,readyDate:'2026-11-30',catalogTradeoff:'SSD — 2 ТБ NVMe вместо 1 ТБ NVMe. Расчётная задержка CAS — 10 нс против 13,75 нс.'}];
 const rendered=p.run('offerBenefits('+JSON.stringify(offers)+',0,undefined,false)');
 assert.match(rendered,/доплата 20\s000 ₸.*Расчётная задержка CAS — 10 нс/);
 assert.doesNotMatch(rendered,/\d+ ТБ/);
 assert.match(rendered,/01\.12\.2026\. Вариант 2 — 30\.11\.2026/);
});


test('generic benefits disappear from live and restored quotes while real comparisons remain',()=>{
 const p=prototype();
 const generic=[
  'Для игр плавность зависит от того, как быстро AMD Ryzen 5 4500 готовит кадры, а GeForce RTX 5060 рисует их. Чем выше настройки графики, тем больше работы приходится на видеокарту.',
  'Чем меньше задержка памяти, тем быстрее она начинает отдавать данные процессору. У этого комплекта расчётная пауза при чтении — 13,75 нс при паспортной настройке DDR4‑3200.',
  'Расчётная задержка CAS — 13,75 нс.'
 ];
 const memoryTradeoff='Задержка CAS — 10 нс против 13,75 нс у другой памяти. Доплата — 4 000 ₸.';
 const fps='В тестах ComputerBase (1080p) видеокарта — 68,3 FPS против 55,2 FPS.';
 const live=p.run('offerBenefits('+JSON.stringify([{advantages:[...generic,fps],memoryTradeoff}])+',0)');
 const old='<div class="proposal"><div class="build-advantages"><h4>Преимущества этой сборки</h4><ul>'+
   [...generic,memoryTradeoff,fps].map(text=>'<li>'+text+'</li>').join('')+'</ul></div></div>';
 const restored=p.run('restoredMarkup('+JSON.stringify(old)+')');
 for(const html of [live,restored]){
  assert.doesNotMatch(html,/готовит кадры|больше работы|Чем меньше|расчётная пауза|CAS — 13,75 нс/);
  assert.match(html,/10 нс против 13,75 нс/);
  assert.match(html,/68,3 FPS против 55,2 FPS/);
 }
});

test('a gaming benchmark in the offer shows the source test system and measured resolution',()=>{
 const p=prototype();
 const {gpuEvidence}=require('../tools/performance-evidence.cjs');
 const {gameBenchmark}=gpuEvidence({gpu:'Radeon RX 9070 XT',memoryGB:16},'CS2','1080p');
 const rendered=p.run('offerBenefits('+JSON.stringify([{gameBenchmark}])+',0)');
 assert.match(rendered,/<summary>Тест видеокарты · Counter-Strike 2 1080p<\/summary>/);
 assert.match(rendered,/619,9 FPS.*Ryzen 7 9800X3D.*FPS этой сборки зависит от процессора и настроек/);
 assert.match(rendered,/href="https:\/\/www\.tomshardware\.com\//);
});

test('a restored legacy offer keeps one benefits section across separated lists',()=>{
 const p=prototype();
 const old='<div class="proposal"><div class="build-advantages"><h4>Почему выбрана эта сборка</h4><ul><li>Больше памяти</li></ul></div>\n<p>Цена действует один день.</p><div class="build-advantages"><h4>Преимущества этой сборки</h4><ul><li>Больше памяти</li><li>Раньше готова</li><li>32 ГБ ОЗУ.</li><li>Портов USB4 — 2.</li><li>Свободных слотов для оперативной памяти — 2.</li></ul></div></div>';
 const restored=p.run('restoredMarkup('+JSON.stringify(old)+')');
 assert.equal(restored.match(/<h4>/g)?.length,1);
 assert.equal(restored.match(/Больше памяти/g)?.length,1);
 assert.match(restored,/Преимущества этой сборки/);
 assert.match(restored,/Раньше готова/);
 assert.match(restored,/Цена действует один день/);
 assert.doesNotMatch(restored,/Почему выбрана|\d+\s*ГБ|USB4|Свободных слотов/);
});

test('quote presentation places CPU cooling second and keeps the validated parts unchanged',()=>{
  const {orderedQuoteParts}=require('../app/quote-part-order.js');
  for(const cooling of ['Кулеры для процессоров','Системы водяного / жидкостного охлаждения (СЖО)']){
    const expected=['Процессоры',cooling,'Материнские платы','Оперативная память','Твердотельные диски (SSD)','Видеокарты','Блоки питания','Корпуса'];
    const rows=expected.map(category=>({category})).reverse();
    assert.deepEqual(orderedQuoteParts(rows).map(p=>p.category),expected);
    assert.equal(rows[0].category,'Корпуса');
    const html='<div class="proposal">'+rows.map(p=>'<div class="part"><span>'+p.category+'</span></div>').join('')+'</div>';
    const restored=prototype().run('restoredMarkup('+JSON.stringify(html)+')');
    assert.deepEqual([...restored.matchAll(/<span>([^<]+)<\/span>/g)].map(m=>m[1]),expected);
  }
});

test('both share icons hand a PDF file to the device without submitting an order',async()=>{
 const calls=[];
 const p=prototype({fetcher:async(url,opts)=>{
   if(url.includes('orders'))calls.push([url,JSON.parse(opts.body)]);
   return {ok:true,json:async()=>({}),blob:async()=>({type:'application/pdf'})};
 }});
 p.run("globalThis.File=class{constructor(blobs,name,opts){this.name=name;this.type=opts.type;}}; globalThis.shared=[]; globalThis.navigator={canShare:({files})=>files[0].type==='application/pdf',share:async({files})=>shared.push(files[0].name)}");
 for(const scope of ['calculation','selected'])await p.run("sharePdfAction('"+scope+"')({disabled:false},{})");
 assert.deepEqual(Array.from(p.run('shared')),['Расчёт.pdf','Сборка.pdf']);
 assert.deepEqual(calls.map(([url,b])=>[url.split('?')[0],b.preview,b.scope]),[['api/orders/pdf',true,'calculation'],['api/orders/pdf',true,'selected']]);
});

test('refresh keeps the submitted order and downloads its original PDF after the dialogue TTL',async()=>{
 const calls=[];
 const p=prototype({fetcher:async(url,opts)=>{calls.push({url,body:opts?.body});return {ok:false,json:async()=>({})}}});
 const state={step:'finished',orderId:37,sessionId:'a'.repeat(48),orderRequestId:'b'.repeat(48),currentBuild:{total:475984}};
 p.run('restoreChat('+JSON.stringify({state,savedAt:Date.now()-7200000,transcript:[],interrupted:false})+')');
 assert.equal(p.run('state.step'),'finished');
 const card=p.elements.get('#messages').lastElementChild.lastElementChild;
 assert.match(card.innerHTML,/Заявка №37/);
 const [button,status]=card.children;
 assert.equal(button.textContent,'Скачать PDF заявки');
 assert.equal(calls.filter(c=>c.body).length,0);
 await button.events.click();
 assert.match(status.textContent,/Не удалось скачать PDF/);
 assert.ok(!button.disabled);
 const orderCalls=calls.filter(c=>c.body);
 assert.equal(orderCalls.length,1);assert.match(orderCalls[0].url,/orders\/pdf/);
 const request=JSON.parse(orderCalls[0].body);
 assert.equal(request.sessionId,state.sessionId);assert.equal(request.requestId,state.orderRequestId);assert.equal(request.preview,false);
});

test('start waits for the catalogue, then retries an unavailable catalogue before opening the dialogue',async()=>{
 let reply,calls=0;
 const p=prototype({search:'',fetcher:url=>{
   if(!url.startsWith('api/status'))return Promise.resolve({ok:true,json:async()=>({})});
   calls++;return new Promise(resolve=>{reply=status=>resolve({ok:true,json:async()=>status});});
 }});
 const start=p.elements.get('#messages').lastElementChild.lastElementChild;
 assert.equal(start.disabled,true);p.start();assert.equal(p.run('state.step'),'welcome');
 reply({catalogLoaded:false,builderAvailable:false,cities:[]});await p.run('statusPromise');
 p.start();assert.equal(calls,2);assert.equal(start.disabled,true);
 p.start();assert.equal(calls,2);assert.equal(p.run('state.step'),'welcome');
 reply({catalogLoaded:true,builderAvailable:true,cities:['Алматы'],ready:false});await p.run('statusPromise');
 assert.equal(start.disabled,false);p.start();assert.equal(p.run('state.step'),'intake');
 assert.match(p.elements.get('#messages').lastElementChild.innerHTML,/В каком городе Вам нужен системный блок/);
 p.choose('Алматы');assert.equal(p.run('state.city'),'Алматы');
});

test('welcome waits for the organization branding and shows its short name in the header',async()=>{
 let loadBrand;
 const p=prototype({search:'',fetcher:url=>url.startsWith('api/branding')
   ?new Promise(resolve=>{loadBrand=resolve})
   :Promise.resolve({ok:true,json:async()=>({catalogLoaded:true,builderAvailable:true,cities:['Алматы']})})});
 const brandNames=[{textContent:''},{textContent:''}];
 p.run('document').querySelectorAll=selector=>selector==='.brand-name'?brandNames:[];
 await p.run('statusPromise');
 const welcome=p.elements.get('#messages').lastElementChild;
 assert.match(welcome.innerHTML,/<h1 id="welcome-heading"><\/h1>/);
 assert.equal(welcome.lastElementChild.disabled,true);
 loadBrand({ok:true,json:async()=>({name:'ТОО OVER-SHOP.KZ',short_name:'OVER',welcome_headline:['Низкие цены','Большой выбор','Подбор ПК']})});
 await new Promise(setImmediate);
 assert.deepEqual(brandNames.map(node=>node.textContent),['OVER','OVER']);
 assert.equal(p.run('document.title'),'Over AI Конфигуратор ПК');
 assert.equal(p.elements.get('.brand').attrs['aria-label'],'OVER — главная');
 assert.equal(p.elements.get('#welcome-heading').innerHTML,'Низкие цены<br>Большой выбор<br><em>Подбор ПК</em>');
 assert.equal(welcome.lastElementChild.disabled,false);
 p.run('reset()');
 assert.match(p.elements.get('#messages').lastElementChild.innerHTML,/Низкие цены/);
});

test('a restored chat displays addresses in place of former OVER warehouse labels',()=>{
 const p=prototype();
 const address='г. Астана, проспект Республики, 72 (со стороны Республики)';
 assert.equal(p.run('restoredMarkup("<p>Получение: <strong>OVER AS</strong>. Готовность: 10.12.2026.</p>")'),
  `<p>Получение: <strong>${address}</strong>. Готовность: 10.12.2026.</p>`);
 assert.equal(p.run('restoredMarkup("<p>Получение: <strong>OVER PAV</strong>, г. Павлодар, ул. Желтоксан, 7. Готовность: 10.12.2026.</p>")'),
  '<p>Получение: <strong>г. Павлодар, ул. Желтоксан, 7</strong>. Готовность: 10.12.2026.</p>');
});

test('a detailed message at the tasks step starts urgent calculation and shows its delivery details',async()=>{
  const requests=[];
  const p=prototype({search:'',fetcher:async(url,options)=>{
    if(url.startsWith('api/branding'))return {ok:true,json:async()=>({short_name:'Магазин'})};
    if(url.startsWith('api/status'))return {ok:true,json:async()=>({catalogLoaded:true,builderAvailable:true,ready:true,cities:['Павлодар','Алматы']})};
    const body=JSON.parse(options.body);requests.push({url,body});
    if(url.startsWith('api/chat'))return {ok:true,json:async()=>({sessionId:'offline-session',profile:{...body.profile,budget:1100000},
      partPreferences:body.partPreferences,reply:'Условия приняты.',tasksClear:true,action:{kind:'rebuild'}})};
    return {ok:true,json:async()=>({build:{city:body.city,total:1095000,budget:body.budget,readyDate:'2026-11-25',
      parts:[{skuOver:'ssd',category:'Твердотельные диски (SSD)',name:'SSD NVMe 2 ТБ',quantity:1,price:45000,transferBusinessDays:1}],
      maxTransferBusinessDays:1,assemblyBusinessDays:2,expiresAt:new Date(Date.now()+86400000).toISOString(),
      urgency:{mode:'transfer',branchName:'Филиал Павлодара',transfers:[{name:'SSD NVMe 2 ТБ',quantity:1}]} }})};
  }});
  await p.run('statusPromise');p.start();
  assert.equal(p.run('state.step'),'intake');
  assert.equal(p.run('form.hidden'),false);
  p.choose('Павлодар');p.choose('Для игр');
  assert.equal(p.run('form.hidden'),false);
  p.run('submit("Срочно нужен ПК для Cyberpunk 2077 в 2К, бюджет 1 100 000 ₸, CPU AMD")');
  await new Promise(setImmediate);
  p.choose('В рассрочку');
  for(let i=0;i<10&&p.run('busy');i++)await new Promise(setImmediate);
  assert.deepEqual(requests.map(({body})=>body.stage||'build'),['tasks','initial_build','build']);
  assert.equal(requests[2].body.budget,1100000);
  assert.equal(requests[2].body.partPreferences.gamingResolution,'1440p');
  assert.equal(requests[2].body.partPreferences.urgent,true);
  const markup=p.elements.get('#messages').children.map(element=>element.innerHTML).join('\n');
  assert.match(markup,/<div class="delivery-date-highlight"><span>Ориентир готовности<\/span><strong>25 ноября<\/strong>/);
  assert.match(markup,/Нужно привезти: SSD NVMe 2 ТБ/);
  assert.doesNotMatch(markup,/В каком разрешении|На какой бюджет|Какого производителя процессора/);
});

test('answers entered at the tasks step survive the single remaining budget prompt',()=>{
  const p=prototype();p.start();
  assert.equal(p.run('form.hidden'),true);
  p.choose('Алматы');p.choose('Для игр');
  p.run('submit("Fortnite в Full HD, процессор любой")');
  assert.equal(p.run('state.step'),'budget');
  p.run('submit("550000")');
  assert.equal(p.run('state.step'),'proposal');
  assert.equal(p.run('state.city'),'Алматы');
  assert.equal(p.run('state.partPreferences.gamingResolution'),'1080p');
  assert.equal(p.run('state.cpu'),'На усмотрение специалиста');
});

test('gaming editor lists 512 GB storage and preserves it through checkout validation for both engines',async()=>{
 const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
 const {calculateAiBuildResponse}=require('../tools/ai-build-service.cjs');
 const inventory=createBuildFixture().getBuildCandidates();
 const rows=inventory.filter((r,i)=>inventory.findIndex(x=>x.category===r.category)===i);
 const slot=rows.findIndex(r=>r.category==='Твердотельные диски (SSD)');
 const branch={code:'PAV',name:'OVER PAV',city:'Павлодар',active:true,kind:'branch',source_label:'OVER PAV'};
 const profile={city:branch.city,purpose:'Для игр',tasks:'CS2, Dota 2, Rust, Word, Excel',cpu:'AMD',budget:240000,graphicsPreference:null};
 const source={...profile,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString(),
  total:320800,readyDate:'2099-12-31',pickupOptions:[branch],parts:rows.map(({skuOver,category})=>({skuOver,category,quantity:1}))};
 const disk=structuredClone(rows[slot]);
 disk.skuOver=disk.product.skuOver='888';
 disk.product.name='SSD NVMe 512 GB';
 disk.component.facts.solidStateDriveSpecifications.value.capacityGB=512;
 disk.offer.price=25000;
 rows.push(disk);
 const data={getBuildCandidates:()=>rows,getBranches:()=>[branch],getOperations:()=>({branches:[branch],routes:[]}),getRulesVersion:()=>null};
 const base={sessionId:'a'.repeat(48),quoteDate:source.createdAt,variant:0,skus:source.parts.map(p=>p.skuOver),
  quantities:source.parts.map(()=>1)};
 for(const localCheckout of [true,false]){
  let staged;
  const deps={organizationId:1,loadData:async()=>data,chatService:{
    recordedCheckout:()=>({build:source,quotedOffers:[source],profile,localCheckout,
      partPreferences:{skus:{},ssdCapacityGB:1000}}),
    stageReplacement:(_id,_request,result)=>{staged=result;return {replacement:{id:'b'.repeat(48)}};}
  }};
  const catalog=await buildEditor('catalog',{...base,slot,query:'512',offset:0,compatibleOnly:true},deps);
  assert.ok(catalog.payload.items.some(i=>i.skuOver===disk.skuOver&&i.compatibility==='compatible'));
  const skus=base.skus.slice();skus[slot]=disk.skuOver;
  const edit=await buildEditor('check',{...base,skus},deps);
  assert.equal(edit.status,200,JSON.stringify(edit.payload));
  assert.ok(edit.payload.warnings.some(w=>w.includes('1 ТБ')));
  assert.equal(staged.build.manualEdit,true);
  const again=await calculateAiBuildResponse({...profile,budget:Math.ceil(staged.build.total),pickupBranch:branch.code,
    partPreferences:staged.partPreferences,buildEngine:localCheckout?'local':'ai',
    proposalParts:staged.build.parts.map(({skuOver,quantity})=>({skuOver,quantity}))},
    {...deps,initialData:data,referenceBuild:staged.build,checkoutOnly:true});
  assert.equal(again.status,200,JSON.stringify(again.payload).slice(0,300));
  assert.equal(again.payload.build.total,edit.payload.total);
 }
});
