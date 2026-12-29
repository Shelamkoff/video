import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createAdController,AdBreakInProgressError} from '../src/ads.js';

function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function flush(){for(let i=0;i<80;i++)await Promise.resolve()}
function fixture(){
  let state={currentTime:0,duration:100,paused:true,ended:false};
  const calls=[],listeners=new Set();
  const emit=()=>{for(const fn of [...listeners])fn()};
  const player=createVideoPlayer({
    getState:()=>state,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    play(){calls.push('content-play');state={...state,paused:false,ended:false};emit()},
    pause(){calls.push('content-pause');state={...state,paused:true};emit()},
    loadSource(source){calls.push('load:'+source.src);state={currentTime:0,duration:100,paused:true,ended:false};emit()}
  });
  return {player,calls,update(patch){state={...state,...patch};emit()},listeners};
}
function provider(id,fn){return {id,playBreak:fn}}
const schedule=[{id:'preroll',position:'pre'},{id:'mid',position:20},{id:'postroll',position:'post'}];

test('pre-roll waterfall starts content only after a provider has settled; no-fill tries the next provider',async()=>{
  const f=fixture(),calls=[],wait=deferred(),events=[];
  const ads=createAdController(f.player,{schedule,providers:[
    provider('empty',()=>{calls.push('empty');return 'no-fill'}),
    provider('video',async context=>{calls.push('video');assert.equal(context.markStarted(),true);await wait.promise;return 'completed'})
  ],onEvent:event=>events.push(event)});
  f.player.use(ads.plugin);
  const playing=ads.play();await flush();
  assert.deepEqual(calls,['empty','video']);
  assert.deepEqual(f.calls,[]);
  assert.equal(ads.getState().phase,'playing');
  assert.equal(ads.getState().providerId,'video');
  await assert.rejects(ads.play(),AdBreakInProgressError);
  wait.resolve();await playing;await flush();
  assert.deepEqual(f.calls,['content-play']);
  assert.deepEqual(ads.getState().attemptedBreakIds,['preroll']);
  assert.equal(events.at(-1).result,'completed');
  assert.equal(Object.isFrozen(events[0]),true);
  await ads.play();assert.deepEqual(calls,['empty','video']);
  f.player.destroy();
});

test('waterfall distinguishes pre-start failure from an indeterminate started ad',async()=>{
  const f=fixture(),calls=[],errors=[],failure=Error('SDK failed');
  const ads=createAdController(f.player,{schedule,providers:[
    provider('before',()=>{calls.push('before');throw failure}),
    provider('started',context=>{calls.push('started');context.markStarted();throw failure}),
    provider('unused',()=>{calls.push('unused');return 'no-fill'})
  ],onError:(error,context)=>errors.push([error,context.providerId])});
  f.player.use(ads.plugin);
  assert.equal(await ads.runBreak('preroll'),'failed');
  assert.deepEqual(calls,['before','started']);
  assert.deepEqual(errors,[[failure,'before'],[failure,'started']]);
  assert.equal(await ads.runBreak('preroll'),'already-attempted');
  await ads.play();assert.deepEqual(f.calls,['content-play']);
  f.player.destroy();
});

test('invalid outcomes cannot trigger duplicate ads or fake completion',async()=>{
  for(const outcome of ['completed','bad','no-fill']){
    const f=fixture(),errors=[],calls=[];
    const ads=createAdController(f.player,{schedule,providers:[
      provider('broken',context=>{if(outcome==='no-fill')context.markStarted();return outcome}),
      provider('next',()=>{calls.push('next');return 'no-fill'})
    ],onError:error=>errors.push(error)});
    f.player.use(ads.plugin);
    assert.equal(await ads.runBreak('preroll'),'failed');
    assert.equal(errors.length,1);assert.deepEqual(calls,[]);
    f.player.destroy();
  }
});

