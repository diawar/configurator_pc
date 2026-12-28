const {test} = require('node:test');
const assert = require('node:assert/strict');
const {buildSchedule,routeSchedule} = require('../tools/branch-calendar.cjs');
const {intercityAssemblyBranch,withIntercityBuild} = require('../tools/organization-logistics.cjs');

test('intercity builds pin the active assembly branch and keep the delivery destination separate', async()=>{
  const branches=[{code:'OVER_PAV',city:'Павлодар'},{code:'OVER_ALP',city:'Алматы'},{code:'AL2',city:'Алматы'}];
  let settings={};
  const data={getOperations:()=>settings,getBranches:city=>branches.filter(branch=>!city||city===branch.city),
    getBuildCandidates:(_city,branch)=>[branch]};
  assert.equal(intercityAssemblyBranch(data,1).code,'OVER_ALP');
  assert.equal(intercityAssemblyBranch(data,2),undefined);
  assert.equal(intercityAssemblyBranch({...data,getBranches:()=>branches.slice(1)},2).city,'Алматы');
  const unavailable=await withIntercityBuild({city:'Алматы',intercityDelivery:true},data,1,()=>assert.fail('delivery terms required'));
  assert.equal(unavailable.payload.error,'intercity_delivery_unavailable');
  const policy={terms:'Перевозчик рассчитывает стоимость по адресу доставки.'};
  settings={intercity_branch_code:'AL2',intercity_delivery:policy};
  const result=await withIntercityBuild({city:'Алматы',deliveryCity:'Шымкент',pickupBranch:'OVER_ALP'},data,2,
    (request,catalog,scope)=>{
      assert.equal(request.pickupBranch,'AL2');
      assert.deepEqual(catalog.getBranches().map(b=>b.code),['AL2']);
      assert.deepEqual(scope(data).getBuildCandidates('Алматы'),['AL2']);
      return {status:200,payload:{build:{variants:[{caseOptions:[{}]}]}}};
    });
  assert.equal(result.payload.build.deliveryCity,'Шымкент');
  assert.deepEqual(result.payload.build.deliveryPolicy,policy);
  assert.equal(result.payload.build.variants[0].caseOptions[0].deliveryCity,'Шымкент');
  settings={...settings,intercity_branch_code:'OVER_PAV'};
  const stale=await withIntercityBuild({city:'Алматы',deliveryCity:'Шымкент'},data,2,()=>assert.fail('stale scope'));
  assert.equal(stale.payload.error,'intercity_assembly_changed');
});
test('Friday transfer skips holiday Monday and assembly uses working days', () => {
  const calendar = {calendar_exceptions:[{date:'2026-11-02',working:false}]};
  const result = routeSchedule('2026-10-30T05:00:00Z', 1, 2, calendar, calendar);
  assert.equal(result.arrivalDate,'2026-11-03');
  assert.equal(result.readyDate,'2026-11-05');
});
test('working Saturday overrides weekly weekend and zero-day start normalizes', () => {
  const calendar = {calendar_exceptions:[{date:'2026-10-31',working:true}]};
  assert.equal(routeSchedule('2026-10-30T05:00:00Z',1,0,calendar,calendar).readyDate,'2026-10-31');
  assert.equal(buildSchedule('2026-10-31T05:00:00Z',0,{assembly_workdays:0}).readyDate,'2026-11-02');
});

test('sender days control transit, receiver days control reception and assembly', () => {
  const result = routeSchedule('2026-10-30T05:00:00Z',1,2,{weekly_days_off:[6]},{weekly_days_off:[0,5,6]});
  assert.equal(result.arrivalDate,'2026-11-03');
  assert.equal(result.readyDate,'2026-11-05');
});

test('PC assembly waits for the latest actual arrival across different warehouse calendars', () => {
  const operations = {version:7,assembly_workdays:2,branches:[
    {code:'A',source_label:'Stock A',active:true,kind:'warehouse',weekly_days_off:[0,1,2,3,4,6]},
    {code:'B',active:true,kind:'warehouse',weekly_days_off:[]},
    {code:'C',active:true,kind:'branch',city:'Алматы',weekly_days_off:[5,6]},
  ],routes:[{from_branch:'A',to_branch:'C',workdays:1},{from_branch:'B',to_branch:'C',workdays:2}]};
  const result = buildSchedule('2026-10-30T05:00:00Z',2,operations,{destinationCity:'Алматы',parts:[{supplier:'Stock A'},{supplier:'B'}]});
  assert.equal(result.arrivalDate,'2026-11-09');
  assert.equal(result.readyDate,'2026-11-11');
  assert.equal(result.calendarVersion,7);
  assert.throws(()=>buildSchedule('2026-10-30T05:00:00Z',2,operations,{destinationCity:'Алматы',parts:[{supplier:'missing'}]}));
  assert.throws(()=>buildSchedule('2026-10-30T05:00:00Z',2,{}, {requireBranches:true}));
});
test('Kazakhstan date is used across UTC midnight and year boundary', () => {
  assert.equal(buildSchedule('2026-12-31T20:00:00Z',0,{assembly_workdays:0}).startDate,'2027-01-01');
});

