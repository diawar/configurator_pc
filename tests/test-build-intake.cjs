'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {parseBuildIntake,nextBuildQuestion,skipsTaskQuestions,deliveryQuestion,resolveDeliveryDate,splitPartChanges}=require('../app/build-intake.js');
const {planUrgent}=require('../tools/urgent-build.cjs');
const {createChatService}=require('../tools/corelab-ai.cjs');

const cities=['Алматы','Павлодар','Астана'];
test('delivery choices are triggered by pickup questions, not unrelated conversation',()=>{
 assert.equal(deliveryQuestion('А можно сегодня?'),'today');
 assert.equal(deliveryQuestion('Успеете собрать завтра?'),'tomorrow');
 assert.equal(deliveryQuestion('Когда я смогу забрать компьютер?'),'dates');
 assert.equal(deliveryQuestion('Есть вариант быстрее?'),'dates');
 assert.equal(deliveryQuestion('Сегодня оплачу'),null);
 assert.equal(deliveryQuestion('Подберите SSD быстрее'),null);
 assert.equal(resolveDeliveryDate(deliveryQuestion('Будет готово к пятнице?'),'2026-11-26'),'2026-11-27');
 assert.equal(resolveDeliveryDate(deliveryQuestion('Соберёте за 3 дня?'),'2026-11-26'),'2026-11-29');
 assert.equal(resolveDeliveryDate(deliveryQuestion('Можно к 5 декабря?'),'2026-11-26'),'2026-12-05');
});
test('refusal in singular or plural skips optional intake steps and starts at the stated budget',()=>{
 for(const message of ['Без вопроса, есть 500к','Без вопросов. Есть 500к','Без разницы, есть 500к',
   'Бехз разницы как, есть 500к','Давайте сразу к расчёту, есть 500к','Просто посчитай под бюджет 500к','Игры не важны, есть 500к']){
  assert.ok(skipsTaskQuestions(message));
  assert.equal(nextBuildQuestion({city:'Алматы',purpose:'Для игр',skippedTaskQuestions:message,
   ...parseBuildIntake(message)}),'build');
 }
 assert.equal(skipsTaskQuestions('Без вопросника'),false);
});
test('a component price is scoped to the part while separate changes stay in the same request',()=>{
 assert.equal(parseBuildIntake('SSD до 35 тысяч').budget,undefined);
 assert.equal(parseBuildIntake('SSD до 35 тысяч, бюджет ПК 500к').budget,500000);
 assert.deepEqual(splitPartChanges('SSD 2 ТБ до 35 тысяч и 32 ГБ ОЗУ'),['SSD 2 ТБ до 35 тысяч','32 ГБ ОЗУ']);
});
const parse=text=>{
  const {gamingResolution,...profile}=parseBuildIntake(text,cities);
  return {...profile,partPreferences:{coolerType:null,skus:{},gamingResolution}};
};

test('budget recognition keeps the confirmed amount separate from gaming resolution',()=>{
 for(const [text,budget] of [
   ['Fortnite в 2k, бюджет 450к',450000],
   ['Fortnite в 2k бюджет 400–500к',500000],
   ['Fortnite в 2к, 400k-500k',500000],
   ['Fortnite в 2к бюджет от 400 000 до 500 000 ₸',500000],
   ['Fortnite в 2к, 0,4 — 0,5 млн',500000],
   ['Fortnite в 2к до 450к',450000],
   ['Fortnite в 2К, лимит до 450 тыс. тг',450000],
   ['Fortnite в 2К, не больше 450 000 ₸',450000],
   ['Fortnite в WQHD, 450.000 KZT',450000],
   ['Fortnite в 2560×1440, максимум 450,000 тенге',450000],
   ['Fortnite в 2К, бюджет ПК 1,25 млн ₸',1250000],
   ['Fortnite в 2К, бюджет компьютера 2 млн тенге',2000000],
   ['Fortnite в 2К, бюджет 1.200.000 ₸',1200000],
   ['Fortnite в 2К, 450 тыщ',450000],
   ['Fortnite в 2К, до 450 000',450000],
 ]){
  const parsed=parseBuildIntake(text);
  assert.equal(parsed.budget,budget,text);
  assert.equal(parsed.gamingResolution,'1440p',text);
 }
 assert.equal(parseBuildIntake('400–500к').budget,500000);
 for(const text of ['Fortnite в 2k–4k','SSD 30к–50к','120–240 FPS','бюджет 500–400к'])
  assert.equal(parseBuildIntake(text).budget,undefined,text);
 assert.equal(parseBuildIntake('Fortnite в 2k').budget,undefined);
 assert.equal(parseBuildIntake('Fortnite в 2k').gamingResolution,'1440p');
 assert.equal(parseBuildIntake('бюджет 2к').gamingResolution,undefined);
 assert.equal(parseBuildIntake('Fortnite в 2k, до 240 FPS').budget,undefined);
 assert.equal(parseBuildIntake('Fortnite в 2k, до 32 ГБ ОЗУ').budget,undefined);
 assert.equal(parseBuildIntake('Соберите до 26 декабря').budget,undefined);
 assert.equal(parseBuildIntake('SSD до 35 тысяч').budget,undefined);
});

