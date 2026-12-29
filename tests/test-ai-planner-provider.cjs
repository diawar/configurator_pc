const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {createPlannerProvider,fetchProviderAvailability}=require('../tools/ai-planner-provider.cjs');
test('wish audit retains photo input and gets a larger response budget than cooling selection',async t=>{
 const base=process.env.CORELAB_INTERNAL_API,secret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test';
 try{
  const sent=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
   if(url.includes('/ai/status'))return {ok:true,json:async()=>({ready:true,provider:'openai'})};
   sent.push(JSON.parse(options.body));return {ok:true,json:async()=>({})};
  });
  const provider=createPlannerProvider({organizationId:1,runId:crypto.randomUUID(),comparisonMode:true,
    cooldownStore:{remainingMs:()=>0}});
  const args={input:[{role:'user',content:'{}'}],instructions:'Review',schema:{}};
  const photos=['https://over-shop.kz/upload/case.png'];
  await provider({...args,photos,wishAudit:true});
  await provider(args);
  assert.deepEqual(sent.map(b=>b.mode),['audit_fast','planner_fast']);
  assert.deepEqual(sent.map(b=>b.build_stage),['audit','selection']);
  assert.deepEqual(sent[0].photos,photos);
 }finally{
  if(base===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=base;
  if(secret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=secret;
 }
});
test('final hybrid comparison with SSD guidance fits the dialogue instruction limit',()=>{
 const options=['primary','endurance'].map((id,i)=>({id,total:1000+i,parts:[{skuOver:id,quantity:1}]}));
 const first={hybrid:true,request:{customerWishes:'любые пожелания',budgetPolicy:'budget_target',budget:1500,variantCount:3},
   selectionOptions:{options},finalReview:options[0],comparisonRequirements:[
     {key:'r0',kind:'budget_target_value',optionIds:['endurance']}]};
 for(const auditCorrection of [null,{findings:['Compare the SSD premium.']}]){
   const wire=require('../tools/ai-selection-wire.cjs').selectionWire({...first,auditCorrection},{compactReasons:true});
   const instructions=wire.instructions+'\n'+require('../tools/storage-power-quality.cjs').guidance;
   assert.ok(instructions.length<=12000,`final comparison instructions: ${instructions.length}`);
   assert.match(instructions,/TBW/);
 }
});
test('Astana gaming build can send a near-budget shortlist and final comparison within the API limit',async()=>{
 const base=process.env.CORELAB_INTERNAL_API,secret=process.env.CORELAB_INTERNAL_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.CORELAB_INTERNAL_SECRET='test';
 try{
  const options=['initial','upgrade'].map((id,i)=>({id,total:2400000+i*900000,parts:[{skuOver:id,quantity:1}]}));
  const first={hybrid:true,request:{customerWishes:'стиль аниме',city:'Астана',purpose:'Для игр',budget:4000000,budgetPolicy:'budget_target',variantCount:3},
   directCatalog:{groups:[{category:'Видеокарты',items:[{skuOver:'gpu-1'},{skuOver:'gpu-2'}]}]},
   selectionOptions:{options},coolingComparisons:{},comparisonRequirements:[{key:'value',kind:'budget_target_value',optionIds:['upgrade']}]};
  const provider=createPlannerProvider({organizationId:1,structuredCommands:true,serverFacts:true,fetcher:async(_url,{body})=>{
   const {instructions,schema}=JSON.parse(body);
   assert.ok([...instructions].length<=12000);
   assert.match(instructions,/Independent audit must accept/);
   if(schema.properties.action.enum.length===1&&schema.properties.action.enum[0]==='shortlist'){
    assert.match(instructions,/replacePool:true/);
    assert.doesNotMatch(instructions,/Преимущества этой сборки/);
    const nominations=Object.fromEntries(Object.entries(schema.properties.nominations.properties).map(([category,field])=>[category,field.items.enum||[]]));
    return {ok:true,json:async()=>({action:'shortlist',replacePool:true,skus:[],nominations})};
   }
   assert.match(instructions,/Преимущества этой сборки/);
   return {ok:true,json:async()=>({action:'choose',optionId:'initial',revisionOptionId:null,skus:[],limitations:[],
    summary:'Подбор под заданный бюджет.',requiredComparisons:{value:'Компромисс по фактическим характеристикам.'},
    comparisons:[{optionId:'upgrade',reason:'Сравнение комплектующих для игр.'}]})};
  }});
  const run=state=>provider({input:[{role:'user',content:JSON.stringify(state)}],selectionRecovery:true});
  const shortlist=await run({...first,nearBudgetChallenge:{pending:true,targetBudget:4000000}});
  assert.equal(shortlist.action,'shortlist');
  const review=await run({...first,finalReview:{...options[0],remainingBudget:1600000},auditCorrection:{findings:[]}});
  assert.equal(review.action,'review');
 }finally{
  if(base===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=base;
  if(secret===undefined)delete process.env.CORELAB_INTERNAL_SECRET;else process.env.CORELAB_INTERNAL_SECRET=secret;
 }
});
test('availability read can recover once from a network failure without retrying a generation POST',async()=>{
 let reads=0;
 const status=await fetchProviderAvailability(async(_url,options)=>{
  assert.equal(options.method,'GET');if(++reads===1)throw new TypeError('fetch failed');return {ok:true};
 },'http://internal/status',{headers:{}});
 assert.equal(status.ok,true);assert.equal(reads,2);
 reads=0;await assert.rejects(fetchProviderAvailability(async()=>{reads++;throw new TypeError('fetch failed');},'http://internal/status',{headers:{}}),/fetch failed/);
 assert.equal(reads,2);
 const base=process.env.CORELAB_INTERNAL_API,secret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test';let posts=0;
 try{
  const provider=createPlannerProvider({organizationId:1,retryRateLimitOnce:true,fetcher:async(_url,options)=>{
   assert.equal(options.method,'POST');assert.equal(options.headers.Connection,'close');posts++;throw new TypeError('fetch failed');
  }});
  await assert.rejects(provider({instructions:'test',schema:{},input:[]}),/fetch failed/);assert.equal(posts,1);
 }finally{if(base===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=base;if(secret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=secret;}
});
test('final comparisons with a large remainder or audit correction get reasoning while nominations stay fast',async()=>{
 const base=process.env.CORELAB_INTERNAL_API,secret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test';
 try{
  const parts=[{skuOver:'chosen',quantity:1}],other=[{skuOver:'other',quantity:1}];
  for(const [remaining,correction,expected]of [[430000,false,'planner_review'],[1000,true,'planner_review'],[1000,false,'planner_fast']]){
   const p=createPlannerProvider({organizationId:1,structuredCommands:true,serverFacts:true,openaiEffort:'low',fetcher:async(_url,options)=>{
    assert.equal(JSON.parse(options.body).mode,expected);
    return {ok:true,json:async()=>({action:'choose',optionId:'current',comparisons:[{optionId:'alternative',reason:'Реальный компромисс.'}],requiredComparisons:{},summary:'Сравнение итогового состава.',limitations:[]})};
   }});
   const action=await p({input:[{role:'user',content:JSON.stringify({request:{budget:1900000},directCatalog:{total:2},
    finalReview:{parts,remainingBudget:remaining},selectionOptions:{options:[{id:'current',parts},{id:'alternative',parts:other}]},...(correction?{auditCorrection:{findings:[]}}:{})})}]});
   assert.equal(action.action,'review');
  }
 }finally{if(base===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=base;if(secret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=secret;}
});
test('first choice reasons about material budget opportunities without slowing nominations',async()=>{
 const base=process.env.CORELAB_INTERNAL_API,secret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test';
 try{
  for(const [amount,hasOptions,expected]of [[89152,true,'planner_review'],[1875,true,'planner_fast'],[89152,false,'planner_fast'],[0,true,'planner_review']]){
   const provider=createPlannerProvider({organizationId:1,structuredCommands:true,serverFacts:true,openaiEffort:'low',fetcher:async(_url,options)=>{
    assert.equal(JSON.parse(options.body).mode,expected);
    return {ok:true,json:async()=>hasOptions?{action:'choose',optionId:'current',comparisons:[],requiredComparisons:{},summary:'Выбор.',limitations:[]}:
     {action:'shortlist',skus:['a','b'],reason:'Номинация.'}};
   }});
   await provider({input:[{role:'user',content:JSON.stringify({request:{budget:900000},directCatalog:{total:2},
    priceResourceComparisons:{columns:['extraCostKzt'],rows:[[amount]]},...(amount===0?{warningRepairComparisons:{rows:[{optionId:'current',alternativeId:'repair'}]}}:{}),
    ...(hasOptions?{selectionOptions:{options:[{id:'current',parts:[{skuOver:'a',quantity:1}]}]}}:{})})}]});
  }
 }finally{if(base===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=base;if(secret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=secret;}
});
test('simplified protocol leaves component choice to AI and removes manual fact paths from the wire',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test-secret';
 try{
  const p=createPlannerProvider({organizationId:1,structuredCommands:true,serverFacts:true,reasoningMode:'review',fetcher:async(url,o)=>{
   const b=JSON.parse(o.body),item=b.schema.properties.review.properties.comparisons.items;
   assert.equal(item.properties.evidence,undefined);assert.ok(!item.required.includes('evidence'));
   assert.ok(item.properties.changes);assert.ok(b.schema.properties.action.enum.includes('batch'));
   assert.match(b.instructions,/You choose SKUs/);assert.match(b.instructions,/independent auditor must accept/);
   assert.match(b.instructions,/Within budget, prefer 80 PLUS Bronze over Standard or unrated for identical builds/);
   assert.ok(b.instructions.length<4000);
   return {ok:true,json:async()=>({action:'details',queries:[],skus:['new'],parts:[],review:null})};
  }});
  await p({input:[{role:'user',content:'{"request":{"budget":100}}'},
   {role:'user',content:JSON.stringify({tool:'propose',result:{qualityReview:{requireEvidence:true,baseline:{parts:[],total:50}}}})}]});
 }finally{
  if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;
  if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;
 }
});
test('only an explicit interrupted-connection header yields a recoverable transport error',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test-secret';
 try{
  for(const interrupted of [false,true]){
   const p=createPlannerProvider({organizationId:1,fetcher:async()=>({ok:false,status:502,
    headers:{get:name=>name==='X-CoreLab-AI-Transport'&&interrupted?'interrupted':null},json:async()=>({})})});
   await assert.rejects(p({instructions:'x',schema:{},input:[]}),interrupted?/ai_transport_interrupted/:/ai_http_502/);
  }
 }finally{
  if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;
  if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;
 }
});
test('catalog discovery stays fast and comparison has a separate mode from deep repair and audit',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test-secret';const modes=[];
 try{
  const p=createPlannerProvider({organizationId:1,structuredCommands:true,reasoningMode:'review',fetcher:async(url,o)=>{
   modes.push(JSON.parse(o.body).mode);return {ok:true,json:async()=>({action:'details',queries:[],skus:['x'],parts:[]})};
  }});
  const initial=[{role:'user',content:JSON.stringify({request:{budget:100}})}];
  const review=[...initial,{role:'user',content:JSON.stringify({tool:'propose',result:{qualityReview:{requireEvidence:true,baseline:{parts:[],total:50}}}})}];
  await p({input:initial});await p({input:review});
  await p({input:[...review,{role:'user',content:JSON.stringify({tool:'details',result:{items:[]}})}]});
  await p({input:[...review,{role:'user',content:JSON.stringify({tool:'review',result:{error:'decision_audit_rejected',findings:[]}})}]});
  await p({input:[...review,{role:'user',content:JSON.stringify({tool:'review',result:{error:'decision_audit_rejected',findings:[]}})},
   {role:'user',content:JSON.stringify({tool:'details',result:{items:[]}})}]});
  const rejected=[...initial,{role:'user',content:JSON.stringify({tool:'propose',result:{ok:false,violations:[{code:'cooling_wiring'}]}})}];
  await p({input:rejected});
  await p({input:[...rejected,{role:'user',content:JSON.stringify({tool:'details',result:{items:[]}})}]});
  assert.deepEqual(modes,['dialogue','planner_review','planner_review','planner','planner','planner','planner']);
 }finally{
  if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;
  if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;
 }
});
test('decision audit retains its own schema and uses planner reasoning without tool decoding',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test-secret';
 try{
  const modes=[];
  const p=createPlannerProvider({organizationId:1,decisionAuditMode:true,fetcher:async(url,o)=>{
   const b=JSON.parse(o.body);modes.push(b.mode);assert.deepEqual(b.schema,{type:'object'});
   return {ok:true,json:async()=>({accepted:true,findings:[]})};
  }});
  for(const auditRecovery of [false,true])assert.equal((await p({auditRecovery,instructions:'audit',schema:{type:'object'},input:[]})).accepted,true);
  assert.deepEqual(modes,['planner','audit_recovery']);
 }finally{
  if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;
  if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;
 }
});
test('catalog-only required research is fast and cannot emit a final quality decision',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test-secret';
 const sent=[];
 try{
  const p=createPlannerProvider({organizationId:1,structuredCommands:true,reasoningMode:'review',fetcher:async(url,o)=>{
   sent.push(JSON.parse(o.body));return {ok:true,json:async()=>({action:'details',queries:[],skus:['new'],parts:[],review:null})};
  }});
  for(const readyForReview of [false,true])await p({input:[{role:'user',content:'{"request":{"budget":100}}'},
   {role:'user',content:JSON.stringify({tool:'propose',result:{qualityReview:{requireEvidence:true,baseline:{parts:[],total:50}}}})},
   {role:'user',content:JSON.stringify({reviewProgress:{readyForReview,pending:readyForReview?[]:[{category:'RAM'}]}})}]});
  assert.equal(sent[0].mode,'dialogue');assert.deepEqual(sent[0].schema.properties.action.enum,['batch','details']);
  assert.equal(sent[1].mode,'planner_review');assert.ok(sent[1].schema.properties.action.enum.includes('review'));
 }finally{
  if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;
  if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;
 }
});
test('review schema prevents model-name evidence and absent cross-GPU FPS comparisons',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test-secret';
 try{
  const p=createPlannerProvider({organizationId:1,structuredCommands:true,reasoningMode:'review',fetcher:async(url,o)=>{
   const body=JSON.parse(o.body),fields=body.schema.properties.review.properties.comparisons.items.properties.evidence.items.properties.field.enum;
   assert.ok(fields.includes('specifications.memoryGB'));assert.ok(!fields.includes('specifications.gpu'));
   assert.ok(!fields.includes('performance.gaming.referenceFps'));assert.ok(!fields.includes('specifications.memoryProfiles'));
   return {ok:true,json:async()=>({action:'details',queries:[],skus:['a'],parts:[],review:null})};
  }});
  await p({input:[{role:'user',content:'{"request":{"budget":100}}'},
   {role:'user',content:JSON.stringify({tool:'details',result:{items:[
    {skuOver:'a',category:'GPU',specifications:{gpu:'Model A',memoryGB:8},performance:{gaming:{referenceFps:43.5}}},
    {skuOver:'b',category:'GPU',specifications:{gpu:'Model B',memoryGB:6},performance:{gaming:null}}]}})},
   {role:'user',content:JSON.stringify({tool:'propose',result:{qualityReview:{requireEvidence:true,baseline:{parts:[],total:50}}}})}]});
 }finally{
  if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;
  if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;
 }
});
test('optional rate-limit recovery retries only one explicit short rejection',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test-secret';
 try{
  for(const status of [429,502]){
   let calls=0;
   const p=createPlannerProvider({organizationId:1,retryRateLimitOnce:true,rateLimitBackoffMs:0,fetcher:async()=>{
    calls++;return calls===1?{ok:false,status,headers:{get:()=> '0'},json:async()=>({})}:
      {ok:true,json:async()=>({action:'stop'})};
   }});
   const run=p({instructions:'x',schema:{},input:[{role:'user',content:'x'}]});
   if(status===429){assert.equal((await run).action,'stop');assert.equal(calls,2);}
   else {await assert.rejects(run,/ai_http_502/);assert.equal(calls,1);}
  }
  let attempts=0;
  const limited=createPlannerProvider({organizationId:1,retryRateLimitOnce:true,rateLimitBackoffMs:0,fetcher:async()=>{
   attempts++;return {ok:false,status:429,headers:{get:()=> '0'},json:async()=>({})};
  }});
  await assert.rejects(limited({instructions:'x',schema:{},input:[]}),/ai_http_429/);assert.equal(attempts,2);
 }finally{
  if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;
  if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;
 }
});
test('backend retry handling prevents a second retry loop',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test-secret';let calls=0;
 try{
  const p=createPlannerProvider({organizationId:1,retryRateLimitOnce:true,rateLimitBackoffMs:0,fetcher:async()=>{
   calls++;return {ok:false,status:429,headers:{get:name=>name==='Retry-After'?'0':name==='X-CoreLab-AI-Retry-Handled'?'1':null},json:async()=>({})};
  }});
  await assert.rejects(p({instructions:'x',schema:{},input:[]}),/ai_http_429/);assert.equal(calls,1);
 }finally{
  if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;
  if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;
 }
});
test('evidence review uses bounded structured instructions for every workload',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test-secret';
 try{
  for(const purpose of ['Для офиса','Для игр','Для работы и творчества']){
   const p=createPlannerProvider({organizationId:1,structuredCommands:true,fetcher:async(url,o)=>{
    const b=JSON.parse(o.body);assert.ok(b.instructions.length<=12000);assert.ok(Buffer.byteLength(o.body)<40000);
    assert.ok(b.schema.required.includes('review'));assert.deepEqual(b.schema.properties.action.enum,['batch','details','review']);
    assert.match(b.instructions,/not automatically published/);
    assert.match(b.instructions,/WHOLE-BUILD ALLOCATION/);
    assert.match(b.instructions,/Do not retain an avoidable/);
    assert.match(b.instructions,/reviewInvestigation/);
    return {ok:true,json:async()=>({action:'details',queries:[],skus:['alternative'],parts:[],review:null})};
   }});
   const result=await p({input:[{role:'user',content:JSON.stringify({request:{purpose,budget:650000},catalog:{}})},
    {role:'user',content:JSON.stringify({tool:'propose',result:{ok:true,qualityReview:{requireEvidence:true,baseline:{parts:[],total:100}}}})}]});
   assert.equal(result.action,'details');
  }
 }finally{
  if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;
  if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;
 }
});
test('provider signs exact body and rejects oversized input before payment',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test-secret';let calls=0;
 try{const p=createPlannerProvider({organizationId:7,fetcher:async(url,options)=>{calls++;assert.match(url,/organization_id=7$/);const digest=crypto.createHash('sha256').update(options.body).digest('hex');assert.equal(options.headers['X-CoreLab-AI-Auth'],crypto.createHmac('sha256','test-secret').update(`${options.headers['X-CoreLab-AI-Timestamp']}:7:${digest}`).digest('hex'));assert.ok(JSON.parse(options.body).input.every(t=>t.content.length<=10000));return {ok:true,json:async()=>({action:'stop'})};}});
 assert.equal((await p({instructions:'test',schema:{},input:[{role:'user',content:'a'.repeat(12000)}]})).action,'stop');await assert.rejects(p({instructions:'test',schema:{},input:[{role:'user',content:'я'.repeat(30000)}]}),/ai_context_limit/);assert.equal(calls,1);
 }finally{if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;}
});
test('spacing can be cancelled without sending another paid request',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test';let calls=0;
 try{const p=createPlannerProvider({organizationId:1,minIntervalMs:1000,fetcher:async()=>{calls++;return {ok:true,json:async()=>({})}}});const args={instructions:'x',schema:{},input:[{role:'user',content:'x'}]};await p(args);const c=new AbortController();const pending=p({...args,signal:c.signal});c.abort();await assert.rejects(pending);assert.equal(calls,1);}finally{if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;}
});
test('Kimi command adapter uses reasoning only after details and optional query fields',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test';const modes=[];
 try{const p=createPlannerProvider({organizationId:1,structuredCommands:'kimi',reasoningMode:'adaptive',fetcher:async(url,options)=>{const b=JSON.parse(options.body);modes.push(b.mode);assert.deepEqual(b.schema.properties.queries.items.required,[]);return {ok:true,json:async()=>({action:'stop',queries:[],skus:[],parts:[],explanation:''})}}});
 const base={instructions:'test',schema:{},input:[{role:'user',content:'{"request":{},"catalog":{}}'}]};await p(base);await p({...base,input:[...base.input,{role:'user',content:JSON.stringify({tool:'details',result:{items:Array.from({length:6},(_,i)=>({skuOver:String(i)}))}})}]});assert.deepEqual(modes,['dialogue','planner']);
 }finally{if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;}
});

