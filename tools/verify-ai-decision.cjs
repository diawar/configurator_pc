'use strict';
// Explicit --live enables paid provider calls. Successful commands can be replayed
// only against the identical input hash. Explicit --resume additionally ignores
// the countdown in the first turn; catalog, request, instructions and history
// must still match. No keys, sessions or customer PII are saved.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {calculateAiBuildResponse}=require('./ai-build-service.cjs');
const {buildDataFromCorelab}=require('./preview-app.cjs');
const {createPlannerProvider}=require('./ai-planner-provider.cjs');
function replayFingerprint(data,ignoreDeadline=false){
  if(!ignoreDeadline)return crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
  const normalized=structuredClone(data);
  if(normalized.input?.[0]?.content){const first=JSON.parse(normalized.input[0].content);delete first.remainingTimeSeconds;normalized.input[0].content=JSON.stringify(first);}
  return replayFingerprint(normalized);
}
async function main(){
  const args=process.argv.slice(2),option=name=>{const i=args.indexOf(name);return i<0?null:args[i+1];};
  if(!args.includes('--live')&&!option('--replay')&&!option('--resume'))throw Error('Use --live for paid verification or --replay/--resume DIRECTORY for saved commands.');
  if(option('--resume-through')&&(!option('--resume')||!Number.isSafeInteger(Number(option('--resume-through')))||Number(option('--resume-through'))<1))throw Error('Invalid --resume-through step');
  const directory=option('--output');if(!directory)throw Error('--output DIRECTORY is required');
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const save=(name,value)=>fs.writeFileSync(path.join(directory,name),JSON.stringify(value,null,2),{mode:0o600});
  const seed=option('--seed-report')?JSON.parse(fs.readFileSync(option('--seed-report'),'utf8')):null;
  const office=option('--scenario')==='office';
  const request=(option('--request-file')?JSON.parse(fs.readFileSync(option('--request-file'),'utf8')):seed?.scenario||seed?.request)||(office?{city:'Павлодар',purpose:'Для офиса',tasks:'Microsoft Word и 1С',budget:250000,cpu:'На усмотрение специалиста'}:
    {city:'Астана',purpose:'Для игр',tasks:'Counter-Strike 2 и Dota 2',budget:650000,cpu:'На усмотрение специалиста',partPreferences:{coolerType:null,skus:{},gamingResolution:'1080p'}});
  const parts=seed?.result?.payload?.build?.parts.map(({skuOver,quantity})=>({skuOver,quantity}));
  if(seed&&!parts?.length)throw Error('Seed report must contain an actual earlier build');
  let step=0,seedCommands=0,paid=0,replayed=0,diagnostic;
  const started=Date.now();save('request.json',request);
  const result=await calculateAiBuildResponse(request,{organizationId:1,loadData:()=>buildDataFromCorelab(1),
    onProgress:progress=>console.log(JSON.stringify({elapsedMs:Date.now()-started,...progress})),
    onDiagnostic:d=>{diagnostic=d;save('diagnostic.json',d);},providerFactory:options=>{
      const provider=createPlannerProvider(options);
      return async input=>{
        const stage=options.decisionAuditMode?'audit':'planner',number=String(++step).padStart(2,'0');
        const data={providerOptions:{organizationId:options.organizationId,structuredCommands:options.structuredCommands||false,
          serverFacts:options.serverFacts===true,
          reasoningMode:options.reasoningMode||'off',decisionAuditMode:options.decisionAuditMode||false,openaiEffort:options.openaiEffort||'medium'},
          instructions:input.instructions,schema:input.schema,input:input.input};
        const hash=replayFingerprint(data);
        save(number+'-input.json',{stage,hash,...data});
        let response,source;
        if(parts&&stage==='planner'&&seedCommands<1){
          source='earlier_ai_baseline';seedCommands++;
          response={action:'propose',arguments:JSON.stringify({parts}),explanation:''};
        }else{
          const savedDirectory=option('--replay')||option('--resume');
          const file=savedDirectory&&path.join(savedDirectory,number+'-response.json');
          const prior=file&&fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null;
          const inputFile=savedDirectory&&path.join(savedDirectory,number+'-input.json');
          const savedInput=option('--resume')&&inputFile&&fs.existsSync(inputFile)?JSON.parse(fs.readFileSync(inputFile,'utf8')):null;
          const priorData=savedInput&&Object.fromEntries(['providerOptions','instructions','schema','input'].map(k=>[k,savedInput[k]]));
          const replayThrough=option('--resume-through')?Number(option('--resume-through')):Infinity;
          const matches=step<=replayThrough&&(prior?.hash===hash||priorData&&replayFingerprint(priorData,true)===replayFingerprint(data,true));
          if(matches&&prior?.stage===stage){response=prior.response;replayed++;source=prior.hash===hash?'replay':'resume';}
          else{
            if(!args.includes('--live'))throw Error('replay_context_changed_or_missing');
            paid++;source='live';response=await provider(input);
          }
        }
        save(number+'-response.json',{stage,hash,source,response});
        console.log(JSON.stringify({step,stage,source,action:response.action,accepted:response.accepted}));
        return response;
      };
    }});
  const report={request,seedCommands,...(seed?{seedSource:option('--seed-report')}:{}),...(option('--resume')?{resumeSource:option('--resume')}:{}),providerInvocations:paid,replayedCommands:replayed,elapsedMs:Date.now()-started,diagnostic,result};
  save('result.json',report);
  console.log(JSON.stringify({status:result.status,total:result.payload.build?.total,error:result.payload.error,
    code:diagnostic?.code,providerError:diagnostic?.providerError,calls:diagnostic?.calls,providerInvocations:paid}));
  if(result.status!==200)process.exitCode=1;
}
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={replayFingerprint};
