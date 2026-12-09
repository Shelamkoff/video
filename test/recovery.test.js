import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoSessionManager,VideoSessionCleanupError} from '../src/session.js';
import {createRecoveringSessionOpener,VideoRecoveryExhaustedError,waitForVideoReady,capturePlaybackCheckpoint,recoverVideoPlayback,createPlaybackRecovery} from '../src/recovery.js';

import {createVideoSeries} from '../src/series.js';
import {PlaylistReloadConflictError} from '../src/playlist.js';
import {createAdController} from '../src/ads.js';
import {createStitchedTimeline,createStitchedContentCoordinates} from '../src/ads/ssai.js';

const source=src=>({kind:'native',src});
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function flush(){for(let i=0;i<80;i++)await Promise.resolve()}
function fixture(request,log,{dispose,reader}={}){
  let state={duration:null,paused:true},reads=0;
  const listeners=new Set(),errors=new Set();
  const player=createVideoPlayer({
    getState(){reads++;return reader?reader():state},
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    subscribeErrors(fn){errors.add(fn);return()=>errors.delete(fn)},
    play(){log.push('play')},pause(){},
    loadSource(){state={duration:null,paused:true}}
  });
  return {session:{player,source:request,async destroy(){player.destroy();log.push('close:'+request.src);await dispose?.()}},
    update(patch){state={...state,...patch};for(const fn of listeners)fn()},
    fail(fatal=true){for(const fn of errors)fn({provider:'native',code:'network',message:'Media failed',fatal})},
    count:()=>listeners.size+errors.size,reads:()=>reads};
}
const signal=()=>new AbortController().signal;
const attempts=(...values)=>()=>values.map(src=>({source:source(src)}));

test('ordered retry and fallback retain logical identity and destroy failed sessions first',async()=>{
  const log=[],errors=[],verification=Error('bad metadata');
  const opener=createRecoveringSessionOpener(request=>{
    log.push('open:'+request.src);
    return fixture(request,log).session;
  },{
    plan:attempts('primary','primary','backup'),
    shouldRetry(error,ctx){errors.push([error,ctx.attempt.index,ctx.next.source.src]);return true},
    verify(session){if(session.source.src==='primary')throw verification}
  });
  const manager=createVideoSessionManager({openSource:opener});
  await manager.open(source('movie'));
  assert.deepEqual(manager.source,source('movie'));
  assert.deepEqual(manager.resolvedSource,source('backup'));
  assert.equal(manager.player.sourceRevision,1);
  assert.deepEqual(log,['open:primary','close:primary','open:primary','close:primary','open:backup']);
  assert.deepEqual(errors,[[verification,0,'primary'],[verification,1,'backup']]);
  await manager.destroy();assert.equal(log.at(-1),'close:backup');
});

test('retry delays are abortable and do not begin an obsolete attempt',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const controller=new AbortController(),calls=[];
  const opener=createRecoveringSessionOpener(request=>{calls.push(request.src);throw Error('offline')},{
    plan:()=>[{source:source('a')},{source:source('b'),delayMs:1000}],shouldRetry:()=>true
  });
  const pending=opener(source('movie'),controller.signal),failure=assert.rejects(pending,{name:'AbortError'});
  await flush();assert.deepEqual(calls,['a']);
  t.mock.timers.tick(500);await flush();assert.deepEqual(calls,['a']);
  controller.abort();await failure;t.mock.timers.tick(2000);await flush();
  assert.deepEqual(calls,['a']);
});

test('late successful opening after abort is disposed, never verified or retried',async()=>{
  const log=[],gate=deferred(),controller=new AbortController();
  const opener=createRecoveringSessionOpener(async request=>{await gate.promise;return fixture(request,log).session},{
    plan:attempts('a','b'),shouldRetry:()=>{throw Error('unexpected retry')},verify:()=>{throw Error('unexpected verification')}
  });
  const pending=opener(source('movie'),controller.signal),failure=assert.rejects(pending,{name:'AbortError'});
  await flush();controller.abort();gate.resolve();await failure;
  assert.deepEqual(log,['close:a']);
});

test('ordinary exhaustion, classifier refusal, and cancellation are distinct',async()=>{
  const failure=Error('network'),calls=[];
  const open=request=>{calls.push(request.src);throw failure};
  const exhausted=createRecoveringSessionOpener(open,{plan:attempts('a','b'),shouldRetry:()=>true});
  await assert.rejects(exhausted(source('movie'),signal()),error=>error instanceof VideoRecoveryExhaustedError&&error.errors.length===2);
  assert.deepEqual(calls,['a','b']);
  const refused=createRecoveringSessionOpener(open,{plan:attempts('a','b'),shouldRetry:()=>false});
  await assert.rejects(refused(source('movie'),signal()),error=>error===failure);
  const bad=createRecoveringSessionOpener(open,{plan:attempts('a','b'),shouldRetry:()=>undefined});
  await assert.rejects(bad(source('movie'),signal()),TypeError);
  const cancelled=createRecoveringSessionOpener(()=>{throw Object.assign(Error('cancelled'),{name:'AbortError'})},{plan:attempts('a','b'),shouldRetry:()=>{throw Error('not called')}});
  await assert.rejects(cancelled(source('movie'),signal()),{name:'AbortError'});
});

test('uncertain cleanup prevents fallback and poisons the manager',async()=>{
  const log=[],opener=createRecoveringSessionOpener(request=>{
    log.push('open:'+request.src);return fixture(request,log,{dispose(){throw Error('cleanup failed')}}).session;
  },{plan:attempts('a','b'),shouldRetry:()=>true,verify(){throw Error('verification failed')}});
  const manager=createVideoSessionManager({openSource:opener});
  await assert.rejects(manager.open(source('movie')),VideoSessionCleanupError);
  await assert.rejects(manager.open(source('other')),/requires replacement/);
  assert.deepEqual(log,['open:a','close:a']);
  await manager.destroy();
});

test('invalid plans and returned session contracts are rejected without retries',async()=>{
  const log=[],open=request=>fixture({...request,src:'wrong'},log).session;
  assert.throws(()=>createRecoveringSessionOpener(open,{}),TypeError);
  for(const plan of [()=>[],()=>null,()=>[{source:source('a'),delayMs:-1}],()=>[{source:null}]]){
    const opener=createRecoveringSessionOpener(open,{plan,shouldRetry:()=>true});
    await assert.rejects(opener(source('movie'),signal()));
  }
  const opener=createRecoveringSessionOpener(open,{plan:attempts('a','b'),shouldRetry:()=>true});
  await assert.rejects(opener(source('movie'),signal()),/Invalid owned recovery session/);
  assert.deepEqual(log,['close:wrong']);
});

