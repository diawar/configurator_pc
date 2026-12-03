'use strict';

// Sales policy. The existing socket and CPU support checks still apply.
function allowedCpuChipsets(cpuRow, chipset) {
  const label = String(chipset || '').trim().toUpperCase().replace(/^(AMD|INTEL)\s+/, '');
  const junior = /^(H[678]10|A320|A520|A620A?|B840)$/.test(label);
  const middle = /^B\d/.test(label) && label !== 'B840';
  const models = [cpuRow.component?.officialModel, cpuRow.product?.name];
  let cpu;
  for (const model of models) {
    const name = String(model || '').replace(/[®™]/g, '');
    cpu = name.match(/\b(ryzen|core\s+ultra|core\s+i|core\s+|i)\s*([3579])(?:\s+pro)?[\s-]+\d{3,5}([a-z][a-z0-9]*)?\b/i);
    if (cpu) break;
  }
  if (!cpu) return junior;
  const [, family, tier, index = ''] = cpu;
  const amd = family.toLowerCase() === 'ryzen';
  const top = amd ? /^X\d/.test(label) : /^Z\d/.test(label);
  const suffix = index.toUpperCase();
  if (tier === '9') return top;
  if (tier === '7') return suffix === (amd ? 'X' : 'K') ? top : middle;
  if (tier === '5') {
    if (amd && suffix === 'X') return middle || top;
    if (!amd && /i$/i.test(family) && /^(?:K|KF)$/.test(suffix)) return middle || top;
    if (!amd && suffix === 'K') return middle;
  }
  return junior || (tier === '5' && middle);
}

module.exports = {allowedCpuChipsets};