test('conversational budget order and CPU indifference retain the detailed gaming request',()=>{
 const text='Салем, я из Алматы. Посоветуйте системник тысяч до 700 в рассрочку. Вечером в кс2 с друзьями гоняю, ещё хочу пройти Киберпанк 2077 и в Форзу Хорайзон 5 поиграть. Моник фулл хд уже есть, на ультрах не обязательно. Только ссд хотя бы на терабайт, а то вечно места нет. Интел или амд без разницы.';
 const intake=parseBuildIntake(text,cities);
 assert.equal(intake.city,'Алматы');
 assert.equal(intake.purpose,'Для игр');
 assert.equal(intake.budget,700000);
 assert.equal(intake.gamingResolution,'1080p');
 assert.equal(intake.cpu,'На усмотрение специалиста');
 assert.equal(skipsTaskQuestions(text),false);
 assert.equal(nextBuildQuestion({...intake,partPreferences:{gamingResolution:intake.gamingResolution}}),'build');
 const {intakeChoices,stripBuildBudgets}=require('../app/build-intake.js');
 assert.equal(intakeChoices(text).budgetPayment,'installment');
 assert.ok(!stripBuildBudgets(text,700000).includes('тысяч до 700'));
 assert.ok(stripBuildBudgets(text,700000).includes('2077'));
 const {analyzeGames}=require('../tools/game-context.cjs');
 assert.deepEqual(analyzeGames(text).titles.sort(),['Counter-Strike 2','Cyberpunk 2077','Forza Horizon 5']);
 for(const [s,amount] of [['тысяч 600',600000],['системник тыщ до 480',480000],
  ['от 400 тысяч до 600 тысяч',600000],['бюджет тыс. до 750',750000],['до 700',700],
  ['SSD тысяч до 60',undefined],['хочу до 144 FPS',undefined],['тысяч до 200 FPS',undefined],
  ['до 700 000 ₸',700000],['700',700]])assert.equal(parseBuildIntake(s).budget,amount,s);
});

test('the requested PC budget wins over a reference price regardless of order or size',()=>{
 const {stripBuildBudgets}=require('../app/build-intake.js');
 for(const [message,expected] of [
   ['Сын скинул ПК за 850 тысяч, тысяч за 500 реально взять?',500000],
   ['Тыщ за 500 что-то можно собрать? Сын скинул вариант за 850к.',500000],
   ['Видел за 320к, хочу уложиться в 550 тысяч',550000],
   ['Готов отдать 620к, в магазине предложили за 380к.',620000],
   ['За 850 тысяч дорого. Реально собрать за 500 тысяч?',500000],
   ['Вариант за 850 тысяч, бюджет на ПК 500к.',500000],
   ['Не за 850к, а за 500к',500000],
   ['SSD до 35 тысяч, на весь ПК до 500 тысяч',500000],
   ['Видеокарту до 150к, SSD до 35к',undefined],
   ['ПК с RTX 5060 тысяч за 500',500000],
   ['Предлагают за 850 тысяч. А за 500 000 реально собрать?',500000],
   ['Предложили 850 тысяч или 900 тысяч, мой бюджет 500 тысяч',500000],
   ['Могу только 500 тысяч, а сын просит за 850 тысяч',500000],
   ['Плачу 35к в месяц, нужна сборка тысяч за 480.',480000],
   ['Бюджет ПК 450к. 450 тысяч это потолок.',450000],
   ['Предложили вариант за 850к, а за 450–500к получится?',500000],
   ['ПК за 500к или за 850к?',undefined],
   ['500 или 850 тысяч?',undefined],
   ['500к, 850к',undefined],
   ['Показали за 850к, хочется дешевле',undefined],
   ['Отложил на SSD тысяч за 50',undefined],
 ])assert.equal(parseBuildIntake(message).budget,expected,message);
 const text='Сын скинул за 850 тысяч. Тысяч за 500 реально собрать?';
 assert.equal(stripBuildBudgets(text,500000),'Сын скинул за 850 тысяч.   реально собрать?');
});