test('same-day assembly applies strictly before 15:00 Kazakhstan time for urgent local stock',()=>{
  const branch={code:'PAV',source_label:'OVER PAV',active:true,city:'Павлодар',weekly_days_off:[],same_day_urgent:true};
  const operations={assembly_workdays:2,branches:[branch]};
  const context={destinationCity:'Павлодар',destinationBranch:'PAV',parts:[{supplier:'OVER PAV'}],urgent:true};
  const before=buildSchedule('2026-11-21T09:59:59Z',0,operations,context);
  assert.equal(before.readyDate,'2026-11-21');
  assert.equal(before.assemblyBusinessDays,0);
  assert.equal(before.sameDayAssembly,true);
  const cutoff=buildSchedule('2026-11-21T10:00:00Z',0,operations,context);
  assert.equal(cutoff.readyDate,'2026-11-23');
  assert.equal(cutoff.sameDayAssembly,undefined);
  const ordinary=buildSchedule('2026-11-21T09:00:00Z',0,operations,{...context,urgent:false});
  assert.equal(ordinary.readyDate,'2026-11-23');
  const disabled=buildSchedule('2026-11-21T09:00:00Z',0,{...operations,branches:[{...branch,same_day_urgent:false}]},context);
  assert.equal(disabled.sameDayAssembly,undefined);
});

test('urgency cannot promise same-day assembly on a closed day or with stock elsewhere',()=>{
  const branch={code:'PAV',active:true,city:'Павлодар',weekly_days_off:[],same_day_urgent:true};
  const warehouse={code:'STORE',active:true,city:'Павлодар',kind:'warehouse',weekly_days_off:[]};
  const operations={assembly_workdays:2,branches:[branch,warehouse],routes:[{from_branch:'STORE',to_branch:'PAV',workdays:0}]};
  const context={destinationCity:'Павлодар',destinationBranch:'PAV',urgent:true,parts:[{supplier:'PAV'}]};
  const elsewhere=buildSchedule('2026-11-21T09:00:00Z',0,operations,{...context,parts:[...context.parts,{supplier:'STORE'}]});
  assert.equal(elsewhere.sameDayAssembly,undefined);
  assert.equal(elsewhere.readyDate,'2026-11-23');
  branch.calendar_exceptions=[{date:'2026-11-21',working:false}];
  const closed=buildSchedule('2026-11-21T09:00:00Z',0,operations,context);
  assert.equal(closed.readyDate,'2026-11-24');
});

test('a route arrival floor delays only its incoming stock and expires naturally',()=>{
 const calendar={active:true,kind:'branch',weekly_days_off:[5,6]};
 const operations={assembly_workdays:1,branches:[{...calendar,code:'ALP',city:'Алматы'},
   {...calendar,code:'PAV',city:'Павлодар'}, {...calendar,code:'AS',city:'Астана'}],
  routes:[{from_branch:'ALP',to_branch:'PAV',workdays:5,arrival_not_before:'2027-01-08'},
    {from_branch:'ALP',to_branch:'AS',workdays:5,arrival_not_before:'2027-01-08'}]};
 const quote=(start,destinationCity,supplier)=>buildSchedule(start+'T05:00:00Z',supplier==='ALP'?5:0,operations,
  {destinationCity,parts:[{supplier}]});
 for(const [city,code] of [['Павлодар','PAV'],['Астана','AS']]){
  const transfer=quote('2026-12-28',city,'ALP');
  assert.equal(transfer.arrivalDate,'2027-01-08');
  assert.equal(transfer.readyDate,'2027-01-11');
  assert.equal(transfer.arrivalDeferred,true);
  assert.equal(quote('2026-12-28',city,code).arrivalDate,'2026-12-28');
  assert.equal(quote('2027-01-08',city,'ALP').arrivalDate,'2027-01-15');
 }
});
