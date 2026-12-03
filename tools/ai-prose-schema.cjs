'use strict';
// Character-constrained decoding can end prose mid-sentence. Generate complete
// short text, then validate it against the existing report bounds; never slice it.
const proseKeys=new Set(['summary','reason','reasons','comparisonReasons','limitations','detail','practicalBenefit']);
function proseGenerationSchema(schema){
 const result=structuredClone(schema);
 function walk(node,prose=false){
  if(!node||typeof node!=='object')return;
  const types=Array.isArray(node.type)?node.type:[node.type];
  if(prose&&types.includes('string')&&Number.isInteger(node.maxLength)&&!node.enum){
   const target=Math.min(300,node.maxLength);
   node.description=[node.description,`Write concise complete sentences, aiming below ${target} characters. Finish the thought; never cut a word or sentence to meet this target.`].filter(Boolean).join(' ');
   delete node.maxLength;
  }
  for(const [key,child]of Object.entries(node.properties||{}))walk(child,prose||proseKeys.has(key));
  if(node.items)walk(node.items,prose);
  for(const branch of [...(node.anyOf||[]),...(node.oneOf||[])])walk(branch,prose);
 }
 walk(result);return result;
}
module.exports={proseGenerationSchema};
