'use strict';
const {frequentWrites,ssdCategory}=require('../storage-power-quality.cjs');

// Compare SSDs on each complete starting platform before the AI sees the list.
// Keep the original price-led primary available alongside the endurance choice.
function enduranceStarts(starts,{request,cards,index,cat,budget}){
  if(!starts.length||!frequentWrites(request)||request.partPreferences?.skus?.[ssdCategory])return starts;
  const value=c=>c.specifications.tbw/c.price;
  const drives=cards.filter(c=>c.category===ssdCategory&&c.specifications.tbw>0)
    .sort((a,b)=>value(b)-value(a)||a.price-b.price||a.skuOver.localeCompare(b.skuOver));
  const alternatives=starts.map(start=>{
    const slot=start.parts.findIndex(p=>index.get(p.skuOver)?.category===ssdCategory);
    if(slot<0)return start;
    const current=index.get(start.parts[slot].skuOver),before=current.specifications;
    const warnings=cat.validate({snapshotId:cat.snapshotId,parts:start.parts}).warnings;
    for(const drive of drives){
      const s=drive.specifications;
      const sameBus=s.interface===before.interface||(/nvme/i.test(s.interface)&&/nvme/i.test(before.interface));
      if(drive.skuOver===current.skuOver||!sameBus||
        !(s.capacityGB>=before.capacityGB/1.024&&s.capacityGB<=before.capacityGB*1.024)||
        (before.tbw>0&&(s.tbw<=before.tbw||value(drive)<value(current)))||
        start.total+drive.price-current.price>budget)continue;
      const parts=start.parts.map((p,i)=>i===slot?{...p,skuOver:drive.skuOver}:p);
      const checked=cat.validate({snapshotId:cat.snapshotId,parts});
      if(checked.ok&&checked.warnings.every(w=>warnings.includes(w)))
        return {parts,total:checked.total,warnings:checked.warnings};
    }
    return start;
  });
  if(alternatives.every((option,i)=>option===starts[i]))return starts;
  return [alternatives[0],starts[0],...alternatives.slice(1),...starts.slice(1)];
}
module.exports={enduranceStarts};
