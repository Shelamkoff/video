import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createAdController} from '../src/ads.js';

const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}};
async function settle(){for(let i=0;i<100;i++)await Promise.resolve()}
function fixture({mid=false}={}){
  let state={currentTime:90,duration:100,live:false,paused:false,ended:false,seeking:false,loading:false};
  const listeners=new Set(),calls=[],events=[],completed=[],errors=[];
  let held=null,reads=0,heldReads=0;
  const ad=deferred();
  const emit=()=>{for(const listener of [...listeners])listener()};
  const update=patch=>{state={...state,...patch};emit()};
  const player=createVideoPlayer({
    getState(){reads++;const sample={...state};if(!held)return sample;const wait=held;held=null;heldReads++;return wait.promise.then(()=>sample)},
    subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener)},
    play(){calls.push('play');update({paused:false,ended:false})},
    pause(){calls.push('pause');update({paused:true})},
    seek(time){calls.push('seek:'+time);update({currentTime:time,ended:false,seeking:false})},
    loadSource(source){calls.push('load:'+source.src);update({currentTime:0,paused:true,ended:false,seeking:false})}
  });
  const schedule=[{id:'post',position:'post'},...(mid?[{id:'mid',position:95}]:[])];
  const ads=createAdController(player,{schedule,providers:[{id:'controlled',async playBreak(context){
    calls.push(context.break.id);assert.equal(context.markStarted(),true);if(context.break.id==='post')await ad.promise;return 'completed';
  }}],onEvent:event=>events.push(event),onContentEnded:value=>completed.push(value.sourceRevision),onError:error=>errors.push(error)});
  player.use(ads.plugin);
  return {player,ads,calls,events,completed,errors,update,reads:()=>reads,heldReads:()=>heldReads,state:()=>state,
    holdNextRead(){held=deferred();return held},finishPost(){ad.resolve()}};
}
async function startPost(f){
  await settle();f.update({currentTime:100,paused:true,ended:true});await settle();
  assert.deepEqual(f.calls,['post']);assert.equal(f.ads.getState().busy,true);
}
async function holdCompletion(f){
  await startPost(f);const held=f.holdNextRead();f.finishPost();await settle();
  assert.equal(f.heldReads(),1,'post-roll completion state read started');
  assert.equal(f.ads.getState().busy,false,'post-roll operation has settled');
  assert.deepEqual(f.events.map(value=>value.type),['break-start','provider-started','break-end']);
  return held;
}

test('a newer seek while the post-roll completion read is held prevents stale advancement',async()=>{
  const f=fixture();
  try{
    const held=await holdCompletion(f);
    await f.player.seek(5);held.resolve();await settle();
    assert.deepEqual(f.calls,['post','seek:5']);assert.deepEqual(f.completed,[]);
    assert.equal(f.state().ended,false);assert.deepEqual(f.ads.getState().attemptedBreakIds,['post']);
    // Replayed content can end normally; the consumed post-roll is not repeated.
    await f.ads.play();await settle();f.update({currentTime:100,paused:true,ended:true});await settle();
    assert.deepEqual(f.calls,['post','seek:5','play']);assert.deepEqual(f.completed,[0]);assert.deepEqual(f.errors,[]);
  }finally{f.player.destroy()}
});

test('a superseding ended notification is reread and completes once without repeating the post-roll',async()=>{
  const f=fixture();
  try{
    const held=await holdCompletion(f),second=f.holdNextRead();
    f.update({volume:.5});held.resolve();await settle();
    assert.equal(f.heldReads(),2,'newer ended state must be sampled before completion');
    assert.deepEqual(f.completed,[]);
    second.resolve();await settle();assert.deepEqual(f.completed,[0]);
    f.update({volume:.6});await settle();assert.deepEqual(f.completed,[0]);
    assert.deepEqual(f.calls,['post']);assert.deepEqual(f.errors,[]);
  }finally{f.player.destroy()}
});

test('a current playing sample during completion revalidation rearms the next playback-to-end transition',async()=>{
  const f=fixture();
  try{
    const held=await holdCompletion(f);
    f.update({currentTime:5,paused:false,ended:false});held.resolve();await settle();
    assert.deepEqual(f.completed,[]);assert.deepEqual(f.calls,['post']);
    // There is no separate intermediate playing notification after the fresh sample.
    f.update({currentTime:100,paused:true,ended:true});await settle();
    assert.deepEqual(f.completed,[0]);assert.deepEqual(f.calls,['post']);assert.deepEqual(f.errors,[]);
  }finally{f.player.destroy()}
});

test('notifications during the post-roll itself do not invalidate a subsequent current ended sample',async()=>{
  const f=fixture();
  try{
    await startPost(f);f.update({volume:.7});f.update({volume:.8});const before=f.reads();
    f.finishPost();await settle();
    assert.deepEqual(f.completed,[0]);assert.deepEqual(f.calls,['post']);
    assert.equal(f.reads(),before+1,'read once after cleanup, not once per old notification');
    f.update({volume:.9});await settle();assert.deepEqual(f.completed,[0]);assert.deepEqual(f.errors,[]);
  }finally{f.player.destroy()}
});

for(const action of ['source','replay'])test('a '+action+' supersedes an unfinished post-roll completion reread',async()=>{
  const f=fixture();
  try{
    const held=await holdCompletion(f),second=f.holdNextRead();
    f.update({volume:.5});held.resolve();await settle();
    assert.equal(f.heldReads(),2);assert.deepEqual(f.completed,[]);
    if(action==='source')await f.player.loadSource({kind:'custom',src:'replacement'});
    else await f.ads.play();
    second.resolve();await settle();assert.deepEqual(f.completed,[]);
    if(action==='source')await f.ads.play();
    await settle();f.update({currentTime:100,paused:true,ended:true});await settle();
    assert.deepEqual(f.completed,[action==='source'?1:0]);
    assert.equal(f.calls.filter(call=>call==='post').length,action==='source'?2:1);
    assert.deepEqual(f.errors,[]);
  }finally{f.player.destroy()}
});

test('a current failed post-roll completion read reports its error without retry or completion',async()=>{
  const f=fixture(),failure=Error('controlled observation failed');
  try{
    const held=await holdCompletion(f),before=f.reads();held.reject(failure);await settle();
    assert.equal(f.reads(),before);assert.deepEqual(f.errors,[failure]);assert.deepEqual(f.completed,[]);
    assert.deepEqual(f.calls,['post']);
  }finally{f.player.destroy()}
});

test('resumed playback reenters ordinary scheduling after post-roll cleanup',async()=>{
  const f=fixture({mid:true});
  try{
    const held=await holdCompletion(f);
    f.update({currentTime:96,paused:false,ended:false});held.resolve();await settle();
    assert.deepEqual(f.calls,['post','pause','mid','play']);assert.deepEqual(f.completed,[]);
    f.update({currentTime:100,paused:true,ended:true});await settle();
    assert.deepEqual(f.completed,[0]);assert.deepEqual(f.ads.getState().attemptedBreakIds,['post','mid']);
    assert.deepEqual(f.errors,[]);
  }finally{f.player.destroy()}
});

for(const flag of ['loading','live','seeking'])test('a current '+flag+' sample prevents post-roll completion',async()=>{
  const f=fixture();
  try{
    const held=await holdCompletion(f);
    f.update({[flag]:true});held.resolve();await settle();
    assert.deepEqual(f.completed,[]);assert.deepEqual(f.calls,['post']);
    assert.deepEqual(f.errors,[]);
  }finally{f.player.destroy()}
});
