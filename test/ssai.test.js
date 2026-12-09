import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createStitchedTimeline,createStitchedAdObserver} from '../src/ads/ssai.js';

const input=[{id:'pre',start:0,end:5},{id:'mid',start:15,end:20},{id:'mid-b',start:20,end:23},{id:'post',start:33,end:40}];
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function flush(){for(let i=0;i<80;i++)await Promise.resolve()}

test('stitched mapping freezes content time during ads and maps ambiguous boundaries to the earliest stream instant',()=>{
  const values=input.map(value=>({...value})).reverse(),timeline=createStitchedTimeline(40,values);
  values[0].start=0;
  assert.equal(timeline.contentDuration,20);
  assert.deepEqual(timeline.breaks.map(x=>[x.id,x.contentTime]),[['pre',0],['mid',10],['mid-b',10],['post',20]]);
  assert.ok(Object.isFrozen(timeline.breaks));assert.ok(Object.isFrozen(timeline.breaks[0]));
  assert.deepEqual([0,2,5,10,15,19,20,22,23,30,33,39,40].map(time=>timeline.toContentTime(time)),[0,0,0,5,10,10,10,10,10,17,20,20,20]);
  assert.deepEqual([0,1,9,10,11,19,20].map(time=>timeline.toStreamTime(time)),[0,6,14,15,24,32,33]);
  assert.equal(timeline.project(4.5).phase,'ad');assert.equal(timeline.project(4.5).adRemaining,.5);
  assert.equal(timeline.project(5).phase,'content');assert.equal(timeline.project(20).break.id,'mid-b');
  assert.equal(timeline.project(40).phase,'content');
  assert.equal(Object.isFrozen(timeline.project(22)),true);
});

test('stitched timeline validates intervals and handles empty or all-ad timelines',()=>{
  for(const duration of [0,-1,Infinity,NaN])assert.throws(()=>createStitchedTimeline(duration),RangeError);
  for(const values of [null,[null],[{id:' ',start:0,end:1}],[input[0],input[0]]])assert.throws(()=>createStitchedTimeline(40,values),TypeError);
  for(const values of [
    [{id:'a',start:-1,end:1}],[{id:'a',start:0,end:0}],[{id:'a',start:2,end:Infinity}],
    [{id:'a',start:0,end:41}],[{id:'a',start:0,end:5},{id:'b',start:4,end:7}]
  ])assert.throws(()=>createStitchedTimeline(40,values),RangeError);
  const empty=createStitchedTimeline(10);
  assert.equal(empty.contentDuration,10);assert.equal(empty.toContentTime(2.5),2.5);assert.equal(empty.toStreamTime(10),10);
  for(const value of [-1,11,Infinity,NaN]){assert.throws(()=>empty.project(value),RangeError);assert.throws(()=>empty.toStreamTime(value),RangeError)}
  const all=createStitchedTimeline(10,[{id:'all',start:0,end:10}]);
  assert.equal(all.contentDuration,0);assert.equal(all.toStreamTime(0),0);assert.equal(all.toContentTime(10),0);
});

test('randomized integer and fractional mappings preserve monotonicity and content round trips',()=>{
  let seed=1234567;
  const random=max=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%max};
  for(let trial=0;trial<200;trial++){
    let cursor=0;
    const ads=[];
    for(let i=0;i<10;i++){
      const start=cursor+random(10)/4,end=start+(random(10)+1)/4;
      ads.push({id:String(i),start,end});cursor=end;
    }
    const duration=cursor+random(20)/4+1;
    const timeline=createStitchedTimeline(duration,ads);
    let previous=-1;
    for(let t=0;t<=duration;t+=.25){
      const value=timeline.toContentTime(t);
      assert.ok(value>=previous);assert.ok(value<=timeline.contentDuration);previous=value;
      const stream=timeline.toStreamTime(value);
      assert.ok(stream<=t);
      assert.equal(timeline.toContentTime(stream),value);
    }
    for(let t=0;t<=timeline.contentDuration;t+=.25)assert.equal(timeline.toContentTime(timeline.toStreamTime(t)),t);
  }
});

function fixture(options={}){
  let state={currentTime:0,duration:40,paused:true,ended:false,live:false},reader=null;
  const listeners=new Set(),changes=[],errors=[];
  const emit=()=>{for(const fn of [...listeners])fn()};
  const player=createVideoPlayer({
    getState:()=>reader?reader():state,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    play(){},pause(){},loadSource(){state={currentTime:0,duration:40,paused:true,ended:false,live:false};emit()}
  });
  const timeline=createStitchedTimeline(40,input);
  const observer=createStitchedAdObserver(player,timeline,{onChange:value=>changes.push(value),onError:error=>errors.push(error),...options});
  return {player,observer,timeline,listeners,changes,errors,emit,update(patch){state={...state,...patch};emit()},reader(fn){reader=fn;emit()}};
}

