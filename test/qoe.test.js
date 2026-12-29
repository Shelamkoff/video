import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoQoE} from '../src/plugins/qoe.js';

function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function flush(){for(let i=0;i<80;i++)await Promise.resolve()}
function fixture(options={},withDiagnostics=true,dynamicCapabilities=false){
  let time=0,state={currentTime:0,duration:100,paused:true,ended:false,buffering:false,loading:false,seeking:false,playbackRate:1};
  let diagnostic={width:640,height:360,renditionId:'a',bitrateBps:1e6,totalVideoFrames:0,droppedVideoFrames:0};
  let stateReader=null,diagReader=null,diagReads=0,blocked=false;
  const listeners=new Set(),errors=new Set(),reports=[],snapshots=[];
  const emit=()=>{for(const fn of [...listeners])fn()};
  const provider={
    getState:()=>stateReader?stateReader():state,
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    subscribeErrors(fn){errors.add(fn);return()=>errors.delete(fn)},
    play(){state={...state,paused:false};emit()},pause(){state={...state,paused:true};emit()},
    loadSource(){state={...state,currentTime:0,paused:true,ended:false,loading:false,seeking:false};emit()},
    ...(withDiagnostics?{getPlaybackDiagnostics(){diagReads++;return diagReader?diagReader():diagnostic}}:{})
  };
  const player=createVideoPlayer(provider,{dynamicCapabilities});
  const qoe=createVideoQoE(player,{now:()=>time,diagnosticIntervalMs:0,blocked:()=>blocked,onSnapshot:value=>snapshots.push(value),onError:error=>reports.push(error),...options});
  return {player,provider,qoe,listeners,errors,reports,snapshots,emit,
    update(at,patch,diag){time=at;state={...state,...patch};if(diag)diagnostic={...diagnostic,...diag};emit()},
    stateReader(fn){stateReader=fn;emit()},diagReader(fn){diagReader=fn;emit()},diagReads:()=>diagReads,
    block(value){blocked=value;qoe.refresh()},error(fatal){for(const fn of [...errors])fn({provider:'test',code:'x',message:'error',fatal})}};
}
const source=src=>({kind:'native',src});

test('startup progress and rebuffering are separate; time is attributed to bounded prior observations',async()=>{
  const f=fixture();f.player.use(f.qoe.plugin);await flush();
  assert.equal(f.qoe.markPlayRequested(),true);assert.equal(f.qoe.markPlayRequested(),false);
  f.update(100,{paused:false,buffering:true});await flush();
  assert.equal(f.qoe.getMetrics().phase,'startup-buffering');
  f.update(600,{buffering:false,currentTime:0});await flush();
  f.update(800,{currentTime:.2});await flush();
  assert.equal(f.qoe.getMetrics().startupSeconds,.8);
  f.update(1000,{currentTime:.4,buffering:true});await flush();
  assert.equal(f.qoe.getMetrics().phase,'rebuffering');
  f.update(1500,{buffering:false});await flush();
  f.update(2000,{paused:true});await flush();
  const metrics=f.qoe.getMetrics();
  assert.equal(metrics.observedStartupBufferingSeconds,.5);
  assert.equal(metrics.observedRebufferingSeconds,.5);
  assert.equal(metrics.observedPlayingSeconds,.9);
  assert.equal(metrics.rebufferingEpisodes,1);
  assert.equal(metrics.rebufferRatio,.5/1.4);
  assert.equal(Object.isFrozen(metrics),true);
  assert.equal(f.qoe.markPlayRequested(),false);
  f.player.destroy();
});

test('frames are deltas, rendition changes are observed, counter resets and unknown observations do not inflate totals',async()=>{
  const f=fixture();f.player.use(f.qoe.plugin);await flush();
  f.update(100,{paused:false,currentTime:1},{totalVideoFrames:30,droppedVideoFrames:2});await flush();
  f.update(200,{currentTime:2},{renditionId:'b',totalVideoFrames:60,droppedVideoFrames:3});await flush();
  let metrics=f.qoe.getMetrics();
  assert.equal(metrics.observedTotalFrames,60);assert.equal(metrics.observedDroppedFrames,3);assert.equal(metrics.droppedFrameRatio,.05);
  assert.equal(metrics.renditionSwitches,1);
  f.update(300,{},{totalVideoFrames:2,droppedVideoFrames:0});await flush();
  f.update(400,{},{totalVideoFrames:12,droppedVideoFrames:1});await flush();
  assert.equal(f.qoe.getMetrics().observedTotalFrames,70);assert.equal(f.qoe.getMetrics().observedDroppedFrames,4);
  f.update(500,{},{totalVideoFrames:20,droppedVideoFrames:15});await flush();
  // Dropped delta exceeds total delta: discard the interval.
  assert.equal(f.qoe.getMetrics().observedTotalFrames,70);
  f.update(600,{},{renditionId:null,totalVideoFrames:null,droppedVideoFrames:null});await flush();
  f.update(700,{},{renditionId:'c',totalVideoFrames:500,droppedVideoFrames:20});await flush();
  metrics=f.qoe.getMetrics();assert.equal(metrics.observedTotalFrames,70);assert.equal(metrics.renditionSwitches,1);
  f.player.destroy();
});

