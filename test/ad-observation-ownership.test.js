import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAdController} from '../src/ads.js';

const settle=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(){
  const listeners=new Set(),cleanups=[],events=[],errors=[],calls=[];
  let reads=0;
  const player={sourceRevision:0,contentRevision:0,destroyed:false,sourceLoading:false,
    getState(){reads++;return {currentTime:12,duration:40,paused:false,ended:false}},
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    play(){calls.push('play')},pause(){calls.push('pause')}};
  const ads=createAdController(player,{schedule:[{id:'mid',position:10}],providers:[{
    id:'direct',playBreak(context){calls.push('ad:'+context.sourceRevision);assert.equal(context.markStarted(),true);return 'completed'}
  }],onEvent:event=>events.push(event),onError:error=>errors.push(error)});
  ads.plugin.setup({player,onCleanup:fn=>cleanups.push(fn)});
  const dispose=()=>{while(cleanups.length)cleanups.pop()()};
  return {player,ads,dispose,calls,events,errors,reads:()=>reads,
    replace(){player.sourceRevision++;player.contentRevision++;for(const fn of [...listeners])fn()}};
}

for(const action of ['uninstall','destroy']){
  test('source-change notification cannot start an observation after '+action,async()=>{
    const f=fixture();
    try{
      await settle();const before=f.reads(),calls=f.calls.slice();
      f.ads.subscribe(state=>{
        if(state.sourceRevision!==1)return;
        if(action==='destroy')f.player.destroyed=true;
        f.dispose();
      });
      f.replace();await settle();
      assert.equal(f.ads.getState().phase,'disposed');
      assert.equal(f.reads(),before);
      assert.deepEqual(f.calls,calls);
      assert.deepEqual(f.errors,[]);
      assert.equal(f.events.filter(e=>e.sourceRevision===1).length,0);
    }finally{f.dispose()}
  });
}

test('a source-change notification retains automatic advertising for a still-installed controller',async()=>{
  const f=fixture();
  try{
    await settle();assert.deepEqual(f.calls,['pause','ad:0','play']);
    const before=f.reads(),observed=[];f.ads.subscribe(state=>observed.push(state.sourceRevision));
    f.replace();await settle();
    assert.ok(f.reads()>before);
    assert.deepEqual(f.calls,['pause','ad:0','play','pause','ad:1','play']);
    assert.equal(f.ads.getState().sourceRevision,1);
    assert.ok(observed.includes(1));assert.deepEqual(f.errors,[]);
  }finally{f.dispose()}
});
