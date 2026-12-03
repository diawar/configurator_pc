'use strict';
const {createHash}=require('node:crypto');

// Only replay the matching prefix. A changed catalogue, prompt, comparison or
// audit input invalidates every subsequent answer. The final quote is rechecked.
function createStepJournal(snapshotId,previous=[],save,stages){
  let position=0;
  const steps=previous.slice();
  function wrap(stage,provider){
    return async args=>{
      const started=performance.now();
      const input=args.input.map((turn,i)=>{
        if(i!==0||stage!=='selection')return turn;
        const state=JSON.parse(turn.content);
        delete state.remainingTimeSeconds;
        return {...turn,content:JSON.stringify(state)};
      });
      const {signal,onReceipt,validateAnswer,...settings}=args;
      const key=createHash('sha256').update(JSON.stringify([snapshotId,stage,{...settings,input}])).digest('hex');
      const index=position++;
      if(steps[index]?.key===key){
        const answer=structuredClone(steps[index].answer);
        validateAnswer?.(answer);
        if(stages){stages.replayMs=(stages.replayMs||0)+performance.now()-started;stages.replayedSteps=(stages.replayedSteps||0)+1;}
        return answer;
      }
      steps.splice(index);
      const answer=await provider(args);
      validateAnswer?.(answer);
      steps.push({key,stage,answer:structuredClone(answer)});
      save(steps);
      return answer;
    };
  }
  return {wrap};
}
module.exports={createStepJournal};
