const test=require('node:test');
const assert=require('node:assert/strict');
const {createChatService,callOpenAI,callCorelabAI,decodeResponse,loadConfig}=require('../tools/corelab-ai.cjs');
const {createServer}=require('../tools/preview-app.cjs');
const profile={city:'Другой город',purpose:'Для игр',tasks:'',budget:null,cpu:null};
const configuration=()=>({provider:'openai',model:'test-model',apiKey:'unit-test-key'});
const result=(changes={})=>({reply:'Уточните, в какие игры Вы играете?',tasksClear:false,profile:{...profile},
  action:{kind:'answer',platformSocket:null,changeRequest:null},...changes});

test('queue intake buttons bypass provider and do not wait for the dialogue interval',async()=>{
 const service=createChatService({config:configuration,provider:()=>assert.fail('unexpected AI call')});
 const body={stage:'tasks',message:'Без уточнений',profile,buildEngine:'ai',queuePolicy:'ai_required'};
 const start=await service.chat(body);
 for(const sessionId of [start.sessionId,undefined]){
  const next={...body,stage:'initial_build',sessionId,message:'AMD',selection:{cpu:'AMD',budget:500000}};
  assert.equal(service.isButtonTurn(next),true);
  const reply=await service.chat(next);
  assert.equal(reply.action.kind,'rebuild');
  assert.equal(reply.profile.budget,500000);
  assert.equal(service.isButtonTurn({...next,sessionId:reply.sessionId}),false);
 }
 assert.equal(service.isButtonTurn({...body,message:'Подбери ПК для игр'}),false);
});

test('a failed intake keeps the personal budget, original words and real selection queue',async()=>{
 const message='Сын скинул ПК за 850 тысяч. Он в раст играет, кс. Тысяч за 500 реально что-то взять?';
 const service=createChatService({config:configuration,provider:async()=>{
   throw Object.assign(Error(),{code:'ai_unavailable',reason:'ai_response_lost'});
 }});
 const body={stage:'tasks',message,profile,buildEngine:'ai',queuePolicy:'ai_required'};
 const reply=await service.chat(body);
 assert.equal(reply.dialogueIssue,'ai_response_lost');
 assert.equal(reply.profile.budget,500000);
 assert.equal(reply.profile.tasks,message);
 assert.equal(reply.tasksClear,true);
 assert.equal(reply.catalogFallback,undefined);
 const next=await service.chat({...body,stage:'initial_build',message:'AMD',sessionId:reply.sessionId,
   selection:{cpu:'AMD',budget:500000}});
 assert.equal(next.action.kind,'rebuild');
 assert.equal(next.profile.tasks,message);
 assert.equal(service.dialogueForBuild({...next.profile,sessionId:reply.sessionId})[0].text,message);
 await assert.rejects(service.chat({...body,message:'Сын показал ПК за 850 тысяч для Rust'}),{code:'ai_unavailable'});
});

test('gaming intake confirms the personal brief without offering integrated graphics',async()=>{
 const tasks='Компактный ПК для GTA V, приоритет — максимальная производительность';
 const confirmation='Подберу компактный игровой ПК для GTA V с приоритетом максимальной производительности.';
 for(const mode of ['preferred','not_required','required']){
  const service=createChatService({config:configuration,provider:async()=>result({
   reply:mode==='preferred'?confirmation:'Сравним варианты со встроенной и дискретной графикой.',
   tasksClear:true,profile:{...profile,tasks},action:{kind:'answer',platformSocket:null,changeRequest:null,
    rankBy:['deskArea'],workloadGpu:{mode,minVramGB:0,technology:null}}})});
  const response=await service.chat({stage:'tasks',profile,message:tasks});
  assert.deepEqual(service.prioritiesForBuild({...response.profile,sessionId:response.sessionId}),['deskArea']);
  assert.equal(response.partPreferences.workloadGpu.mode,'required');
  assert.match(response.reply,/компактн.*GTA V.*производительн/iu);
  assert.doesNotMatch(response.reply,/встроенн|дискретн/iu);
  if(mode==='preferred')assert.equal(response.reply,confirmation);
 }
});
test('daily dialogue quota hands a complete request to the catalog builder',async()=>{
 const service=createChatService({config:configuration,provider:async()=>{throw Object.assign(Error(),{code:'ai_daily_limit'});}});
 const selection={cpu:'AMD',budget:780000};
 const response=await service.chat({stage:'initial_build',buildEngine:'ai',profile:{...profile,tasks:'Cyberpunk 2077'},
   selection,message:'Подберите ПК'});
 assert.equal(response.catalogFallback,true);
 const request={...response.profile,sessionId:response.sessionId};
 assert.equal(service.dialogueForBuild(request)[0].text,'Подберите ПК');
 assert.deepEqual(service.dialogueForBuild({...request,budget:900000}),[]);
 assert.equal(response.action.kind,'rebuild');
 assert.equal(response.profile.budget,780000);
});

test('dialogue can look up a real catalog item and hand a requirement to the replacement builder',async()=>{
 let calls=0;
 const service=createChatService({config:configuration,catalogLookup:async(_,query)=>{
  assert.equal(query,'SSD 2 ТБ');
  return [{skuOver:'1234',name:'SSD 2048 GB',price:50000}];
 },provider:async(_,turns)=>{
  if(++calls===1)return result({action:{kind:'search_catalog',platformSocket:null,changeRequest:'SSD 2 ТБ'}});
  assert.equal(JSON.parse(turns.at(-1).content).catalogResults[0].skuOver,'1234');
  return result({action:{kind:'change_part',platformSocket:null,changeRequest:'Заменить на 1234'}});
 }});
 const response=await service.chat({stage:'discussion',message:'Хочу больше места на диске',profile});
 assert.equal(response.action.kind,'change_part');
 assert.equal(response.action.changeRequest,'Заменить на 1234');
});

test('discussion sends a bounded context for a large saved quote without losing its price or parts',async()=>{
 const id='a'.repeat(48);
 const verifiedBuild={total:497076,readyDate:'2026-11-28',
  parts:[{name:'SSD 1 ТБ',price:40000,category:'Твердотельные диски (SSD)',quantity:1}],
  variants:[{total:500000,caseOptions:'x'.repeat(25000)}]};
 const sessionStore={load:()=>new Map([[id,{profile,history:[],touched:Date.now(),verifiedBuild}]]),save(){}};
 const service=createChatService({sessionStore,config:configuration,provider:async(_,turns)=>{
  const {content}=turns.at(-1);
  assert.ok(content.length<=10000);
  const context=JSON.parse(content);
  assert.equal(context.verifiedBuild.parts[0].name,'SSD 1 ТБ');
  assert.equal(context.verifiedBuild.total,497076);
  assert.equal(context.verifiedBuild.variants[0].total,500000);
  return result();
 }});
 await service.chat({sessionId:id,stage:'discussion',message:'Что посоветуете изменить?'});
 assert.deepEqual(service.recordedBuild(id),verifiedBuild);
});

