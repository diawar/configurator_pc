'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {policy,filterData,lighting,annotate}=require('../tools/lighting-policy.cjs');
const style=require('../tools/case-preferences.cjs');
const row=(category,name,spec={})=>({category,product:{name},component:{facts:{spec:{value:spec}}}});
const tasks='Хочу небольшой белый компьютер, чтобы тихий был, без всяких светящихся прибамбасов. Играю в киберпанк';
const rows=[row('Корпуса','Kolink Observatory MX Glass ARGB White'),row('Корпуса','White',{preinstalledFans:'5 Umbra ARGB'}),
  row('Охлаждение для корпусов ПК','Fan',{connector:[{kind:'argb_3pin_5v',count:1}]}),
  row('Кулеры для процессоров','Cooler',{lightingConnectors:['RGB 12V']}),
  ...['Оперативная память','Видеокарты','Материнские платы','Блоки питания','Твердотельные диски (SSD)','СЖО'].map(c=>row(c,'Model RGB')),
  row('Материнские платы','Board',{lightingHeaders:['ARGB']}),row('Корпуса','White non-RGB')];
const select=request=>filterData({getBuildCandidates:()=>rows},policy(request)).getBuildCandidates();
test('186 excludes onboard and factory fan lights for local and AI intake',()=>{
  assert.equal(lighting(row('Корпуса','1stPlayer T7-P T7-P-WH-4F7-W White')),'on');
  assert.equal(lighting(row('Корпуса','1stPlayer Mi2-A-WH-2F1R-W-1F1-W')),'on');
  assert.equal(lighting(row('Корпуса','1stPlayer WD7 WD7-WH-4FA7-W-2FA7R-W White')),'on');
  assert.equal(lighting(row('Корпуса','1stPlayer Mi2-A-WH')),'unknown');
  for(const request of [{tasks},{tasks:'без подсветки'},{tasks:'ПК',conversation:[{role:'user',text:tasks}]}])
    assert.deepEqual(select(request),rows.slice(-2));
  assert.equal(style.matches({lighting:'argb'},style.preferences({tasks})),false);
  assert.equal(lighting(rows.at(-2)),'unknown');
  assert.equal(lighting(rows.at(-1)),'off');
  const build={parts:[{name:'Board'}]};
  annotate(build,policy({tasks}));
  assert.match(build.preferenceNotes[0],/подсветке/);
});
test('neutral and component specific requirements stay scoped',()=>{
  assert.equal(select({tasks:'подсветка не важна'}).length,rows.length);
  assert.equal(select({tasks:'без подсветки клавиатуры'}).length,rows.length);
  assert.ok(select({tasks:'корпус без подсветки'}).includes(rows[3]));
  assert.ok(!select({tasks:'корпус с ARGB'}).includes(rows.at(-1)));
});
