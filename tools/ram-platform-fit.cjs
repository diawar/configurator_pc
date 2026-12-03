'use strict';
// Read explicit kit restrictions, not the vendor of an XMP/EXPO profile.
function ramPlatformFit(row,cpuBrand){
  const labels=[row.product?.name,row.component?.officialModel].filter(Boolean);
  const restricted=new Set();
  for(const label of labels){
    const text=label.normalize('NFKC').replace(/[-‐‑–—]/g,' ');
    for(const match of text.matchAll(/\b(intel|amd)\s+only\b|(?:\bonly\s+(?:for\s+)?|только\s+(?:для\s+)?)(intel|amd)\b/gi)){
      const vendor=(match[1]||match[2]).toLowerCase();
      restricted.add(vendor);
    }
  }
  if(!restricted.size)return 'yes';
  if(restricted.size!==1||!['amd','intel'].includes(String(cpuBrand).toLowerCase()))return 'review';
  return restricted.has(cpuBrand.toLowerCase())?'yes':'no';
}
module.exports={ramPlatformFit};