test('diagnostic reads are throttled without suppressing playback phase observations',async()=>{
  const f=fixture({diagnosticIntervalMs:500});f.player.use(f.qoe.plugin);await flush();
  assert.equal(f.diagReads(),1);
  f.update(100,{paused:false,currentTime:.1});await flush();
  f.update(499,{currentTime:.4});await flush();assert.equal(f.diagReads(),1);
  assert.equal(f.qoe.getMetrics().phase,'playing');
  f.update(500,{currentTime:.5});await flush();assert.equal(f.diagReads(),2);
  f.player.destroy();
});

test('advertising ownership excludes blocked time, errors, old diagnostics and pending startup markers',async()=>{
  const f=fixture();f.player.use(f.qoe.plugin);await flush();
  f.qoe.markPlayRequested();
  f.update(100,{paused:false,currentTime:0},{totalVideoFrames:10,droppedVideoFrames:1});await flush();
  f.block(true);f.error(true);
  f.update(10000,{paused:true},{totalVideoFrames:500,droppedVideoFrames:50});await flush();
  assert.equal(f.qoe.getMetrics().phase,'blocked');assert.equal(f.qoe.getMetrics().diagnostics,null);
  f.block(false);await flush();
  f.update(10100,{paused:false,currentTime:1},{totalVideoFrames:510,droppedVideoFrames:51});await flush();
  f.update(10200,{currentTime:2},{totalVideoFrames:520,droppedVideoFrames:52});await flush();
  const metrics=f.qoe.getMetrics();
  assert.equal(metrics.startupSeconds,null);assert.equal(metrics.fatalErrors,0);
  assert.equal(metrics.observedPlayingSeconds,.1);
  assert.equal(metrics.observedTotalFrames,30);assert.equal(metrics.observedDroppedFrames,3);
  f.player.destroy();
});

test('logical content changes reset counters; transport reloads preserve totals and rebase observations',async()=>{
  const f=fixture();f.player.use(f.qoe.plugin);
  await f.player.loadSource(source('a'));await flush();
  f.update(100,{paused:false,currentTime:1},{totalVideoFrames:10,droppedVideoFrames:1});await flush();
  f.error(true);f.error(false);f.error(null);
  const old=f.qoe.getMetrics();
  assert.deepEqual([old.fatalErrors,old.recoverableErrors,old.unknownErrors],[1,1,1]);
  await f.player.reloadSource();await flush();
  assert.equal(f.qoe.getMetrics().transportReloads,1);
  assert.equal(f.qoe.getMetrics().contentRevision,old.contentRevision);
  assert.equal(f.qoe.getMetrics().fatalErrors,1);
  assert.equal(f.qoe.getMetrics().observedTotalFrames,10);
  await f.player.loadSource(source('b'));await flush();
  const next=f.qoe.getMetrics();
  assert.equal(next.transportReloads,0);assert.equal(next.fatalErrors,0);assert.equal(next.observedTotalFrames,null);
  f.player.destroy();
});

test('late state and diagnostic reads are detached across revision changes and removal',async()=>{
  const f=fixture(),oldState=deferred(),oldDiagnostics=deferred();
  f.player.use(f.qoe.plugin);await flush();
  f.diagReader(()=>oldDiagnostics.promise);await flush();
  f.stateReader(()=>oldState.promise);await flush();
  f.diagReader(null);f.stateReader(null);
  await f.player.loadSource(source('b'));f.update(100,{currentTime:3,paused:false},{width:1280});await flush();
  const expected=f.qoe.getMetrics();
  oldState.resolve({currentTime:99,paused:false,buffering:true});
  oldDiagnostics.resolve({width:9999,totalVideoFrames:99999,droppedVideoFrames:999});
  await flush();assert.deepEqual(f.qoe.getMetrics(),expected);
  const late=deferred();f.stateReader(()=>late.promise);await flush();
  f.player.destroy();const after=f.qoe.getMetrics();
  late.reject(Error('obsolete state'));await flush();
  assert.deepEqual(f.qoe.getMetrics(),after);assert.equal(f.listeners.size,0);assert.equal(f.errors.size,0);
});

test('seeking invalidates startup and long/backward clock gaps do not inflate duration',async()=>{
  const f=fixture({maxGapMs:100},false);const off=f.player.use(f.qoe.plugin);await flush();
  assert.equal(f.qoe.markPlayRequested(),true);assert.equal(f.qoe.cancelPlayRequest(),true);assert.equal(f.qoe.cancelPlayRequest(),false);
  f.qoe.markPlayRequested();
  f.update(10,{paused:false,seeking:true,currentTime:30});await flush();
  f.update(20,{seeking:false,currentTime:30});await flush();
  f.update(30,{currentTime:31});await flush();
  f.update(1000,{currentTime:32});await flush();
  f.update(900,{currentTime:33});await flush();
  f.update(1000,{paused:true});await flush();
  assert.equal(f.qoe.getMetrics().startupSeconds,null);
  assert.equal(f.qoe.getMetrics().observedPlayingSeconds,.11);
  assert.equal(f.qoe.getMetrics().diagnostics,null);
  off();assert.equal(f.qoe.markPlayRequested(),false);
  assert.throws(()=>f.player.use(f.qoe.plugin),/cannot be reinstalled/);
  f.player.destroy();
});

