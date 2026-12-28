'use strict';

// Creating an ICU formatter for every component of every candidate dominated
// catalogue enumeration. Reuse the formatter; dates are still computed fresh.
const almatyDateFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty', year: 'numeric', month: '2-digit', day: '2-digit' });
const localHourFormatter=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Almaty',hour:'2-digit',hourCycle:'h23'});
const SAME_DAY_CUTOFF_HOUR=15;
const beforeSameDayCutoff=createdAt=>Number(localHourFormatter.format(new Date(createdAt)))<SAME_DAY_CUTOFF_HOUR;

function calendarDate(createdAt) {
  const parts = almatyDateFormatter.formatToParts(new Date(createdAt));
  const part = name => parts.find(p => p.type === name).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function addWorkdays(start, count, calendar = {}) {
  const off = calendar.weekly_days_off ?? [5, 6];
  if (!Number.isInteger(count) || count < 0 || count > 365 || !Array.isArray(off) || off.length > 6 ||
      off.some(day => !Number.isInteger(day) || day < 0 || day > 6) || new Set(off).size !== off.length)
    throw new Error('Invalid branch calendar');
  const exceptions = new Map((calendar.calendar_exceptions ?? []).map(row => [row.date, row.working]));
  const day = new Date(`${start}T00:00:00Z`);
  const date = () => day.toISOString().slice(0, 10);
  const working = () => exceptions.has(date()) ? exceptions.get(date()) : !off.includes((day.getUTCDay() + 6) % 7);
  const next = () => day.setUTCDate(day.getUTCDate() + 1);
  let guard = 0;
  while (!working()) { if (++guard > 4000) throw new Error('No working date'); next(); }
  while (count) { if (++guard > 8000) throw new Error('No working date'); next(); if (working()) count--; }
  return date();
}

function routeSchedule(createdAt, transferDays, assemblyDays, source, target, arrivalNotBefore) {
  const startDate = addWorkdays(calendarDate(createdAt), 0, source);
  const transitArrival = addWorkdays(startDate, transferDays, source);
  const arrivalDate = addWorkdays(arrivalNotBefore > transitArrival ? arrivalNotBefore : transitArrival, 0, target);
  return { startDate, arrivalDate, readyDate: addWorkdays(arrivalDate, assemblyDays, target),
    ...(arrivalNotBefore > transitArrival ? {arrivalDeferred:true} : {}) };
}

function buildSchedule(createdAt, transferDays, operations = {}, context = {}) {
  let assemblyDays = operations.assembly_workdays ?? 2;
  let sameDayAssembly=false;
  const branches = operations.branches ?? [];
  let schedule;
  if (branches.length) {
    const destinations = branches.filter(b => b.active && (b.kind ?? 'branch') === 'branch' && b.city === context.destinationCity && (!context.destinationBranch || b.code === context.destinationBranch));
    if (destinations.length !== 1 || !context.parts?.length) throw new Error('Assembly branch requires review');
    const target = destinations[0];
    // Components from the same source have the same route and calendar.
    const suppliers = [...new Set(context.parts.map(part => part.supplier))];
    const deliveries = suppliers.map(supplier => {
      const sources = branches.filter(b => b.active && (b.source_label || b.code) === supplier);
      if (sources.length !== 1) throw new Error('Source warehouse requires review');
      const source = sources[0];
      const sameBranch = source.code === target.code;
      const route = sameBranch ? null : (operations.routes ?? []).find(r => r.from_branch === source.code && r.to_branch === target.code);
      return routeSchedule(createdAt, sameBranch ? 0 : route?.workdays, 0, source, target, route?.arrival_not_before);
    });
    // A shorter route may arrive later because of the source warehouse's days off.
    const startDate = deliveries.map(d => d.startDate).sort()[0];
    const arrivalDate = deliveries.map(d => d.arrivalDate).sort().at(-1);
    const orderDate=calendarDate(createdAt);
    sameDayAssembly=context.urgent===true&&target.same_day_urgent===true&&
      beforeSameDayCutoff(createdAt)&&
      arrivalDate===orderDate&&suppliers.every(supplier=>supplier===(target.source_label||target.code));
    if(sameDayAssembly)assemblyDays=0;
    schedule = { startDate, arrivalDate, readyDate: addWorkdays(arrivalDate, assemblyDays, target),
      ...(deliveries.some(delivery=>delivery.arrivalDeferred&&delivery.arrivalDate===arrivalDate) ? {arrivalDeferred:true} : {}) };
  } else {
    if (context.requireBranches) throw new Error('Organization warehouses are not configured');
    // Historical standalone fixtures without organization logistics use the default week.
    schedule = routeSchedule(createdAt, transferDays, assemblyDays, {}, {});
  }
  return { assemblyBusinessDays: assemblyDays, totalBusinessDays: transferDays + assemblyDays,
    ...schedule,...(sameDayAssembly?{sameDayAssembly:true}:{}), calendarVersion: operations.version ?? 0 };
}
function zeroDayAssemblyText(build) {
  const readyDate = build.pickupBranch?.readyDate || build.readyDate;
  const readyToday = readyDate ? readyDate === calendarDate(new Date()) :
    build.sameDayAssembly === true || build.maxTransferBusinessDays === 0;
  if (readyToday) return 'Сборка — сегодня';
  if (readyDate && build.maxTransferBusinessDays === 0)
    return 'Сборка — ' + readyDate.split('-').reverse().join('.');
  return 'Сборка — в день поступления комплектующих';
}
module.exports = { buildSchedule, routeSchedule, addWorkdays, calendarDate, beforeSameDayCutoff, zeroDayAssemblyText };
