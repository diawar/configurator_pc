'use strict';
const {createHmac,createHash,timingSafeEqual}=require('node:crypto');

function fallbackSignature(organizationId,expires){
  const secret=process.env.CORELAB_INTERNAL_SECRET||process.env.SESSION_SECRET;
  return createHmac('sha256',secret).update(`catalog-fallback:${organizationId}:${expires}`).digest('hex');
}
function issueCatalogFallback(organizationId){
  const expires=Math.floor(Date.now()/1000)+1800;
  return `${expires}.${fallbackSignature(organizationId,expires)}`;
}
function allowsCatalogFallback(organizationId,token){
  const match=typeof token==='string'&&/^(\d{10})\.([a-f0-9]{64})$/.exec(token);
  if(!match||Number(match[1])<Math.floor(Date.now()/1000))return false;
  return timingSafeEqual(Buffer.from(match[2],'hex'),Buffer.from(fallbackSignature(organizationId,match[1]),'hex'));
}

async function post(action,organizationId,data){
  const body=JSON.stringify(data);
  const stamp=String(Math.floor(Date.now()/1000));
  const key=process.env.CORELAB_INTERNAL_SECRET||process.env.SESSION_SECRET;
  const digest=createHash('sha256').update(body).digest('hex');
  const signature=createHmac('sha256',key).update(`${stamp}:${organizationId}:${digest}`).digest('hex');
  const response=await fetch(`${process.env.CORELAB_INTERNAL_API}/api/v1/internal/builder/jobs/${action}?organization_id=${organizationId}`,{
    method:'POST',body,redirect:'error',signal:AbortSignal.timeout(8000),
    headers:{'Content-Type':'application/json','X-CoreLab-AI-Timestamp':stamp,'X-CoreLab-AI-Auth':signature}
  });
  const value=await response.json();
  return {status:response.status,payload:response.ok?value:{error:typeof value.detail==='string'?value.detail:'build_queue_unavailable'}};
}

function createCustomerBuildQueue({execute,notify,request=post,interval=3000}){
  let active=null,closed=false,checking=false;
  async function tick(){
    if(closed||active||checking)return;
    checking=true;
    let drain=false;
    try{
      const answer=await request('claim',1,{});
      const job=answer.payload?.job;
      if(answer.status!==200||!job||closed)return;
      job.request=JSON.parse(job.request.wire);
      const controller=new AbortController();
      active=controller;
      const ref={id:job.id,lease:job.lease};
      const now=Date.now();
      let phase='planning',extending=false;
      const timer=setInterval(async()=>{
        if(extending||closed)return;
        extending=true;
        try{
          const result=await request('progress',job.organizationId,{...ref,phase});
          if(result.status===409)controller.abort();
        }catch{/* A later renewal or the persistent lease controls recovery. */}
        finally{extending=false;}
      },10000).unref();
      try{
        const output=await execute(job,controller.signal,event=>{
          if(['inventory','planning','verifying','compare','baseline'].includes(event?.phase))
            phase=event.phase==='verifying'?'verifying':'planning';
        });
        if(closed||controller.signal.aborted)return;
        let payload=output.payload||{};
        if(job.attempts>=3&&['ai_provider_retry','ai_temporarily_limited'].includes(payload.error))
          payload={error:'ai_provider_unavailable',calculationIssue:payload.calculationIssue||{reason:payload.error,phase:'retry'}};
        const temporary=['build_queue_full','corelab_catalog_unavailable','build_temporarily_unavailable','ai_temporarily_limited','ai_provider_retry'];
        const pending=output.status===202||temporary.includes(payload.error);
        // Bound retries even after a session restart or loss of a worker receipt.
        const retry=pending&&job.attempts<3;
        if(pending&&!retry)payload={error:payload.error||payload.calculationIssue?.reason||'build_failed',
          calculationIssue:payload.calculationIssue||{reason:'build_failed',phase:'retry'}};
        const delay=Math.min(30000,Math.max(5000,payload.retryAfterMs||5000*2**Math.min(job.attempts,5)));
        const finished=await request('finish',job.organizationId,{...ref,status:pending&&!retry?503:output.status,payload,
          elapsedMs:Math.min(3600000,Date.now()-now),...(retry?{retryAfterMs:delay,
            retryPhase:payload.error==='ai_temporarily_limited'?'provider_wait':'retry_wait'}:{})});
        drain=finished.status===200;
        if(finished.status===200&&finished.payload.recipient&&finished.payload.result)
          void Promise.resolve(notify(job.organizationId,job.request,finished.payload.recipient,finished.payload.result)).catch(()=>{});
      }finally{clearInterval(timer);active=null;}
    }catch(error){
      console.warn(JSON.stringify({event:'customer_build_queue_error',type:error.name}));
    }finally{checking=false;if(drain&&!closed)setImmediate(()=>void tick());}
  }
  const timer=setInterval(()=>void tick(),interval).unref();
  return {post:request,kick:()=>void tick(),close(){closed=true;clearInterval(timer);active?.abort();}};
}
module.exports={createCustomerBuildQueue,issueCatalogFallback,allowsCatalogFallback};