test('task intake preserves the stated budget in tenge when AI returns a different amount or currency',async()=>{
 const workProfile={...profile,purpose:'Для работы и творчества'};
 const service=createChatService({config:configuration,minInterval:0,provider:async()=>result({
  profile:{...workProfile,budget:30000},
  reply:'Понимаю, бюджет 30000 ₽ учту. Какие программы Вы используете?',
 })});
 const reply=await service.chat({stage:'tasks',profile:workProfile,message:'У меня 300к есть'});
 assert.equal(reply.profile.budget,300000);
 assert.match(reply.reply,/300\s000 ₸/u);
 assert.match(reply.reply,/Какие программы/u);
 assert.doesNotMatch(reply.reply,/₽|30000 |Учёл Ваши задачи: \./u);
});

test('declining questions starts a build without another dialogue call in every purpose',async()=>{
 for(const purpose of ['Для игр','Для офиса','Для работы и творчества']){
  const service=createChatService({config:configuration,minInterval:0,provider:async()=>assert.fail('dialogue must be skipped')});
  const declined=await service.chat({stage:'tasks',message:'Без вопроса, есть 500к',profile:{...profile,purpose}});
  assert.equal(declined.skippedTaskQuestions,true);
  assert.equal(declined.tasksClear,true);
  assert.equal(declined.profile.budget,500000);
  const selected={budget:500000,cpu:'На усмотрение специалиста'};
  const reply=await service.chat({stage:'initial_build',buildEngine:'ai',
   message:'Без вопроса, есть 500к',sessionId:declined.sessionId,selection:selected});
  assert.equal(reply.profile.purpose,purpose);
  assert.equal(reply.profile.budget,500000);
  assert.equal(reply.profile.tasks,'');
  assert.equal(reply.action.kind,'rebuild');
 }
});

test('structured budget re-entry after a catalogue refusal updates the AI session without a provider call',async()=>{
 const service=createChatService({config:configuration,minInterval:0,provider:async()=>assert.fail('dialogue must be skipped')});
 const first=await service.chat({stage:'initial_build',buildEngine:'ai',message:'Без уточнений',
  profile:{...profile,city:'Павлодар'},selection:{budget:111111,cpu:'На усмотрение специалиста'}});
 const retry={stage:'initial_build',buildEngine:'ai',message:'Без уточнений',sessionId:first.sessionId,
  selection:{budget:123456,cpu:first.profile.cpu}};
 await assert.rejects(service.chat(retry),error=>error.code==='invalid_request');
 assert.equal(service.recordBuildError(first.sessionId,first.profile,{error:'budget_too_low',priceFloor:175204}),true);
 const second=await service.chat(retry);
 assert.equal(second.profile.city,'Павлодар');
 assert.equal(second.profile.purpose,'Для игр');
 assert.equal(second.profile.cpu,first.profile.cpu);
 assert.equal(second.profile.budget,123456);
 assert.equal(second.action.kind,'rebuild');
 assert.equal(service.recordBuildError(second.sessionId,second.profile,{error:'budget_too_low',priceFloor:175204}),true);
 const third=await service.chat({...retry,selection:{...retry.selection,budget:650000}});
 assert.equal(third.profile.budget,650000);
});

test('a saved budget refusal from a legacy receipt is only returned for the same profile',()=>{
 const id='b'.repeat(48),request={...profile,budget:11111,cpu:'AMD',graphicsPreference:null};
 const stored={profile:request,touched:Date.now(),history:[],builderError:{code:'budget_too_low'},
  buildReceipts:{old:{result:{status:422,payload:{error:'budget_too_low',priceFloor:175204}}}}};
 const service=createChatService({config:configuration,sessionStore:{load:()=>new Map([[id,stored]]),save(){}}});
 assert.deepEqual(service.recordedBudgetIssue(id,request),{error:'budget_too_low',priceFloor:175204});
 assert.equal(service.recordedBudgetIssue(id,{...request,budget:650000}),null);
 assert.equal(service.recordBuildError(id,request,{error:'budget_too_low',priceFloor:180000}),true);
 assert.deepEqual(service.recordedBudgetIssue(id,request),{error:'budget_too_low',priceFloor:180000});
});
test('AI selection does not turn a dialogue suggestion into an unrequested platform constraint',async()=>{
 const service=createChatService({config:configuration,minInterval:0,provider:async(c,history)=>{
  const turn=JSON.parse(history.at(-1).content);
  return result({profile:turn.currentProfile,action:{kind:'answer',platformSocket:'AM5',changeRequest:null}});
 }});
 const reply=await service.chat({buildEngine:'ai',stage:'initial_build',message:'На усмотрение специалиста',
  profile:{city:'Алматы',purpose:'Для игр',tasks:'CS2',budget:650000,cpu:'На усмотрение специалиста'}});
 assert.equal(reply.profile.cpu,'На усмотрение специалиста');
 assert.equal(reply.partPreferences.platformPreference,undefined);
 service.recordBuild(reply.sessionId,reply.profile,{total:600000,parts:[{skuOver:'old',quantity:1}]});
 await service.chat({buildEngine:'ai',sessionId:reply.sessionId,stage:'discussion',message:'Бюджет 700000'});
 assert.equal(service.recordedBuild(reply.sessionId).parts[0].skuOver,'old');
});
test('AI discussion without a verified build does not silently start paid component selection',async()=>{
 let selections=0;
 const service=createChatService({config:configuration,minInterval:0,
  buildProvider:async()=>{selections++;return {ok:false};},provider:async(c,history)=>{
   const turn=JSON.parse(history.at(-1).content);
   return result({profile:turn.currentProfile});
  }});
 const first=await service.chat({buildEngine:'ai',stage:'initial_build',message:'AMD',profile:{
  city:'Алматы',purpose:'Для игр',tasks:'CS2',budget:650000,cpu:'AMD'}});
 await service.chat({buildEngine:'ai',stage:'discussion',sessionId:first.sessionId,message:'Что с предложением?'});
 assert.equal(selections,0);
});

