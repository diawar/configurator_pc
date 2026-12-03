'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {platformCpuFit}=require('../tools/platform-cpu-fit.cjs');
for(const chipset of ['A520','B550','AMD A520','AMD B550'])test(`${chipset} socket alone does not admit older AM4 CPU families`,()=>{
 for(const model of ['AMD Ryzen 5 3400G','AMD Ryzen 3 3200G','AMD Ryzen 5 2600','AMD Ryzen 7 1700','Athlon 3000G OEM','Athlon PRO 300GE OEM'])assert.equal(platformCpuFit(model,{chipset}),false);
 for(const model of ['AMD Ryzen 5 3600','AMD Ryzen 5 4600G','AMD Ryzen 5 5600G'])assert.equal(platformCpuFit(model,{chipset}),true);
});
test('partial recorded supported series is not an exhaustive compatibility list',()=>{
 assert.equal(platformCpuFit('AMD Ryzen 5 4600G',{chipset:'A520',supportedCpuSeries:['Ryzen 5000']}),true);
 assert.equal(platformCpuFit('AMD Ryzen 5 3400G',{chipset:'B450'}),true);
});
