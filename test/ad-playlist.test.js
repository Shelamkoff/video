import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoSeries} from '../src/series.js';
import {createAdController} from '../src/ads.js';
import {createAdPlaylistCompletion} from '../src/ads/playlist.js';
import {createNextItemCountdown} from '../src/countdown.js';

function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function flush(){for(let i=0;i<160;i++)await Promise.resolve()}
function fixture(load){
  let state={currentTime:0,duration:100,paused:true,ended:false},reads=0;
  const calls=[],listeners=new Set();
  const emit=()=>{for(const fn of [...listeners])fn()};
  const player=createVideoPlayer({
    getState:()=>{reads++;return state},subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    play(){calls.push('play');state={...state,currentTime:state.ended?0:state.currentTime,paused:false,ended:false};emit()},
    pause(){calls.push('pause');state={...state,paused:true};emit()},
    async loadSource(source){calls.push('load:'+source.src);await load?.(source);state={currentTime:0,duration:100,paused:true,ended:false};emit()}
  });
  const series=createVideoSeries(player,{id:'show',seasons:[
    {id:'s1',number:1,episodes:[{id:'a',number:1,source:{kind:'custom',src:'a'}}]},
    {id:'s2',number:2,episodes:[{id:'b',number:1,source:{kind:'custom',src:'b'}},{id:'c',number:2,source:{kind:'custom',src:'c'}}]}
  ]},{initialItemId:'a'});
  return {player,series,calls,reads:()=>reads,end(){state={...state,paused:true,ended:true,currentTime:100};emit()},emit};
}
const schedule=[{id:'pre',position:'pre'},{id:'post',position:'post'}];
function setup(f,playBreak,extra={}){
  const ads=createAdController(f.player,{schedule,providers:[{id:'test',playBreak}],onContentEnded:createAdPlaylistCompletion(f.player,f.series,()=>ads.play()),...extra});
  const off=f.player.use(ads.plugin);
  return {ads,off};
}

test('episode completion waits for post-roll cleanup before selecting the next season and running its pre-roll',async()=>{
  const f=fixture(),post=deferred(),pre=deferred();
  const {ads}=setup(f,async ctx=>{
    f.calls.push(ctx.break.id+':'+ctx.sourceRevision);ctx.markStarted();
    if(ctx.break.id==='post'&&ctx.sourceRevision===0)await post.promise;
    if(ctx.break.id==='pre'&&ctx.sourceRevision===1)await pre.promise;
    return 'completed';
  });
  await ads.play();await flush();f.end();f.emit();await flush();
  assert.deepEqual(f.calls,['pre:0','play','post:0']);
  assert.equal(f.series.getCurrentEpisode().id,'a');
  post.resolve();await flush();
  assert.deepEqual(f.calls,['pre:0','play','post:0','load:b','pre:1']);
  assert.equal(f.series.getCurrentSeason().id,'s2');
  pre.resolve();await flush();
  assert.deepEqual(f.calls,['pre:0','play','post:0','load:b','pre:1','play']);
  f.player.destroy();f.series.destroy();
});

test('completion works without post-roll, including an empty ad schedule',async()=>{
  const f=fixture(),{ads}=setup(f,()=> 'no-fill',{schedule:[]});
  await ads.play();await flush();f.end();await flush();
  assert.deepEqual(f.calls,['play','load:b','play']);
  f.end();await flush();
  assert.deepEqual(f.calls,['play','load:b','play','load:c','play']);
  f.end();f.emit();await flush();
  assert.deepEqual(f.calls,['play','load:b','play','load:c','play']);
  f.player.destroy();f.series.destroy();
});