test('automatic mid-roll pauses and resumes content; post-roll never restarts it',async()=>{
  const f=fixture(),played=[];
  const ads=createAdController(f.player,{schedule,providers:[provider('direct',context=>{played.push(context.break.id);context.markStarted();return 'completed'})]});
  f.player.use(ads.plugin);await ads.play();await flush();
  f.update({currentTime:19});await flush();
  f.update({currentTime:21,seeking:true});await flush();
  assert.deepEqual(played,['preroll']);
  f.update({seeking:false});await flush();
  assert.deepEqual(played,['preroll','mid']);
  assert.deepEqual(f.calls,['content-play','content-pause','content-play']);
  f.update({currentTime:10});await flush();f.update({currentTime:25});await flush();
  assert.deepEqual(played,['preroll','mid']);
  f.update({ended:true,paused:true,currentTime:100});await flush();
  assert.deepEqual(played,['preroll','mid','postroll']);
  assert.deepEqual(f.calls,['content-play','content-pause','content-play']);
  f.player.destroy();
});

test('source change aborts an active provider, rejects overlap and never resumes obsolete content',async()=>{
  const f=fixture(),wait=deferred(),contexts=[],seen=[];
  const ads=createAdController(f.player,{schedule,providers:[provider('direct',async context=>{
    contexts.push(context);context.markStarted();await wait.promise;return 'completed'
  })]});
  f.player.use(ads.plugin);
  ads.subscribe(state=>seen.push(state));
  const pending=ads.play(),rejected=assert.rejects(pending,{name:'AbortError'});
  await flush();assert.equal(contexts.length,1);
  await f.player.loadSource({kind:'custom',src:'next'});
  assert.equal(contexts[0].signal.aborted,true);
  assert.equal(contexts[0].markStarted(),false);
  assert.deepEqual(ads.getState().attemptedBreakIds,[]);
  await assert.rejects(ads.play(),AdBreakInProgressError);
  wait.resolve();await rejected;
  assert.deepEqual(f.calls,['load:next']);
  await ads.play();assert.equal(contexts.length,2);
  assert.equal(contexts[1].sourceRevision,1);
  assert.deepEqual(f.calls,['load:next','content-play']);
  f.player.destroy();
});

test('skip is scoped to the currently started provider and removal cancels without late resume',async()=>{
  const f=fixture(),wait=deferred(),skips=[];
  let context;
  const ads=createAdController(f.player,{schedule,providers:[{id:'direct',async playBreak(value){
    context=value;value.markStarted();await wait.promise;return 'skipped'
  },skip(value){skips.push(value);return true}}]});
  const off=f.player.use(ads.plugin);
  assert.equal(await ads.skip(),false);
  const running=ads.runBreak('preroll');await flush();
  assert.equal(ads.getState().skipAvailable,true);
  assert.equal(await ads.skip(),true);assert.deepEqual(skips,[context]);
  off();assert.equal(context.signal.aborted,true);
  assert.equal(ads.getState().phase,'disposed');
  wait.resolve();assert.equal(await running,'cancelled');
  assert.equal(await ads.skip(),false);
  await assert.rejects(ads.play(),/not installed/);
  assert.throws(()=>f.player.use(ads.plugin),/cannot be reinstalled/);
  assert.deepEqual(f.calls,[]);
  f.player.destroy();
});

test('ad schedule and providers validate identities; observers cannot interrupt playback',async()=>{
  const f=fixture(),p=provider('p',()=> 'no-fill'),errors=[];
  assert.throws(()=>createAdController(f.player,{providers:[p,p]}),TypeError);
  assert.throws(()=>createAdController(f.player,{providers:[{id:'p'}]}),TypeError);
  assert.throws(()=>createAdController(f.player,{providers:[p],schedule:[{id:'x',position:0}]}),RangeError);
  assert.throws(()=>createAdController(f.player,{providers:[p],schedule:[schedule[0],schedule[0]]}),TypeError);
  const ads=createAdController(f.player,{providers:[p],schedule,onError:error=>errors.push(error)});
  await assert.rejects(ads.play(),/not installed/);
  const off=ads.subscribe(()=>{throw Error('observer')});
  f.player.use(ads.plugin);
  await assert.rejects(ads.runBreak('unknown'),RangeError);
  await ads.play();
  assert.deepEqual(f.calls,['content-play']);assert.ok(errors.length>0);
  off();f.player.destroy();
});


