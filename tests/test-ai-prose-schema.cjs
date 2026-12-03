'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {proseGenerationSchema}=require('../tools/ai-prose-schema.cjs');
test('prose generation uses soft sentence targets while identities, enums, limits and input schema remain intact',()=>{
 const source={type:'object',properties:{summary:{type:'string',minLength:1,maxLength:900},
  comparisons:{type:'array',maxItems:8,items:{type:'object',properties:{optionId:{type:'string',maxLength:30},reason:{type:'string',maxLength:350}}}},
  limitations:{type:'array',maxItems:5,items:{type:'string',maxLength:700}},
  comparisonReview:{type:'object',properties:{checks:{type:'object',properties:{c0:{anyOf:[{type:'object',properties:{verdict:{type:'string',enum:['verified']},reason:{type:'null'}}},
   {type:'object',properties:{verdict:{type:'string',enum:['corrected']},reason:{type:'string',maxLength:220}}}]}}}}}}};
 const before=JSON.stringify(source),wire=proseGenerationSchema(source);
 assert.equal(JSON.stringify(source),before);assert.equal(wire.properties.summary.maxLength,undefined);
 assert.equal(wire.properties.summary.minLength,1);assert.match(wire.properties.summary.description,/complete sentences/);
 assert.equal(wire.properties.comparisons.maxItems,8);assert.equal(wire.properties.comparisons.items.properties.optionId.maxLength,30);
 assert.equal(wire.properties.comparisons.items.properties.reason.maxLength,undefined);
 assert.equal(wire.properties.limitations.maxItems,5);assert.equal(wire.properties.limitations.items.maxLength,undefined);
 const check=wire.properties.comparisonReview.properties.checks.properties.c0;
 assert.deepEqual(check.anyOf[0].properties.verdict.enum,['verified']);
 assert.equal(check.anyOf[0].properties.reason.type,'null');assert.equal(check.anyOf[1].properties.reason.maxLength,undefined);
 assert.match(check.anyOf[1].properties.reason.description,/below 220/);
});
