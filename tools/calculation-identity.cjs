'use strict';
const {createHmac}=require('node:crypto');
const calculationIdPattern=/^[a-f0-9]{48}$/;

function calculationIdentity(value){
 const id=value?.calculationId,attempt=value?.calculationAttempt;
 if(typeof id!=='string'||!calculationIdPattern.test(id)||!Number.isSafeInteger(attempt)||attempt<1||attempt>1000000)return null;
 return {calculationId:id,calculationAttempt:attempt};
}
function orderKey(organizationId,body,secret){
 const id=body.calculationId;
 const parts=typeof id==='string'&&calculationIdPattern.test(id)?
  ['calculation',organizationId,id]:[organizationId,body.sessionId,body.requestId];
 return createHmac('sha256',secret).update(JSON.stringify(parts)).digest('hex');
}
module.exports={calculationIdentity,orderKey};
