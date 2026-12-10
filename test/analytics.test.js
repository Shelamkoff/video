import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoAnalytics} from '../src/plugins/analytics.js';

function deferred(){let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
async function flush(){for(let i=0;i<24;i++)await Promise.resolve()}
function fixture(){
  let time=0,state={paused:true,ended:false,currentTime:0},read=null;
  const listeners=new Set(), errors=new Set(), snapshots=[];
  const emit=()=>{for(const fn of listeners)fn()};
  const player=createVideoPlayer({
    getState:()=>read?read():state,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    subscribeErrors(fn){errors.add(fn);return()=>errors.delete(fn)},
    play(){},pause(){},loadSource(){state={paused:true,ended:false,currentTime:0};emit()}
  });
  const analytics=createVideoAnalytics(player,{now:()=>time,onSnapshot:m=>snapshots.push(m)});
  return {player,analytics,snapshots,listeners,errors,emit,update(at,patch){time=at;state={...state,...patch};emit()},
    reader(fn){read=fn;emit()},error(value){for(const fn of errors)fn({provider:'test',code:'x',message:'x',fatal:value})}};
}

test('metrics attribute elapsed monotonic time only to the previous observed phase',async()=>{
  const f=fixture();f.player.use(f.analytics.plugin);await flush();
  f.update(100,{paused:false,loading:true});await flush();
  f.update(600,{loading:false});await flush();
  f.update(1100,{currentTime:.5,buffering:true});await flush();
  f.update(1600,{buffering:false});await flush();
  f.update(2100,{paused:true,currentTime:1});await flush();
  const metrics=f.analytics.getMetrics();
  assert.equal(metrics.samples,6);
  assert.equal(metrics.observedLoadingSeconds,.5);
  assert.equal(metrics.observedPlayingSeconds,1);
  assert.equal(metrics.observedBufferingSeconds,.5);
  assert.equal(metrics.playingTransitions,2);assert.equal(metrics.bufferingEpisodes,1);
  assert.equal(metrics.phase,'paused');assert.equal(metrics.lastPosition,1);
  assert.equal(Object.isFrozen(metrics),true);
  f.update(2200,{seeking:true});await flush();
  f.update(2400,{seeking:false,ended:true});await flush();
  assert.equal(f.analytics.getMetrics().seekingEpisodes,1);
  assert.equal(f.analytics.getMetrics().endedTransitions,1);
  assert.equal(metrics.samples,6);
  f.player.destroy();
});
test('long and backward clock gaps do not inflate time, and reinstall excludes the unobserved interval',async()=>{
  const f=fixture();const off=f.player.use(f.analytics.plugin);await flush();
  f.update(10,{paused:false});await flush();
  f.update(5000,{});await flush();
  f.update(4900,{});await flush();
  f.update(5400,{});await flush();
  assert.equal(f.analytics.getMetrics().observedPlayingSeconds,.5);
  off();f.update(5500,{});await flush();
  f.player.use(f.analytics.plugin);await flush();
  f.update(5600,{});await flush();
  assert.equal(f.analytics.getMetrics().observedPlayingSeconds,.6);
  f.player.destroy();
});
test('source switch resets counters and drops an outstanding read from the previous source',async()=>{
  const f=fixture();f.player.use(f.analytics.plugin);await flush();
  f.update(100,{paused:false});await flush();
  const wait=deferred();let oldReads=0;
  f.reader(()=>{oldReads++;return wait.promise});
  assert.equal(oldReads,1);
  f.error(true);
  // Hold only the observation of the previous source. Every later provider
  // read must observe the currently selected source, regardless of microtasks.
  f.reader(null);
  await f.player.loadSource({kind:'custom',src:'next'});
  await flush();
  assert.equal(f.analytics.getMetrics().sourceRevision,1);
  assert.equal(f.analytics.getMetrics().lastPosition,0);
  const publications=f.snapshots.length;
  wait.resolve({paused:false,currentTime:99,buffering:true});
  await flush();
  const metrics=f.analytics.getMetrics();
  assert.equal(metrics.sourceRevision,1);assert.equal(metrics.fatalErrors,0);
  assert.equal(metrics.lastPosition,0);assert.equal(metrics.bufferingEpisodes,0);
  assert.equal(metrics.phase,'paused');
  assert.equal(f.snapshots.length,publications);
  assert.equal(oldReads,1);
  f.player.destroy();
});
test('error severity is counted and pending reads cannot publish after removal',async()=>{
  const f=fixture(),off=f.player.use(f.analytics.plugin);await flush();
  f.error(true);f.error(false);f.error(null);
  const old=f.analytics.getMetrics();
  assert.deepEqual([old.fatalErrors,old.recoverableErrors,old.unknownErrors],[1,1,1]);
  const wait=deferred();f.reader(()=>wait.promise);
  off();wait.resolve({paused:false,currentTime:42});await flush();
  assert.deepEqual(f.analytics.getMetrics(),old);
  assert.equal(f.listeners.size,0);assert.equal(f.errors.size,0);
  f.player.destroy();
});

test('unsettled previous source observation cannot block analytics for the new source',async()=>{
  const f=fixture();
  f.player.use(f.analytics.plugin);
  await flush();
  const wait=deferred();
  f.reader(()=>wait.promise);
  f.reader(null);
  await f.player.loadSource({kind:'custom',src:'next'});
  await flush();
  f.update(200,{currentTime:7,paused:false});
  await flush();
  const current=f.analytics.getMetrics();
  assert.equal(current.sourceRevision,1);
  assert.equal(current.lastPosition,7);
  assert.equal(current.phase,'playing');
  const publications=f.snapshots.length;
  wait.resolve({paused:false,currentTime:99,buffering:true});
  await flush();
  assert.deepEqual(f.analytics.getMetrics(),current);
  assert.equal(f.snapshots.length,publications);
  f.player.destroy();
});

test('silent source commands expose a loading phase and reset the old metrics before settlement',async()=>{
  let state={currentTime:20,paused:false,ended:false};
  let time=0;
  const wait=deferred();
  const snapshots=[];
  const player=createVideoPlayer({
    getState:()=>state,subscribe:()=>()=>{},play(){},pause(){},
    async loadSource(){await wait.promise;state={currentTime:0,paused:true,ended:false}}
  });
  const analytics=createVideoAnalytics(player,{now:()=>time,onSnapshot:m=>snapshots.push(m)});
  player.use(analytics.plugin);
  await flush();
  assert.equal(analytics.getMetrics().phase,'playing');
  const request=player.loadSource({kind:'custom',src:'next'});
  await flush();
  assert.equal(analytics.getMetrics().phase,'loading');
  assert.equal(analytics.getMetrics().sourceRevision,1);
  assert.equal(analytics.getMetrics().lastPosition,null);
  time=500;wait.resolve();await request;await flush();
  assert.equal(analytics.getMetrics().phase,'paused');
  assert.equal(analytics.getMetrics().lastPosition,0);
  assert.equal(analytics.getMetrics().observedLoadingSeconds,.5);
  assert.equal(analytics.getMetrics().observedPlayingSeconds,0);
  assert.ok(snapshots.some(m=>m.sourceRevision===1&&m.phase==='loading'));
  player.destroy();
});


test('analytics validates options and rejects installation on an unrelated player',()=>{
  const f=fixture(),other=fixture();
  for(const player of [null,{}])assert.throws(()=>createVideoAnalytics(player),TypeError);
  for(const maxGapMs of [0,-1,Infinity,NaN])assert.throws(()=>createVideoAnalytics(f.player,{maxGapMs}),RangeError);
  for(const name of ['now','onSnapshot','onError'])assert.throws(()=>createVideoAnalytics(f.player,{[name]:null}),TypeError);
  assert.throws(()=>other.player.use(f.analytics.plugin),/different player/);
  assert.equal(other.listeners.size,0);
  other.player.destroy();f.player.destroy();
});

test('analytics handles unknown observations, inclusive gap limits and absent error capability',async()=>{
  let state={},time=0,emit;
  const player=createVideoPlayer({getState:()=>state,subscribe(fn){emit=fn;return()=>{}},play(){},pause(){}});
  const analytics=createVideoAnalytics(player,{now:()=>time,maxGapMs:100});
  player.use(analytics.plugin);await flush();
  assert.equal(analytics.getMetrics().phase,'unknown');
  assert.equal(analytics.getMetrics().lastPosition,null);
  state={paused:false,currentTime:1};emit();await flush();
  time=100;emit();await flush();
  time=201;emit();await flush();
  assert.equal(analytics.getMetrics().observedPlayingSeconds,.1);
  assert.equal(analytics.getMetrics().playingTransitions,1);
  assert.equal(analytics.getMetrics().samples,4);
  player.destroy();
});

test('analytics reports invalid clocks and read failures and survives throwing observers',async()=>{
  const f=fixture(),errors=[],snapshots=[];
  let time=NaN;
  const analytics=createVideoAnalytics(f.player,{now:()=>time,onSnapshot(value){snapshots.push(value);throw Error('snapshot failure')},onError(error){errors.push(error);throw Error('error observer failure')}});
  f.player.use(analytics.plugin);await flush();
  assert.equal(analytics.getMetrics().samples,0);
  assert.equal(errors[0].message,'Analytics clock must return finite milliseconds');
  time=0;f.reader(()=>{throw Error('read failure')});await flush();
  assert.equal(errors[1].message,'read failure');
  f.reader(null);await flush();
  assert.equal(analytics.getMetrics().samples,1);
  assert.equal(errors[2].message,'snapshot failure');
  assert.equal(snapshots.length,1);
  time=50;f.update(50,{paused:false});await flush();
  assert.equal(analytics.getMetrics().samples,2);
  assert.equal(analytics.getMetrics().phase,'playing');
  f.player.destroy();
});

test('analytics default clock and observers allow standalone operation',async()=>{
  const player=createVideoPlayer({getState:()=>({paused:false}),subscribe:()=>()=>{},play(){},pause(){}});
  const analytics=createVideoAnalytics(player);
  player.use(analytics.plugin);await flush();
  assert.equal(analytics.getMetrics().samples,1);
  assert.equal(analytics.getMetrics().phase,'playing');
  player.destroy();
});

test('analytics does not commit a clock sample after synchronous source replacement or removal',async()=>{
  for(const action of ['source','remove']){
    const f=fixture(),snapshots=[];
    let triggered=false,armed=false,replacement,off;
    const analytics=createVideoAnalytics(f.player,{now(){
      if(armed&&!triggered){
        triggered=true;
        if(action==='source')replacement=f.player.loadSource({kind:'custom',src:'next'});
        else off();
      }
      return 100;
    },onSnapshot:value=>snapshots.push(value)});
    off=f.player.use(analytics.plugin);await flush();
    const before=analytics.getMetrics(),published=snapshots.length;
    armed=true;f.update(100,{currentTime:42,paused:false});await flush();
    assert.equal(triggered,true);
    if(action==='source'){
      await replacement;await flush();
      assert.equal(analytics.getMetrics().sourceRevision,1);
      assert.equal(analytics.getMetrics().lastPosition,0);
      assert.equal(analytics.getMetrics().playingTransitions,0);
      assert.ok(snapshots.slice(published).every(value=>value.lastPosition!==42));
    }else{
      assert.deepEqual(analytics.getMetrics(),before);
      assert.equal(snapshots.length,published);
      assert.equal(f.listeners.size,0);assert.equal(f.errors.size,0);
    }
    f.player.destroy();
  }
});

for(const phase of ['playing','buffering','loading']){
  for(const failure of ['read','clock','clock-throw']){
    test('analytics excludes '+phase+' time across '+failure+' failure',async()=>{
      const f=fixture(),errors=[],snapshots=[];
      let time=0,clockFailure=false;
      const failureError=Error('observation failure');
      const analytics=createVideoAnalytics(f.player,{
        now(){
          if(clockFailure&&failure==='clock-throw')throw failureError;
          return clockFailure?NaN:time;
        },
        onError:error=>errors.push(error),onSnapshot:value=>snapshots.push(value)
      });
      f.player.use(analytics.plugin);await flush();
      try{
        time=100;f.update(time,{paused:false,buffering:phase==='buffering',loading:phase==='loading'});await flush();
        time=300;f.update(time,{});await flush();
        const key={playing:'observedPlayingSeconds',buffering:'observedBufferingSeconds',loading:'observedLoadingSeconds'}[phase];
        const before=analytics.getMetrics();
        assert.equal(before[key],.2);
        time=500;
        if(failure==='read')f.reader(()=>{throw failureError});
        else{clockFailure=true;f.update(time,{})}
        await flush();
        assert.deepEqual(analytics.getMetrics(),before);
        assert.equal(snapshots.length,before.samples);
        assert.equal(errors.length,1);
        if(failure==='clock')assert.match(errors[0].message,/finite/);
        else assert.equal(errors[0],failureError);
        time=900;clockFailure=false;f.reader(null);await flush();
        const recovered=analytics.getMetrics();
        assert.equal(recovered[key],.2);
        assert.equal(recovered.phase,phase);
        assert.equal(recovered.samples,before.samples+1);
        assert.equal(recovered.playingTransitions,before.playingTransitions);
        assert.equal(recovered.bufferingEpisodes,before.bufferingEpisodes);
        time=1200;f.update(time,{});await flush();
        assert.equal(analytics.getMetrics()[key],.5);
        assert.equal(errors.length,1);
      }finally{f.player.destroy()}
    });
  }
}

test('analytics still counts a newly observed phase after a failed read without attributing the gap',async()=>{
  const f=fixture(),errors=[];
  let time=0;
  const analytics=createVideoAnalytics(f.player,{now:()=>time,onError:error=>errors.push(error)});
  f.player.use(analytics.plugin);await flush();
  try{
    time=100;f.update(time,{paused:false});await flush();
    time=300;f.update(time,{});await flush();
    time=500;f.reader(()=>{throw Error('read failure')});await flush();
    time=900;f.update(time,{buffering:true});await flush();
    f.reader(null);await flush();
    const recovered=analytics.getMetrics();
    assert.equal(recovered.phase,'buffering');
    assert.equal(recovered.observedPlayingSeconds,.2);
    assert.equal(recovered.bufferingEpisodes,1);
    time=1200;f.update(time,{buffering:false});await flush();
    assert.equal(analytics.getMetrics().observedBufferingSeconds,.3);
    assert.equal(analytics.getMetrics().playingTransitions,2);
  }finally{f.player.destroy()}
});