test('structured workload survives omitted preferences, freezes during review and rebuilds when changed',async()=>{
  let workload={version:1,tasks:[{application:'photoshop',operation:'interactive',priority:'primary',complexity:'basic'}]};
  const service=createChatService({config:configuration,minInterval:0,provider:async(c,history)=>{
    const turn=JSON.parse(history.at(-1).content);
    return result({profile:turn.currentProfile,tasksClear:true,action:{kind:'answer',platformSocket:null,
      changeRequest:null,workloadProfile:workload}});
  }});
  const first=await service.chat({stage:'initial_build',message:'Photoshop',profile:{city:'Алматы',
    purpose:'Для работы и творчества',tasks:'Photoshop',budget:800000,cpu:'AMD'}});
  service.recordBuild(first.sessionId,first.profile,{total:700000,parts:[]});
  workload={version:1,tasks:[{application:'blender',operation:'gpu_render',priority:'primary',complexity:'heavy'}]};
  const review=await service.chat({stage:'build_review',sessionId:first.sessionId,message:'Готово'});
  assert.equal(review.partPreferences.workloadProfile.tasks[0].application,'photoshop');
  const change=await service.chat({stage:'discussion',sessionId:first.sessionId,message:'Теперь GPU-рендеринг Blender'});
  assert.equal(change.action.kind,'rebuild');
  assert.equal(change.partPreferences.workloadProfile.tasks[0].application,'blender');
});

test('creative and office resolution questions are not rewritten as gaming questions',async()=>{
  for(const purpose of ['Для работы и творчества','Для офиса']){
    const reply='В Photoshop Вы обрабатываете фото какого разрешения и сложности?';
    const service=createChatService({config:configuration,minInterval:0,provider:async(c,history)=>{
      const turn=JSON.parse(history.at(-1).content);
      return result({reply,profile:{...turn.currentProfile,tasks:'Photoshop'},
        action:{kind:'clarify',platformSocket:null,changeRequest:null}});
    }});
    const first=await service.chat({stage:'tasks',message:'фотошоп',profile:{...profile,purpose}});
    assert.equal(first.reply,reply);
    assert.equal(first.tasksClear,false);
    assert.equal(first.profile.purpose,purpose);
    const next=await service.chat({stage:'initial_build',message:'AMD',
      profile:{...profile,purpose,tasks:'Photoshop',budget:500000,cpu:'AMD'},partPreferences:{coolerType:null,skus:{},gamingResolution:'1440p'}});
    assert.equal(next.action.kind,'clarify');
    assert.equal(next.reply,reply);
  }
});

test('workload GPU requirements pass from AI into selection and cannot change during review',async()=>{
  let requirement={mode:'required',minVramGB:12,technology:'cuda'};
  const service=createChatService({config:configuration,minInterval:0,provider:async(c,history)=>{
    const turn=JSON.parse(history.at(-1).content);
    return result({profile:turn.currentProfile,tasksClear:true,action:{kind:'answer',platformSocket:null,
      changeRequest:null,workloadGpu:requirement}});
  }});
  const first=await service.chat({stage:'initial_build',message:'GPU рендеринг',profile:{
    city:'Алматы',purpose:'Для работы и творчества',tasks:'GPU рендеринг',budget:800000,cpu:'AMD'}});
  assert.deepEqual(first.partPreferences.workloadGpu,requirement);
  service.recordBuild(first.sessionId,{...first.profile,partPreferences:first.partPreferences},{total:750000,parts:[]});
  requirement={mode:'not_required',minVramGB:0,technology:null};
  const review=await service.chat({stage:'build_review',sessionId:first.sessionId,message:'Расчет готов',partPreferences:first.partPreferences});
  assert.equal(review.partPreferences.workloadGpu.mode,'required');
  const changed=await service.chat({stage:'discussion',sessionId:first.sessionId,message:'Теперь только Word',partPreferences:first.partPreferences});
  assert.equal(changed.partPreferences.workloadGpu.mode,'not_required');
  assert.equal(changed.action.kind,'rebuild');
});
test('missing configuration fails without external call',async()=>{
  await assert.rejects(callOpenAI({provider:'openai'},[],()=>{throw Error('must not call');}),{code:'ai_not_configured'});
  const service=createChatService({config:()=>({})});assert.equal(service.status().ready,false);
});

test('Mini App uses CoreLab settings without reading a local key file',async()=>{
  assert.deepEqual(loadConfig(),{provider:'corelab',organizationId:1});
  const oldBase=process.env.CORELAB_INTERNAL_API;
  const oldSecret=process.env.SESSION_SECRET;
  process.env.CORELAB_INTERNAL_API='http://backend:8000';
  process.env.SESSION_SECRET='unit-signing-secret';
  try{
    const output=await callCorelabAI({provider:'corelab',organizationId:3},[{role:'user',content:'test'}],async(url,options)=>{
      assert.equal(url,'http://backend:8000/api/v1/internal/ai/dialogue?organization_id=3');
      assert.equal(options.headers.Authorization,undefined);
      assert.equal(options.headers['X-CoreLab-AI-Auth'].length,64);
      const payload=JSON.parse(options.body);
      assert.ok(payload.instructions.includes('verifiedBuild'));
      assert.ok(payload.instructions.length<=12000,'instructions fit the backend limit');
      assert.equal(payload.input[0].content,'test');
      return {ok:true,json:async()=>result()};
    });
    assert.equal(output.reply,result().reply);
  }finally{
    if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;
    if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;
  }
});
test('consultation keeps dialogue context but does not leak into the new PC requirements',async()=>{
 const blank={city:null,purpose:null,tasks:'',budget:null,cpu:null};
 const service=createChatService({config:configuration,minInterval:0,provider:async(_,input)=>{
   if(input.length===1)return {...result(),intent:'repair',reply:'Уточните возможность выезда у менеджера.',profile:blank};
   assert.match(input[0].content,/гудит/);
   assert.ok(input.every(t=>!('consultation' in t)));
   return {...result(),intent:'build',tasksClear:true,reply:'Подберу офисный ПК.',profile:{...blank,
     city:'Алматы',purpose:'Для офиса',tasks:'Word',budget:250000}};
 }});
 const first=await service.chat({stage:'tasks',message:'Старый компьютер гудит. Есть выезд?',profile:blank});
 assert.equal(first.intent,'repair');
 const next=await service.chat({stage:'tasks',sessionId:first.sessionId,profile:blank,message:'Тогда новый для Word в Алматы до 250 тысяч'});
 assert.equal(next.profile.city,'Алматы');
 assert.equal(next.profile.budget,250000);
 const dialogue=service.dialogueForBuild({...next.profile,sessionId:next.sessionId});
 assert.match(JSON.stringify(dialogue),/Word/);
 assert.doesNotMatch(JSON.stringify(dialogue),/гудит/);
});