test('complete category coverage never forbids searching for a feasible alternative',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test';const enums=[];
 try{const p=createPlannerProvider({organizationId:1,structuredCommands:'kimi',fetcher:async(url,o)=>{enums.push(JSON.parse(o.body).schema.properties.action.enum);return {ok:true,json:async()=>({action:'stop',queries:[],skus:[],parts:[],explanation:''})}}});const categories=['Процессоры','Материнские платы','Оперативная память','Твердотельные диски (SSD)','Блоки питания','Корпуса','Кулеры для процессоров'];const input=[{role:'user',content:'{"request":{"purpose":"Для офиса"}}'},{role:'user',content:JSON.stringify({tool:'details',result:{items:categories.map((category,i)=>({category,skuOver:String(i)}))}})}];await p({instructions:'',schema:{},input});await p({instructions:'',schema:{},input:[...input,{role:'user',content:JSON.stringify({tool:'propose',result:{ok:false,violations:[{code:'cooling_mismatch'}]}})}]});assert.deepEqual(enums[0],['batch','details','propose','stop']);assert.ok(enums[1].includes('batch'));await p({instructions:'',schema:{},input:[...input,{role:'user',content:JSON.stringify({tool:'propose',result:{ok:false,violations:[{code:'cooling_mismatch'}]}})},input[1]]});assert.ok(enums[2].includes('batch'));
 }finally{if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;}
});