test('invalid configuration and observer failures are isolated from playback',async()=>{
  const f=fixture();
  assert.throws(()=>createVideoQoE(null),TypeError);
  for(const maxGapMs of [0,Infinity,NaN])assert.throws(()=>createVideoQoE(f.player,{maxGapMs}),RangeError);
  for(const diagnosticIntervalMs of [-1,NaN,Infinity])assert.throws(()=>createVideoQoE(f.player,{diagnosticIntervalMs}),RangeError);
  assert.throws(()=>createVideoQoE(f.player,{now:null}),TypeError);
  const other=fixture();assert.throws(()=>other.player.use(f.qoe.plugin),/different player/);other.player.destroy();
  const reports=[],qoe=createVideoQoE(f.player,{now:()=>NaN,onError:error=>reports.push(error)});
  const off=f.player.use(qoe.plugin);await flush();assert.match(reports[0].message,/finite/);off();f.player.destroy();
  const failed=fixture({onSnapshot:()=>Promise.reject(Error('observer failed')),onError:()=>Promise.reject(Error('report failed'))});
  failed.player.use(failed.qoe.plugin);await flush();assert.ok(failed.qoe.getMetrics().samples>0);failed.player.destroy();
});


test('a logical source change during the ad gate retains the blocked phase and resets old content',async()=>{
  const f=fixture();f.player.use(f.qoe.plugin);await flush();
  f.update(100,{paused:false,currentTime:1},{totalVideoFrames:50,droppedVideoFrames:2});await flush();
  f.block(true);await f.player.loadSource(source('b'));await flush();
  const metrics=f.qoe.getMetrics();
  assert.equal(metrics.phase,'blocked');assert.equal(metrics.contentRevision,1);
  assert.equal(metrics.observedTotalFrames,null);assert.equal(metrics.diagnostics,null);
  assert.equal(f.qoe.markPlayRequested(),false);
  f.block(false);await flush();assert.equal(f.qoe.getMetrics().phase,'paused');
  f.player.destroy();
});

test('a long gap in the same buffering phase is not an observed second episode',async()=>{
  const f=fixture({maxGapMs:100},false);f.player.use(f.qoe.plugin);await flush();
  f.update(10,{paused:false,currentTime:1});await flush();
  f.update(20,{currentTime:2});await flush();
  f.update(30,{buffering:true});await flush();
  f.update(1000,{});await flush();
  f.update(1050,{buffering:false});await flush();
  assert.equal(f.qoe.getMetrics().rebufferingEpisodes,1);
  assert.equal(f.qoe.getMetrics().observedRebufferingSeconds,.05);
  f.player.destroy();
});

for(const failure of ['capability','diagnostic','state','clock']){
  test('QoE publishes diagnostic invalidation to the snapshot observer: '+failure,async()=>{
    let time=0,clockFailed=false;
    const f=fixture({now:()=>{if(clockFailed)throw Error('clock failed');return time}},true,true);
    f.player.use(f.qoe.plugin);await flush();
    try{
      time=100;f.update(100,{paused:false,currentTime:1},{totalVideoFrames:10,droppedVideoFrames:1});await flush();
      const last=f.snapshots.at(-1);
      assert.equal(last.diagnostics.width,640);
      assert.equal(last.observedTotalFrames,10);
      if(failure==='capability'){delete f.provider.getPlaybackDiagnostics;f.emit()}
      else if(failure==='diagnostic')f.diagReader(()=>{throw Error('diagnostic failed')});
      else if(failure==='state')f.stateReader(()=>{throw Error('state failed')});
      else{clockFailed=true;f.emit()}
      await flush();
      assert.equal(f.qoe.getMetrics().diagnostics,null);
      assert.equal(f.snapshots.at(-1).diagnostics,null);
      assert.equal(f.snapshots.at(-1).observedTotalFrames,10);
      assert.equal(f.snapshots.at(-1).observedDroppedFrames,1);
      assert.equal(last.diagnostics.width,640);
    }finally{f.player.destroy()}
  });
}

test('a stalled or failed diagnostic read cannot stall phase observation',async()=>{
  const f=fixture(),hold=deferred();f.player.use(f.qoe.plugin);await flush();
  f.diagReader(()=>hold.promise);await flush();
  f.update(100,{paused:false,currentTime:1});await flush();
  f.update(150,{currentTime:1.5});await flush();
  f.update(200,{currentTime:2,buffering:true});await flush();
  assert.equal(f.qoe.getMetrics().phase,'rebuffering');
  hold.reject(Error('diagnostic read failed'));await flush();
  assert.equal(f.qoe.getMetrics().diagnostics,null);
  assert.equal(f.reports[0].message,'diagnostic read failed');
  f.diagReader(null);await flush();
  assert.equal(f.qoe.getMetrics().diagnostics.width,640);
  f.player.destroy();
});


test('paired frame counters decreasing at different rates must not produce negative deltas',async()=>{
  const f=fixture();f.player.use(f.qoe.plugin);await flush();
  f.update(100,{},{totalVideoFrames:50,droppedVideoFrames:8});await flush();
  f.update(200,{},{totalVideoFrames:49,droppedVideoFrames:4});await flush();
  assert.equal(f.qoe.getMetrics().observedTotalFrames,50);
  assert.equal(f.qoe.getMetrics().observedDroppedFrames,8);
  f.update(300,{},{totalVideoFrames:60,droppedVideoFrames:5});await flush();
  assert.equal(f.qoe.getMetrics().observedTotalFrames,61);
  assert.equal(f.qoe.getMetrics().observedDroppedFrames,9);
  f.player.destroy();
});