test('Responses adapter sends key only to fixed endpoint, schema and store:false',async()=>{
  const answer=await callOpenAI(configuration(),[{role:'user',content:'Игры'}],async(url,opts)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(opts.redirect,'error');
    assert.equal(opts.headers.Authorization,'Bearer unit-test-key');
    const body=JSON.parse(opts.body);assert.equal(body.store,false);assert.equal(body.text.format.strict,true);
    assert.deepEqual(body.reasoning,{effort:'medium'});
    assert.ok(body.instructions.includes('verifiedBuild'));
    assert.ok(body.instructions.length<=12000);
    return {ok:true,json:async()=>({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(result())}]}]})};
  });
  assert.equal(answer.tasksClear,false);
});

test('CoreLab quota and rate limits remain distinct without exposing provider details',async()=>{
  const oldBase=process.env.CORELAB_INTERNAL_API;
  const oldSecret=process.env.SESSION_SECRET;
  process.env.CORELAB_INTERNAL_API='http://backend:8000';
  process.env.SESSION_SECRET='unit-test-secret';
  try{
    for(const [status,code] of [[402,'ai_quota_exceeded'],[429,'ai_rate_limited'],[504,'ai_timeout']]){
      await assert.rejects(callCorelabAI({organizationId:1},[],async()=>({
        ok:false,status,json:()=>{throw Error('must not expose remote details');}
      })),{status,code});
    }
    for(const [code,expected] of [['ai_output_limit','ai_output_limit'],['ai_response_incomplete','ai_unavailable']]){
      await assert.rejects(callCorelabAI({organizationId:1},[],async()=>({
        ok:false,status:502,json:async()=>({detail:{code}})
      })),{status:502,code:expected});
    }
    for(const [code,interrupted,reason] of [
      ['ai_response_lost',false,'ai_response_lost'],['ai_upstream_unavailable',false,'ai_upstream_unavailable'],
      ['private exception text',true,'ai_connect_failed'],['private exception text',false,'ai_service_failed']
    ]){
      await assert.rejects(callCorelabAI({organizationId:1},[],async()=>({
        ok:false,status:502,headers:new Headers(interrupted?{'X-CoreLab-AI-Transport':'interrupted'}:{}),
        json:async()=>({detail:{code}})
      })),{status:502,code:'ai_unavailable',reason});
    }
    await assert.rejects(callCorelabAI({organizationId:1},[],async()=>{
      const error=new Error('private transport details');error.name='TimeoutError';throw error;
    }),{status:504,code:'ai_timeout'});
  }finally{
    if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;
    if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;
  }
});
test('provider errors never expose remote body',async()=>{
  await assert.rejects(callOpenAI(configuration(),[],async()=>({ok:false,status:401,json:()=>{throw Error('must not read error body');}})),{code:'ai_auth_failed'});
  await assert.rejects(callOpenAI(configuration(),[],async()=>({ok:false,status:429,json:()=>{throw Error('must not read error body');}})),{code:'ai_rate_limited',status:429});
});
test('refusal, incomplete and invalid structured output are rejected',()=>{
  assert.throws(()=>decodeResponse({status:'incomplete'}),{code:'ai_incomplete'});
  assert.throws(()=>decodeResponse({status:'completed',output:[{type:'message',content:[{type:'refusal'}]}]}),{code:'ai_refusal'});
  assert.throws(()=>decodeResponse({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'{}'}]}]}),{code:'ai_invalid_response'});
});
test('session retains context, accepts structured selection, never enables builds',async()=>{
  const calls=[];
  const service=createChatService({config:configuration,minInterval:0,provider:async(c,history)=>{
    calls.push(history);const turn=JSON.parse(history.at(-1).content);
    return result({tasksClear:true,profile:{...turn.currentProfile,tasks:'CS2'}});
  }});
  const first=await service.chat({stage:'tasks',message:'CS2',profile});
  assert.ok(first.sessionId);assert.equal(first.buildsReady,false);
  const next=await service.chat({stage:'discussion',sessionId:first.sessionId,message:'Подведите итог',selection:{budget:500000,cpu:'AMD'}});
  assert.equal(next.profile.budget,500000);assert.equal(next.profile.city,'Другой город');assert.equal(calls[1].length,3);
  const retry=await service.chat({stage:'discussion',sessionId:first.sessionId,message:'Подведите итог',selection:{budget:500000,cpu:'AMD'}});
  assert.equal(retry.profile.budget,500000);
  await assert.rejects(service.chat({stage:'discussion',sessionId:first.sessionId,message:'Ещё',selection:{budget:10,cpu:'Intel'}}),{code:'invalid_request'});
});
test('a resolution instruction without a question mark advances to real UI buttons',async()=>{
  for(const tasksClear of [true,false]){
    const service=createChatService({config:configuration,minInterval:0,provider:async()=>result({
      profile:{...profile,tasks:'Counter-Strike 2 и Dota 2'},tasksClear,
      reply:'Отлично: Counter-Strike 2 и Dota 2. Задачи понятны — теперь выберите желаемое разрешение экрана на кнопках ниже.',
      action:{kind:'clarify',platformSocket:null,changeRequest:null}})});
    const response=await service.chat({stage:'tasks',message:'Counter-Strike 2 и Dota 2',profile});
    assert.equal(response.tasksClear,true);
    assert.equal(response.action.kind,'answer');
    assert.doesNotMatch(response.reply,/кнопк|выберите|разрешени/iu);
  }
});

