import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoSeries} from '../src/series.js';
import {createAdController} from '../src/ads.js';
import {createAdPlaylistCompletion} from '../src/ads/playlist.js';

function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function flush(){for(let i=0;i<160;i++)await Promise.resolve()}
function fixture(load){
  let state={currentTime:0,duration:100,paused:true,ended:false};
  const calls=[],listeners=new Set();
  const emit=()=>{for(const fn of [...listeners])fn()};
  const player=createVideoPlayer({
    getState:()=>state,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    play(){calls.push('play');state={...state,paused:false,ended:false};emit()},
    pause(){calls.push('pause');state={...state,paused:true};emit()},
    async loadSource(source){calls.push('load:'+source.src);await load?.(source);state={currentTime:0,duration:100,paused:true,ended:false};emit()}
  });
  const series=createVideoSeries(player,{id:'show',seasons:[
    {id:'s1',number:1,episodes:[{id:'a',number:1,source:{kind:'custom',src:'a'}}]},
    {id:'s2',number:2,episodes:[{id:'b',number:1,source:{kind:'custom',src:'b'}},{id:'c',number:2,source:{kind:'custom',src:'c'}}]}
  ]},{initialItemId:'a'});
  return {player,series,calls,end(){state={...state,paused:true,ended:true,currentTime:100};emit()},emit};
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