test('readiness ignores zero duration and nonfatal errors and resolves confirmed metadata',async()=>{
  const f=fixture(source('a'),[]);
  const pending=waitForVideoReady(f.session.player,{timeoutMs:1000});
  await flush();f.update({duration:0});f.fail(false);await flush();
  assert.equal(f.count(),2);
  f.update({duration:12});const ready=await pending;
  assert.equal(ready.duration,12);assert.equal(f.count(),0);
  await f.session.destroy();
  const live=fixture(source('live'),[]);
  const liveReady=waitForVideoReady(live.session.player,{timeoutMs:1000});
  live.update({live:true,duration:Infinity});
  assert.equal((await liveReady).live,true);assert.equal(live.count(),0);
  await live.session.destroy();
});

test('readiness fatal error and source changes release listeners',async()=>{
  const f=fixture(source('a'),[]);
  const pending=waitForVideoReady(f.session.player,{timeoutMs:1000}),failed=assert.rejects(pending,/Media failed/);
  f.fail();await failed;assert.equal(f.count(),0);
  const next=waitForVideoReady(f.session.player,{timeoutMs:1000}),changed=assert.rejects(next,/source changed/);
  await f.session.player.loadSource(source('b'));await changed;assert.equal(f.count(),0);
  await f.session.destroy();
});

test('readiness timeout and abort are independent of stalled provider observations',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const hold=deferred(),f=fixture(source('a'),[],{reader:()=>hold.promise});
  const pending=waitForVideoReady(f.session.player,{timeoutMs:50}),failure=assert.rejects(pending,/timeout/);
  t.mock.timers.tick(50);await failure;assert.equal(f.count(),0);
  const controller=new AbortController(),next=waitForVideoReady(f.session.player,{timeoutMs:1000,signal:controller.signal});
  const aborted=assert.rejects(next,{name:'AbortError'});controller.abort();await aborted;
  hold.reject(Error('late read'));await flush();assert.equal(f.count(),0);
  await f.session.destroy();
});


function playbackFixture(){
  const calls=[],listeners=new Set(),errors=new Set();
  let state={duration:100,currentTime:0,paused:true,ended:false},ranges=[[0,100]];
  const emit=()=>{for(const listener of [...listeners])listener()};
  const player=createVideoPlayer({
    getState:()=>state,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    subscribeErrors(fn){errors.add(fn);return()=>errors.delete(fn)},
    play(){calls.push('play');state={...state,paused:false};emit()},
    pause(){state={...state,paused:true};emit()},
    loadSource(request){calls.push('load:'+request.src);state={duration:100,currentTime:0,paused:true,ended:false};emit()},
    seek(value){calls.push('seek:'+value);state={...state,currentTime:value};emit()},
    getTimeline:()=>({buffered:[],seekable:ranges})
  });
  const series=createVideoSeries(player,{id:'show',seasons:[{id:'one',number:1,episodes:[
    {id:'a',number:1,source:source('a')},{id:'b',number:2,source:source('b')}
  ]}]});
  return {player,series,calls,update(patch){state={...state,...patch};emit()},ranges(value){ranges=value;emit()},
    fail(fatal=true){for(const fn of [...errors])fn({provider:'native',code:'network',message:'Network failure',fatal})}};
}

test('recovery reloads the same episode, restores the seekable position and does not repeat consumed pre-roll',async()=>{
  const f=playbackFixture();
  const shown=[];
  const ads=createAdController(f.player,{schedule:[{id:'pre',position:'pre'}],providers:[{id:'ad',playBreak(ctx){shown.push(ctx.break.id);ctx.markStarted();return 'completed'}}]});
  f.player.use(ads.plugin);
  await f.series.selectEpisode('a');await ads.play();f.update({currentTime:30});
  const checkpoint=await capturePlaybackCheckpoint(f.player);
  assert.equal(checkpoint.resume,true);assert.equal(checkpoint.position,30);
  const oldContent=f.player.contentRevision;
  const result=await recoverVideoPlayback(f.player,{checkpoint,playlist:f.series,timeoutMs:1000,blocked:()=>ads.getState().busy,resume:()=>ads.play()});
  assert.deepEqual(result,{status:'recovered',restoredPosition:30,resumed:true});
  assert.deepEqual(f.calls,['load:a','play','load:a','seek:30','play']);
  assert.deepEqual(shown,['pre']);
  assert.equal(f.player.sourceRevision,2);assert.equal(f.player.contentRevision,oldContent);
  assert.equal(f.series.getState().currentSourceRevision,2);
  assert.equal(f.series.getCurrentEpisode().id,'a');
  await f.series.selectEpisode('b');await ads.play();assert.deepEqual(shown,['pre','pre']);
  f.player.destroy();f.series.destroy();
});

test('same-content recovery preserves paused intent and rejects obsolete checkpoints',async()=>{
  const f=playbackFixture();await f.series.selectEpisode('a');f.update({currentTime:20});
  const checkpoint=await capturePlaybackCheckpoint(f.player);
  const recovered=await recoverVideoPlayback(f.player,{checkpoint,playlist:f.series,timeoutMs:1000});
  assert.deepEqual(recovered,{status:'recovered',restoredPosition:20,resumed:false});
  assert.deepEqual(f.calls,['load:a','load:a','seek:20']);
  const stale=await recoverVideoPlayback(f.player,{checkpoint,playlist:f.series,timeoutMs:1000});
  assert.equal(stale.status,'cancelled');
  f.player.destroy();f.series.destroy();
});

test('recovery waits for a seekable range and cancellation prevents late seek or resume',async()=>{
  const f=playbackFixture();await f.series.selectEpisode('a');await f.player.play();f.update({currentTime:25});
  const checkpoint=await capturePlaybackCheckpoint(f.player);
  f.ranges([]);
  const controller=new AbortController();
  const pending=recoverVideoPlayback(f.player,{checkpoint,playlist:f.series,timeoutMs:1000,signal:controller.signal});
  await flush();assert.deepEqual(f.calls,['load:a','play','load:a']);
  controller.abort();
  assert.equal((await pending).status,'cancelled');
  f.ranges([[0,100]]);await flush();
  assert.deepEqual(f.calls,['load:a','play','load:a']);
  f.player.destroy();f.series.destroy();
});