test('resolution is asked once by buttons even if the model repeats the question',async()=>{
  const service=createChatService({config:configuration,minInterval:0,provider:async(c,history)=>{
    const turn=JSON.parse(history.at(-1).content);
    return result({profile:{...turn.currentProfile,tasks:'CS2, PUBG'},tasksClear:false,
      reply:'В каком разрешении Вы планируете играть?',
      action:{kind:'clarify',platformSocket:null,changeRequest:null}});
  }});
  const first=await service.chat({stage:'tasks',message:'CS2, PUBG',profile});
  assert.equal(first.tasksClear,true);
  assert.doesNotMatch(first.reply,/в каком разрешении/i);
  const next=await service.chat({stage:'initial_build',sessionId:first.sessionId,message:'AMD',
    selection:{budget:990000,cpu:'AMD'},
    partPreferences:{coolerType:null,skus:{},gamingResolution:'1440p'}});
  assert.equal(next.action.kind,'rebuild');
  assert.doesNotMatch(next.reply,/в каком разрешении/i);
});
test('an explicit resolution change in discussion overrides the old button choice',async()=>{
  const service=createChatService({config:configuration,minInterval:0,provider:async(c,history)=>{
    const turn=JSON.parse(history.at(-1).content);
    return result({profile:turn.currentProfile,
      action:{kind:'answer',platformSocket:null,changeRequest:null}});
  }});
  const first=await service.chat({stage:'initial_build',message:'AMD',profile:{
    city:'Алматы',purpose:'Для игр',tasks:'Cyberpunk 2077',budget:900000,cpu:'AMD'},
    partPreferences:{coolerType:null,skus:{},gamingResolution:'1440p'}});
  const question=await service.chat({stage:'discussion',sessionId:first.sessionId,
    message:'Почему для 4K нужна другая видеокарта?',partPreferences:first.partPreferences});
  assert.equal(question.partPreferences.gamingResolution,'1440p');
  const changed=await service.chat({stage:'discussion',sessionId:first.sessionId,
    message:'Хочу играть в 4К вместо 2К',partPreferences:question.partPreferences});
  assert.equal(changed.partPreferences.gamingResolution,'4K');
  const final=await service.chat({stage:'discussion',sessionId:first.sessionId,
    message:'Перейти с 4К на 2К',partPreferences:changed.partPreferences});
  assert.equal(final.partPreferences.gamingResolution,'1440p');
  assert.equal(final.action.kind,'rebuild');
});
test('first build decision uses prior answers and review sees only a server-recorded build',async()=>{
  const turns=[];
  const service=createChatService({config:configuration,minInterval:0,provider:async(c,history)=>{
    const turn=JSON.parse(history.at(-1).content);turns.push(turn);
    return result({tasksClear:true,profile:{...turn.currentProfile,tasks:turn.stage==='tasks'?'CS2 и монтаж видео':turn.currentProfile.tasks},
      reply:turn.stage==='build_review'?'Сборка отвечает задачам клиента.':'Проверяю условия.'});
  }});
  const first=await service.chat({stage:'tasks',message:'CS2 и монтаж видео',profile:{
    city:'Павлодар',purpose:'Для работы и творчества',tasks:'',budget:null,cpu:null}});
  const planned=await service.chat({stage:'initial_build',sessionId:first.sessionId,message:'AMD',
    selection:{budget:1200000,cpu:'AMD'}});
  assert.equal(planned.action.kind,'rebuild');
  assert.equal(turns[1].currentProfile.tasks,'CS2 и монтаж видео');
  assert.equal(turns[1].currentProfile.city,'Павлодар');
  assert.equal(turns[1].currentProfile.budget,1200000);
  assert.equal(turns[1].verifiedBuild,null);
  await assert.rejects(service.chat({stage:'build_review',sessionId:first.sessionId,message:'Оцени сборку'}),{code:'no_verified_build'});
  const build={city:'Павлодар',budget:1200000,total:1100000,parts:[{category:'Процессоры',name:'Ryzen',skuOver:'trusted'}]};
  assert.equal(service.recordBuild(first.sessionId,{...planned.profile},build),true);
  const reviewed=await service.chat({stage:'build_review',sessionId:first.sessionId,message:'Оцени сборку'});
  assert.equal(turns.at(-1).verifiedBuild.parts[0].skuOver,'trusted');
  assert.equal(reviewed.action.kind,'answer');
  assert.equal(reviewed.reply,'Сборка отвечает задачам клиента.');
  assert.equal(service.recordBuild(first.sessionId,{...planned.profile,budget:1},{...build,total:1}),false);
});
test('AI platform recommendation constrains the first build without overriding the chosen CPU vendor',async()=>{
  const service=createChatService({config:configuration,minInterval:0,provider:async(c,history)=>{
    const turn=JSON.parse(history.at(-1).content);
    return result({profile:turn.currentProfile,action:{kind:'rebuild',platformSocket:'AM5',changeRequest:null}});
  }});
  const amd=await service.chat({stage:'initial_build',message:'AMD',profile:{
    city:'Алматы',purpose:'Для игр',tasks:'Игры',budget:1200000,cpu:'AMD'}});
  assert.equal(amd.partPreferences.platformPreference,'AM5');
  assert.equal(amd.profile.cpu,'AMD');
  const intel=await service.chat({stage:'initial_build',message:'Intel',profile:{
    city:'Алматы',purpose:'Для игр',tasks:'Игры',budget:1200000,cpu:'Intel'}});
  assert.equal(intel.partPreferences.platformPreference,undefined);
  assert.equal(intel.profile.cpu,'Intel');
});
test('builder rejection returns to the same AI session with verified build context',async()=>{
  const turns=[];
  const service=createChatService({config:configuration,minInterval:1500,provider:async(c,history)=>{
    const turn=JSON.parse(history.at(-1).content);turns.push(turn);
    return result({profile:turn.currentProfile,reply:'Уточните желаемый результат без артикула.'});
  }});
  const first=await service.chat({stage:'initial_build',message:'AMD',profile:{
    city:'Алматы',purpose:'Для игр',tasks:'Игры',budget:1200000,cpu:'AMD'}});
  const request={...first.profile};
  assert.equal(service.recordBuild(first.sessionId,request,{total:1100000,parts:[{skuOver:'current-cpu'}]}),true);
  assert.equal(service.recordBuildError(first.sessionId,{...request,changeRequest:'Замените процессор'},
    {error:'part_request_not_found'}),true);
  const feedback=await service.chat({stage:'build_feedback',sessionId:first.sessionId,message:'Хочу процессор мощнее'});
  assert.equal(turns.at(-1).builderError.code,'part_request_not_found');
  assert.equal(turns.at(-1).verifiedBuild,null);
  assert.equal(turns.at(-1).previousBuild.parts[0].skuOver,'current-cpu');
  assert.equal(feedback.action.kind,'answer');
  assert.equal(feedback.reply,'Уточните желаемый результат без артикула.');
});
test('failed followup does not append history or corrupt profile',async()=>{
  let fail=false;let seen;
  const service=createChatService({config:configuration,minInterval:0,provider:async(c,history)=>{seen=history;if(fail)throw Error('failure');return result();}});
  const first=await service.chat({stage:'tasks',message:'Игры',profile});fail=true;
  await assert.rejects(service.chat({stage:'tasks',message:'CS2',sessionId:first.sessionId}));fail=false;
  await service.chat({stage:'tasks',message:'CS2',sessionId:first.sessionId});assert.equal(seen.length,3);
});
test('discussion classifies first, then uses a server build and never trusts a client build payload',async()=>{
  let userTurn;let builtBudget;
  const service=createChatService({config:configuration,minInterval:0,buildProvider:p=>{builtBudget=p.budget;return {ok:true,build:{total:p.budget-1,parts:[{skuOver:'verified-sku',price:100}]}};},provider:async(c,history)=>{
    userTurn=JSON.parse(history.at(-1).content);return result();
  }});
  const first=await service.chat({stage:'tasks',message:'Игры',profile});
  const answer=await service.chat({stage:'discussion',sessionId:first.sessionId,message:'Сколько стоит?',selection:{budget:500000,cpu:'AMD'},build:{total:1,parts:[]}});
  assert.equal(userTurn.verifiedBuild,null);
  assert.equal(userTurn.currentProfile.budget,500000);
  assert.equal(builtBudget,500000);
  assert.match(answer.reply,/499\s?999/);
});