test('search candidates move the model to inspection before more searches',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test';
 try{const p=createPlannerProvider({organizationId:1,structuredCommands:'kimi',fetcher:async(url,o)=>{assert.deepEqual(JSON.parse(o.body).schema.properties.action.enum,['details','stop']);return {ok:true,json:async()=>({action:'details',queries:[],skus:['001'],parts:[],explanation:''})}}});const r=await p({instructions:'',schema:{},input:[{role:'user',content:'{"request":{}}'},{role:'user',content:JSON.stringify({previouslySeenCandidates:{items:Array.from({length:8},(_,i)=>[String(i),'CPU',100,1,'Процессоры'])}})}]});assert.equal(r.action,'details');
 }finally{if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;}
});

test('empty repair search keeps search open instead of forcing stale candidate details',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test';
 const enums=[];
 try{
  const p=createPlannerProvider({organizationId:1,structuredCommands:'kimi',fetcher:async(url,o)=>{enums.push(JSON.parse(o.body).schema.properties.action.enum);return {ok:true,json:async()=>({action:'stop',queries:[],skus:[],parts:[],explanation:''})}}});
  const base=[{role:'user',content:JSON.stringify({request:{}})},{role:'user',content:JSON.stringify({tool:'propose',result:{ok:false}})},{role:'user',content:JSON.stringify({previouslySeenCandidates:{items:[['old','Board',100,1,'Материнские платы']]}})}];
  for(const total of [0,1])await p({instructions:'',schema:{},input:[...base,{role:'user',content:JSON.stringify({tool:'batch',result:{results:[{result:{total}}]}})}]});
  assert.ok(enums[0].includes('batch'));assert.deepEqual(enums[1],['details','stop']);
 }finally{if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;}
});