test('a same-source reload requires an accepted descriptor; a normal load starts a new content revision',async()=>{
  const f=playbackFixture();
  await assert.rejects(f.player.reloadSource(),/No accepted source/);
  await assert.rejects(f.series.reload(),/No current committed/);
  await f.player.loadSource(source('a'));
  assert.equal(f.player.contentRevision,1);await f.player.reloadSource();
  assert.equal(f.player.sourceRevision,2);assert.equal(f.player.contentRevision,1);
  await f.player.loadSource(source('a'));assert.equal(f.player.contentRevision,2);
  f.player.destroy();f.series.destroy();
});

test('blocked recovery and invalid checkpoints cannot issue a reload',async()=>{
  const f=playbackFixture();await f.series.selectEpisode('a');f.update({currentTime:10});
  const checkpoint=await capturePlaybackCheckpoint(f.player);
  assert.equal((await recoverVideoPlayback(f.player,{checkpoint,timeoutMs:1000,blocked:()=>true})).status,'cancelled');
  await assert.rejects(recoverVideoPlayback(f.player,{checkpoint:{...checkpoint,position:-1},timeoutMs:1000}),TypeError);
  f.update({seeking:true});assert.equal(await capturePlaybackCheckpoint(f.player),null);
  assert.deepEqual(f.calls,['load:a']);
  f.player.destroy();f.series.destroy();
});


test('a queued stale reload cannot be confused with a successful same-item replacement',async()=>{
  const hold=deferred(),calls=[];
  let state={duration:100,currentTime:20,paused:true,ended:false};
  const player=createVideoPlayer({
    getState:()=>state,subscribe:()=>()=>{},play:()=>hold.promise,pause(){},
    loadSource(request){calls.push('load:'+request.src)},seek(value){calls.push('seek:'+value)},
    getTimeline:()=>({buffered:[],seekable:[[0,100]]})
  });
  const series=createVideoSeries(player,{id:'show',seasons:[{id:'one',number:1,episodes:[{id:'a',number:1,source:source('a')}]}]});
  await series.selectEpisode('a');
  const checkpoint=await capturePlaybackCheckpoint(player);
  const playing=series.selectEpisode('a',{play:true});
  const other=series.reload();
  const recovering=recoverVideoPlayback(player,{checkpoint,playlist:series,timeoutMs:1000});
  hold.resolve();await playing;await other;
  assert.equal((await recovering).status,'cancelled');
  assert.deepEqual(calls,['load:a','load:a']);
  series.destroy();player.destroy();
});


test('automatic recovery coalesces error bursts, preserves ads and limits admissions per content',async()=>{
  const f=playbackFixture(),results=[],shown=[];
  const ads=createAdController(f.player,{schedule:[{id:'pre',position:'pre'}],providers:[{id:'ad',playBreak(ctx){shown.push(ctx.break.id);ctx.markStarted();return 'completed'}}]});
  f.player.use(ads.plugin);
  const recovery=createPlaybackRecovery(f.player,{playlist:f.series,timeoutMs:1000,maxRecoveries:1,
    shouldRecover:error=>error.fatal===true,blocked:()=>ads.getState().busy,resume:()=>ads.play(),onResult:result=>results.push(result)});
  f.player.use(recovery.plugin);
  await f.series.selectEpisode('a');await ads.play();f.update({currentTime:40});await flush();
  f.fail(false);await flush();assert.equal(recovery.getState().attempts,0);
  f.fail();f.fail();f.fail();await flush();
  assert.equal(recovery.getState().busy,false);assert.equal(recovery.getState().attempts,1);
  assert.deepEqual(results,[{status:'recovered',restoredPosition:40,resumed:true}]);
  assert.deepEqual(shown,['pre']);
  assert.deepEqual(f.calls,['load:a','play','load:a','seek:40','play']);
  f.fail();await flush();assert.equal(results.length,1);
  await f.series.selectEpisode('b');await ads.play();f.update({currentTime:12});await flush();
  assert.equal(recovery.getState().attempts,0);f.fail();await flush();
  assert.equal(results.length,2);assert.equal(results[1].restoredPosition,12);
  assert.deepEqual(shown,['pre','pre']);
  f.player.destroy();f.series.destroy();
});

test('blocked, ended or seeking observations do not initiate automatic recovery',async()=>{
  const f=playbackFixture();let blocked=false,classified=0;
  const recovery=createPlaybackRecovery(f.player,{playlist:f.series,timeoutMs:1000,maxRecoveries:2,blocked:()=>blocked,shouldRecover(){classified++;return true}});
  f.player.use(recovery.plugin);
  await f.series.selectEpisode('a');await f.player.play();f.update({currentTime:10});await flush();
  blocked=true;f.fail();await flush();assert.equal(classified,0);
  blocked=false;f.update({seeking:true});await flush();f.fail();await flush();assert.equal(classified,0);
  f.update({seeking:false,ended:true,paused:true});await flush();f.fail();await flush();assert.equal(classified,0);
  assert.equal(recovery.getState().attempts,0);assert.deepEqual(f.calls,['load:a','play']);
  f.player.destroy();f.series.destroy();
});

test('automatic recovery can be cancelled during readiness without late seek or resume',async()=>{
  const f=playbackFixture(),results=[];
  const recovery=createPlaybackRecovery(f.player,{playlist:f.series,timeoutMs:1000,maxRecoveries:2,shouldRecover:()=>true,onResult:result=>results.push(result)});
  f.player.use(recovery.plugin);
  await f.series.selectEpisode('a');await f.player.play();f.update({currentTime:20});await flush();
  f.ranges([]);f.fail();await flush();
  assert.equal(recovery.getState().busy,true);assert.equal(recovery.cancel(),true);assert.equal(recovery.cancel(),false);
  await flush();f.ranges([[0,100]]);await flush();
  assert.deepEqual(results,[{status:'cancelled',restoredPosition:null,resumed:false}]);
  assert.deepEqual(f.calls,['load:a','play','load:a']);
  f.player.destroy();f.series.destroy();
});