test('discussion recalculates with the selected part constraint',async()=>{
  let received;
  const service=createChatService({config:configuration,minInterval:0,
    buildProvider:p=>{received=p.partPreferences;return {ok:true,build:{parts:[]}};},
    provider:async(c,history)=>result({profile:JSON.parse(history.at(-1).content).currentProfile})});
  const first=await service.chat({stage:'tasks',message:'Офис',profile});
  await service.chat({stage:'discussion',sessionId:first.sessionId,message:'Проверь сборку',
    selection:{budget:500000,cpu:'AMD'},partPreferences:{coolerType:'air',skus:{}}});
  assert.deepEqual(received,{coolerType:'air',skus:{}});
});
test('structured customer selection overrides an inconsistent AI profile',async()=>{
  let builtBudget;
  const service=createChatService({config:configuration,minInterval:0,
    buildProvider:p=>{builtBudget=p.budget;return {ok:true,build:{budget:p.budget,total:p.budget-1,parts:[]}};},
    provider:async(c,input)=>{
      const turn=JSON.parse(input.at(-1).content);
      if(input.length===1)return result({profile:turn.currentProfile});
      assert.equal(turn.verifiedBuild,null);
      return {reply:'Старая сборка за 500 000 ₸ подходит.',tasksClear:true,
        profile:{...turn.currentProfile,budget:700000}};
    }});
  const first=await service.chat({stage:'tasks',message:'CS2',profile});
  const next=await service.chat({stage:'discussion',sessionId:first.sessionId,message:'Подведите итог',
    selection:{budget:500000,cpu:'AMD'}});
  assert.equal(builtBudget,500000);
  assert.equal(next.profile.budget,500000,'the explicit selector must stay authoritative on its turn');
  assert.doesNotMatch(next.reply,/Старая сборка|500 000/);
});

test('a later customer change suppresses stale build text until recalculation',async()=>{
  const service=createChatService({config:configuration,minInterval:0,
    buildProvider:p=>({ok:true,build:{budget:p.budget,total:p.budget-1,parts:[]}}),
    provider:async(c,input)=>{
      const turn=JSON.parse(input.at(-1).content);
      return {reply:'Подходит старая сборка за 500 000 ₸.',tasksClear:true,
        profile:input.length>3?{...turn.currentProfile,budget:700000}:turn.currentProfile};
    }});
  const first=await service.chat({stage:'tasks',message:'CS2',profile});
  await service.chat({stage:'discussion',sessionId:first.sessionId,message:'Начнём',selection:{budget:500000,cpu:'AMD'}});
  const changed=await service.chat({stage:'discussion',sessionId:first.sessionId,message:'Новый бюджет 700000'});
  assert.equal(changed.profile.budget,700000);
  assert.match(changed.reply,/Условия изменены/);
  assert.doesNotMatch(changed.reply,/500 000/);
});
test('AM5 request after a proposal skips the stale build and preserves the socket constraint',async()=>{
  let builds=0;
  const service=createChatService({config:configuration,minInterval:0,
    buildProvider:()=>{builds++;return {ok:true,build:{total:1100000,parts:[]}};},
    provider:async(c,input)=>({reply:'Хорошо',tasksClear:true,
      profile:JSON.parse(input.at(-1).content).currentProfile,
      action:{kind:input.at(-1).content.includes('AM5')?'rebuild':'answer',
        platformSocket:input.at(-1).content.includes('AM5')?'AM5':null,changeRequest:null}})});
  const first=await service.chat({stage:'tasks',message:'Игры',profile});
  await service.chat({stage:'discussion',sessionId:first.sessionId,message:'Покажите сборку',
    selection:{budget:1200000,cpu:'AMD'}});
  assert.equal(builds,1);
  const changed=await service.chat({stage:'discussion',sessionId:first.sessionId,message:'Замени старый AM4 на AM5',
    partPreferences:{coolerType:null,skus:{}}});
  assert.equal(builds,1);
  assert.equal(changed.profile.cpu,'AMD');
  assert.equal(changed.partPreferences.platformPreference,'AM5');
  assert.match(changed.reply,/Условия изменены/);
});
test('AI cannot describe a build when the server has no verified variant',async()=>{
  const service=createChatService({config:configuration,minInterval:0,
    buildProvider:()=>({ok:false,code:'no_verified_build'}),
    provider:async(c,input)=>({reply:'Готова сборка за 400 000 ₸ с RTX.',tasksClear:true,
      profile:JSON.parse(input.at(-1).content).currentProfile})});
  const first=await service.chat({stage:'tasks',message:'CS2',profile});
  const next=await service.chat({stage:'discussion',sessionId:first.sessionId,message:'Покажите сборку',
    selection:{budget:500000,cpu:'AMD'}});
  assert.match(next.reply,/нет полного проверенного варианта/);
  assert.doesNotMatch(next.reply,/RTX|400 000/);
});
test('AI cannot introduce fabricated parts, prices or performance into a verified reply',async()=>{
  const service=createChatService({config:configuration,minInterval:0,
    buildProvider:()=>({ok:true,build:{total:300000,parts:[{category:'Видеокарты',name:'RTX 5060'}]}}),
    provider:async(c,input)=>({reply:'RTX 5090 за 50 000 ₸ даст 300 FPS.',tasksClear:true,
      profile:JSON.parse(input.at(-1).content).currentProfile})});
  const first=await service.chat({stage:'tasks',message:'Игры',profile});
  const next=await service.chat({stage:'discussion',sessionId:first.sessionId,message:'Сколько стоит?',
    selection:{budget:500000,cpu:'AMD'}});
  assert.match(next.reply,/300\s?000 ₸/);
  assert.doesNotMatch(next.reply,/5090|50 000|FPS/);
});
test('an old verified build is absent from later model history',async()=>{
  let currentSku='old-sku';const inputs=[];
  const service=createChatService({config:configuration,minInterval:0,
    buildProvider:()=>({ok:true,build:{parts:[{skuOver:currentSku}],rulesVersion:currentSku}}),
    provider:async(c,input)=>{inputs.push(input);const turn=JSON.parse(input.at(-1).content);
      return result({profile:turn.currentProfile});}});
  const first=await service.chat({stage:'tasks',message:'Игры',profile});
  await service.chat({stage:'discussion',sessionId:first.sessionId,message:'Сборка',selection:{budget:500000,cpu:'AMD'}});
  currentSku='new-sku';
  await service.chat({stage:'discussion',sessionId:first.sessionId,message:'Пересчитай'});
  assert.equal(JSON.parse(inputs[2].at(-1).content).verifiedBuild,null);
  assert.ok(!JSON.stringify(inputs[2].slice(0,-1)).includes('old-sku'));
});
test('parallel requests and unknown session IDs are rejected',async()=>{
  let release;let count=0;
  const service=createChatService({config:configuration,minInterval:0,provider:async()=>{if(++count>1)await new Promise(resolve=>{release=resolve;});return result();}});
  const first=await service.chat({stage:'tasks',message:'Игры',profile});
  const running=service.chat({stage:'tasks',message:'CS2',sessionId:first.sessionId});
  await assert.rejects(service.chat({stage:'tasks',message:'Ещё',sessionId:first.sessionId}),{code:'request_in_progress'});
  release();await running;
  await assert.rejects(service.chat({stage:'tasks',message:'Ещё',sessionId:'missing'}),{code:'session_expired'});
});