test('accepted content start is observed after pre-roll; post-roll is not lost without intermediate timeupdates',async()=>{
  const f=fixture(),played=[];
  const ads=createAdController(f.player,{schedule,providers:[provider('direct',context=>{played.push(context.break.id);context.markStarted();return 'completed'})]});
  f.player.use(ads.plugin);
  await ads.play();await flush();
  f.update({ended:true,paused:true,currentTime:100});await flush();
  assert.deepEqual(played,['preroll','postroll']);
  assert.deepEqual(f.calls,['content-play']);
  f.player.destroy();
});

test('advertising cannot start against a pending source command',async()=>{
  const gate=deferred(),calls=[];
  const player=createVideoPlayer({getState:()=>({paused:true,ended:false}),subscribe:()=>()=>{},play(){},pause(){},loadSource(){return gate.promise}});
  const ads=createAdController(player,{schedule,providers:[provider('direct',context=>{calls.push(context.break.id);context.markStarted();return 'completed'})]});
  player.use(ads.plugin);
  const load=player.loadSource({kind:'custom',src:'next'});
  await assert.rejects(ads.play(),{name:'SourceLoadInProgressError'});
  await assert.rejects(ads.runBreak('preroll'),{name:'SourceLoadInProgressError'});
  assert.deepEqual(calls,[]);
  gate.resolve();await load;await ads.play();
  assert.deepEqual(calls,['preroll']);
  player.destroy();
});

for(const action of ['source','remove','destroy']){
  test('a cancelled begun break publishes exactly one terminal event after settlement: '+action,async()=>{
    const f=fixture(),hold=deferred(),events=[],plays=[];
    const ads=createAdController(f.player,{schedule,providers:[
      provider('direct',async context=>{plays.push('direct');context.markStarted();await hold.promise;return 'completed'}),
      provider('fallback',()=>{plays.push('fallback');return 'no-fill'})
    ],onEvent:event=>events.push(event)});
    const off=f.player.use(ads.plugin);
    const running=ads.runBreak('preroll');
    try{
      await flush();assert.deepEqual(events.map(event=>event.type),['break-start','provider-started']);
      if(action==='source')await f.player.loadSource({kind:'custom',src:'next'});
      else if(action==='remove')off();
      else f.player.destroy();
      assert.equal(events.some(event=>event.type==='break-end'),false);
      hold.resolve();assert.equal(await running,'cancelled');
      assert.deepEqual(events.map(event=>event.type),['break-start','provider-started','break-end']);
      assert.deepEqual(events.at(-1),{type:'break-end',sourceRevision:0,break:schedule[0],providerId:null,result:'cancelled'});
      assert.deepEqual(plays,['direct']);
      assert.deepEqual(f.calls,action==='source'?['load:next']:[]);
    }finally{hold.resolve();f.player.destroy()}
  });
}

test('cancellation by the break-start observer also closes the begun break without starting a provider',async()=>{
  const f=fixture(),events=[],plays=[];
  let loading;
  const ads=createAdController(f.player,{schedule,providers:[provider('direct',()=>{plays.push('direct');return 'no-fill'})],
    onEvent:event=>{
      events.push(event);
      if(event.type==='break-start')loading=f.player.loadSource({kind:'custom',src:'next'});
    }});
  f.player.use(ads.plugin);
  try{
    assert.equal(await ads.runBreak('preroll'),'cancelled');await loading;
    assert.deepEqual(events.map(event=>event.type),['break-start','break-end']);
    assert.equal(events.at(-1).result,'cancelled');assert.equal(events.at(-1).sourceRevision,0);
    assert.deepEqual(plays,[]);assert.deepEqual(f.calls,['load:next']);
  }finally{f.player.destroy()}
});

test('a cancelled but unsettled provider keeps a visible reservation until cleanup',async()=>{
  const f=fixture(),wait=deferred();
  const ads=createAdController(f.player,{schedule,providers:[provider('direct',async context=>{context.markStarted();await wait.promise;return 'completed'})]});
  f.player.use(ads.plugin);
  const running=ads.runBreak('preroll');await flush();
  assert.equal(ads.getState().busy,true);
  await f.player.loadSource({kind:'custom',src:'next'});
  assert.equal(ads.getState().phase,'cancelling');
  assert.equal(ads.getState().busy,true);
  assert.equal(ads.getState().break,null);
  await assert.rejects(ads.play(),AdBreakInProgressError);
  wait.resolve();assert.equal(await running,'cancelled');
  assert.equal(ads.getState().busy,false);
  assert.equal(ads.getState().phase,'idle');
  f.player.destroy();
});