test('QoE discards a state sample when its clock changes the source, gate or lifetime',async()=>{
  for(const action of ['source','block','remove']){
    let armed=false,triggered=false,off,replacement;
    const f=fixture({now(){
      if(armed&&!triggered){
        triggered=true;
        if(action==='source')replacement=f.player.loadSource(source('next'));
        else if(action==='block')f.block(true);
        else off();
      }
      return 100;
    }},false);
    off=f.player.use(f.qoe.plugin);await flush();
    const published=f.snapshots.length,before=f.qoe.getMetrics();
    armed=true;f.update(100,{currentTime:42,paused:false});await flush();
    assert.equal(triggered,true);
    if(action==='source'){
      await replacement;await flush();
      assert.equal(f.qoe.getMetrics().sourceRevision,1);
      assert.equal(f.qoe.getMetrics().lastPosition,0);
    }else if(action==='block'){
      assert.equal(f.qoe.getMetrics().phase,'blocked');
      assert.equal(f.qoe.getMetrics().samples,before.samples);
      assert.equal(f.qoe.getMetrics().lastPosition,null);
    }else{
      assert.equal(f.qoe.getMetrics().samples,before.samples);
      assert.equal(f.snapshots.length,published);
      assert.equal(f.listeners.size,0);assert.equal(f.errors.size,0);
    }
    assert.ok(f.snapshots.slice(published).every(value=>value.lastPosition!==42));
    f.player.destroy();
  }
});

test('QoE discards diagnostic results if the clock switches the ownership epoch',async()=>{
  for(const action of ['source','block','remove']){
    let armed=false,triggered=false,off,replacement;
    const f=fixture({now(){
      if(armed&&!triggered){
        triggered=true;
        if(action==='source'){
          f.diagReader(null);
          replacement=f.player.loadSource(source('next'));
        }else if(action==='block')f.block(true);
        else off();
      }
      return 100;
    }});
    off=f.player.use(f.qoe.plugin);await flush();
    const hold=deferred();
    f.diagReader(()=>hold.promise);await flush();
    const published=f.snapshots.length;
    armed=true;
    hold.resolve({width:9999,height:4000,renditionId:'obsolete',totalVideoFrames:500,droppedVideoFrames:20});
    await flush();assert.equal(triggered,true);
    if(action==='source'){
      await replacement;await flush();
      assert.equal(f.qoe.getMetrics().sourceRevision,1);
      assert.equal(f.qoe.getMetrics().diagnostics?.width,640);
    }else assert.equal(f.qoe.getMetrics().diagnostics,null);
    assert.ok(f.snapshots.slice(published).every(value=>value.diagnostics?.width!==9999));
    assert.equal(f.qoe.getMetrics().renditionSwitches,0);
    f.player.destroy();
  }
});

test('QoE startup marker cannot be admitted after clock-triggered invalidation',async()=>{
  for(const action of ['source','block','remove']){
    let armed=false,triggered=false,off,replacement;
    const f=fixture({now(){
      if(armed&&!triggered){
        triggered=true;
        if(action==='source')replacement=f.player.loadSource(source('next'));
        else if(action==='block')f.block(true);
        else off();
      }
      return 100;
    }},false);
    off=f.player.use(f.qoe.plugin);await flush();
    armed=true;
    assert.equal(f.qoe.markPlayRequested(),false);
    assert.equal(triggered,true);
    assert.equal(f.qoe.cancelPlayRequest(),false);
    if(replacement)await replacement;
    await flush();
    if(action==='block')f.block(false);
    if(action!=='remove'){
      await flush();
      assert.equal(f.qoe.markPlayRequested(),true);
      assert.equal(f.qoe.cancelPlayRequest(),true);
    }
    f.player.destroy();
  }
});

test('QoE reserves a startup marker before invoking its host clock',async()=>{
  let armed=false,entered=false,nested;
  const f=fixture({now(){
    if(armed&&!entered){entered=true;nested=f.qoe.markPlayRequested()}
    return 0;
  }},false);
  f.player.use(f.qoe.plugin);await flush();
  armed=true;
  assert.equal(f.qoe.markPlayRequested(),true);
  assert.equal(nested,false);
  assert.equal(f.qoe.markPlayRequested(),false);
  assert.equal(f.qoe.cancelPlayRequest(),true);
  f.player.destroy();
});

test('QoE gate callback cannot publish after synchronous plugin removal',async()=>{
  let armed=false,removed=false,off;
  const f=fixture({blocked(){
    if(armed&&!removed){removed=true;off();return true}
    return false;
  }},false);
  off=f.player.use(f.qoe.plugin);await flush();
  try{
    const published=f.snapshots.length;
    const before=f.qoe.getMetrics();
    armed=true;f.qoe.refresh();await flush();
    assert.equal(removed,true);
    assert.equal(f.snapshots.length,published);
    assert.equal(f.qoe.getMetrics().phase,before.phase);
    assert.equal(f.listeners.size,0);
    assert.equal(f.errors.size,0);
  }finally{f.player.destroy()}
});

test('QoE gate result from previous source cannot block its replacement',async()=>{
  let armed=false,triggered=false,replacement;
  const f=fixture({blocked(){
    if(armed&&!triggered){triggered=true;replacement=f.player.loadSource(source('next'));return true}
    return false;
  }},false);
  f.player.use(f.qoe.plugin);await flush();
  try{
    const published=f.snapshots.length;
    armed=true;f.qoe.refresh();
    await replacement;await flush();
    assert.equal(triggered,true);
    assert.equal(f.qoe.getMetrics().sourceRevision,1);
    assert.equal(f.qoe.getMetrics().phase,'paused');
    assert.equal(f.snapshots.slice(published).some(s=>s.phase==='blocked'),false);
  }finally{f.player.destroy()}
});