test('manual source selection cancels an older automatic recovery without altering the new episode',async()=>{
  const f=playbackFixture(),results=[];
  const recovery=createPlaybackRecovery(f.player,{playlist:f.series,timeoutMs:1000,maxRecoveries:2,shouldRecover:()=>true,onResult:result=>results.push(result)});
  f.player.use(recovery.plugin);
  await f.series.selectEpisode('a');await f.player.play();f.update({currentTime:20});await flush();
  f.ranges([]);f.fail();await flush();assert.equal(recovery.getState().busy,true);
  await f.series.selectEpisode('b');f.ranges([[0,100]]);await flush();
  assert.equal(recovery.getState().busy,false);assert.equal(recovery.getState().attempts,0);
  assert.deepEqual(results,[]);assert.deepEqual(f.calls,['load:a','play','load:a','load:b']);
  f.player.destroy();f.series.destroy();
});

test('invalid classifier and disposal are isolated; unavailable error channel is rejected',async()=>{
  const f=playbackFixture(),errors=[];
  assert.throws(()=>createPlaybackRecovery(f.player,{timeoutMs:100,maxRecoveries:0,shouldRecover:()=>true}),RangeError);
  const recovery=createPlaybackRecovery(f.player,{playlist:f.series,timeoutMs:1000,maxRecoveries:1,shouldRecover:()=>null,onError:error=>errors.push(error)});
  const off=f.player.use(recovery.plugin);
  await f.series.selectEpisode('a');await f.player.play();f.update({currentTime:10});await flush();f.fail();await flush();
  assert.equal(errors.length,1);assert.match(errors[0].message,/boolean/);assert.equal(recovery.getState().attempts,0);
  off();assert.equal(recovery.getState().phase,'disposed');assert.throws(()=>recovery.subscribe(()=>{}),/disposed/);
  assert.throws(()=>f.player.use(recovery.plugin),/cannot be reinstalled/);
  f.player.destroy();f.series.destroy();
  const minimal=createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){}});
  assert.throws(()=>createPlaybackRecovery(minimal,{timeoutMs:100,maxRecoveries:1,shouldRecover:()=>true}),TypeError);
  minimal.destroy();
});


test('a successful delayed retry starts only after its configured delay',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const calls=[];
  const opener=createRecoveringSessionOpener(request=>{
    calls.push(request.src);if(request.src==='a')throw Error('offline');return fixture(request,[]).session
  },{plan:()=>[{source:source('a')},{source:source('b'),delayMs:100}],shouldRetry:()=>true});
  const pending=opener(source('movie'),signal());
  await flush();t.mock.timers.tick(99);await flush();assert.deepEqual(calls,['a']);
  t.mock.timers.tick(1);const opened=await pending;
  assert.deepEqual(calls,['a','b']);assert.equal(opened.resolvedSource.src,'b');await opened.destroy();
});

test('abort during retry classification or verification never opens a later candidate',async()=>{
  for(const phase of ['classification','verification']){
    const controller=new AbortController(),hold=deferred(),calls=[];
    const opener=createRecoveringSessionOpener(request=>{
      calls.push(request.src);
      if(phase==='classification')throw Error('retryable');
      return fixture(request,calls).session;
    },{
      plan:attempts('a','b'),shouldRetry:()=>hold.promise,verify:()=>hold.promise
    });
    const pending=opener(source('movie'),controller.signal),failed=assert.rejects(pending,{name:'AbortError'});
    await flush();controller.abort();hold.resolve(true);await failed;
    assert.deepEqual(calls,phase==='verification'?['a','close:a']:['a']);
  }
});

test('ordinary nested recovery exhaustion can fall back; unknown aggregate failures are terminal',async()=>{
  const inner=new VideoRecoveryExhaustedError([Error('primary failed')]),calls=[];
  const opener=createRecoveringSessionOpener(request=>{
    calls.push(request.src);if(request.src==='a')throw inner;return fixture(request,[]).session;
  },{plan:attempts('a','b'),shouldRetry:()=>true});
  const opened=await opener(source('movie'),signal());await opened.destroy();assert.deepEqual(calls,['a','b']);
  const fatal=createRecoveringSessionOpener(()=>{throw new AggregateError([Error('unknown')])},{
    plan:attempts('a','b'),shouldRetry:()=>{throw Error('not called')}
  });
  await assert.rejects(fatal(source('movie'),signal()),VideoSessionCleanupError);
});

test('metadata readiness validates input and refuses nonseekable or out-of-range positions',async()=>{
  const f=fixture(source('a'),[]);
  await assert.rejects(waitForVideoReady(null,{timeoutMs:100}),TypeError);
  for(const timeoutMs of [0,Infinity,NaN,2147483648])await assert.rejects(waitForVideoReady(f.session.player,{timeoutMs}),RangeError);
  await assert.rejects(waitForVideoReady(f.session.player,{timeoutMs:100,position:-1}),RangeError);
  const controller=new AbortController();controller.abort();
  await assert.rejects(waitForVideoReady(f.session.player,{timeoutMs:100,signal:controller.signal}),{name:'AbortError'});
  f.update({duration:12});
  await assert.rejects(waitForVideoReady(f.session.player,{timeoutMs:100,position:12}),RangeError);
  await assert.rejects(waitForVideoReady(f.session.player,{timeoutMs:100,position:3}),/seekable timeline/);
  f.update({duration:Infinity,live:true});
  await assert.rejects(waitForVideoReady(f.session.player,{timeoutMs:100,position:3}),RangeError);
  await f.session.destroy();
  await assert.rejects(waitForVideoReady(f.session.player,{timeoutMs:100}),/destroyed/);
});

test('readiness handles synchronous registration and observation failures and aggregates cleanup errors',async()=>{
  const broken=createVideoPlayer({getState:()=>({duration:12}),subscribe(){throw Error('subscribe failed')},play(){},pause(){}});
  await assert.rejects(waitForVideoReady(broken,{timeoutMs:100}),/subscribe failed/);broken.destroy();
  const badRead=createVideoPlayer({getState(){throw Error('read failed')},subscribe:()=>()=>{},play(){},pause(){}});
  await assert.rejects(waitForVideoReady(badRead,{timeoutMs:100}),/read failed/);badRead.destroy();
  const cleanup=createVideoPlayer({getState:()=>({duration:12}),subscribe:()=>()=>{throw Error('cleanup failed')},play(){},pause(){}});
  await assert.rejects(waitForVideoReady(cleanup,{timeoutMs:100}),AggregateError);cleanup.destroy();
  const immediate=createVideoPlayer({
    getState:()=>({duration:12}),subscribe(fn){fn();return()=>{}},
    subscribeErrors(fn){fn({provider:'test',code:'x',message:'Immediate fatal',fatal:true});return()=>{}},play(){},pause(){}
  });
  await assert.rejects(waitForVideoReady(immediate,{timeoutMs:100}),/Immediate fatal/);immediate.destroy();
});

