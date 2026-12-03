'use strict';
// AM4 chipset generation limits, separate from socket equality.
// AMD matrix: https://www.amd.com/en/products/processors/chipsets/am4.html
// ASRock manual confirms 3000G exclusions: https://download.asrock.com/Manual/A520M-HVS.pdf
// A partial supportedCpuSeries field is NOT an exhaustive CPU support list.
function platformCpuFit(name,board){
 const chipset=String(board?.chipset||'').toUpperCase();
 if(!/\b(?:A520|B550)\b/.test(chipset))return true;
 const label=String(name||'').replace(/[®™]/g,'');
 // The AMD chipset matrix excludes Athlon with Radeon Graphics on A520/B550.
 // A board-specific BIOS exception needs an exact processor variant.
 if(/\bAthlon\b/i.test(label))return false;
 const model=label.match(/\bRyzen\s+[3579]\s+(?:PRO\s+)?([123]\d{3})([A-Z]*)\b/i);
 if(!model)return true;
 const generation=Number(model[1][0]);
 return !(generation<=2||generation===3&&/G/i.test(model[2]));
}
module.exports={platformCpuFit};
