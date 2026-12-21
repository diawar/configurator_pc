'use strict';

const ssdCategory = 'Твердотельные диски (SSD)';
const psuCategory = 'Блоки питания';

function ssdCapacityFloor(capacityGB) {
  if (!Number.isFinite(capacityGB) || capacityGB <= 0) return null;
  return capacityGB % 1024 === 0 ? capacityGB / 1024 * 1000 : capacityGB;
}

function preservesSsdCapacity(beforeGB, afterGB) {
  const floor = ssdCapacityFloor(beforeGB);
  return floor !== null && Number.isFinite(afterGB) && afterGB >= floor;
}

function videoEditing(request) {
  const tasks = request.partPreferences?.workloadProfile?.tasks || [];
  return tasks.some(t => t.application === 'premiere') ||
    /premiere|видеомонтаж|монтаж видео/iu.test(request.tasks || '');
}

function frequentWrites(request) {
  return videoEditing(request) || /частая запись|частой записи/iu.test(request.tasks || '');
}

function editingSsdFloor(request) {
  // Working space for media and cache in a proposed editing PC, not an
  // installation requirement. An explicitly selected SSD takes precedence.
  return videoEditing(request) && !request.partPreferences?.skus?.[ssdCategory] ? 1000 : 0;
}

function efficiency(label) {
  const match = /^80 PLUS(?: (230V EU))?(?: (Standard|White|Bronze|Silver|Gold|Platinum|Titanium))?$/i.exec(label || '');
  if (!match) return null;
  const grade = (match[2] || 'standard').toLowerCase();
  return {scheme: (match[1] || 'unspecified').toLowerCase(),
    level: ['standard','bronze','silver','gold','platinum','titanium'].indexOf(grade === 'white' ? 'standard' : grade)};
}

function powerSupplyEfficiencyScore(spec) {
  const label = String(spec?.efficiencyCertification || '').trim();
  if (/platinum|titanium/i.test(label)) return 3;
  if (/gold/i.test(label)) return 2;
  return /^(bronze|silver)$/i.test(label) || efficiency(label)?.level >= 1 ? 1 : 0;
}

// Only describe differences that the recorded pair supports. A swap with either
// an unverified rating or unmeasured acoustics cannot imply better electronics.
function qualityFields(category, before, after, request) {
  if (category === ssdCategory && frequentWrites(request) &&
      before.capacityGB > 0 && after.capacityGB >= before.capacityGB / 1.024 &&
      before.tbw > 0 && after.tbw > before.tbw) return ['tbw'];
  if (category !== psuCategory) return [];
  const fields = [];
  const a = efficiency(before.efficiencyCertification), b = efficiency(after.efficiencyCertification);
  if (b && ((a && a.scheme === b.scheme && b.level > a.level) ||
      /^Без сертификата 80 PLUS$/i.test(before.efficiencyCertification))) fields.push('efficiencyCertification');
  if (before.ratedPowerW === after.ratedPowerW && before.ratedPowerW > 0 &&
      Number.isFinite(before.cybeneticsNoise230VDba) && Number.isFinite(after.cybeneticsNoise230VDba) &&
      after.cybeneticsNoise230VDba < before.cybeneticsNoise230VDba) fields.push('cybeneticsNoise230VDba');
  return fields;
}

const guidance = 'Compare SSD capacity and total cost for office/games. For frequent writes compare documented TBW at exact capacities: write endurance only, not speed, warranty or lifespan. Missing TBW is unknown. For PSUs compare the cheapest validated build and documented gains. Required CPU/GPU plugs and separate leads are compatibility, not premiums. Spare watts and brand do not prove quality. With a discrete GPU require the validated PSU minimum including 80 PLUS Standard, Bronze or Gold by GPU tier. Within budget, prefer 80 PLUS Bronze over Standard or unrated for identical builds that pass validation. 80 PLUS rates efficiency only. cybeneticsNoise230VDba averages the 230 V load sweep; compare equal wattages and do not predict noise at customer load. Require tests for protections, ripple, transients or lower noise.';

module.exports = {ssdCategory, psuCategory, ssdCapacityFloor, preservesSsdCapacity, frequentWrites, editingSsdFloor, powerSupplyEfficiencyScore, qualityFields, guidance};