test('explicit recovery works without a catalog and does not seek a live timeline',async()=>{
  const calls=[];
  const player=createVideoPlayer({
    getState:()=>({duration:Infinity,live:true,currentTime:100,paused:false,ended:false}),subscribe:()=>()=>{},
    play(){calls.push('play')},pause(){},loadSource(){calls.push('load')}
  });
  await player.loadSource(source('live'));
  const checkpoint=await capturePlaybackCheckpoint(player);
  assert.equal(checkpoint.position,null);assert.equal(checkpoint.resume,true);
  assert.deepEqual(await recoverVideoPlayback(player,{checkpoint,timeoutMs:1000}),{status:'recovered',restoredPosition:null,resumed:true});
  assert.deepEqual(calls,['load','load','play']);
  player.destroy();assert.equal(await capturePlaybackCheckpoint(player),null);
});

test('recovering position that exceeds new duration fails without resuming from zero',async()=>{
  const f=playbackFixture();
  await f.series.selectEpisode('a');await f.player.play();f.update({currentTime:80});
  const checkpoint=await capturePlaybackCheckpoint(f.player);
  f.ranges([]);
  const pending=recoverVideoPlayback(f.player,{checkpoint,playlist:f.series,timeoutMs:1000}),failure=assert.rejects(pending,/outside the recovered VOD/);
  await flush();f.update({duration:50});f.ranges([[0,50]]);
  await failure;
  assert.deepEqual(f.calls,['load:a','play','load:a']);
  f.player.destroy();f.series.destroy();
});

test('automatic recovery reports failure and consumes its budget without recursive retry',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=playbackFixture(),errors=[],states=[];
  const recovery=createPlaybackRecovery(f.player,{playlist:f.series,timeoutMs:100,maxRecoveries:1,shouldRecover:()=>true,
    onError:error=>errors.push(error)});
  const stop=recovery.subscribe(state=>states.push(state));
  assert.throws(()=>recovery.subscribe(null),TypeError);
  f.player.use(recovery.plugin);
  await f.series.selectEpisode('a');await f.player.play();f.update({currentTime:20});await flush();
  f.ranges([]);f.fail();await flush();
  t.mock.timers.tick(100);await flush();
  assert.equal(recovery.getState().lastOutcome,'failed');assert.equal(recovery.getState().busy,false);
  assert.match(errors[0].message,/timeout/);assert.ok(states.some(state=>state.busy));
  f.ranges([[0,100]]);await flush();f.fail();await flush();assert.equal(errors.length,1);
  stop();f.player.destroy();f.series.destroy();
});

test('a classifier reentering the playback error channel cannot recursively admit another recovery',async()=>{
  const f=playbackFixture();let classified=0;
  const recovery=createPlaybackRecovery(f.player,{playlist:f.series,timeoutMs:1000,maxRecoveries:2,shouldRecover(){
    classified++;if(classified===1)f.fail();return true
  }});
  f.player.use(recovery.plugin);
  await f.series.selectEpisode('a');await f.player.play();f.update({currentTime:20});await flush();
  f.fail();await flush();
  assert.equal(classified,1);assert.equal(recovery.getState().attempts,1);
  assert.deepEqual(f.calls,['load:a','play','load:a','seek:20','play']);
  f.player.destroy();f.series.destroy();
});

function mappedFixture(){
  const f=playbackFixture();
  let mapping=null;
  function bind(start,end){
    mapping=createStitchedContentCoordinates(f.player,createStitchedTimeline(100,[{id:'preroll',start,end}]));
    return mapping;
  }
  return {...f,bind,coordinates:()=>mapping,clearMapping(){mapping=null}};
}

test('recovery saves content time and resolves it against the replacement stream ad layout',async()=>{
  const f=mappedFixture();await f.series.selectEpisode('a');f.bind(0,10);
  await f.player.play();f.update({currentTime:40,live:false});
  const checkpoint=await capturePlaybackCheckpoint(f.player,{coordinates:f.coordinates});
  assert.deepEqual(checkpoint,{sourceRevision:1,contentRevision:1,position:30,resume:true,coordinateSpace:'content'});
  await assert.rejects(recoverVideoPlayback(f.player,{checkpoint,timeoutMs:1000}),/coordinate spaces/);
  const raw=await capturePlaybackCheckpoint(f.player);
  await assert.rejects(recoverVideoPlayback(f.player,{checkpoint:raw,coordinates:f.coordinates,timeoutMs:1000}),/coordinate spaces/);
  const pending=recoverVideoPlayback(f.player,{checkpoint,playlist:f.series,coordinates:f.coordinates,timeoutMs:1000});
  await flush();assert.deepEqual(f.calls,['load:a','play','load:a']);
  f.bind(0,20);f.update({currentTime:21,live:false});f.ranges([[20,45]]);await flush();
  assert.deepEqual(f.calls,['load:a','play','load:a']);
  f.ranges([[20,100]]);
  assert.deepEqual(await pending,{status:'recovered',restoredPosition:30,resumed:true});
  assert.deepEqual(f.calls,['load:a','play','load:a','seek:50','play']);
  f.series.destroy();f.player.destroy();
});

test('missing replacement metadata never falls back to raw seek or starts playback',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=mappedFixture();await f.series.selectEpisode('a');f.bind(0,10);
  await f.player.play();f.update({currentTime:40,live:false});
  const checkpoint=await capturePlaybackCheckpoint(f.player,{coordinates:f.coordinates});
  f.clearMapping();
  const pending=recoverVideoPlayback(f.player,{checkpoint,coordinates:f.coordinates,timeoutMs:100});
  const failure=assert.rejects(pending,/timeout/);
  await flush();f.update({currentTime:35,live:false});await flush();
  t.mock.timers.tick(100);await failure;
  assert.deepEqual(f.calls,['load:a','play','load:a']);
  f.series.destroy();f.player.destroy();
});