test('per-content schedules resolve lazily and retain the same consumed breaks through reload',async()=>{
  const f=fixture(),resolved=[],played=[];
  const ads=createAdController(f.player,{
    schedule:ctx=>{resolved.push(ctx);return [{id:'pre-'+ctx.contentRevision,position:'pre'},{id:'mid-'+ctx.contentRevision,position:20}]},
    providers:[provider('direct',ctx=>{played.push([ctx.break.id,ctx.contentRevision,ctx.sourceRevision]);ctx.markStarted();return 'completed'})]
  });
  f.player.use(ads.plugin);
  await f.player.loadSource({kind:'custom',src:'a'});await flush();
  assert.equal(resolved.length,0);
  await ads.play();await flush();
  f.update({currentTime:25});await flush();
  assert.deepEqual(played,[['pre-1',1,1],['mid-1',1,1]]);
  await f.player.reloadSource();await ads.play();await flush();
  assert.equal(resolved.length,1);assert.equal(played.length,2);
  await f.player.loadSource({kind:'custom',src:'b'});await ads.play();await flush();
  assert.deepEqual(resolved.map(x=>x.contentRevision),[1,2]);
  assert.deepEqual(played.at(-1),['pre-2',2,3]);f.player.destroy();
});

test('missing or malformed schedule rejects explicit playback without silently using stale breaks',async()=>{
  const f=fixture();let plan=null;
  const calls=[];
  const ads=createAdController(f.player,{schedule:()=>plan,providers:[provider('direct',ctx=>{calls.push(ctx.break.id);ctx.markStarted();return 'completed'})]});
  f.player.use(ads.plugin);
  await assert.rejects(ads.play(),TypeError);assert.deepEqual(f.calls,[]);
  plan=[{id:'one',position:'pre'}];await ads.play();await flush();
  await f.player.loadSource({kind:'custom',src:'b'});
  plan=null;await assert.rejects(ads.play(),TypeError);
  assert.deepEqual(calls,['one']);assert.deepEqual(f.calls,['content-play','load:b']);
  plan=[{id:'two',position:'pre'}];await ads.play();assert.deepEqual(calls,['one','two']);f.player.destroy();
});

test('source changes or reentrant play during synchronous schedule resolution do not use a stale plan',async()=>{
  const f=fixture();let changing,nested,first=true;
  const ads=createAdController(f.player,{providers:[],schedule(){
    if(first){first=false;nested=ads.play();changing=f.player.loadSource({kind:'custom',src:'b'})}
    return [{id:'pre',position:'pre'}];
  }});
  f.player.use(ads.plugin);
  const play=ads.play();const nestedFailure=assert.rejects(nested,/already being resolved/);
  await assert.rejects(play,{name:'AbortError'});await nestedFailure;await changing;
  assert.deepEqual(f.calls,['load:b']);
  await ads.play();assert.deepEqual(f.calls,['load:b','content-play']);f.player.destroy();
});

test('an explicit replay detaches a stalled pre-replay end observation and rearms from current playback',async()=>{
  let state={currentTime:0,duration:100,paused:true,ended:false},reader=()=>state;
  const listeners=new Set(),calls=[],completed=[];
  const emit=()=>{for(const fn of [...listeners])fn()};
  const player=createVideoPlayer({
    getState:()=>reader(),
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    play(){calls.push('play');state={...state,currentTime:0,paused:false,ended:false}},
    pause(){calls.push('pause');state={...state,paused:true}}
  });
  const ads=createAdController(player,{schedule:[{id:'post',position:'post'}],providers:[
    provider('direct',ctx=>{calls.push(ctx.break.id);ctx.markStarted();return 'completed'})
  ],onContentEnded:ctx=>completed.push(ctx.sourceRevision)});
  player.use(ads.plugin);
  await ads.play();await flush();
  const old=deferred();reader=()=>old.promise;emit();await flush();
  reader=()=>state;
  await ads.play();await flush();
  // The actual replay finishes while the previous observation is still held.
  // Its current state must be observed even without a play notification.
  old.resolve({currentTime:100,duration:100,paused:true,ended:true});await flush();
  assert.deepEqual(calls,['play','play']);assert.deepEqual(completed,[]);
  state={...state,currentTime:100,paused:true,ended:true};emit();await flush();
  assert.deepEqual(calls,['play','play','post']);assert.deepEqual(completed,[0]);
  player.destroy();
});