test('partial inspection leaves search available to fill missing component categories',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test';
 try{
 const p=createPlannerProvider({organizationId:1,structuredCommands:'kimi',fetcher:async(url,o)=>{assert.ok(JSON.parse(o.body).schema.properties.action.enum.includes('batch'));return {ok:true,json:async()=>({action:'stop',queries:[],skus:[],parts:[],explanation:''})}}});
 await p({instructions:'',schema:{},input:[{role:'user',content:JSON.stringify({request:{}})},{role:'user',content:JSON.stringify({tool:'details',result:{items:[{skuOver:'cpu',category:'Процессоры'}]}})},{role:'user',content:JSON.stringify({tool:'batch',result:{results:[{result:{total:2}}]}})}]});
 }finally{if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;}
});





test('two fruitful searches require inspection, while empty searches remain available',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test';
 const enums=[];
 try{
  const p=createPlannerProvider({organizationId:1,structuredCommands:true,fetcher:async(url,o)=>{enums.push(JSON.parse(o.body).schema.properties.action.enum);return {ok:true,json:async()=>({action:'stop',queries:[],skus:[],parts:[]})};}});
  const turn=data=>({role:'user',content:JSON.stringify(data)}),command={role:'assistant',content:JSON.stringify({action:'batch',arguments:'{"queries":[{}]}'})};
  const input=[turn({request:{}}),turn({tool:'details',result:{items:[{skuOver:'old'}]}}),command,command];
  for(const total of [1,0])await p({instructions:'',schema:{},input:[...input,turn({tool:'batch',result:{results:[{result:{total}}]}}),turn({previouslySeenCandidates:{items:[['new','item',10,1]]}})]});
  assert.deepEqual(enums[0],['details','propose','stop']);assert.ok(enums[1].includes('batch'));
 }finally{if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;}
});
test('fast OpenAI effort is explicit and leaves default mode intact',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test';const modes=[];
 try{
  for(const effort of ['low','medium'])await createPlannerProvider({organizationId:1,structuredCommands:true,openaiEffort:effort,fetcher:async(url,o)=>{modes.push(JSON.parse(o.body).mode);return {ok:true,json:async()=>({action:'stop',queries:[],skus:[],parts:[]})};}})({input:[{role:'user',content:'{"request":{}}'}]});
  assert.deepEqual(modes,['planner_fast','dialogue']);
  assert.throws(()=>createPlannerProvider({organizationId:1,openaiEffort:'low'}),/invalid_openai_effort/);
 }finally{if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;}
});
test('repair after a large audit rejection fits the actual HTTP request budget',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test-secret';
 try{
  const cards=Array.from({length:8},(_,i)=>({skuOver:'sku'+i,category:'category'+i,price:100,specifications:{socket:'AM4',recordedFeature:'Факт'.repeat(400)}}));
  const parts=cards.map(c=>({skuOver:c.skuOver,quantity:1,category:c.category,price:c.price}));
  const baseline={ok:true,parts,total:900,warnings:[]};
  const ref={scope:'card',skuOver:'sku0',field:'specifications.recordedFeature'};
  const findings=Array.from({length:5},()=>({severity:'blocking',code:'unsupported_claim',detail:'Нужны подтверждённые выводы. '.repeat(20),evidence:[ref,ref,ref,ref],
   resolvedEvidence:Array.from({length:4},()=>({reference:ref,value:'x'.repeat(1900)}))}));
  const investigation={ceiling:2000,baselineTotal:900,groups:Array.from({length:4},(_,g)=>({kind:'resources',category:'category'+g,baselineSku:'sku'+g,
   candidates:Array.from({length:6},(_,i)=>({skuOver:`option-${g}-${i}`,name:'Подтверждённый вариант комплекта памяти '.repeat(5),price:120,total:920,
    recordedResources:{capacityGB:32,speedMTs:3200,moduleCount:2,timings:'16-18-18'},resourceChanges:[{field:'specifications.capacityGB',before:16,after:32}],
    fundedBy:{category:'GPU',baselineSku:'gpu',skuOver:'cheaper-gpu',name:'Другая видеокарта '.repeat(6),saving:50},parts,warnings:[],removedWarnings:[]}))}))};
  const history=[{role:'user',content:JSON.stringify({request:{purpose:'Для игр',budget:2000},catalog:{metadata:'x'.repeat(5000)}})},
   {role:'user',content:JSON.stringify({tool:'details',result:{items:cards}})},
   {role:'user',content:JSON.stringify({tool:'propose',result:{...baseline,qualityReview:{baseline,requireEvidence:true}}})},
   {role:'user',content:JSON.stringify({reviewInvestigation:investigation})},
   {role:'user',content:JSON.stringify({tool:'review',result:{error:'decision_audit_rejected',findings}})}];
  let sent=false;
  const p=createPlannerProvider({organizationId:1,structuredCommands:true,reasoningMode:'review',fetcher:async(url,o)=>{
   sent=true;assert.ok(Buffer.byteLength(o.body)<40000);const b=JSON.parse(o.body);assert.equal(b.mode,'planner');
   const state=JSON.parse(b.input.map(t=>t.content).join('').slice(b.input[0].content.length));
   assert.equal(state.lastResult.result.findings.length,5);assert.ok(state.lastResult.result.findings.every(f=>f.severity==='blocking'));
   assert.equal(state.reviewInvestigation.groups.length,4);
   for(const group of state.reviewInvestigation.groups)assert.equal(group.candidates.length+(group.otherCandidates?.length||0),6);
   return {ok:true,json:async()=>({action:'details',queries:[],skus:['sku0'],parts:[],review:null})};
  }});
  await p({input:history});assert.equal(sent,true);
 }finally{
  if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;
  if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;
 }
});
test('direct catalog retains exact unit prices and removes separate search/read phases',async()=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test-secret';
 try{
  const items=Array.from({length:702},(_,i)=>({skuOver:String(i),price:12345+i,name:'Recorded model '+i,socket:'AM4'}));
  const p=createPlannerProvider({organizationId:1,structuredCommands:true,serverFacts:true,fetcher:async(url,o)=>{
   const b=JSON.parse(o.body);assert.equal(b.mode,'planner_review');
   assert.deepEqual(b.schema.properties.action.enum,['shortlist','minimum']);
   const joined=b.input.slice(0,-1).map(t=>t.content).join(''),packed=JSON.parse(joined).directCatalog.groups[0];
   const restored=packed.rows.map(row=>Object.fromEntries(packed.columns.map((key,i)=>[key,row[i]])));
   assert.deepEqual(restored,items);
   assert.ok(Buffer.byteLength(o.body)<=256000);
   return {ok:true,json:async()=>({action:'minimum',queries:[],skus:[],parts:[],review:null})};
  }});
  const action=await p({input:[{role:'user',content:JSON.stringify({request:{budget:457800},directCatalog:{groups:[{category:'Процессоры',items}]}})}]});
  assert.equal(action.action,'minimum');
 }finally{
  if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;
  if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;
 }
});