test('source change during an old post-roll cannot advance or play the new manual selection',async()=>{
  const f=fixture(),wait=deferred();
  let signal;
  const {ads}=setup(f,async ctx=>{
    ctx.markStarted();
    if(ctx.break.id==='post'){signal=ctx.signal;await wait.promise}
    return 'completed';
  });
  await ads.play();await flush();f.end();await flush();
  await f.series.selectEpisode('c');
  assert.equal(signal.aborted,true);
  wait.resolve();await flush();
  assert.deepEqual(f.calls,['play','load:c']);
  assert.equal(f.series.getCurrentEpisode().id,'c');
  f.player.destroy();f.series.destroy();
});

test('queued manual navigation suppresses automatic play of the intermediate episode',async()=>{
  const hold=deferred(),f=fixture(source=>source.src==='b'?hold.promise:undefined);
  const {ads}=setup(f,()=> 'no-fill');
  await ads.play();await flush();f.end();await flush();
  assert.deepEqual(f.calls,['play','load:b']);
  const manual=f.series.selectEpisode('c');hold.resolve();
  await manual;await flush();
  assert.deepEqual(f.calls,['play','load:b','load:c']);
  assert.equal(f.series.getCurrentEpisode().id,'c');
  f.player.destroy();f.series.destroy();
});

test('post-roll failure is reported but does not prevent navigation',async()=>{
  const f=fixture(),errors=[];
  const {ads}=setup(f,ctx=>{if(ctx.break.id==='post'){ctx.markStarted();throw Error('ad failed')}return 'no-fill'},{onError:error=>errors.push(error)});
  await ads.play();await flush();f.end();await flush();
  assert.deepEqual(f.calls,['play','load:b','play']);
  assert.equal(errors[0].message,'ad failed');
  f.player.destroy();f.series.destroy();
});

test('a stale or cancelled completion does not submit a navigation request',async()=>{
  const f=fixture(),controller=new AbortController();
  const callback=createAdPlaylistCompletion(f.player,f.series,()=>f.player.play());
  await callback({sourceRevision:99,signal:controller.signal});
  controller.abort();
  await callback({sourceRevision:0,signal:controller.signal});
  assert.deepEqual(f.calls,[]);
  f.player.destroy();f.series.destroy();
});

test('an invalid beforeNext decision rejects without next-selection or content playback',async()=>{
  const f=fixture(),controller=new AbortController();
  f.end();
  const complete=createAdPlaylistCompletion(f.player,f.series,()=>f.player.play(),{beforeNext:async()=>({allow:true})});
  try{
    await assert.rejects(complete({sourceRevision:0,signal:controller.signal}),TypeError);
    assert.deepEqual(f.calls,[]);assert.equal(f.series.getCurrentEpisode().id,'a');
    assert.equal(f.series.getState().pendingIndex,null);assert.equal(f.player.sourceRevision,0);
  }finally{f.player.destroy();f.series.destroy()}
});

for(const supersede of ['abort','source']){
  test('a true beforeNext resolution does not authorize stale completion after '+supersede,async()=>{
    const f=fixture(),controller=new AbortController(),hold=deferred();
    f.end();
    let entered=0;
    const complete=createAdPlaylistCompletion(f.player,f.series,()=>f.player.play(),{beforeNext:()=>{entered++;return hold.promise}});
    const pending=complete({sourceRevision:0,signal:controller.signal});
    try{
      await flush();assert.equal(entered,1);
      if(supersede==='abort')controller.abort();
      else await f.series.selectEpisode('c');
      const reads=f.reads();
      hold.resolve(true);await pending;
      assert.equal(f.reads(),reads);
      assert.deepEqual(f.calls,supersede==='abort'?[]:['load:c']);
      assert.equal(f.series.getCurrentEpisode().id,supersede==='abort'?'a':'c');
      assert.equal(f.series.getState().pendingIndex,null);
    }finally{hold.resolve(false);await pending;f.player.destroy();f.series.destroy()}
  });
}

