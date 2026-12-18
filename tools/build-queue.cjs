'use strict';
const {Worker}=require('node:worker_threads');
const path=require('node:path');

// Reserve one worker for catalog builds within the shared process limit.
function createBuildQueue({concurrency=2,maxPending=8,timeoutMs=540000,
  workerFactory=data=>new Worker(path.join(__dirname,'build-worker.cjs'),{workerData:data})}={}){
  let activeAi=0,closed=false;
  const pending=[],running=new Set();
  const aiLimit=concurrency>1?concurrency-1:concurrency;
  const pendingAiLimit=concurrency>1&&maxPending>1?maxPending-1:maxPending;
  const canStart=local=>running.size<concurrency&&(local||activeAi<aiLimit);
  const error=code=>Object.assign(new Error(code),{code});
  function pump(){
    while(!closed&&running.size<concurrency){
      const index=pending.findIndex(job=>canStart(job.local));
      if(index<0)break;
      const [job]=pending.splice(index,1);
      running.add(job);job.startedAt=Date.now();
      job.timer=setTimeout(()=>void job.finish(error('build_timeout')),timeoutMs);
      job.hardTimer=setTimeout(()=>void job.finish(error('build_timeout')),timeoutMs*2);
      if(!job.local)activeAi++;
      try{
        job.worker=workerFactory(job.data);
        job.worker.on('message',event=>{
          if(job.finished)return;
          if(event.type==='result')void job.finish(null,{status:event.status,payload:event.payload});
          else if(event.type==='build_call'){try{job.onCall?.();}catch{void job.finish(error('build_failed'));}}
          else if(event.type==='prepared_start'){job.onPreparedStart?.(event.start);}
          else if(event.type==='repair_start'){
            try{job.onRepair?.(event.start);}catch{void job.finish(error('build_failed'));}
          }else if(event.type==='checkpoint'){
            try{job.onCheckpoint?.(event.steps);}catch{void job.finish(error('build_failed'));}
          }
          else {
            if(event.type==='progress'&&Number.isInteger(event.step)&&event.step>(job.lastStep||0)){
              job.lastStep=event.step;job.timer.refresh();
            }
            job.onProgress?.(event);
          }
        });
        job.worker.on('error',()=>void job.finish(error('build_failed')));
        job.worker.on('exit',()=>{if(!job.finished)void job.finish(error('build_failed'));});
      }catch{void job.finish(error('build_failed'));}
    }
  }
  function run(data,{signal,onProgress,onTiming,onCall,onCheckpoint,onRepair,onPreparedStart}={}){
    if(closed)return Promise.reject(error('build_unavailable'));
    if(signal?.aborted)return Promise.reject(error('build_cancelled'));
    const local=data.body?.buildEngine==='local';
    if(!canStart(local)&&(pending.length>=maxPending||
      (!local&&pending.filter(job=>!job.local).length>=pendingAiLimit)))return Promise.reject(error('build_queue_full'));
    return new Promise((resolve,reject)=>{
      const job={data,local,onCall,onPreparedStart,onProgress,onTiming,onCheckpoint,onRepair,enqueuedAt:Date.now(),finished:false,worker:null};
      const abort=()=>void job.finish(error('build_cancelled'));
      job.finish=async(err,result)=>{
        if(job.finished)return;
        job.finished=true;clearTimeout(job.timer);clearTimeout(job.hardTimer);signal?.removeEventListener('abort',abort);
        const index=pending.indexOf(job);if(index>=0)pending.splice(index,1);
        // Do not release the slot while a CPU-bound worker is still alive.
        try{if(job.worker)await job.worker.terminate();}catch{}
        if(running.delete(job)&&!job.local)activeAi--;
        const finishedAt=Date.now(),startedAt=job.startedAt??finishedAt;
        try{job.onTiming?.({queueWaitMs:startedAt-job.enqueuedAt,workerMs:finishedAt-startedAt,totalMs:finishedAt-job.enqueuedAt});}catch{}
        if(err)reject(err);else resolve(result);
        pump();
      };
      signal?.addEventListener('abort',abort,{once:true});
      pending.push(job);pump();
    });
  }
  function close(){closed=true;return Promise.all([...pending,...running].map(job=>job.finish(error('build_unavailable'))));}
  return {run,close,stats:()=>({active:running.size,pending:pending.length})};
}
module.exports={createBuildQueue};