test('daily quota cannot trigger an automatic paid retry and keeps its specific cause',async()=>{
 const base=process.env.CORELAB_INTERNAL_API,secret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test';let calls=0;
 try{
  const provider=createPlannerProvider({organizationId:1,retryRateLimitOnce:true,rateLimitBackoffMs:0,fetcher:async()=>{
   calls++;return {ok:false,status:429,headers:{get:()=> '0'},json:async()=>({detail:{code:'ai_daily_limit'}})};
  }});
  await assert.rejects(provider({instructions:'x',schema:{},input:[]}),/ai_daily_limit/);
  assert.equal(calls,1);
 }finally{if(base===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=base;if(secret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=secret;}
});

test('factual repair sends a compact prose schema and reconstructs original compositions before re-audit',async()=>{
 const base=process.env.CORELAB_INTERNAL_API,secret=process.env.SESSION_SECRET;process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test';
 try{
  const parts=[{skuOver:'selected',quantity:2}],alternative=[{skuOver:'alternative',quantity:1}];
  const provider=createPlannerProvider({organizationId:1,structuredCommands:true,serverFacts:true,openaiEffort:'low',fetcher:async(url,options)=>{
   const body=JSON.parse(options.body);assert.equal(body.mode,'planner_fast');
   assert.deepEqual(body.schema.required,['summary','comparisonReasons','limitations']);
   return {ok:true,json:async()=>({summary:'64 ГБ вместо 32 ГБ.',comparisonReasons:{c0:'Альтернатива содержит 32 ГБ.'},limitations:[]})};
  }});
  const action=await provider({input:[{role:'user',content:JSON.stringify({request:{budget:1000},directCatalog:{total:2},auditCorrection:{narrativeRepair:{parts,comparisons:[{parts:alternative,reason:'old'}]}}})}]});
  assert.equal(action.action,'review');assert.deepEqual(JSON.parse(action.arguments).parts,parts);
  assert.deepEqual(JSON.parse(action.arguments).review.comparisons[0].parts,alternative);
 }finally{if(base===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=base;if(secret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=secret;}
});

test('confirmed output exhaustion is classified separately and never retried inside the HTTP provider',async()=>{
 const base=process.env.CORELAB_INTERNAL_API,secret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test';
 try{
  for(const [code,expected]of [['ai_response_lost','ai_response_lost'],['ai_output_limit','ai_output_limit'],['ai_response_incomplete','ai_http_502'],['unknown','ai_http_502']]){
   let posts=0;const p=createPlannerProvider({organizationId:1,decisionAuditMode:true,fetcher:async()=>{
    posts++;return {ok:false,status:502,headers:{get:()=>null},json:async()=>({detail:{code}})};
   }});
   await assert.rejects(p({instructions:'x',schema:{},input:[]}),new RegExp(expected));assert.equal(posts,1);
  }
 }finally{if(base===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=base;if(secret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=secret;}
});

test('oversized audit reaches transport with every original comparison and objection recoverable',async t=>{
 const oldBase=process.env.CORELAB_INTERNAL_API,oldSecret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test';
 t.after(()=>{
  if(oldBase===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=oldBase;
  if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;
 });
 const cards=Array.from({length:24},(_,i)=>({skuOver:String(i),specifications:{label:'Проверенная характеристика '.repeat(15)+i},price:21000+i}));
 const data={request:{budget:550000},previousAudits:[{code:'unjustified_tradeoff',detail:'обосновать переплату'}],
  evidenceIndex:{e0:['decision',null,'comparisons.0.reason']},literal:{$v:'v0'},
  decision:{comparisons:Array.from({length:25},(_,i)=>({cards,reason:'Причина '+i}))}};
 const content=JSON.stringify(data);
 assert.ok(Buffer.byteLength(content)>287681);
 let posts=0;
 const audit=createPlannerProvider({organizationId:1,decisionAuditMode:true,fetcher:async(_url,options)=>{
  posts++;assert.ok(Buffer.byteLength(options.body)<=256000);
  const wire=JSON.parse(options.body);assert.equal(wire.mode,'audit_recovery');
  const {audit,values,referenceField}=JSON.parse(wire.input.map(turn=>turn.content).join(''));
  function expand(node){
   if(!node||typeof node!=='object')return node;
   if(Object.hasOwn(node,referenceField))return expand(values[node[referenceField]]);
   if(Array.isArray(node))return node.map(expand);
   return Object.fromEntries(Object.entries(node).map(([k,v])=>[k,expand(v)]));
  }
  assert.deepEqual(expand(audit),data);
  return {ok:true,json:async()=>({accepted:false,findings:[]})};
 }});
 assert.equal((await audit({auditRecovery:true,instructions:'audit',schema:{},input:[{role:'user',content}]})).accepted,false);
 assert.equal(posts,1);
});

test('local selection schema errors are identified before the generation POST',async()=>{
 let posts=0;
 const p=createPlannerProvider({organizationId:1,structuredCommands:true,serverFacts:true,
  fetcher:async()=>{posts++;throw Error('unexpected_post');}});
 const first={request:{budget:2000000},directCatalog:{groups:[]},nearBudgetChallenge:{pending:true},
  selectionOptions:{options:[{id:'h1',parts:null}]}};
 const base=process.env.CORELAB_INTERNAL_API,secret=process.env.SESSION_SECRET;
 process.env.CORELAB_INTERNAL_API='http://internal';process.env.SESSION_SECRET='test';
 try{
  await assert.rejects(p({input:[{role:'user',content:JSON.stringify(first)}]}),e=>e.buildFailureStage==='selection_schema');
  assert.equal(posts,0);
 }finally{
  if(base===undefined)delete process.env.CORELAB_INTERNAL_API;else process.env.CORELAB_INTERNAL_API=base;
  if(secret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=secret;
 }
});
