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
  const wait=deferred();f.reader(()=>wait.promise);
  f.error(true);
  await f.player.loadSource({kind:'custom',src:'next'});
  f.reader(null);wait.resolve({paused:false,currentTime:99,buffering:true});
  await flush();
  const metrics=f.analytics.getMetrics();
  assert.equal(metrics.sourceRevision,1);assert.equal(metrics.fatalErrors,0);
  assert.equal(metrics.lastPosition,0);assert.equal(metrics.bufferingEpisodes,0);
  assert.equal(metrics.phase,'paused');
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
