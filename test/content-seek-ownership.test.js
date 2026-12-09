import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planContentSeek} from '../src/content-time.js';

function fixture(timeline){
  const seeks=[],raw={currentTime:3,duration:20,paused:true,ended:false};
  const player={sourceRevision:0,capabilities:{timeline},getState:()=>raw,
    getTimeline:()=>({seekable:[[0,20]]}),seek:seconds=>{seeks.push(seconds)}};
  return {player,raw,seeks};
}

test('content seek planning stops before obsolete authorization after projection changes ownership',async()=>{
  for(const timeline of [false,true]){
    for(const invalidation of ['revision','mapping']){
      const {player,raw,seeks}=fixture(timeline);
      let mapping,authorized=0;
      const original={player,sourceRevision:0,project(state){
        if(invalidation==='revision')player.sourceRevision++;
        else mapping=null;
        return state;
      },resolveSeek(){authorized++;throw Error('obsolete authorization')}};
      mapping=original;
      const valid=()=>player.sourceRevision===0&&mapping===original;
      assert.equal(await planContentSeek(player,original,8,valid,state=>state===raw,false,true),null);
      assert.equal(authorized,0);
      assert.deepEqual(seeks,[]);
    }
  }
});

test('current content seek still authorizes once and uses the mapped position',async()=>{
  for(const timeline of [false,true]){
    const {player,raw,seeks}=fixture(timeline);
    const decisions=[];
    const mapping={player,sourceRevision:0,project:state=>state,
      resolveSeek(seconds,state){decisions.push([seconds,state]);return 12}};
    assert.equal(await planContentSeek(player,mapping,8,()=>true,state=>state===raw,false,true),12);
    assert.deepEqual(decisions,[[8,raw]]);
    assert.deepEqual(seeks,[12]);
  }
});