for(const holdOld of [false,true])test('a manually requested break supersedes older pending mid-roll observations'+(holdOld?' even while the old read is stalled':''),async()=>{
  let state={currentTime:1,duration:100,paused:false,ended:false},reader=()=>state;
  const listeners=new Set(),calls=[];
  const emit=()=>{for(const fn of [...listeners])fn()};
  const player=createVideoPlayer({
    getState:()=>reader(),
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    play(){calls.push('play');state={...state,paused:false};emit()},
    pause(){calls.push('pause');state={...state,paused:true};emit()}
  });
  const ads=createAdController(player,{schedule:[{id:'manual',position:50},{id:'mid',position:20}],providers:[
    provider('direct',ctx=>{calls.push(ctx.break.id);ctx.markStarted();return 'completed'})
  ]});
  player.use(ads.plugin);await flush();
  const old=deferred();reader=()=>old.promise;emit();await flush();
  reader=()=>state;
  assert.equal(await ads.runBreak('manual'),'completed');await flush();
  assert.deepEqual(calls,['pause','manual','play']);
  assert.deepEqual(ads.getState().attemptedBreakIds,['manual']);
  if(holdOld){
    // Detachment must allow the next eligible observation even if the old
    // SDK read remains pending; rejecting its eventual value is insufficient.
    state={...state,currentTime:21};emit();await flush();
    assert.deepEqual(calls,['pause','manual','play','pause','mid','play']);
  }
  old.resolve({currentTime:25,duration:100,paused:false,ended:false});await flush();
  if(!holdOld){
    assert.deepEqual(calls,['pause','manual','play']);
    assert.deepEqual(ads.getState().attemptedBreakIds,['manual']);
    state={...state,currentTime:21};emit();await flush();
  }
  assert.deepEqual(calls,['pause','manual','play','pause','mid','play']);
  player.destroy();
});

test('a nested source replacement never publishes obsolete advertising snapshots to later observers',async()=>{
  const f=fixture(),seen=[],events=[],wait=deferred();
  let loading,started;
  const ads=createAdController(f.player,{schedule,providers:[
    provider('direct',async ctx=>{started=ctx.markStarted();await wait.promise;return 'completed'})
  ],onEvent:event=>events.push(event)});
  f.player.use(ads.plugin);
  ads.subscribe(state=>{
    if(state.phase==='playing'&&!loading)loading=f.player.loadSource({kind:'custom',src:'replacement'});
  });
  ads.subscribe(state=>seen.push(state));
  const pending=ads.play(),cancelled=assert.rejects(pending,{name:'AbortError'});
  await flush();await loading;await flush();
  assert.equal(started,false);
  assert.ok(seen.some(state=>state.sourceRevision===1&&state.phase==='cancelling'));
  assert.ok(seen.every((state,index)=>index===0||state.sourceRevision>=seen[index-1].sourceRevision));
  assert.equal(seen.some(state=>state.sourceRevision===0&&state.phase==='playing'),false);
  assert.equal(ads.getState().phase,'cancelling');
  wait.resolve();await cancelled;await flush();
  assert.deepEqual(f.calls,['load:replacement']);
  assert.equal(ads.getState().phase,'idle');
  assert.equal(seen.at(-1).sourceRevision,1);assert.equal(seen.at(-1).phase,'idle');
  f.player.destroy();
});

test('a seeking end observation cannot start a post-roll or content completion',async()=>{
  const f=fixture(),played=[],completed=[];
  const ads=createAdController(f.player,{schedule:[{id:'post',position:'post'}],providers:[
    provider('direct',ctx=>{played.push(ctx.break.id);ctx.markStarted();return 'completed'})
  ],onContentEnded:ctx=>completed.push(ctx.sourceRevision)});
  f.player.use(ads.plugin);await ads.play();await flush();
  f.update({currentTime:100,ended:true,paused:true,seeking:true});await flush();
  assert.deepEqual(played,[]);assert.deepEqual(completed,[]);
  f.update({seeking:false});await flush();
  assert.deepEqual(played,['post']);assert.deepEqual(completed,[0]);
  f.player.destroy();
});