test('failed automatic load is not retried and does not request content play',async()=>{
  const f=fixture(()=>{throw Error('source failed')}),errors=[];
  const {ads}=setup(f,()=> 'no-fill',{onError:error=>errors.push(error)});
  await ads.play();await flush();f.end();f.emit();await flush();
  assert.deepEqual(f.calls,['play','load:b']);
  assert.equal(f.series.getCurrentEpisode(),null);
  assert.equal(errors.length,1);
  assert.equal(errors[0].message,'source failed');
  // A load advances source revision even on failure. Report the failure, but never retry.
  f.player.destroy();f.series.destroy();
});


test('a stale completion callback cannot block observation of a newer source revision',async()=>{
  const f=fixture(),held=deferred(),completed=[];
  const {ads}=setup(f,()=> 'no-fill',{
    schedule:[],
    async onContentEnded(ctx){completed.push(ctx);if(ctx.sourceRevision===0)await held.promise}
  });
  await ads.play();await flush();f.end();await flush();
  assert.equal(completed.length,1);
  await f.series.selectEpisode('b');await ads.play();await flush();
  assert.equal(completed[0].signal.aborted,true);
  f.end();await flush();
  assert.deepEqual(completed.map(ctx=>ctx.sourceRevision),[0,1]);
  held.resolve();await flush();
  f.player.destroy();f.series.destroy();
});

test('removing the advertising controller during automatic source loading never restarts content',async()=>{
  const held=deferred(),f=fixture(()=>held.promise);
  const {ads,off}=setup(f,()=> 'no-fill');
  await ads.play();await flush();f.end();await flush();
  assert.deepEqual(f.calls,['play','load:b']);
  off();held.resolve();await flush();
  assert.deepEqual(f.calls,['play','load:b']);
  assert.equal(f.series.getCurrentEpisode().id,'b');
  f.player.destroy();f.series.destroy();
});


test('countdown begins only after post-roll and advance releases the next pre-roll',async()=>{
  const f=fixture(),post=deferred(),countdown=createNextItemCountdown();
  const ads=createAdController(f.player,{schedule,providers:[{id:'direct',async playBreak(ctx){
    f.calls.push(ctx.break.id+':'+ctx.sourceRevision);ctx.markStarted();
    if(ctx.break.id==='post')await post.promise;return 'completed'
  }}],onContentEnded:createAdPlaylistCompletion(f.player,f.series,()=>ads.play(),{beforeNext:countdown.wait})});
  f.player.use(ads.plugin);
  await ads.play();await flush();f.end();await flush();
  assert.equal(countdown.getState().phase,'idle');
  post.resolve();await flush();
  assert.equal(countdown.getState().phase,'waiting');assert.equal(countdown.getState().next.id,'b');
  assert.deepEqual(f.calls,['pre:0','play','post:0']);
  countdown.advance();await flush();
  assert.deepEqual(f.calls,['pre:0','play','post:0','load:b','pre:1','play']);
  countdown.destroy();f.player.destroy();f.series.destroy();
});

test('cancel, replay and manual selection supersede a pending automatic transition',async()=>{
  for(const action of ['cancel','replay','select','remove']){
    const f=fixture(),countdown=createNextItemCountdown();
    const ads=createAdController(f.player,{providers:[],onContentEnded:createAdPlaylistCompletion(f.player,f.series,()=>ads.play(),{beforeNext:countdown.wait})});
    const off=f.player.use(ads.plugin);
    await ads.play();await flush();f.end();await flush();
    assert.equal(countdown.getState().phase,'waiting');
    if(action==='cancel')countdown.cancel();
    if(action==='replay')await ads.play();
    if(action==='select')await f.series.selectEpisode('c');
    if(action==='remove')off();
    await flush();assert.equal(countdown.advance(),false);
    assert.deepEqual(f.calls,action==='replay'?['play','play']:action==='select'?['play','load:c']:['play']);
    if(action==='replay'){
      f.end();await flush();assert.equal(countdown.getState().phase,'waiting');countdown.cancel();
    }
    countdown.destroy();f.player.destroy();f.series.destroy();
  }
});

