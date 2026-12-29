import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createAdController} from '../src/ads.js';

async function settle(){for(let i=0;i<100;i++)await Promise.resolve()}
const mid={id:'mid',position:20},post={id:'post',position:'post'};
function fixture(initial={}){
  let state={currentTime:25,duration:100,live:false,paused:false,ended:false,seeking:false,loading:false,...initial};
  const listeners=new Set(),calls=[],events=[],completed=[],errors=[];
  let held=null,reads=0,ads;
  const emit=()=>{for(const listener of [...listeners])listener()};
  const update=patch=>{state={...state,...patch};emit()};
  const player=createVideoPlayer({
    getState(){reads++;const sample={...state};if(!held)return sample;const wait=held;held=null;return wait.then(()=>sample)},
    subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener)},
    play(){calls.push('play');update({paused:false,ended:false})},
    pause(){calls.push('pause');update({paused:true})},
    seek(time){calls.push('seek:'+time);update({currentTime:time,ended:false,seeking:false})}
  });
  return {player,calls,events,completed,errors,update,reads:()=>reads,state:()=>state,
    holdNextRead(){let resolve;held=new Promise(done=>{resolve=done});return resolve},
    install(schedule){ads=createAdController(player,{schedule,providers:[{id:'controlled',playBreak(context){
      calls.push(context.break.id);assert.equal(context.markStarted(),true);return 'completed';
    }}],onEvent:event=>events.push(event),onContentEnded:value=>completed.push(value.sourceRevision),onError:error=>errors.push(error)});
      player.use(ads.plugin);return ads;},get ads(){return ads}};
}

for(const action of ['pause','rewind'])test('a newer '+action+' notification prevents a stale observed mid-roll and late resume',async()=>{
  const f=fixture(),release=f.holdNextRead(),ads=f.install([mid]);
  try{
    await settle();assert.equal(f.reads(),1);
    if(action==='pause')await f.player.pause();else await f.player.seek(5);
    release();await settle();
    assert.deepEqual(f.calls,action==='pause'?['pause']:['seek:5']);
    assert.deepEqual(f.events,[]);assert.deepEqual(ads.getState().attemptedBreakIds,[]);
    assert.equal(f.state().paused,action==='pause');
    assert.ok(f.reads()>1,'new notification was observed');
    // A genuinely current playing observation past the marker is still due.
    if(action==='pause')await ads.play();else await f.player.seek(25);
    await settle();assert.deepEqual(ads.getState().attemptedBreakIds,['mid']);
    assert.equal(f.calls.filter(call=>call==='mid').length,1);
    assert.deepEqual(f.events.map(event=>event.type),['break-start','provider-started','break-end']);
    assert.deepEqual(f.errors,[]);
  }finally{f.player.destroy()}
});

test('a newer seek notification prevents stale ended observation from admitting a post-roll or completion',async()=>{
  const f=fixture({currentTime:90}),ads=f.install([post]);
  try{
    await settle();const release=f.holdNextRead();f.update({currentTime:100,paused:true,ended:true});await settle();
    await f.player.seek(10);release();await settle();
    assert.deepEqual(f.calls,['seek:10']);assert.deepEqual(f.events,[]);assert.deepEqual(f.completed,[]);
    assert.deepEqual(ads.getState().attemptedBreakIds,[]);
    await ads.play();await settle();f.update({currentTime:100,paused:true,ended:true});await settle();
    assert.deepEqual(f.calls,['seek:10','play','post']);assert.deepEqual(f.completed,[0]);assert.deepEqual(f.errors,[]);
  }finally{f.player.destroy()}
});

test('a superseded playing observation still arms a subsequent current ended observation without admitting its stale mid-roll',async()=>{
  const f=fixture({currentTime:90}),release=f.holdNextRead(),ads=f.install([mid,post]);
  try{
    await settle();f.update({currentTime:100,paused:true,ended:true});release();await settle();
    assert.deepEqual(f.calls,['post']);assert.deepEqual(ads.getState().attemptedBreakIds,['post']);
    assert.deepEqual(f.completed,[0]);assert.deepEqual(f.errors,[]);
  }finally{f.player.destroy()}
});

for(const position of ['mid','post'])test('a same-source notification during '+position+' schedule resolution revokes old automatic admission',async()=>{
  const f=fixture({currentTime:position==='post'?null:25});let resolved=0;
  const ads=f.install(()=>{
    resolved++;
    if(position==='mid')f.update({paused:true});else f.update({currentTime:5,paused:true,ended:false});
    return [position==='mid'?mid:post];
  });
  try{
    // The automatic schedule is resolved lazily. Use the first eligible
    // observation for mid, or start with an end transition for post.
    await settle();if(position==='post'){
      f.update({currentTime:100,paused:true,ended:true});await settle();
    }
    assert.equal(resolved,1);assert.deepEqual(f.calls,[]);assert.deepEqual(f.events,[]);assert.deepEqual(f.completed,[]);
    assert.deepEqual(ads.getState().attemptedBreakIds,[]);
    await ads.play();await settle();
    if(position==='post'){f.update({currentTime:100,paused:true,ended:true});await settle()}
    assert.equal(f.calls.filter(call=>call===position).length,1);
    assert.equal(resolved,1,'same content schedule remains cached');
    assert.deepEqual(f.completed,position==='post'?[0]:[]);assert.deepEqual(f.errors,[]);
  }finally{f.player.destroy()}
});

for(const position of ['mid','post'])test('a stale '+position+' sample cannot resolve a lazy advertising schedule',async()=>{
  const f=fixture({currentTime:position==='post'?null:25});let resolved=0;
  const schedule=()=>{resolved++;return [position==='mid'?mid:post]};
  const initial=position==='mid'?f.holdNextRead():null,ads=f.install(schedule);
  try{
    await settle();
    if(position==='mid'){
      await f.player.pause();initial();
    }else{
      assert.equal(resolved,0,'no earlier timestamp was observed');
      const release=f.holdNextRead();f.update({currentTime:100,paused:true,ended:true});await settle();
      await f.player.seek(5);release();
    }
    await settle();assert.equal(resolved,0);assert.deepEqual(ads.getState().attemptedBreakIds,[]);
    await ads.play();await settle();
    if(position==='post'){f.update({currentTime:100,paused:true,ended:true});await settle()}
    assert.equal(resolved,1);assert.equal(f.calls.filter(call=>call===position).length,1);assert.deepEqual(f.errors,[]);
  }finally{f.player.destroy()}
});

test('a newer ended notification during schedule resolution does not consume playback-to-end arming',async()=>{
  const f=fixture({currentTime:null});let resolved=0;
  const ads=f.install(()=>{
    resolved++;f.update({currentTime:100,paused:true,ended:true});return [post];
  });
  try{
    await settle();assert.equal(resolved,0);
    f.update({currentTime:100,paused:true,ended:true});await settle();
    assert.equal(resolved,1);assert.deepEqual(f.calls,['post']);
    assert.deepEqual(ads.getState().attemptedBreakIds,['post']);assert.deepEqual(f.completed,[0]);assert.deepEqual(f.errors,[]);
  }finally{f.player.destroy()}
});