test('the model can infer a relative limit or leave it open for the next question',async()=>{
 const profile={city:'Алматы',purpose:'Для игр',tasks:'',budget:null,cpu:null};
 const message='Друг собрал себе комп за 900 тысяч, говорит дешевле брать смысла нет. А мне только в танки гонять и иногда в доту. Реально за половину этой суммы собрать?';
 assert.equal(parseBuildIntake(message).budget,undefined);
 for(const budget of [450000,null]){
   const chat=createChatService({config:()=>({}),minInterval:0,provider:async()=>({
     profile:{...profile,tasks:'Танки и Dota 2',budget},tasksClear:true,reply:'Учёл игры.',
     action:{kind:'answer',platformSocket:null,changeRequest:null}
   })});
   const answer=await chat.chat({stage:'tasks',message,profile,buildEngine:'ai'});
   assert.equal(answer.profile.budget,budget);
   assert.doesNotMatch(answer.reply,/900/);
   assert.equal(nextBuildQuestion({...answer.profile,partPreferences:answer.partPreferences}),budget?'build':'budget');
 }
});

test('uncertain buying limits are clarified even if the model repeats a quoted price',async()=>{
 const profile={city:'Алматы',purpose:'Для игр',tasks:'CS2',budget:null,cpu:null,graphicsPreference:null};
 const chat=createChatService({config:()=>({}),minInterval:0,provider:async()=>({
   profile:{...profile,budget:850000},tasksClear:true,reply:'Бюджет 850 000 ₸.',
   action:{kind:'answer',platformSocket:null,changeRequest:null}
 })});
 const send=(message,sessionId)=>chat.chat({stage:'tasks',message,sessionId,profile,buildEngine:'ai'});
 const first=await send('Для CS2, 500к или 850к, пока не знаю');
 assert.equal(first.profile.budget,null);
 assert.doesNotMatch(first.reply,/850/);
 assert.equal(nextBuildQuestion({...first.profile,partPreferences:first.partPreferences}),'budget');
 const second=await send('Играю с друзьями',first.sessionId);
 assert.equal(second.profile.budget,null);
 const answer=await send('Давайте тысяч за 500',first.sessionId);
 assert.equal(answer.profile.budget,500000);
 const followup=await send('Сын показал ещё один за 850 тысяч',first.sessionId);
 assert.equal(followup.profile.budget,500000);
 assert.doesNotMatch(followup.reply,/850/);
});

test('a complete first description skips all fixed questions',()=>{
  const profile=parse('Срочно нужен ПК в Павлодаре для Cyberpunk 2077 в 2К. Бюджет до 1 100 000 ₸, процессор AMD.');
  assert.equal(profile.city,'Павлодар');
  assert.equal(profile.purpose,'Для игр');
  assert.equal(profile.budget,1100000);
  assert.equal(profile.cpu,'AMD');
  assert.equal(profile.urgent,true);
  assert.equal(profile.partPreferences.gamingResolution,'1440p');
  assert.equal(nextBuildQuestion(profile),'build');
});

test('partial input retains supplied answers and asks the missing ones',()=>{
  const profile=parse('Для Fortnite в Full HD в Алматы. Процессор на усмотрение специалиста.');
  assert.equal(nextBuildQuestion(profile),'budget');
  assert.equal(nextBuildQuestion({...profile,budget:550000}),'build');
  assert.equal(nextBuildQuestion(parse('Word и 1С, 130 тысяч, Алматы')),'build');
  assert.equal(nextBuildQuestion(parse('Premiere 2К в Павлодаре, бюджет 1,49 млн, Intel')),'build');
  assert.equal(nextBuildQuestion(parse('В Астане для GTA 5, на Ryzen и в 4К')),'budget');
  assert.equal(nextBuildQuestion(parse('В Алматы для GTA 5, бюджет 900k, процессор любой')),'resolution');
  assert.equal(nextBuildQuestion(parse('В Астане, для игр, Intel, 500 000 ₸')),'tasks');
  assert.equal(nextBuildQuestion(parse('В Алматы для игр Hogwarts Legacy в 2К, AMD, 800 000 ₸')),'build');
});

