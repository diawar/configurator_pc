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

test('factory ARGB survives public quote serialization',()=>{
 const build={parts:[{category:'Корпуса'}],caseAppearance:{installedFans:'3 х 120 мм ARGB на передней панели'}};
 annotate(build,policy({tasks:'корпус с подсветкой'}));
 assert.equal(build.preferenceNotes,undefined);
});
test('a white PC allows mixed internals unless explicitly restricted',()=>{
 const {requestedColorScope,colorIssue}=require('../tools/build-color.cjs');
 assert.equal(requestedColorScope('белый компьютер','visible'),'case');
 assert.equal(requestedColorScope('полностью белый компьютер'),'strict');
 assert.equal(requestedColorScope('белые видимые детали'),'visible');
 for(const color of ['white','black'])assert.equal(colorIssue(row('Видеокарты','GPU'),{color},['Корпуса']),null);
});
test('optional ceiling follows the latest confirmed budget only',()=>{
 const {ceiling}=require('../tools/optional-budget.cjs');
 const body={budget:650000,conversation:[{role:'user',text:'Бюджет 650 тысяч, если есть за что доплатить, то до 750 потяну'}]};
 assert.equal(ceiling(body),750000);
 body.conversation.push({role:'user',text:'без доплаты'});
 assert.equal(ceiling(body),undefined);
});
