'use strict';

const crypto=require('node:crypto');

function createTelegramBroker({base=process.env.CORELAB_INTERNAL_API,
 secret=process.env.CORELAB_INTERNAL_SECRET||process.env.SESSION_SECRET,request=fetch,now=Date.now}={}){
 if(!base||!secret)return null;
 const metadata=new Map();

 async function call(organizationId,operation,alias,data){
  const raw=JSON.stringify({operation,alias,data});
  const stamp=String(Math.floor(now()/1000));
  const digest=crypto.createHash('sha256').update(raw).digest('hex');
  const auth=crypto.createHmac('sha256',secret).update(`${stamp}:${organizationId}:${digest}`).digest('hex');
  const result=await request(`${base}/api/v1/internal/mini-app/telegram?organization_id=${organizationId}`,{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(operation==='poll'?38000:operation==='metadata'?1600:8000),
   headers:{'Content-Type':'application/json','X-CoreLab-AI-Timestamp':stamp,'X-CoreLab-AI-Auth':auth},body:raw
  });
  if(!result.ok)throw Object.assign(Error('telegram_request_failed'),{telegramStatus:result.status});
  return result.json();
 }
 async function config(organizationId){
  const entry=metadata.get(organizationId);
  if(entry?.expires>now())return entry.value;
  if(entry?.pending)return entry.pending;
  const pending=call(organizationId,'metadata').then(value=>{
   metadata.set(organizationId,{value,expires:now()+5000});
   return value;
  },error=>{
   metadata.delete(organizationId);
   throw error;
  });
  metadata.set(organizationId,{pending});
  return pending;
 }
 async function notify(organizationId,alias,id,text,replyMarkup){
  for(let attempt=0;attempt<3;attempt++){
   try{
    return await call(organizationId,'notify',alias,{chat_id:id,text,parse_mode:'HTML',
     link_preview_options:{is_disabled:true},...(replyMarkup?{reply_markup:replyMarkup}:{})});
   }catch(error){
    if(attempt===2||error.telegramStatus&&error.telegramStatus!==429&&error.telegramStatus<500)throw error;
    await require('node:timers/promises').setTimeout((attempt+1)*1000);
   }
  }
 }
 return {call,config,notify};
}
module.exports={createTelegramBroker};