test('opening descriptions keep known choices even if the dialogue repeats a question',async()=>{
  const {urgent,...profile}=parse('Срочно в Павлодаре, CS2 в QHD, бюджет 550 000, Ryzen');
  const {partPreferences,...values}=profile;
  const chat=createChatService({minInterval:0,provider:async()=>({
    reply:'Какой бюджет Вы планируете?',tasksClear:true,
    profile:{...values,budget:null,cpu:null,city:'Астана',graphicsPreference:null},
    action:{kind:'clarify',changeRequest:null,platformSocket:null}
  })});
  const result=await chat.chat({stage:'initial_build',message:values.tasks,buildEngine:'ai',
    profile:{...values,graphicsPreference:null},partPreferences,
    selection:{budget:values.budget,cpu:values.cpu}});
  assert.equal(urgent,true);
  assert.equal(result.action.kind,'rebuild');
  assert.equal(result.profile.city,'Павлодар');
  assert.equal(result.profile.budget,550000);
  assert.equal(result.partPreferences.urgent,true);
});

test('transfer preference is based on arrival calendars and assembly date, not raw transit days',()=>{
  const branch={code:'PA',name:'Павлодар',city:'Павлодар',active:true,weekly_days_off:[]};
  const operations={assembly_workdays:1,branches:[branch,
    {code:'HOLIDAY',city:'Алматы',active:true,weekly_days_off:[],
      calendar_exceptions:[{date:'2026-11-21',working:false},{date:'2026-11-22',working:false},{date:'2026-11-23',working:false}]},
    {code:'FAST',city:'Астана',active:true,weekly_days_off:[]}],
    routes:[{from_branch:'HOLIDAY',to_branch:'PA',workdays:1},{from_branch:'FAST',to_branch:'PA',workdays:2}]};
  const data={getBranches:()=>[branch],getOperations:()=>operations,
    getBuildCandidates:()=>['HOLIDAY','FAST'].map((supplier,index)=>({
      skuOver:supplier,offer:{supplier,local:false,days:index+1}
    }))};
  const plan=planUrgent({data,branches:[branch],request:{city:branch.city},now:'2026-11-21T00:00:00Z',
    search: scoped=>scoped.getBuildCandidates(branch.city,branch.code)[0]});
  assert.equal(plan.mode,'transfer');
  assert.equal(plan.seed.skuOver,'FAST');
  assert.equal(plan.readyBy,'2026-11-24');
});

test('long brief keeps city and primary budget before a conditional top-up',async()=>{
 const message='Добрый день. Сыну 14 лет, хочет компьютер на день рождения. Сейчас играет в основном в Роблокс, Фортнайт и Майнкрафт с какими-то шейдерами, но говорит, что хочет попробовать и более серьёзные игры. Ещё начал интересоваться созданием 3D-моделей. Хочется взять с запасом года на четыре, чтобы через год опять ничего не покупать. Монитор уже есть, Samsung 165 герц, модель не помню. Сам он хочет белый компьютер, чтобы внутри всё светилось. Я бы хотел уложиться тысяч в 650, но если действительно есть за что доплатить, то до 750 потяну. Мы из Астаны, брать будем в рассрочку. Что посоветуете?';
 assert.equal(message.length,590);
 assert.equal(parseBuildIntake(message,cities).city,'Астана');
 assert.equal(parseBuildIntake(message,cities).budget,650000);
 assert.equal(parseBuildIntake('Нужен SSD тысяч в 60',cities).budget,undefined);
 const profile={city:'Астана',purpose:'Для игр',tasks:'Майнкрафт',budget:null,cpu:null,graphicsPreference:null};
 const chat=createChatService({config:()=>({}),minInterval:0,provider:async()=>({
   profile:{...profile,budget:750000},tasksClear:true,reply:'Бюджет 750 000 ₸.',
   action:{kind:'answer',platformSocket:null,changeRequest:null}
 })});
 const answer=await chat.chat({stage:'tasks',message,profile,buildEngine:'ai'});
 assert.equal(answer.profile.budget,650000);
 assert.equal(answer.optionalBudget,750000);
 assert.match(answer.reply,/650\s000/);
 assert.match(answer.reply,/до 750\s000/);
 const {conditionalCeiling}=require('../app/build-intake.js');
 for(const tail of ['но если надо, до 750 Гц','но не готов доплатить до 750','но если до 750 в месяц потяну','если доплатить до 600 потяну'])
   assert.equal(conditionalCeiling('тысяч в 650, '+tail,650000),undefined);
});
