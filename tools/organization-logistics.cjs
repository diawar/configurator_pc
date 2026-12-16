'use strict';

// Transfer time only. Assembly and non-working days are handled by the schedule.
function transferPriority(city,days){
  return (city==='Павлодар'||city==='Астана')&&days>5?1:0;
}
function caseWithinSchedule(base,option){
  if(option.readyDate<=base.readyDate)return true;
  return (base.city==='Павлодар'||base.city==='Астана')&&Number.isFinite(option.maxTransferBusinessDays)&&
    !base.urgent&&!base.urgency&&!base.deliveryDeadline&&!base.deliveryPriority&&base.offerRole!=='earliest';
}

// The organization settings returned by CoreLab are the sole live routing source.
function organizationWarehouses(operations, destinationBranch) {
  const branches = operations?.branches ?? [];
  const routes = operations?.routes ?? [];
  const destinations = new Map();
  for (const branch of branches) {
    if (!branch.active || (branch.kind ?? 'branch') !== 'branch' || !branch.city) continue;
    if (destinationBranch && branch.code !== destinationBranch) continue;
    const matches = destinations.get(branch.city) ?? [];
    destinations.set(branch.city, [...matches, branch.code]);
  }
  const warehouses = new Map();
  for (const source of branches) {
    if (!source.active || !source.city) continue;
    const deliveries = {};
    for (const [city, targets] of destinations) {
      // Until the customer selects a specific branch, ambiguous city routes require review.
      if (targets.length !== 1) continue;
      if (source.code === targets[0]) { deliveries[city] = 0; continue; }
      const route = routes.find(r => r.from_branch === source.code && r.to_branch === targets[0]);
      if (Number.isInteger(route?.workdays) && route.workdays >= 0) deliveries[city] = route.workdays;
    }
    warehouses.set(source.source_label || source.code, {city:source.city,deliveries});
  }
  return warehouses;
}
function intercityAssemblyBranch(data, organizationId) {
  const branches = data.getBranches?.() || [];
  const selected = data.getOperations?.()?.intercity_branch_code;
  if (selected) return branches.find(branch => branch.code === selected);
  if (new Set(branches.map(branch => branch.city)).size === 1) return branches[0];
  if (organizationId === 1) return branches.find(branch => branch.code === 'OVER_ALP' && branch.city === 'Алматы');
}

function isIntercityDelivery(value) {
  return value?.intercityDelivery===true || value?.deliveryCity!==undefined;
}

function intercityDeliveryPolicy(data) {
  const policy=data.getOperations?.()?.intercity_delivery;
  return typeof policy?.terms==='string'&&policy.terms.trim()?policy:null;
}

function normalizeDeliveryCity(value) {
  const city=typeof value==='string'?value.trim().replace(/\s+/gu,' '):'';
  return city.length<=120 && /\p{L}/u.test(city) && /^[\p{L}\p{M}\p{N} .,ʼ’'‑–-]+$/u.test(city)?city:null;
}

function labelIntercityQuote(build, city, policy) {
  for (const offer of [build,...(build.variants||[])]) {
    for(const quote of [offer,...(offer.caseOptions||[])]){
      quote.intercityDelivery=true;
      if(city)quote.deliveryCity=city;
      if(policy)quote.deliveryPolicy=policy;
    }
  }
}

async function withIntercityBuild(body, data, organizationId, calculate) {
  if (!isIntercityDelivery(body)) return calculate(body, data);
  const policy=intercityDeliveryPolicy(data);
  if(!policy)return {status:409,payload:{error:'intercity_delivery_unavailable'}};
  const city = normalizeDeliveryCity(body.deliveryCity);
  if (body.deliveryCity!==undefined&&!city) {
    return {status:400,payload:{error:'invalid_delivery_city'}};
  }
  const branch = intercityAssemblyBranch(data, organizationId);
  if (!branch || branch.city !== body.city) return {status:409,payload:{error:'intercity_assembly_changed'}};
  const scope = catalog => ({
    ...catalog,
    getBranches: city => catalog.getBranches(city).filter(target => target.code === branch.code),
    getBuildCandidates: (city, code, options) => catalog.getBuildCandidates(city, branch.code,
      organizationId===1 ? {...options,priceCity:'Алматы'} : options)
  });
  const output = await calculate({...body,pickupBranch:branch.code}, scope(data), scope);
  if (output.status === 200 && output.payload?.build) labelIntercityQuote(output.payload.build,city,policy);
  return output;
}

module.exports = {transferPriority,caseWithinSchedule,organizationWarehouses,intercityAssemblyBranch,intercityDeliveryPolicy,withIntercityBuild,isIntercityDelivery,normalizeDeliveryCity,labelIntercityQuote};