test('startup status checks compact stock and never downloads the product feed',async()=>{
  const {createServer:createHttpServer}=require('node:http');
  const requests=[];
  const categories=['Процессоры','Материнские платы','Оперативная память','Блоки питания','Корпуса',
    'Твердотельные диски (SSD)','Кулеры для процессоров'];
  const stock=Object.fromEntries(categories.map(category=>[category,['Warehouse (2)']]));
  const branches=[
    {active:true,kind:'branch',code:'PAV',name:'OVER PAV',city:'Павлодар'},
    {active:true,kind:'supplier_warehouse',code:'SOURCE',source_label:'Warehouse',city:'Астана'}
  ];
  const operations={branches,routes:[{from_branch:'SOURCE',to_branch:'PAV',workdays:1}]};
  const backend=createHttpServer((req,res)=>{
    const url=new URL(req.url,'http://localhost');
    requests.push(url.pathname);
    res.setHeader('Content-Type','application/json');
    if(url.pathname.endsWith('/builder/availability')&&url.searchParams.get('summary')==='true')
      res.end(JSON.stringify({available:true,operations,stock}));
    else if(url.pathname.endsWith('/ai/status'))res.end(JSON.stringify({ready:true}));
    else{res.statusCode=400;res.end('{}');}
  });
  await new Promise(resolve=>backend.listen(0,'127.0.0.1',resolve));
  const prior={base:process.env.CORELAB_INTERNAL_API,secret:process.env.SESSION_SECRET};
  process.env.CORELAB_INTERNAL_API=`http://127.0.0.1:${backend.address().port}`;
  process.env.SESSION_SECRET='unit-test-status-key';
  const mini=createServer();
  await new Promise(resolve=>mini.listen(0,'127.0.0.1',resolve));
  try{
    const url=`http://127.0.0.1:${mini.address().port}/api/status`;
    const response=await fetch(url);
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{ready:true,buildsReady:false,builderAvailable:true,catalogLoaded:true,cities:['Павлодар'],calculationTracking:true});
    assert.deepEqual(requests.sort(),['/api/v1/internal/ai/status','/api/v1/internal/builder/availability']);
    operations.routes=[];
    const status=await (await fetch(url)).json();
    assert.equal(status.builderAvailable,false);
    assert.equal(status.ready,true);
  }finally{
    await Promise.all([mini,backend].map(server=>new Promise(resolve=>server.close(resolve))));
    if(prior.base===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=prior.base;
    if(prior.secret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=prior.secret;
  }
});

test('HTTP endpoint enforces same origin, JSON, size and server-only secrets',async()=>{
  const service=createChatService({config:configuration,provider:async()=>result()});
  const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
  const local=createBuildFixture();
  const server=createServer({chatService:service,buildDataProvider:async()=>local});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  try{
    const status=await (await fetch(base+'/api/status')).json();assert.deepEqual(status,{ready:true,buildsReady:false,builderAvailable:true,catalogLoaded:true,cities:[]});
    const index=await (await fetch(base)).text();
    assert.match(index,/<link rel="icon" type="image\/png" sizes="64x64" href="corelab-logo\.png\?v=over-chip">/);
    assert.match(index,/<img class="catalog-loading-icon" src="corelab-logo\.png\?v=over-chip"[^>]*fetchpriority="high">/);
    const favicon=await fetch(base+'/corelab-logo.png?v=over-chip');
    assert.equal(favicon.status,200);
    assert.match(favicon.headers.get('content-type'),/image\/png/);
    const icon=Buffer.from(await favicon.arrayBuffer());
    assert.deepEqual([...icon.subarray(0,8)],[137,80,78,71,13,10,26,10]);
    assert.deepEqual([icon.readUInt32BE(16),icon.readUInt32BE(20)],[64,64]);
    const catalogStatus=await (await fetch(base+'/api/catalog/status')).json();
    assert.equal(catalogStatus.catalogLoaded,true);assert.equal(catalogStatus.catalogSource,'test');
    assert.ok(catalogStatus.itemCount>0);assert.equal(catalogStatus.buildsReady,false);
    assert.equal(catalogStatus.buildEngineReady,true);
    assert.equal((await fetch(base+'/.secrets/corelab-ai.json')).status,404);
    assert.equal((await fetch(base+'/api/chat',{method:'POST',headers:{Origin:'https://evil.example','Content-Type':'application/json'},body:'{}'})).status,403);
    const headers={Origin:base,'Content-Type':'application/json'};
    assert.equal((await fetch(base+'/api/chat',{method:'POST',headers,body:'invalid'})).status,400);
    assert.equal((await fetch(base+'/api/chat',{method:'POST',headers,body:'x'.repeat(17000)})).status,413);
    const response=await fetch(base+'/api/chat',{method:'POST',headers,body:JSON.stringify({stage:'tasks',message:'Игры',profile})});
    assert.equal(response.status,200);const content=await response.text();assert.ok(!content.includes('unit-test-key'));assert.ok(content.includes('sessionId'));
    const buildResponse=await fetch(base+'/api/pc-build',{method:'POST',headers,body:JSON.stringify({city:'Алматы',purpose:'Для игр',budget:560000,cpu:'AMD',tasks:'CS2'})});
    assert.equal(buildResponse.status,200);const buildBody=await buildResponse.json();
    assert.ok(buildBody.build.total>0);assert.equal(buildBody.build.parts.some(part=>part.category==='Видеокарты'&&/RTX 50(60|70|80)/.test(part.name)),true);
    assert.ok(buildBody.build.parts.every(part=>!Object.hasOwn(part,'supplier')&&!Object.hasOwn(part,'stock')));
  }finally{await new Promise(resolve=>server.close(resolve));}
});

test('builder uses only provider products and fails closed when CoreLab is unavailable', async()=>{
  const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
  const local=createBuildFixture();
  const allowed=new Set(local.getBuildCandidates('Алматы').map(row=>row.skuOver));
  assert.ok(allowed.delete('1'));
  const filtered=createServer({buildDataProvider:async()=>({getBuildCandidates:city=>local.getBuildCandidates(city).filter(row=>allowed.has(row.skuOver)),status:()=>local.status()})});
  await new Promise(resolve=>filtered.listen(0,'127.0.0.1',resolve));
  const filteredBase=`http://127.0.0.1:${filtered.address().port}`;
  const body=JSON.stringify({city:'Алматы',purpose:'Для офиса',budget:560000,cpu:'Intel'});
  try{
    const response=await fetch(filteredBase+'/api/pc-build',{method:'POST',
      headers:{Origin:filteredBase,'Content-Type':'application/json'},body});
    assert.equal(response.status,422);
    assert.equal((await response.json()).error,'no_verified_build');
  }finally{await new Promise(resolve=>filtered.close(resolve));}
  const server=createServer({buildDataProvider:async()=>({getBuildCandidates:()=>[],status:()=>local.status()})});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  const headers={Origin:base,'Content-Type':'application/json'};
  try{
    const empty=await fetch(base+'/api/pc-build',{method:'POST',headers,body});
    assert.equal(empty.status,422);
    assert.equal((await empty.json()).error,'no_verified_build');
  }finally{await new Promise(resolve=>server.close(resolve));}
  const offline=createServer({buildDataProvider:async()=>{throw new Error('corelab_catalog_unavailable');}});
  await new Promise(resolve=>offline.listen(0,'127.0.0.1',resolve));
  const offlineBase=`http://127.0.0.1:${offline.address().port}`;
  try{
    const response=await fetch(offlineBase+'/api/pc-build',{method:'POST',headers:{...headers,Origin:offlineBase},body});
    assert.equal(response.status,503);
    assert.equal((await response.json()).error,'corelab_catalog_unavailable');
  }finally{await new Promise(resolve=>offline.close(resolve));}
});

test('CPU and budget buttons start the planner without another dialogue generation after tasks are understood',async()=>{
 let calls=0;
 const workload={version:1,tasks:[{application:'gaming',operation:'interactive',priority:'primary',complexity:'unknown'}]};
 const service=createChatService({config:configuration,minInterval:0,provider:async(c,history)=>{
  calls++;const turn=JSON.parse(history.at(-1).content);
  return result({reply:'Учёл игру.',tasksClear:true,profile:{...turn.currentProfile,tasks:'Cyberpunk 2077'},
    action:{kind:'answer',platformSocket:null,changeRequest:null,workloadProfile:workload,workloadGpu:{mode:'required',minVramGB:0,technology:null}}});
 }});
 const tasks=await service.chat({buildEngine:'ai',stage:'tasks',message:'Cyberpunk 2077',profile:{city:'Алматы',purpose:'Для игр',tasks:'',budget:null,cpu:null}});
 const selected=await service.chat({buildEngine:'ai',sessionId:tasks.sessionId,stage:'initial_build',message:'AMD',selection:{budget:1690000,cpu:'AMD'},partPreferences:tasks.partPreferences});
 assert.equal(calls,1);assert.equal(selected.action.kind,'rebuild');assert.equal(selected.profile.budget,1690000);
 assert.equal(selected.profile.cpu,'AMD');assert.equal(selected.partPreferences.platformPreference,undefined);
 assert.deepEqual(selected.partPreferences.workloadProfile,workload);
 await service.chat({buildEngine:'ai',sessionId:tasks.sessionId,stage:'discussion',message:'Объясни выбор'});
 assert.equal(calls,2);
});

test('a named comparison CPU survives the dialogue summary without pinning the processor',async()=>{
 const service=createChatService({config:configuration,minInterval:0,provider:async()=>result({
  reply:'Условия записаны.',tasksClear:true,profile:{...profile,tasks:'Cyberpunk 2077'}})});
 const first=await service.chat({stage:'tasks',profile,message:'Cyberpunk 2077. Сравните Ryzen 5 4500 с другими CPU.'});
 assert.match(first.profile.tasks,/CPU для сравнения: AMD Ryzen 5 4500/);
 assert.equal(first.profile.cpu,null);
 assert.equal(first.partPreferences.platformPreference,undefined);
});

test('office plus FM 2016: normalised dialogue preserves both tasks without imposing a dedicated GPU',async()=>{
 const office={...profile,purpose:'Для офиса'};
 for(const tasks of ['1С и игры, включая Football Manager 2016','Для 1С и игр, например Football Manager 2016.']){
  const service=createChatService({config:configuration,provider:async()=>result({
   tasksClear:true,profile:{...office,tasks},action:{kind:'answer',platformSocket:null,changeRequest:null,
    workloadGpu:{mode:'required',minVramGB:0,technology:null}}})});
  const response=await service.chat({stage:'tasks',profile:office,message:'для 1с и игр, типа fm2016'});
  assert.equal(response.partPreferences.workloadGpu.mode,'not_required');
  assert.deepEqual(response.partPreferences.workloadProfile.tasks.map(t=>t.application),['office','gaming']);
  assert.doesNotMatch(response.reply,/нужна дискретная/iu);
 }
});

test('224: explicit delivery city and base budget override an old selection and AI maximum',async()=>{
 const message='Здравствуйте! Я фотограф, работаю в основном в Lightroom и Photoshop. После свадьбы бывает по 2000–3000 фотографий, пока всё обработаешь, можно состариться 😅 Ещё начала снимать видео в 4К, хочу освоить монтаж. Муж иногда играет в танки и просит, чтобы ему тоже хватало. Компьютер будет стоять в спальне, поэтому желательно потише и без этой цветомузыки. Монитор у меня уже есть. Живём в Павлодаре. Рассчитывала тысяч на 550, но если будет ощутимая разница, могу ещё сотню добавить. Оплачивать буду сразу. Что посоветуете?';
 const prior={...profile,purpose:'Для работы и творчества',city:'Алматы'};
 const service=createChatService({config:configuration,minInterval:0,provider:async()=>result({
  profile:{...prior,budget:650000,tasks:message},tasksClear:true,reply:'Учёл пожелания.'})});
 const out=await service.chat({stage:'tasks',profile:prior,intakeCities:['Алматы','Павлодар'],message});
 assert.equal(out.profile.city,'Павлодар');
 assert.equal(out.profile.budget,550000);
 assert.equal(out.optionalBudget,650000);
 assert.equal(require('../app/build-intake.js').parseBuildIntake(message).gamingResolution,undefined);
});