test('QoE ignores a gate result superseded by a nested gate transition',async()=>{
  let armed=false,triggered=false,blocked=false;
  const f=fixture({blocked(){
    const value=blocked;
    if(armed&&!triggered){triggered=true;blocked=true;f.qoe.refresh()}
    return value;
  }},false);
  f.player.use(f.qoe.plugin);await flush();
  try{
    const samples=f.qoe.getMetrics().samples;
    armed=true;f.qoe.refresh();await flush();
    assert.equal(triggered,true);
    assert.equal(f.qoe.getMetrics().phase,'blocked');
    assert.equal(f.qoe.getMetrics().samples,samples);
    assert.equal(f.qoe.getMetrics().lastPosition,null);
    blocked=false;f.qoe.refresh();await flush();
    assert.equal(f.qoe.getMetrics().phase,'paused');
  }finally{f.player.destroy()}
});

test('QoE cannot count a previous source error after a gate callback replaces content',async()=>{
  let armed=false,triggered=false,replacement;
  const f=fixture({blocked(){
    if(armed&&!triggered){triggered=true;replacement=f.player.loadSource(source('next'))}
    return false;
  }},false);
  f.player.use(f.qoe.plugin);await flush();
  try{
    armed=true;f.error(true);await replacement;await flush();
    assert.equal(triggered,true);
    assert.equal(f.qoe.getMetrics().contentRevision,1);
    assert.equal(f.qoe.getMetrics().fatalErrors,0);
    f.error(true);
    assert.equal(f.qoe.getMetrics().fatalErrors,1);
  }finally{f.player.destroy()}
});

test('QoE cannot count an old playback error after a snapshot observer replaces content',async()=>{
  let blocked=true,armed=false,replacement;
  const f=fixture({blocked:()=>blocked,onSnapshot(value){
    if(armed&&value.phase==='unknown'){
      armed=false;
      replacement=f.player.loadSource(source('next'));
    }
  }},false);
  f.player.use(f.qoe.plugin);await flush();
  try{
    blocked=false;armed=true;
    f.error(true);await replacement;await flush();
    assert.equal(f.qoe.getMetrics().contentRevision,1);
    assert.equal(f.qoe.getMetrics().fatalErrors,0);
    f.error(true);
    assert.equal(f.qoe.getMetrics().fatalErrors,1);
  }finally{f.player.destroy()}
});

test('QoE discards outstanding diagnostics after a failed state observation',async()=>{
  const f=fixture(),hold=deferred(),failure=Error('state read failed');
  f.player.use(f.qoe.plugin);await flush();
  try{
    f.update(100,{paused:false,currentTime:1},{totalVideoFrames:10,droppedVideoFrames:1});await flush();
    f.diagReader(()=>hold.promise);await flush();
    f.stateReader(()=>{throw failure});await flush();
    assert.equal(f.qoe.getMetrics().diagnostics,null);
    assert.deepEqual(f.reports,[failure]);
    hold.resolve({width:9999,renditionId:'obsolete',totalVideoFrames:500,droppedVideoFrames:50});
    await flush();
    assert.equal(f.qoe.getMetrics().diagnostics,null);
    assert.equal(f.qoe.getMetrics().observedTotalFrames,10);
    f.diagReader(null);f.stateReader(null);await flush();
    assert.equal(f.qoe.getMetrics().diagnostics.width,640);
    assert.equal(f.qoe.getMetrics().observedTotalFrames,10);
  }finally{hold.resolve({});f.player.destroy()}
});

for(const outcome of ['resolve','reject']){
  test('QoE recovers diagnostics independently of an obsolete pending '+outcome,async()=>{
    const f=fixture(),hold=deferred(),failure=Error('state read failed');
    f.player.use(f.qoe.plugin);await flush();
    try{
      f.update(100,{paused:false,currentTime:1},{totalVideoFrames:10,droppedVideoFrames:1});await flush();
      f.diagReader(()=>hold.promise);await flush();
      f.stateReader(()=>{throw failure});await flush();
      assert.equal(f.qoe.getMetrics().diagnostics,null);
      f.update(200,{currentTime:2},{renditionId:'b',totalVideoFrames:60,droppedVideoFrames:6});
      f.diagReader(null);f.stateReader(null);await flush();
      const recovered=f.qoe.getMetrics();
      assert.equal(recovered.diagnostics.renditionId,'b');
      assert.equal(recovered.observedTotalFrames,10);
      assert.equal(recovered.observedDroppedFrames,1);
      assert.equal(recovered.renditionSwitches,0);
      const publications=f.snapshots.length,reports=f.reports.slice();
      if(outcome==='resolve')hold.resolve({width:9999,renditionId:'obsolete',totalVideoFrames:500,droppedVideoFrames:50});
      else hold.reject(Error('obsolete diagnostic failure'));
      await flush();
      assert.deepEqual(f.qoe.getMetrics(),recovered);
      assert.equal(f.snapshots.length,publications);
      assert.deepEqual(f.reports,reports);
      f.update(300,{currentTime:3},{totalVideoFrames:70,droppedVideoFrames:8});await flush();
      assert.equal(f.qoe.getMetrics().observedTotalFrames,20);
      assert.equal(f.qoe.getMetrics().observedDroppedFrames,3);
      assert.equal(f.qoe.getMetrics().droppedFrameRatio,.15);
    }finally{hold.resolve({});f.player.destroy()}
  });
}