test('checkpoint capture excludes stitched ad observations and obsolete mappings',async()=>{
  const f=mappedFixture();await f.series.selectEpisode('a');const old=f.bind(0,10);
  f.update({currentTime:5,live:false});
  assert.equal(await capturePlaybackCheckpoint(f.player,{coordinates:f.coordinates}),null);
  f.update({currentTime:40,live:false});
  const pending=capturePlaybackCheckpoint(f.player,{coordinates:f.coordinates});
  f.bind(0,20);
  assert.equal(await pending,null);
  assert.equal((await capturePlaybackCheckpoint(f.player,{coordinates:f.coordinates})).position,20);
  await f.series.selectEpisode('b');
  f.update({currentTime:40,live:false});
  assert.equal(await capturePlaybackCheckpoint(f.player,{coordinates:()=>old}),null);
  f.series.destroy();f.player.destroy();
});

test('automatic mapped recovery waits for the replacement policy and preserves a paused viewer',async()=>{
  const f=mappedFixture(),results=[],checkpoints=[];
  const recovery=createPlaybackRecovery(f.player,{playlist:f.series,timeoutMs:1000,maxRecoveries:2,coordinates:f.coordinates,
    shouldRecover(error,checkpoint){checkpoints.push(checkpoint);return true},onResult:value=>results.push(value)});
  f.player.use(recovery.plugin);await f.series.selectEpisode('a');f.bind(0,10);
  f.update({currentTime:40,live:false});await flush();f.fail();await flush();
  assert.equal(recovery.getState().busy,true);
  f.bind(0,20);f.update({currentTime:21,live:false});await flush();
  assert.equal(recovery.getState().busy,false);
  assert.equal(checkpoints[0].coordinateSpace,'content');assert.equal(checkpoints[0].position,30);
  assert.deepEqual(results,[{status:'recovered',restoredPosition:30,resumed:false}]);
  assert.deepEqual(f.calls,['load:a','load:a','seek:50']);
  f.series.destroy();f.player.destroy();
});

test('automatic mapped recovery discards saved positions during ads or metadata loss',async()=>{
  const f=mappedFixture();let classified=0;
  const recovery=createPlaybackRecovery(f.player,{playlist:f.series,timeoutMs:1000,maxRecoveries:2,coordinates:f.coordinates,
    shouldRecover(){classified++;return true}});
  f.player.use(recovery.plugin);await f.series.selectEpisode('a');f.bind(0,10);
  f.update({currentTime:40,live:false});await flush();
  f.update({currentTime:5});await flush();f.fail();await flush();
  assert.equal(classified,0);
  f.update({currentTime:40});await flush();
  f.clearMapping();f.fail();await flush();
  assert.equal(classified,0);
  f.bind(0,20);f.update({currentTime:40});await flush();
  f.bind(0,30);f.fail();await flush();
  assert.equal(classified,0);assert.equal(recovery.getState().attempts,0);
  assert.deepEqual(f.calls,['load:a']);
  f.series.destroy();f.player.destroy();
});

test('a stale playlist revision independently rejects reload while the same media is still committed',async()=>{
  const hold=deferred(),calls=[];
  let state={duration:100,currentTime:20,paused:true,ended:false};
  const player=createVideoPlayer({
    getState:()=>state,subscribe:()=>()=>{},
    play:()=>hold.promise,pause(){},
    loadSource(request){calls.push('load:'+request.src)}
  });
  const series=createVideoSeries(player,{id:'show',seasons:[{id:'one',number:1,episodes:[
    {id:'a',number:1,source:source('a')},{id:'b',number:2,source:source('b')}
  ]}]});
  await series.selectEpisode('a');
  const before=series.getState(),playing=player.play();
  // Navigation increments the playlist revision, but the active play command
  // refuses source admission before the player changes media revision.
  await assert.rejects(series.selectEpisode('b'),{name:'SourceCommandInProgressError'});
  const after=series.getState();
  assert.equal(after.revision,before.revision+1);
  assert.equal(after.currentSourceRevision,before.currentSourceRevision);
  assert.equal(player.sourceRevision,before.currentSourceRevision);
  assert.equal(after.current.id,'a');
  hold.resolve();await playing;
  await assert.rejects(series.reload({expectedRevision:before.revision,expectedSourceRevision:before.currentSourceRevision}),PlaylistReloadConflictError);
  assert.deepEqual(calls,['load:a']);
  assert.equal(series.getState().pendingIndex,null);
  await series.reload({expectedRevision:after.revision,expectedSourceRevision:after.currentSourceRevision});
  assert.deepEqual(calls,['load:a','load:a']);
  series.destroy();player.destroy();
});

function readinessFixture(){
  let reader=()=>({currentTime:40,duration:100,paused:true,ended:false,live:false}),mapping;
  let rangeReader=()=>({buffered:[],seekable:[[0,100]]});
  const listeners=new Set(),errors=new Set();
  const player=createVideoPlayer({
    getState:()=>reader(),
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    subscribeErrors(fn){errors.add(fn);return()=>errors.delete(fn)},
    getTimeline:()=>rangeReader(),seek(){},play(){},pause(){}
  });
  const emit=()=>{for(const fn of [...listeners])fn()};
  const bind=end=>{mapping=createStitchedContentCoordinates(player,createStitchedTimeline(100,[{id:'pre',start:0,end}]))};
  bind(10);
  return {player,emit,bind,coordinates:()=>mapping,clear(){mapping=null},reader(fn){reader=fn},
    rangeReader(fn){rangeReader=fn},count:()=>listeners.size+errors.size};
}

test('replaced content metadata releases stalled readiness observations without waiting for the old provider',async()=>{
  for(const phase of ['state','range']){
    const f=readinessFixture(),hold=deferred();let calls=0;
    if(phase==='state')f.reader(()=>{calls++;return hold.promise});
    else f.rangeReader(()=>{calls++;return hold.promise});
    let result=null;
    const pending=waitForVideoReady(f.player,{timeoutMs:1000,position:30,coordinates:f.coordinates});
    pending.then(value=>{result=value},()=>{});
    await flush();assert.equal(calls,1);
    f.emit();f.emit();await flush();assert.equal(calls,1);
    f.bind(20);
    f.reader(()=>({currentTime:40,duration:100,paused:true,ended:false,live:false}));
    f.rangeReader(()=>({buffered:[],seekable:[[0,100]]}));
    f.emit();await flush();
    // Assert before settling the previous provider promise.
    assert.equal(result?.currentTime,20);
    assert.equal(result.duration,80);
    assert.equal(f.count(),0);
    hold.reject(Error('obsolete provider read failed'));await flush();
    assert.equal(await pending,result);
    f.player.destroy();
  }
});

