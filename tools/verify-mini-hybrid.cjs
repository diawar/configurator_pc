'use strict';
// Read-only smoke test. Never constructs a network AI provider and never creates orders.
const assert=require('node:assert/strict'),tool=n=>require('./'+n+'.cjs');
const db=process.argv[2]?JSON.parse(require('fs').readFileSync(process.argv[2],'utf8')):null;
(async()=>{for(const [purpose,tasks,budget] of [['Для игр','Fortnite',550000],['Для офиса','Word и 1С',130000]]){
const city='Алматы',v=db?.byCity[city],data=db?{getBranches:()=>v.branches,getBuildCandidates:()=>v.rows,getRules:()=>db.rules,getRulesVersion:()=>db.rulesVersion,getOperations:()=>db.operations}:await tool('preview-app').buildDataFromCorelab(1);let diag,n=0;
const res=await tool('ai-build-service').calculateAiBuildResponse({purpose,tasks,budget,city,cpu:purpose==='Для игр'?'AMD':'На усмотрение специалиста'},{hybrid:true,organizationId:1,loadData:()=>data,onDiagnostic:d=>diag=d,providerFactory:o=>o.decisionAuditMode?async({input})=>{n++;const p=JSON.parse(input[0].content);return Object.fromEntries(p.disputes.map(x=>[x.id,{verdict:'justified',reason:'Проверка маршрута.'}]))}:async({input})=>{
const s=JSON.parse(input[0].content),opts=s.selectionOptions.options,w=tool('ai-selection-wire').selectionWire(s);
if(!s.finalReview)return w.decode({action:'choose',optionId:opts[0].id,comparisons:[],limitations:[],summary:''});
const id=s.finalComparisonFacts.optionId,req=s.comparisonRequirements;return w.decode({action:'choose',optionId:id,summary:'Проверка маршрута выбора и аудита.',comparisons:req.length<2?[{optionId:opts.find(o=>o.id!==id).id,reason:'Сравнение полных вариантов.'}]:[],limitations:[],requiredComparisons:Object.fromEntries(req.map(r=>[r.key,{optionId:r.optionIds[0],reason:'Сравнение по фактам каталога.'}]))});}});
const start=diag?.trace.find(t=>t.action==='hybrid_start');console.log(JSON.stringify({tasks,status:res.status,total:res.payload.build?.total,deficit:res.payload.build?.budgetDeficit,options:start?.options,auditStubs:n,plannerCalls:diag?.calls,code:diag?.code}));assert.equal(res.status,200);assert(start?.options>0&&start.options<=10);assert(n>0);}})().catch(e=>{console.error(e);process.exitCode=1});
