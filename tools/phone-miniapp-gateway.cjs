'use strict';
// Public phone preview: only the customer Mini App, never the admin frontend.
const http=require('node:http');
const {isIP}=require('node:net');
const {clientAddressHeaders}=require('./chat-request-limiter.cjs');
const reads=new Set(['/mini-app/','/mini-app/index.html','/mini-app/style.css','/mini-app/mobile.css',
 '/mini-app/quote-part-order.js','/mini-app/build-intake.js','/mini-app/app.js','/mini-app/viewport.js','/mini-app/branding-init.js','/mini-app/lucide-icons.js',
 '/mini-app/corelab-logo.png','/mini-app/healthz','/mini-app/api/status','/mini-app/api/branding','/mini-app/api/branding/logo','/mini-app/api/orders/pdf']);
const writes=new Set(['/mini-app/api/chat','/mini-app/api/pc-build','/mini-app/api/build-notification','/mini-app/api/orders','/mini-app/api/orders/pdf','/mini-app/api/orders/over-shop-confirmation']);
function createGateway({publicHost,additionalPublicHosts=[],upstreamPort=5173,cloudflareIngress=false,
 proxySecret=process.env.MINI_APP_PROXY_SECRET}){
 const publicHosts=new Set([publicHost,...additionalPublicHosts]);
 if([...publicHosts].some(host=>typeof host!=='string'||host.length>253||
   !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)))
   throw Error('Exact public Mini App hostname required');
 if(cloudflareIngress&&(!proxySecret||proxySecret.length<32))throw Error('A separate Mini App proxy secret is required');
 const headersForPublicSite={'Strict-Transport-Security':'max-age=31536000','Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff'};
 return http.createServer((req,res)=>{
  const reject=(status)=>{res.writeHead(status,{...headersForPublicSite,'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'});res.end('Unavailable');};
  if(!publicHosts.has(req.headers.host))return reject(421);
  let url;try{url=new URL(req.url,'http://localhost');}catch{return reject(400);}
  if(url.searchParams.has('organization_id')&&url.searchParams.get('organization_id')!=='1')return reject(404);
  if((url.pathname==='/'||url.pathname==='/mini-app')&&req.method==='GET'){
   res.writeHead(302,{...headersForPublicSite,Location:'/mini-app/','Cache-Control':'no-store'});res.end();return;
  }
  if(!(reads.has(url.pathname)&&['GET','HEAD'].includes(req.method))&&!(writes.has(url.pathname)&&req.method==='POST'))return reject(404);
  if(url.pathname==='/mini-app/api/pc-build'){
   const started=Date.now();
   res.once('close',()=>console.info(JSON.stringify({event:'public_build_transport',elapsedMs:Date.now()-started,
    status:res.statusCode,completed:res.writableEnded})));
  }
  // Only enable this for a loopback listener reached through a Cloudflare Tunnel
  // that supplies the client address. Other ingress uses the socket peer.
  const cloudflareAddress=cloudflareIngress&&req.headers['cf-connecting-ip'];
  const address=typeof cloudflareAddress==='string'&&isIP(cloudflareAddress)?cloudflareAddress:req.socket.remoteAddress;
  const headers={...req.headers,host:'localhost:5173'};
  for(const name of Object.keys(headers))if(name.startsWith('x-corelab-')||name.startsWith('x-forwarded-')||
   ['authorization','proxy-authorization','forwarded','cf-connecting-ip','cookie'].includes(name))delete headers[name];
  Object.assign(headers,clientAddressHeaders(address,proxySecret));
  // Preserve foreign Origins so the application's existing CSRF check rejects them.
  if(headers.origin===`https://${req.headers.host}`)headers.origin='http://localhost:5173';
  const upstream=http.request({host:'127.0.0.1',port:upstreamPort,path:url.pathname+url.search,method:req.method,headers},reply=>{
   const policy=reply.headers['content-security-policy'];
   if(reply.statusCode===200&&['/mini-app/','/mini-app/index.html'].includes(url.pathname)&&typeof policy==='string'){
    reply.headers['content-security-policy']=policy.replace("frame-ancestors 'none'",'frame-ancestors https://web.telegram.org');
   }
   res.writeHead(reply.statusCode,{...reply.headers,...headersForPublicSite});res.flushHeaders();reply.pipe(res);
  });
  upstream.on('error',()=>{if(!res.headersSent)reject(502);else res.destroy();});
  res.on('close',()=>{if(!res.writableEnded)upstream.destroy();});
  req.pipe(upstream);
 });
}
if(require.main===module){
 const server=createGateway({publicHost:process.env.PUBLIC_HOST,
  additionalPublicHosts:process.env.ADDITIONAL_PUBLIC_HOST?[process.env.ADDITIONAL_PUBLIC_HOST]:[],
  cloudflareIngress:process.env.MINI_APP_CLOUDFLARE_INGRESS==='1'});
 server.requestTimeout=600000;
 server.listen(8180,'127.0.0.1',()=>console.log('Mini App-only gateway listening on 127.0.0.1:8180'));
}
module.exports={createGateway};