test('QoE recovers telemetry immediately after a failed observation within the diagnostic throttle interval',async()=>{
  const f=fixture({diagnosticIntervalMs:500});
  f.player.use(f.qoe.plugin);await flush();
  try{
    assert.equal(f.diagReads(),1);
    f.stateReader(()=>{throw Error('state read failed')});await flush();
    assert.equal(f.qoe.getMetrics().diagnostics,null);
    f.update(100,{paused:false,currentTime:1},{totalVideoFrames:100,droppedVideoFrames:10});
    f.stateReader(null);await flush();
    assert.equal(f.diagReads(),2);
    assert.equal(f.qoe.getMetrics().diagnostics.totalVideoFrames,100);
    assert.equal(f.qoe.getMetrics().observedTotalFrames,null);
    assert.equal(f.qoe.getMetrics().observedDroppedFrames,null);
    f.update(599,{currentTime:2},{totalVideoFrames:110,droppedVideoFrames:11});await flush();
    assert.equal(f.diagReads(),2);
    f.update(600,{currentTime:3},{totalVideoFrames:120,droppedVideoFrames:12});await flush();
    assert.equal(f.diagReads(),3);
    assert.equal(f.qoe.getMetrics().observedTotalFrames,20);
    assert.equal(f.qoe.getMetrics().observedDroppedFrames,2);
  }finally{f.player.destroy()}
});

test('QoE preserves the observed buffering episode across a failed state read',async()=>{
  const f=fixture({},false);
  f.player.use(f.qoe.plugin);await flush();
  try{
    f.update(100,{paused:false,currentTime:1});await flush();
    f.update(200,{currentTime:2});await flush();
    f.update(300,{buffering:true});await flush();
    f.update(500,{});await flush();
    const before=f.qoe.getMetrics();
    assert.equal(before.rebufferingEpisodes,1);
    assert.equal(before.observedRebufferingSeconds,.2);
    f.stateReader(()=>{throw Error('state read failed')});await flush();
    f.update(900,{});f.stateReader(null);await flush();
    assert.equal(f.qoe.getMetrics().observedRebufferingSeconds,before.observedRebufferingSeconds);
    assert.equal(f.qoe.getMetrics().rebufferingEpisodes,before.rebufferingEpisodes);
    f.update(1000,{buffering:false});await flush();
    f.update(1100,{buffering:true});await flush();
    assert.equal(f.qoe.getMetrics().rebufferingEpisodes,2);
  }finally{f.player.destroy()}
});

test('QoE excludes frame deltas crossing a failed state observation even without pending telemetry',async()=>{
  const f=fixture();
  f.player.use(f.qoe.plugin);await flush();
  try{
    f.update(100,{paused:false,currentTime:1},{totalVideoFrames:10,droppedVideoFrames:1});await flush();
    f.stateReader(()=>{throw Error('state read failed')});await flush();
    f.update(200,{currentTime:2},{renditionId:'b',totalVideoFrames:100,droppedVideoFrames:10});
    f.stateReader(null);await flush();
    assert.equal(f.qoe.getMetrics().observedTotalFrames,10);
    assert.equal(f.qoe.getMetrics().observedDroppedFrames,1);
    assert.equal(f.qoe.getMetrics().renditionSwitches,0);
    f.update(300,{currentTime:3},{totalVideoFrames:110,droppedVideoFrames:12});await flush();
    assert.equal(f.qoe.getMetrics().observedTotalFrames,20);
    assert.equal(f.qoe.getMetrics().observedDroppedFrames,3);
    assert.equal(f.qoe.getMetrics().renditionSwitches,0);
  }finally{f.player.destroy()}
});

test('QoE discards a startup measurement crossing a backward clock step',async()=>{
  const f=fixture({},false);
  f.player.use(f.qoe.plugin);await flush();
  try{
    f.update(100,{currentTime:0});await flush();
    assert.equal(f.qoe.markPlayRequested(),true);
    f.update(500,{paused:false,buffering:true});await flush();
    f.update(400,{buffering:false,currentTime:0});await flush();
    f.update(700,{currentTime:1});await flush();
    assert.equal(f.qoe.getMetrics().startupSeconds,null);
    assert.equal(f.qoe.cancelPlayRequest(),false);
  }finally{f.player.destroy()}
});

test('QoE discards a startup marker when the clock steps behind its request time during buffering',async()=>{
  let time=0;
  const f=fixture({now:()=>time},false);
  f.player.use(f.qoe.plugin);await flush();
  try{
    time=100;f.emit();await flush();
    time=500;assert.equal(f.qoe.markPlayRequested(),true);
    time=400;f.update(400,{paused:false,buffering:true});await flush();
    time=600;f.update(600,{buffering:false,currentTime:0});await flush();
    time=700;f.update(700,{currentTime:1});await flush();
    assert.equal(f.qoe.getMetrics().startupSeconds,null);
    assert.equal(f.qoe.cancelPlayRequest(),false);
  }finally{f.player.destroy()}
});

