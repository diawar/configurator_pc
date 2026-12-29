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
  assert.equal(nextBuildQuestion(parse('Word и 1С, 130 тысяч, Алматы')),'cpu');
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
