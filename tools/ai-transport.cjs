'use strict';

// Do not forward exception text or an untrusted code from a provider.
const safe=new Set(['ai_service_connection','ai_connect_failed','ai_response_lost','ai_response_interrupted',
  'ai_send_failed','ai_transport_failed','ai_upstream_rejected','ai_upstream_unavailable',
  'ai_response_unreadable','ai_response_incomplete','ai_timeout','ai_unavailable','ai_quota_exceeded']);
function diagnostic(code){
  if(code==='ai_transport_interrupted')return 'ai_connect_failed';
  return safe.has(code)?code:'ai_service_failed';
}
module.exports={diagnostic};