test('obsolete readiness failures cannot reject a still-pending new mapping',async()=>{
  const f=readinessFixture(),old=deferred(),fresh=deferred();
  f.reader(()=>old.promise);
  const pending=waitForVideoReady(f.player,{timeoutMs:1000,coordinates:f.coordinates});
  let rejected=false;pending.catch(()=>{rejected=true});
  await flush();f.bind(20);f.reader(()=>fresh.promise);f.emit();await flush();
  old.reject(Error('obsolete read failed'));await flush();
  assert.equal(rejected,false);assert.equal(f.count(),2);
  fresh.resolve({currentTime:40,duration:100,paused:true,ended:false,live:false});
  assert.equal((await pending).currentTime,20);assert.equal(f.count(),0);
  f.player.destroy();
});

test('loss of content mapping detaches readiness work and abort releases all subscriptions',async()=>{
  const f=readinessFixture(),hold=deferred(),controller=new AbortController();
  f.reader(()=>hold.promise);
  const pending=waitForVideoReady(f.player,{timeoutMs:1000,coordinates:f.coordinates,signal:controller.signal});
  const aborted=assert.rejects(pending,{name:'AbortError'});
  await flush();f.clear();f.emit();hold.reject(Error('removed mapping'));await flush();
  assert.equal(f.count(),2);
  controller.abort();await aborted;assert.equal(f.count(),0);
  f.player.destroy();
});

test('cancellation while recovery reload is queued prevents source admission',async()=>{
  const hold=deferred(),calls=[];
  const player=createVideoPlayer({
    getState:()=>({duration:100,currentTime:20,paused:true,ended:false}),subscribe:()=>()=>{},
    play:()=>hold.promise,pause(){},loadSource(request){calls.push('load:'+request.src)},
    seek(value){calls.push('seek:'+value)},getTimeline:()=>({buffered:[],seekable:[[0,100]]})
  });
  const series=createVideoSeries(player,{id:'show',seasons:[{id:'one',number:1,episodes:[{id:'a',number:1,source:source('a')}]}]});
  await series.selectEpisode('a');
  const checkpoint=await capturePlaybackCheckpoint(player),controller=new AbortController();
  const active=series.selectEpisode('a',{play:true});
  const pending=recoverVideoPlayback(player,{checkpoint,playlist:series,signal:controller.signal,timeoutMs:1000});
  controller.abort();hold.resolve();await active;
  assert.deepEqual(await pending,{status:'cancelled',restoredPosition:null,resumed:false});
  assert.deepEqual(calls,['load:a']);assert.equal(player.sourceRevision,checkpoint.sourceRevision);
  series.destroy();player.destroy();
});

test('a queued recovery rechecks host ownership before reloading the same source',async()=>{
  const hold=deferred(),calls=[];
  let blocked=false;
  const player=createVideoPlayer({
    getState:()=>({duration:100,currentTime:20,paused:true,ended:false}),subscribe:()=>()=>{},
    play:()=>hold.promise,pause(){},loadSource(request){calls.push('load:'+request.src)},
    seek(value){calls.push('seek:'+value)},getTimeline:()=>({buffered:[],seekable:[[0,100]]})
  });
  const series=createVideoSeries(player,{id:'show',seasons:[{id:'one',number:1,episodes:[{id:'a',number:1,source:source('a')}]}]});
  await series.selectEpisode('a');
  const checkpoint=await capturePlaybackCheckpoint(player);
  const playing=series.selectEpisode('a',{play:true});
  const recovery=recoverVideoPlayback(player,{checkpoint,playlist:series,blocked:()=>blocked,timeoutMs:1000});
  blocked=true;hold.resolve();await playing;
  assert.deepEqual(await recovery,{status:'cancelled',restoredPosition:null,resumed:false});
  assert.deepEqual(calls,['load:a']);assert.equal(player.sourceRevision,checkpoint.sourceRevision);
  assert.equal(series.getCurrentEpisode().id,'a');assert.equal(series.getState().pendingIndex,null);
  blocked=false;
  assert.equal((await recoverVideoPlayback(player,{checkpoint,playlist:series,blocked:()=>blocked,timeoutMs:1000})).status,'recovered');
  assert.deepEqual(calls,['load:a','load:a','seek:20']);
  series.destroy();player.destroy();
});

test('an ad admitted by a pending-reload subscriber prevents recovery from taking the source',async()=>{
  const f=playbackFixture(),hold=deferred(),shown=[];
  const ads=createAdController(f.player,{schedule:[{id:'manual',position:70}],providers:[
    {id:'direct',async playBreak(ctx){shown.push(ctx.break.id);ctx.markStarted();await hold.promise;return 'completed'}}
  ]});
  f.player.use(ads.plugin);
  await f.series.selectEpisode('a');f.update({currentTime:20});
  const checkpoint=await capturePlaybackCheckpoint(f.player);
  let manual;
  const off=f.series.subscribe(state=>{if(state.pendingIndex===0&&!manual)manual=ads.runBreak('manual')});
  try{
    const result=await recoverVideoPlayback(f.player,{checkpoint,playlist:f.series,blocked:()=>ads.getState().busy,timeoutMs:1000});
    assert.deepEqual(result,{status:'cancelled',restoredPosition:null,resumed:false});
    await flush();
    assert.equal(ads.getState().busy,true);assert.deepEqual(shown,['manual']);
    assert.deepEqual(f.calls,['load:a']);assert.equal(f.player.sourceRevision,checkpoint.sourceRevision);
    assert.equal(f.series.getState().pendingIndex,null);
    hold.resolve();assert.equal(await manual,'completed');
  }finally{hold.resolve();off();f.player.destroy();f.series.destroy()}
});

