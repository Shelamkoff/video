import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';

function fixture(){
  const retained=[],seen=[],failures=[];
  let removals=0,destroys=0;
  const player=createVideoPlayer({
    getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},
    subscribeErrors(listener){retained.push(listener);return()=>{removals++}},
    destroy(){destroys++}
  },{onListenerError:error=>failures.push(error)});
  return {player,retained,seen,failures,removals:()=>removals,destroys:()=>destroys};
}

for(const action of ['unsubscribe','destroy']){
  test('error normalization cannot notify a subscriber after '+action,()=>{
    const f=fixture(),{player,retained,seen}=f;
    const stop=player.subscribeErrors(value=>seen.push(value));
    try{
      retained[0]({provider:'custom',get code(){
        if(action==='unsubscribe')stop();
        else player.destroy();
        return 19;
      },message:'Playback failed',fatal:false});
      assert.deepEqual(seen,[]);
      assert.equal(f.removals(),1);
      assert.equal(f.destroys(),action==='destroy'?1:0);
      // A foreign SDK may already have queued the removed callback.
      retained[0]({provider:'custom',code:20});
      assert.deepEqual(seen,[]);
      assert.deepEqual(f.failures,[]);
    }finally{stop();player.destroy()}
    assert.equal(f.removals(),1);
    assert.equal(f.destroys(),1);
  });
}

test('current error subscriptions still deliver exactly one normalized immutable argument',()=>{
  const f=fixture(),{player,retained,seen}=f;
  try{
    player.subscribeErrors((...args)=>seen.push(args));
    retained[0]({provider:'custom',code:19,message:'Playback failed',fatal:false},{foreign:true});
    assert.deepEqual(seen,[[{provider:'custom',code:'19',message:'Playback failed',fatal:false}]]);
    assert.equal(Object.isFrozen(seen[0][0]),true);
    assert.deepEqual(f.failures,[]);
  }finally{player.destroy()}
});

test('removing a different error subscription during normalization preserves the current delivery',()=>{
  const f=fixture(),{player,retained,seen}=f;
  const first=player.subscribeErrors(value=>seen.push(value));
  let otherCalls=0;
  const second=player.subscribeErrors(()=>otherCalls++);
  try{
    retained[0]({provider:'custom',get code(){second();return 19},message:'Playback failed',fatal:false});
    retained[1]({provider:'custom',code:20});
    assert.deepEqual(seen,[{provider:'custom',code:'19',message:'Playback failed',fatal:false}]);
    assert.equal(otherCalls,0);
    assert.equal(f.removals(),1);
    assert.deepEqual(f.failures,[]);
  }finally{first();second();player.destroy()}
  assert.equal(f.removals(),2);
});