test('a late decision cannot navigate when the user has resumed the same source',async()=>{
  const f=fixture(),gate=deferred();
  const ads=createAdController(f.player,{providers:[],onContentEnded:createAdPlaylistCompletion(f.player,f.series,()=>ads.play(),{beforeNext:()=>gate.promise})});
  f.player.use(ads.plugin);await ads.play();await flush();f.end();await flush();
  // Even a raw host playback command invalidates the ended-state observation.
  await f.player.play();gate.resolve(true);await flush();
  assert.deepEqual(f.calls,['play','play']);
  f.player.destroy();f.series.destroy();
});

test('unmanaged source identity cannot trigger automatic playlist completion',async()=>{
  const f=fixture(),decisions=[];
  const ads=createAdController(f.player,{providers:[],onContentEnded:createAdPlaylistCompletion(f.player,f.series,()=>ads.play(),{beforeNext:ctx=>{decisions.push(ctx);return true}})});
  f.player.use(ads.plugin);await f.player.loadSource({kind:'custom',src:'external'});
  await ads.play();await flush();f.end();await flush();
  assert.deepEqual(f.calls,['load:external','play']);assert.deepEqual(decisions,[]);
  f.player.destroy();f.series.destroy();
});

test('external source selected by a pending episode observer supersedes ad-driven navigation',async()=>{
  const f=fixture(),errors=[];
  const {ads}=setup(f,()=> 'no-fill',{schedule:[],onError:error=>errors.push(error)});
  let external;
  f.series.subscribe(state=>{
    if(state.pendingIndex===1&&!external)external=f.player.loadSource({kind:'custom',src:'external'});
  });
  await ads.play();await flush();f.end();await flush();await external;await flush();
  assert.deepEqual(f.calls,['play','load:external']);
  assert.equal(f.series.getState().pendingIndex,null);
  assert.equal(f.series.getCurrentEpisode().id,'a');
  assert.deepEqual(errors,[]);
  f.player.destroy();f.series.destroy();
});

test('immediate playlist completion also requires a fresh ended observation',async()=>{
  const f=fixture(),controller=new AbortController();
  const complete=createAdPlaylistCompletion(f.player,f.series,()=>f.player.play());
  await f.player.play();
  await complete({sourceRevision:0,signal:controller.signal});
  assert.deepEqual(f.calls,['play']);
  assert.equal(f.series.getCurrentEpisode().id,'a');
  f.end();
  await complete({sourceRevision:0,signal:controller.signal});
  assert.deepEqual(f.calls,['play','load:b','play']);
  assert.equal(f.series.getCurrentEpisode().id,'b');
  f.player.destroy();f.series.destroy();
});

test('abort of a completion during pending playlist publication prevents the next source load',async()=>{
  const f=fixture(),controller=new AbortController();
  const complete=createAdPlaylistCompletion(f.player,f.series,()=>f.player.play());
  f.series.subscribe(state=>{if(state.pendingIndex===1)controller.abort()});
  f.end();
  await complete({sourceRevision:0,signal:controller.signal});
  assert.deepEqual(f.calls,[]);
  assert.equal(f.series.getCurrentEpisode().id,'a');assert.equal(f.series.getState().pendingIndex,null);
  assert.equal(f.player.sourceRevision,0);
  f.player.destroy();f.series.destroy();
});

test('removing advertising while its navigation is pending prevents source admission',async()=>{
  const f=fixture(),errors=[];
  const {ads,off}=setup(f,()=> 'no-fill',{schedule:[],onError:error=>errors.push(error)});
  f.series.subscribe(state=>{if(state.pendingIndex===1)off()});
  await ads.play();await flush();f.end();await flush();
  assert.deepEqual(f.calls,['play']);assert.deepEqual(errors,[]);
  assert.equal(f.series.getCurrentEpisode().id,'a');assert.equal(f.series.getState().pendingIndex,null);
  f.player.destroy();f.series.destroy();
});

