'use strict';
const {parentPort,workerData}=require('node:worker_threads');
const {buildDataFromCorelab,calculateLocalBuildResponse}=require('./preview-app.cjs');
const {setPopularGames}=require('./game-context.cjs');
const {setBenchmarkData}=require('./performance-evidence.cjs');
const {withIntercityBuild}=require('./organization-logistics.cjs');

const crypto=require('node:crypto');
const runId=workerData.traceId||crypto.randomUUID();
const restoringSavedOffers=Boolean(workerData.restoreOffers?.length);
async function recordRun(status){
  if(restoringSavedOffers)return;
  const org=workerData.organizationId;
  const body=JSON.stringify({run_id:runId,status,budget:workerData.body.budget});
  const timestamp=String(Math.floor(Date.now()/1000));
  const digest=crypto.createHash('sha256').update(body).digest('hex');
  const auth=crypto.createHmac('sha256',process.env.CORELAB_INTERNAL_SECRET||process.env.SESSION_SECRET).update(timestamp+':'+org+':'+digest).digest('hex');
  // A CPU-bound search can outlive an idle socket to the backend.
  const response=await fetch(process.env.CORELAB_INTERNAL_API+'/api/v1/internal/ai/build-run?organization_id='+org,{
    method:'POST',body,signal:AbortSignal.timeout(5000),headers:{Connection:'close','Content-Type':'application/json','X-CoreLab-AI-Timestamp':timestamp,'X-CoreLab-AI-Auth':auth}});
  if(!response.ok)throw Error('build_accounting_unavailable');
}

const stages={catalogLoadMs:0,prepareMs:0,replayMs:0,replayedSteps:0,finalValidationMs:0};
const logStages=()=>console.info(JSON.stringify({event:'build_stage_timings',traceId:runId,attempt:workerData.attempt,...stages}));
let phase='accounting';
const logWorkerError=(error,event='build_worker_error')=>console.warn(JSON.stringify({event,traceId:runId,phase,type:error?.name,
  cause:error?.cause?.name,httpStatus:error?.cause?.status,
  code:[error?.cause?.cause?.code,error?.cause?.code,error?.code,error?.message].find(s=>/^[a-zA-Z_]{2,60}$/.test(s||'')),
  frames:String(error?.stack||'').match(/[A-Za-z0-9_-]+\.cjs:\d+:\d+/g)?.slice(0,4)}));

(async()=>{
  await recordRun('started');
  setPopularGames(workerData.popularGames);
  if(workerData.benchmarkData)setBenchmarkData(workerData.benchmarkData);
  async function loadData(catalogSnapshot=false){
    const start=performance.now();
    // The full catalogue can take longer than a lightweight API request.
    try{return await buildDataFromCorelab(workerData.organizationId,{timeoutMs:30000,closeConnection:true,catalogSnapshot});}
    finally{stages.catalogLoadMs+=performance.now()-start;}
  }
  phase='catalog';
  const catalog=await loadData(true);
  phase='selection';
  const progress=event=>parentPort.postMessage({type:'progress',...event});
  const output=await withIntercityBuild(workerData.body,catalog,workerData.organizationId,(body,initialData,scope)=>{
    progress({type:'progress',phase:'inventory',candidates:initialData.getBuildCandidates(body.city,body.pickupBranch).length});
    if(body.buildEngine==='local')return calculateLocalBuildResponse(body,initialData,progress,workerData.organizationId,
      scope?async()=>scope(await loadData()):loadData,workerData.referenceBuild);
    return require('./ai-build-service.cjs').calculateAiBuildResponse(body,{
      catalogRecoveryIssue:workerData.catalogRecoveryIssue,
      callsUsed:workerData.callsUsed,onCall:()=>parentPort.postMessage({type:'build_call'}),
      hybrid:process.env.MINI_APP_HYBRID!=='0',runId,organizationId:workerData.organizationId,
      loadData:scope?async()=>scope(await loadData()):loadData,stages,preparedStart:workerData.preparedStart,
      onPreparedStart:workerData.canSaveStart?start=>parentPort.postMessage({type:'prepared_start',start}):null,
      initialRepair:workerData.initialRepair,onRepair:workerData.canCheckpoint?start=>parentPort.postMessage({type:'repair_start',start}):null,checkpoint:workerData.checkpoint||[],onCheckpoint:workerData.canCheckpoint?steps=>parentPort.postMessage({type:'checkpoint',steps}):null,
      initialData,restoreOffers:workerData.restoreOffers,referenceBuild:workerData.referenceBuild,onProgress:progress,
      // Emit before CPU-bound work. A hard worker timeout cannot flush final timings.
      onSearchStage:stage=>{phase=stage;console.info(JSON.stringify({event:'build_search_stage',traceId:runId,phase}));},
      onDiagnostic:report=>console.info(JSON.stringify({event:'ai_build_result',traceId:runId,attempt:workerData.attempt,organizationId:workerData.organizationId,...report})),
      onCoolingDiagnostic:report=>console.info(JSON.stringify({event:'build_cooling_review',traceId:runId,attempt:workerData.attempt,...report}))});
  });
  if(output.payload?.calculationIssue)console.warn(JSON.stringify({event:'build_calculation_issue',traceId:runId,
    organizationId:workerData.organizationId,...output.payload.calculationIssue,status:output.status}));
  await recordRun(output.status===200?'completed':'failed').catch(error=>logWorkerError(error,'build_completion_log_error'));
  logStages();
  parentPort.postMessage({type:'result',...output});
})().catch(async error=>{
  logWorkerError(error);
  await recordRun("failed").catch(()=>{});
  logStages();
  const catalog=error?.message==='corelab_catalog_unavailable';
  const reason=catalog?'corelab_catalog_unavailable':phase==='accounting'?'build_accounting_unavailable':
    error instanceof TypeError?'build_type_error':error instanceof ReferenceError?'build_reference_error':'build_worker_failed';
  const stage=catalog?'catalog':['accounting','audit','wish_audit','finalization','resource_review','recovery'].includes(phase)?phase:'selection';
  parentPort.postMessage({type:'result',status:503,payload:{
    error:error?.message==='request_too_large'?'request_too_large':catalog?reason:'build_worker_failed',
    calculationIssue:{reason,phase:stage}}});
});