test('explicit recovery reserves before invoking a reentrant host admission policy',async()=>{
  const f=playbackFixture();
  await f.series.selectEpisode('a');f.update({currentTime:20});
  const checkpoint=await capturePlaybackCheckpoint(f.player);
  let nested;
  const result=await recoverVideoPlayback(f.player,{checkpoint,playlist:f.series,timeoutMs:1000,blocked(){
    if(!nested)nested=recoverVideoPlayback(f.player,{checkpoint,playlist:f.series,timeoutMs:1000}).then(
      value=>({value}),error=>({error}));
    return true;
  }});
  assert.deepEqual(result,{status:'cancelled',restoredPosition:null,resumed:false});
  assert.match((await nested).error?.message??'',/already in progress/);
  assert.deepEqual(f.calls,['load:a']);assert.equal(f.player.sourceRevision,checkpoint.sourceRevision);
  assert.equal((await recoverVideoPlayback(f.player,{checkpoint,playlist:f.series,timeoutMs:1000})).status,'recovered');
  assert.deepEqual(f.calls,['load:a','load:a','seek:20']);
  f.player.destroy();f.series.destroy();
});

test('automatic recovery refuses a checkpoint invalidated by a classifier replacing content metadata',async()=>{
  const f=mappedFixture(),checkpoints=[],results=[];
  const recovery=createPlaybackRecovery(f.player,{playlist:f.series,timeoutMs:1000,maxRecoveries:2,coordinates:f.coordinates,
    shouldRecover(error,checkpoint){
      checkpoints.push(checkpoint);
      if(checkpoints.length===1){f.bind(0,20);f.update({currentTime:40})}
      return true;
    },onResult:result=>results.push(result)});
  f.player.use(recovery.plugin);
  await f.series.selectEpisode('a');f.bind(0,10);f.update({currentTime:40,live:false});await flush();
  f.fail();await flush();
  assert.equal(checkpoints[0].position,30);
  assert.equal(recovery.getState().attempts,0);assert.equal(recovery.getState().busy,false);
  assert.deepEqual(f.calls,['load:a']);assert.deepEqual(results,[]);
  f.fail();await flush();
  assert.equal(checkpoints[1].position,20);
  assert.equal(recovery.getState().attempts,1);
  f.bind(0,20);f.update({currentTime:21,live:false});await flush();
  assert.deepEqual(results,[{status:'recovered',restoredPosition:20,resumed:false}]);
  assert.deepEqual(f.calls,['load:a','load:a','seek:40']);
  f.player.destroy();f.series.destroy();
});

test('automatic recovery rechecks the admitted mapping after its busy notification',async()=>{
  const f=mappedFixture(),results=[],checkpoints=[];
  const recovery=createPlaybackRecovery(f.player,{playlist:f.series,timeoutMs:1000,maxRecoveries:2,coordinates:f.coordinates,
    shouldRecover(error,checkpoint){checkpoints.push(checkpoint);return true},onResult:result=>results.push(result)});
  f.player.use(recovery.plugin);await f.series.selectEpisode('a');f.bind(0,10);f.update({currentTime:40,live:false});await flush();
  const off=recovery.subscribe(state=>{if(state.busy){off();f.bind(0,20);f.update({currentTime:40})}});
  f.fail();await flush();
  assert.equal(checkpoints[0].position,30);
  assert.equal(recovery.getState().busy,false);
  assert.deepEqual(results,[{status:'cancelled',restoredPosition:null,resumed:false}]);
  assert.deepEqual(f.calls,['load:a']);assert.equal(f.player.sourceRevision,1);
  f.player.destroy();f.series.destroy();
});

test('automatic recovery refuses replacement coordinates introduced by a pending-reload subscriber',async()=>{
  const f=mappedFixture(),results=[];
  const recovery=createPlaybackRecovery(f.player,{playlist:f.series,timeoutMs:1000,maxRecoveries:1,coordinates:f.coordinates,
    shouldRecover:()=>true,onResult:result=>results.push(result)});
  f.player.use(recovery.plugin);await f.series.selectEpisode('a');f.bind(0,10);f.update({currentTime:40,live:false});await flush();
  const off=f.series.subscribe(state=>{if(state.pendingIndex===0){off();f.bind(0,20);f.update({currentTime:40})}});
  f.fail();await flush();
  assert.deepEqual(f.calls,['load:a']);
  assert.equal(f.player.sourceRevision,1);assert.equal(f.series.getState().pendingIndex,null);
  assert.deepEqual(results,[{status:'cancelled',restoredPosition:null,resumed:false}]);
  f.player.destroy();f.series.destroy();
});

test('recovery opener never returns a destroyed or changed source after successful verification',async()=>{
  for(const mode of ['destroyed','source']){
    const log=[],hold=deferred();let candidate,verifying=false;
    const opener=createRecoveringSessionOpener(request=>{
      log.push('open:'+request.src);
      candidate=fixture(request,log).session;
      return candidate;
    },{
      plan:attempts('a','b'),
      shouldRetry(){log.push('retry');return true},
      async verify(){verifying=true;await hold.promise}
    });
    const pending=opener(source('movie'),signal());
    const rejected=assert.rejects(pending,/Invalid owned recovery session/);
    await flush();assert.equal(verifying,true);
    if(mode==='destroyed')candidate.player.destroy();
    else candidate.source=source('unverified');
    hold.resolve();await rejected;
    assert.deepEqual(log,['open:a','close:a']);
    assert.equal(candidate.player.destroyed,true);
  }
});

test('verification cannot substitute a different controller without verifying it',async()=>{
  const log=[],hold=deferred();let session,original,replacement;
  const opener=createRecoveringSessionOpener(request=>{
    log.push('open:'+request.src);
    original=fixture(request,[]).session;
    replacement=fixture(request,[]).session;
    session={source:request,player:original.player,async destroy(){
      await original.destroy();await replacement.destroy();log.push('disposed');
    }};
    return session;
  },{
    plan:attempts('a','b'),shouldRetry(){log.push('retry');return true},
    verify:()=>hold.promise
  });
  const pending=opener(source('movie'),signal());
  const rejected=assert.rejects(pending,/Invalid owned recovery session/);
  await flush();session.player=replacement.player;hold.resolve();await rejected;
  assert.equal(original.player.destroyed,true);assert.equal(replacement.player.destroyed,true);
  assert.deepEqual(log,['open:a','disposed']);
});
