const test=require('node:test'),assert=require('node:assert/strict');
const command=require('../tools/ai-planner-command.cjs');
test('wire alternatives describe changes while full selected builds and validators remain intact',()=>{
 const item=command.reviewSchema.properties.review.properties.comparisons.items;
 assert.ok(item.required.includes('changes'));assert.equal(item.properties.parts,undefined);
 assert.equal(item.properties.changes.items.properties.quantity.minimum,0);
 assert.equal(command.reviewSchema.properties.parts.items.properties.quantity.minimum,1);
 assert.ok(require('../tools/ai-build-decision.cjs').schema.properties.comparisons.items.properties.parts);
 const data={action:'review',queries:[],skus:[],parts:[{skuOver:'old',quantity:1}],
  review:{summary:'Tradeoff',comparisons:[{changes:[{skuOver:'new',quantity:1}],evidence:[],reason:'Resource difference'}],limitations:[]}};
 assert.deepEqual(command.toWire(command.decode(data)),data);
});
test('review command preserves structured evidence and complete compared compositions',()=>{
 const data={action:'review',queries:[],skus:[],parts:[{skuOver:'selected',quantity:1}],review:{summary:'choice',comparisons:[],limitations:[]}};
 const decoded=command.decode(data);assert.equal(decoded.action,'review');
 assert.deepEqual(command.toWire(decoded),data);assert.ok(command.reviewSchema.required.includes('review'));
 assert.deepEqual(command.schema.required,['action','queries','skus','parts']);
});
test('typed command uses plain JSON, strips unused null filters, preserves exact SKUs',()=>{assert.deepEqual(JSON.parse(command.decode({action:'batch',queries:[{category:'Процессоры',text:null,filters:[]}],skus:[],parts:[],explanation:''}).arguments),{queries:[{category:'Процессоры',filters:[]}]});assert.deepEqual(JSON.parse(command.decode({action:'propose',queries:[],skus:[],parts:[{skuOver:'001',quantity:2}],explanation:''}).arguments),{parts:[{skuOver:'001',quantity:2}]});assert.throws(()=>command.decode([]),/ai_invalid_response/);});

test('tool wire responses need no paid narrative and do not expose unverified prose',()=>{
 assert.deepEqual(command.schema.required,['action','queries','skus','parts']);
 assert.equal(command.schema.properties.explanation,undefined);
 const result=command.decode({action:'details',queries:[],skus:['001'],parts:[]});
 assert.equal(result.explanation,'');assert.deepEqual(JSON.parse(result.arguments),{skus:['001']});
});