test('observer distinguishes content and stitched ads without issuing playback commands',async()=>{
  const f=fixture();assert.equal(f.observer.isContent(),false);
  const off=f.player.use(f.observer.plugin);await flush();
  assert.equal(f.observer.getState().phase,'ad');assert.equal(f.observer.isContent(),false);
  f.update({currentTime:6});await flush();
  assert.equal(f.observer.isContent(),true);assert.equal(f.observer.getState().contentTime,1);
  const notices=f.changes.length;f.emit();await flush();assert.equal(f.changes.length,notices);
  f.update({currentTime:19});await flush();assert.equal(f.observer.getState().break.id,'mid');
  f.update({currentTime:20});await flush();assert.equal(f.observer.getState().break.id,'mid-b');
  f.update({currentTime:24});await flush();assert.equal(f.observer.getState().contentTime,11);
  f.update({currentTime:39});await flush();assert.equal(f.observer.getState().break.id,'post');
  f.update({currentTime:40,ended:true});await flush();assert.equal(f.observer.getState().contentTime,20);
  off();assert.equal(f.observer.isContent(),false);assert.equal(f.listeners.size,0);
  assert.throws(()=>f.player.use(f.observer.plugin),/cannot be reinstalled/);f.player.destroy();
});

test('unverified duration, seeking, live and unknown timing fail closed for the host gate',async()=>{
  const f=fixture();f.player.use(f.observer.plugin);await flush();
  for(const patch of [{currentTime:6,duration:39},{duration:40,live:true},{live:false,seeking:true},{seeking:false,loading:true},{loading:false,currentTime:null},{currentTime:41}]){
    f.update(patch);await flush();assert.equal(f.observer.getState().phase,'unknown');assert.equal(f.observer.isContent(),false);
  }
  f.update({currentTime:6});await flush();assert.equal(f.observer.isContent(),true);f.player.destroy();
});

test('stale reads and source replacement invalidate the fixed stitched timeline',async()=>{
  const f=fixture(),hold=deferred();
  f.player.use(f.observer.plugin);await flush();
  f.reader(()=>hold.promise);await flush();
  await f.player.loadSource({kind:'native',src:'replacement'});
  assert.equal(f.observer.getState().phase,'unknown');
  hold.resolve({duration:40,currentTime:8});await flush();
  assert.equal(f.observer.isContent(),false);
  assert.equal(f.observer.getState().phase,'unknown');
  f.player.destroy();
  const other=fixture();await other.player.loadSource({kind:'native',src:'next'});
  assert.throws(()=>other.player.use(other.observer.plugin),/different source revision/);other.player.destroy();
});

test('observer errors and malformed configuration do not change playback ownership',async()=>{
  const f=fixture();
  assert.throws(()=>createStitchedAdObserver(null,f.timeline),TypeError);
  assert.throws(()=>createStitchedAdObserver(f.player,{}),TypeError);
  assert.throws(()=>createStitchedAdObserver(f.player,f.timeline,{onError:null}),TypeError);
  const other=fixture();assert.throws(()=>other.player.use(f.observer.plugin),/different player/);other.player.destroy();
  f.player.use(f.observer.plugin);await flush();
  f.reader(()=>{throw Error('observation failed')});await flush();
  assert.equal(f.observer.getState().phase,'unknown');assert.equal(f.errors[0].message,'observation failed');
  f.player.destroy();
});


test('a stitched observer cannot publish an obsolete projection after synchronous source replacement or removal',async()=>{
  for(const action of ['source','remove']){
    const f=fixture(),changes=[];
    const base=f.timeline;
    let armed=false,triggered=false,off,replacement;
    const timeline={...base,project(time){
      const value=base.project(time);
      if(armed&&!triggered){
        triggered=true;
        if(action==='source')replacement=f.player.loadSource({kind:'native',src:'replacement'});
        else off();
      }
      return value;
    }};
    const observer=createStitchedAdObserver(f.player,timeline,{onChange:value=>changes.push(value)});
    off=f.player.use(observer.plugin);
    await flush();
    assert.equal(observer.getState().phase,'ad');
    const before=changes.length;
    armed=true;
    f.update({currentTime:8});await flush();
    if(replacement)await replacement;
    await flush();
    assert.equal(triggered,true);
    assert.deepEqual(changes.slice(before).map(value=>value.phase),action==='source'?['unknown']:[]);
    assert.equal(observer.isContent(),false);
    assert.equal(observer.getState().phase,'unknown');
    if(action==='remove')assert.equal(f.listeners.size,0);
    f.player.destroy();
  }
});
