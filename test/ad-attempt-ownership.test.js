import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAdController} from '../src/ads.js';

const schedule=[{id:'pre',position:'pre'}];
function fixture(options){
  const listeners=new Set(),cleanups=[],commands=[];
  const player={sourceRevision:0,contentRevision:0,destroyed:false,sourceLoading:false,
    getState:()=>({currentTime:0,duration:40,paused:true,ended:false}),
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    play(){commands.push('play')},pause(){commands.push('pause')}};
  const ads=createAdController(player,{schedule,...options});
  ads.plugin.setup({player,onCleanup:fn=>cleanups.push(fn)});
  return {ads,commands,destroy(){while(cleanups.length)cleanups.pop()()}};
}

for(const callback of ['error','event']){
  for(const started of [false,true]){
    test('a rejected ad attempt loses command authority before '+callback+' observer (started='+started+')',async()=>{
      const failure=Error('provider failed'),calls=[],events=[],diagnostics=[],late=[];
      let failedContext,ads;
      function observeFailure(){
        late.push({marked:failedContext.markStarted(),skip:ads.skip(),snapshot:ads.getState()});
      }
      const f=fixture({providers:[{
        id:'first',async playBreak(context){
          failedContext=context;calls.push('first');
          if(started)assert.equal(context.markStarted(),true);
          throw failure;
        },skip(){calls.push('stale-skip');return true}
      },{
        id:'fallback',playBreak(context){calls.push('fallback');assert.equal(context.markStarted(),true);return 'completed'}
      }],onError(error,context){
        diagnostics.push([error,context.providerId]);if(callback==='error')observeFailure();
      },onEvent(event){
        events.push(event);if(callback==='event'&&event.type==='provider-error')observeFailure();
      }});
      ads=f.ads;
      try{
        const result=await ads.runBreak('pre');
        assert.equal(late.length,1);
        assert.equal(late[0].marked,false);
        assert.equal(await late[0].skip,false);
        assert.equal(late[0].snapshot.providerId,null);
        assert.equal(late[0].snapshot.skipAvailable,false);
        assert.equal(late[0].snapshot.busy,true);
        assert.equal(result,started?'failed':'completed');
        assert.deepEqual(calls,started?['first']:['first','fallback']);
        assert.deepEqual(diagnostics,[[failure,'first']]);
        assert.deepEqual(events.filter(e=>e.type==='provider-started').map(e=>e.providerId),[started?'first':'fallback']);
        assert.equal(events.at(-1).result,result);
        assert.deepEqual(f.commands,[]);
      }finally{f.destroy()}
    });
  }
}

test('current started attempts still accept skip, and successful settlement invalidates their context',async()=>{
  let context,ready,complete;
  const entered=new Promise(resolve=>{ready=resolve}),pending=new Promise(resolve=>{complete=resolve});
  const skips=[];
  const f=fixture({providers:[{id:'active',playBreak(value){context=value;assert.equal(value.markStarted(),true);ready();return pending},
    skip(value){skips.push(value);complete('skipped');return true}}]});
  try{
    const running=f.ads.runBreak('pre');await entered;
    assert.equal(f.ads.getState().skipAvailable,true);
    assert.equal(await f.ads.skip(),true);
    assert.equal(await running,'skipped');
    assert.deepEqual(skips,[context]);
    assert.equal(context.markStarted(),false);
    assert.equal(await f.ads.skip(),false);
    assert.equal(f.ads.getState().busy,false);
  }finally{complete('skipped');f.destroy()}
});
