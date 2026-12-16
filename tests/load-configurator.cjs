// Offline burst through both production queues. In-memory claim/finish and fixture data only.
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
if(!isMainThread){
 const {calculateBuildResponse}=require('../tools/preview-app.cjs');
 const {createBuildFixture}=require('./fixtures/pc-build-fixture.cjs');
 const branch={code:'PAV',city:'Павлодар',name:'Тест',source_label:'OVER PAV',kind:'branch',active:true};
 const data={...createBuildFixture(),getBranches:()=>[branch],getRules:()=>[],getRulesVersion:()=>'v1',
 getOperations:()=>({branches:[branch],routes:[],version:1})};
 const out=calculateBuildResponse(workerData.body,data);
 parentPort.postMessage({type:'result',status:out.status,payload:{total:out.payload.build?.total,error:out.payload.error}});
}else{
 const pool=require('../tools/build-queue.cjs').createBuildQueue({workerFactory:data=>new Worker(__filename,{workerData:data})});
 const {createCustomerBuildQueue}=require('../tools/customer-build-queue.cjs');
 const size=Number(process.argv[2]||20),interval=Number(process.argv[3]||3000);
 if(!Number.isInteger(size)||size<1||size>50||!(interval>=1))throw Error('Use 1–50 jobs and a positive interval');
 const jobs=Array.from({length:size},(_,i)=>({id:i+1,lease:'fixture',attempts:1,organizationId:1,
 request:{wire:JSON.stringify({buildEngine:'local',city:'Павлодар',purpose:i%2?'Для игр':'Для офиса',
 tasks:i%2?'Full HD':'Документы',budget:i%2?1000000:500000,cpu:'AMD'})}}));
 const completed=new Set(),times=[],workers=[],errors=[];
 const start=performance.now();
 const watchdog=setTimeout(()=>{console.error('unfinished',size-times.length);process.exit(1)},size*(interval+5000)+10000);
 const queue=createCustomerBuildQueue({interval,execute:job=>pool.run({body:job.request},{onTiming:t=>workers.push(t.workerMs)}),
 request:async(path,org,body)=>{
  if(path==='claim')return {status:200,payload:{job:jobs.shift()}};
  if(path==='finish'){
   if(completed.has(body.id)||body.status!==200||!(body.payload.total>0))errors.push([body.id,body.status,body.payload.error]);
   completed.add(body.id);times.push(Math.round(performance.now()-start));
   if(times.length===size){
    queue.close();await pool.close();clearTimeout(watchdog);
    const stats=a=>{a.sort((a,b)=>a-b);return {p50:a[Math.ceil(size*.5)-1],p95:a[Math.ceil(size*.95)-1],max:a.at(-1)}};
    console.log(JSON.stringify({size,interval,unique:completed.size,errors,fromBurstMs:stats(times),workerMs:stats(workers)}));
    if(errors.length)process.exitCode=1;
   }
  }
  return {status:200,payload:{}};
 }});
 queue.kick();
}