for(const failure of ['state','clock']){
  test('QoE startup after a failed '+failure+' observation requires a new position baseline',async()=>{
    let time=0;
    const f=fixture({now:()=>time},false);
    f.player.use(f.qoe.plugin);await flush();
    try{
      time=100;f.update(100,{currentTime:5});await flush();
      if(failure==='state')f.stateReader(()=>{throw Error('state read failed')});
      else{time=NaN;f.emit()}
      await flush();
      assert.equal(f.reports.length,1);
      assert.equal(f.qoe.getMetrics().lastPosition,5);
      time=100;assert.equal(f.qoe.markPlayRequested(),true);
      time=200;f.stateReader(()=>({currentTime:30,paused:false,ended:false}));await flush();
      assert.equal(f.qoe.getMetrics().startupSeconds,null);
      time=300;f.update(300,{currentTime:31,paused:false});f.stateReader(null);await flush();
      assert.equal(f.qoe.getMetrics().startupSeconds,.2);
    }finally{f.player.destroy()}
  });
}

test('QoE retains a valid startup marker across a long monotonic loading interval',async()=>{
  const f=fixture({maxGapMs:100},false);
  f.player.use(f.qoe.plugin);await flush();
  try{
    assert.equal(f.qoe.markPlayRequested(),true);
    f.update(50,{paused:false,loading:true});await flush();
    f.update(3000,{loading:false,buffering:true});await flush();
    f.update(4000,{buffering:false,currentTime:0});await flush();
    assert.equal(f.qoe.getMetrics().startupSeconds,null);
    f.update(4100,{currentTime:1});await flush();
    assert.equal(f.qoe.getMetrics().startupSeconds,4.1);
  }finally{f.player.destroy()}
});

for(const outcome of ['resolve','reject']){
  test('QoE discards retired same-source diagnostic '+outcome+' while state observation is pending',async()=>{
    const f=fixture({},true,true),old=deferred(),state=deferred();
    f.player.use(f.qoe.plugin);await flush();
    try{
      f.update(100,{paused:false,currentTime:1},{totalVideoFrames:10,droppedVideoFrames:1});await flush();
      f.diagReader(()=>old.promise);await flush();
      f.stateReader(()=>state.promise);await flush();
      const method=f.provider.getPlaybackDiagnostics;
      delete f.provider.getPlaybackDiagnostics;f.emit();await flush();
      assert.equal(f.player.capabilities.diagnostics,false);
      assert.equal(f.qoe.getMetrics().diagnostics,null);
      assert.equal(f.snapshots.at(-1).diagnostics,null);
      if(outcome==='resolve')old.resolve({width:9999,renditionId:'retired',totalVideoFrames:1000,droppedVideoFrames:100});
      else old.reject(Error('retired diagnostics'));
      await flush();
      assert.equal(f.qoe.getMetrics().diagnostics,null);
      assert.equal(f.snapshots.at(-1).diagnostics,null);
      assert.equal(f.qoe.getMetrics().observedTotalFrames,10);
      assert.equal(f.qoe.getMetrics().observedDroppedFrames,1);
      assert.equal(f.qoe.getMetrics().renditionSwitches,0);
      assert.deepEqual(f.reports,[]);
      f.provider.getPlaybackDiagnostics=method;
      f.diagReader(null);f.stateReader(null);
      state.resolve({currentTime:2,duration:100,paused:false,ended:false});
      await flush();
      assert.equal(f.qoe.getMetrics().diagnostics.width,640);
      f.update(200,{},{totalVideoFrames:20,droppedVideoFrames:2});await flush();
      assert.equal(f.qoe.getMetrics().observedTotalFrames,20);
      assert.equal(f.qoe.getMetrics().observedDroppedFrames,2);
    }finally{f.player.destroy()}
  });
}


test('QoE resumes same-source diagnostics within throttle before a retired read resolves',async()=>{
  const f=fixture({diagnosticIntervalMs:500},true,true),old=deferred();
  f.player.use(f.qoe.plugin);await flush();
  try{
    f.update(500,{paused:false,currentTime:1},{totalVideoFrames:10,droppedVideoFrames:1});await flush();
    f.update(1000,{currentTime:2});await flush();
    f.diagReader(()=>old.promise);
    f.update(1500,{currentTime:3});await flush();
    const method=f.provider.getPlaybackDiagnostics;
    delete f.provider.getPlaybackDiagnostics;f.emit();await flush();
    assert.equal(f.qoe.getMetrics().diagnostics,null);
    f.provider.getPlaybackDiagnostics=method;
    f.diagReader(null);
    f.update(1510,{currentTime:4},{renditionId:'b',totalVideoFrames:500,droppedVideoFrames:50});await flush();
    // First restored reading is a baseline even though the previous SDK
    // operation has not completed and the normal throttle has not elapsed.
    const recovered=f.qoe.getMetrics();
    assert.equal(recovered.diagnostics.totalVideoFrames,500);
    assert.equal(recovered.observedTotalFrames,10);
    assert.equal(recovered.renditionSwitches,0);
    old.resolve({width:9999,renditionId:'retired',totalVideoFrames:9000,droppedVideoFrames:900});await flush();
    assert.deepEqual(f.qoe.getMetrics(),recovered);
    f.update(2010,{currentTime:5},{totalVideoFrames:520,droppedVideoFrames:52});await flush();
    assert.equal(f.qoe.getMetrics().observedTotalFrames,30);
    assert.equal(f.qoe.getMetrics().observedDroppedFrames,3);
  }finally{f.player.destroy()}
});