test('a manually admitted advertising break cancels an outstanding next-episode decision',async()=>{
  const f=fixture(),countdown=createNextItemCountdown(),hold=deferred(),errors=[];
  const ads=createAdController(f.player,{schedule:[{id:'manual',position:90}],
    providers:[{id:'direct',async playBreak(ctx){
      f.calls.push(ctx.break.id);ctx.markStarted();await hold.promise;return 'completed';
    }}],onContentEnded:createAdPlaylistCompletion(f.player,f.series,()=>ads.play(),{beforeNext:countdown.wait}),
    onError:error=>errors.push(error)});
  f.player.use(ads.plugin);await ads.play();await flush();f.end();await flush();
  assert.equal(countdown.getState().phase,'waiting');
  // Invalid requests must not cancel an otherwise valid completion decision.
  await assert.rejects(ads.runBreak('unknown'),RangeError);
  assert.equal(countdown.getState().phase,'waiting');
  const manual=ads.runBreak('manual');await flush();
  assert.equal(ads.getState().phase,'playing');
  assert.equal(countdown.getState().phase,'idle');assert.equal(countdown.advance(),false);
  assert.deepEqual(f.calls,['play','manual']);
  hold.resolve();assert.equal(await manual,'completed');await flush();
  assert.equal(f.series.getCurrentEpisode().id,'a');assert.deepEqual(errors,[]);
  assert.deepEqual(f.calls,['play','manual']);
  // A new actual playback-to-end transition can offer another decision.
  await ads.play();await flush();f.end();await flush();
  assert.equal(countdown.getState().phase,'waiting');
  countdown.advance();await flush();
  assert.deepEqual(f.calls,['play','manual','play','load:b','play']);
  countdown.destroy();f.player.destroy();f.series.destroy();
});

test('completion abort observers cannot reenter an admitted replay or manual ad',async()=>{
  for(const mode of ['play','manual']){
    const f=fixture(),gate=deferred(),errors=[],nested=[];
    const ads=createAdController(f.player,{schedule:[{id:'manual',position:90}],
      providers:[{id:'direct',playBreak(ctx){ctx.markStarted();f.calls.push(ctx.break.id);return 'completed'}}],
      async onContentEnded({signal}){
        signal.addEventListener('abort',()=>{
          const attempt=ads.play();
          nested.push(attempt.then(()=>null,error=>error));
        },{once:true});
        await gate.promise;
      },onError:error=>errors.push(error)});
    f.player.use(ads.plugin);await ads.play();await flush();f.end();await flush();
    if(mode==='play')await ads.play();else assert.equal(await ads.runBreak('manual'),'completed');
    assert.equal(nested.length,1);assert.equal((await nested[0]).name,'AdBreakInProgressError');
    gate.resolve();await flush();
    assert.deepEqual(f.calls,mode==='play'?['play','play']:['play','manual']);
    assert.deepEqual(errors,[]);assert.equal(ads.getState().busy,false);
    f.player.destroy();f.series.destroy();
  }
});

test('ad completion independently guards source admission when its host signal has not been aborted',async()=>{
  const f=fixture(),controller=new AbortController();
  const complete=createAdPlaylistCompletion(f.player,f.series,()=>f.player.play());
  let external;
  f.series.subscribe(state=>{
    if(state.pendingIndex===1&&!external)external=f.player.loadSource({kind:'custom',src:'external'});
  });
  f.end();
  await complete({sourceRevision:0,signal:controller.signal});
  await external;
  assert.equal(controller.signal.aborted,false);
  assert.deepEqual(f.calls,['load:external']);
  assert.equal(f.series.getCurrentEpisode().id,'a');
  assert.equal(f.series.getState().pendingIndex,null);
  assert.equal(f.player.sourceRevision,1);
  f.player.destroy();f.series.destroy();
});