test('post-roll cleanup rechecks actual completion rather than announcing an earlier ended observation',async()=>{
  const f=fixture(),wait=deferred(),played=[],completed=[];
  const ads=createAdController(f.player,{schedule:[{id:'post',position:'post'}],providers:[
    provider('direct',async ctx=>{played.push(ctx.break.id);ctx.markStarted();await wait.promise;return 'completed'})
  ],onContentEnded:ctx=>completed.push(ctx.sourceRevision)});
  f.player.use(ads.plugin);await ads.play();await flush();
  f.update({currentTime:100,paused:true,ended:true});await flush();
  assert.deepEqual(played,['post']);assert.equal(ads.getState().busy,true);
  // A host can receive a new media observation even while the post-roll is
  // releasing its resources. Do not equate settlement with content completion.
  f.update({currentTime:0,paused:false,ended:false});wait.resolve();await flush();
  assert.equal(ads.getState().busy,false);assert.deepEqual(completed,[]);
  f.update({currentTime:100,paused:true,ended:true});await flush();
  assert.deepEqual(played,['post']);assert.deepEqual(completed,[0]);
  f.player.destroy();
});

test('late aggregate provider errors remain visible after cancellation without reviving obsolete ads',async()=>{
  for(const action of ['source','remove']){
    const f=fixture(),hold=deferred(),reports=[],calls=[];
    const cleanup=new AggregateError([Error('could not stop ad')],'provider cleanup failed');
    const ads=createAdController(f.player,{schedule,providers:[
      provider('direct',async ctx=>{calls.push(ctx.break.id);ctx.markStarted();await hold.promise}),
      provider('fallback',()=>{calls.push('fallback');return 'no-fill'})
    ],onError:(error,context)=>reports.push({error,context})});
    const off=f.player.use(ads.plugin);
    const pending=ads.play(),cancelled=assert.rejects(pending,{name:'AbortError'});
    await flush();assert.equal(ads.getState().phase,'playing');
    if(action==='source')await f.player.loadSource({kind:'custom',src:'next'});else off();
    hold.reject(cleanup);await cancelled;await flush();
    assert.deepEqual(calls,['preroll']);
    assert.deepEqual(f.calls,action==='source'?['load:next']:[]);
    assert.deepEqual(reports,[{error:cleanup,context:{sourceRevision:0,break:schedule[0],providerId:'direct'}}]);
    assert.equal(ads.getState().busy,false);
    f.player.destroy();
  }
});

test('async advertising observer failures keep their original break and source revision',async()=>{
  const f=fixture(),eventFailure=deferred(),idleFailure=deferred(),reports=[];
  const eventError=Error('late break observer'),idleError=Error('late idle observer');
  let heldEvent=false,heldIdle=false;
  const ads=createAdController(f.player,{schedule,providers:[
    provider('direct',ctx=>{ctx.markStarted();return 'completed'})
  ],onEvent(event){
    if(event.type==='break-end'&&event.break.id==='preroll'&&!heldEvent){heldEvent=true;return eventFailure.promise}
  },onError:(error,context)=>reports.push({error,context})});
  ads.subscribe(state=>{
    if(state.phase==='idle'&&state.sourceRevision===0&&!heldIdle){heldIdle=true;return idleFailure.promise}
  });
  f.player.use(ads.plugin);await ads.play();await flush();
  assert.equal(heldEvent,true);assert.equal(heldIdle,true);
  await f.player.loadSource({kind:'custom',src:'next'});await ads.play();await flush();
  eventFailure.reject(eventError);idleFailure.reject(idleError);await flush();
  assert.deepEqual(reports,[
    {error:eventError,context:{sourceRevision:0,break:schedule[0],providerId:null}},
    {error:idleError,context:{sourceRevision:0,break:null,providerId:null}}
  ]);
  assert.equal(ads.getState().sourceRevision,1);assert.equal(ads.getState().busy,false);
  f.player.destroy();
});