test('QoE current diagnostic read rechecks same-source support after the clock callback',async()=>{
  let withdraw=false;
  const f=fixture({now(){
    if(withdraw){withdraw=false;delete f.provider.getPlaybackDiagnostics}
    return 100;
  }},true,true),old=deferred();
  f.player.use(f.qoe.plugin);await flush();
  try{
    f.update(100,{},{totalVideoFrames:10,droppedVideoFrames:1});await flush();
    f.diagReader(()=>old.promise);await flush();
    withdraw=true;
    old.resolve({width:9999,renditionId:'retired',totalVideoFrames:9000,droppedVideoFrames:900});await flush();
    assert.equal(f.player.capabilities.diagnostics,false);
    assert.equal(f.qoe.getMetrics().diagnostics,null);
    assert.equal(f.snapshots.at(-1).diagnostics,null);
    assert.equal(f.qoe.getMetrics().observedTotalFrames,10);
    assert.equal(f.qoe.getMetrics().renditionSwitches,0);
    assert.deepEqual(f.reports,[]);
  }finally{f.player.destroy()}
});

test('QoE gains diagnostic capability on a current provider and reports its current errors',async()=>{
  const f=fixture({},false,true),failure=Error('current diagnostics');
  f.player.use(f.qoe.plugin);await flush();
  try{
    assert.equal(f.qoe.getMetrics().diagnostics,null);
    f.provider.getPlaybackDiagnostics=()=>({width:1280,totalVideoFrames:100,droppedVideoFrames:5});
    f.emit();await flush();
    assert.equal(f.qoe.getMetrics().diagnostics.width,1280);
    assert.equal(f.qoe.getMetrics().observedTotalFrames,null);
    f.provider.getPlaybackDiagnostics=()=>{throw failure};f.emit();await flush();
    assert.equal(f.qoe.getMetrics().diagnostics,null);
    assert.deepEqual(f.reports,[failure]);
  }finally{f.player.destroy()}
});

test('QoE discards an error from a diagnostic capability withdrawn before notification',async()=>{
  const f=fixture({},true,true),old=deferred();
  f.player.use(f.qoe.plugin);await flush();
  try{
    f.update(100,{},{totalVideoFrames:10,droppedVideoFrames:1});await flush();
    f.diagReader(()=>old.promise);await flush();
    delete f.provider.getPlaybackDiagnostics;
    old.reject(Error('retired before notification'));await flush();
    assert.deepEqual(f.reports,[]);
    assert.equal(f.qoe.getMetrics().diagnostics,null);
    assert.equal(f.snapshots.at(-1).diagnostics,null);
    assert.equal(f.qoe.getMetrics().observedTotalFrames,10);
  }finally{f.player.destroy()}
});

test('QoE discards capability probe superseded by a nested withdrawal notification',async()=>{
  const f=fixture({},true,true),old=deferred();
  f.player.use(f.qoe.plugin);await flush();
  try{
    f.update(100,{},{totalVideoFrames:10,droppedVideoFrames:1});await flush();
    f.diagReader(()=>old.promise);await flush();
    const method=f.provider.getPlaybackDiagnostics;
    Object.defineProperty(f.provider,'getPlaybackDiagnostics',{configurable:true,get(){
      delete f.provider.getPlaybackDiagnostics;f.emit();return method;
    }});
    old.resolve({width:9999,renditionId:'retired',totalVideoFrames:9000,droppedVideoFrames:900});await flush();
    assert.equal(Object.hasOwn(f.provider,'getPlaybackDiagnostics'),false);
    assert.equal(f.player.capabilities.diagnostics,false);
    assert.equal(f.qoe.getMetrics().diagnostics,null);
    assert.equal(f.qoe.getMetrics().observedTotalFrames,10);
    assert.equal(f.qoe.getMetrics().renditionSwitches,0);
    assert.deepEqual(f.reports,[]);
  }finally{f.player.destroy()}
});

test('QoE reports current diagnostic capability probe failure without losing state observations',async()=>{
  const f=fixture({},true,true),old=deferred(),failure=Error('diagnostic capability failed');
  f.player.use(f.qoe.plugin);await flush();
  try{
    f.update(100,{paused:false,currentTime:1},{totalVideoFrames:10,droppedVideoFrames:1});await flush();
    f.diagReader(()=>old.promise);await flush();
    const before=f.qoe.getMetrics(),method=f.provider.getPlaybackDiagnostics;
    Object.defineProperty(f.provider,'getPlaybackDiagnostics',{configurable:true,get(){throw failure}});
    old.resolve({width:9999,totalVideoFrames:9000,droppedVideoFrames:900});await flush();
    assert.deepEqual(f.reports,[failure]);
    assert.equal(f.qoe.getMetrics().diagnostics,null);
    assert.equal(f.qoe.getMetrics().samples,before.samples);
    assert.equal(f.qoe.getMetrics().lastPosition,before.lastPosition);
    assert.equal(f.qoe.getMetrics().observedTotalFrames,before.observedTotalFrames);
    Object.defineProperty(f.provider,'getPlaybackDiagnostics',{configurable:true,writable:true,value:method});
    f.diagReader(null);await flush();
    assert.equal(f.qoe.getMetrics().diagnostics.width,640);
  }finally{f.player.destroy()}
});
