import {test} from 'node:test';
import assert from 'node:assert/strict';
import {observeNativeChapters} from '../src/chapters.js';

function boundary(){
  const listeners=new Map();
  return {addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn)},
    removeEventListener(name,fn){listeners.get(name)?.delete(fn)},
    emit(name){for(const fn of [...(listeners.get(name)??[])])fn()},
    count(){return [...listeners.values()].reduce((sum,set)=>sum+set.size,0)}};
}
function fixture(){
  const track={...boundary(),kind:'chapters',language:'en',mode:'disabled',cues:[{startTime:0,endTime:5,text:'Intro'}]};
  const list=Object.assign([track],boundary()),video={...boundary(),textTracks:list};
  const errors=[],titles=[];
  return {track,list,video,errors,titles,
    observe(){return observeNativeChapters(video,index=>titles.push(index.at(0)?.title),{onError:error=>errors.push(error)})},
    count:()=>track.count()+list.count()+video.count()};
}
function rejectRemoval(track,failure){
  const remove=track.removeEventListener.bind(track);
  track.removeEventListener=(...args)=>{remove(...args);throw failure};
}

test('native chapter cleanup restores its owned mode even if cue unsubscription fails',()=>{
  const f=fixture(),off=f.observe(),failure=Error('cue removal failed');
  assert.equal(f.track.mode,'hidden');
  rejectRemoval(f.track,failure);
  off();off();
  assert.equal(f.track.mode,'disabled');
  assert.deepEqual(f.errors,[failure]);
  assert.equal(f.count(),0);
  f.track.cues=[{startTime:0,endTime:5,text:'Later'}];f.track.emit('cuechange');
  assert.deepEqual(f.titles,['Intro']);
});

test('native chapter cleanup preserves independent failures of unsubscription and mode restoration',()=>{
  const f=fixture(),off=f.observe(),removal=Error('cue removal failed'),restoration=Error('mode restoration failed');
  rejectRemoval(f.track,removal);
  let attempts=0;
  Object.defineProperty(f.track,'mode',{get:()=> 'hidden',set(value){assert.equal(value,'disabled');attempts++;throw restoration}});
  off();off();
  assert.equal(attempts,1);
  assert.equal(f.errors.length,1);
  assert.ok(f.errors[0] instanceof AggregateError);
  assert.deepEqual(f.errors[0].errors,[removal,restoration]);
  assert.equal(f.count(),0);
});

test('native chapter cleanup respects a mode changed by another owner after registration',()=>{
  const f=fixture(),off=f.observe(),failure=Error('cue removal failed');
  f.track.mode='showing';rejectRemoval(f.track,failure);
  off();
  assert.equal(f.track.mode,'showing');assert.deepEqual(f.errors,[failure]);assert.equal(f.count(),0);
});

test('observer captures child load and error events and releases all listeners despite removal errors',()=>{
  const f=fixture(),capture=[],failure=Error('load listener cleanup failed');
  const add=f.video.addEventListener,remove=f.video.removeEventListener;
  f.video.addEventListener=(name,fn,useCapture)=>{
    if(useCapture)capture.push(name);
    add(name,fn);
  };
  f.video.removeEventListener=(name,fn)=>{
    remove(name,fn);
    if(name==='load')throw failure;
  };
  const off=f.observe();
  assert.deepEqual(capture.sort(),['error','load']);
  off();
  assert.equal(f.count(),0);
  assert.deepEqual(f.errors,[failure]);
  assert.equal(f.track.mode,'disabled');
});

test('native chapter registration rolls back a partially installed native listener',()=>{
  const f=fixture(),failure=Error('native registration failed');
  const add=f.video.addEventListener.bind(f.video);
  f.video.addEventListener=(name,fn)=>{add(name,fn);if(name==='load')throw failure};
  assert.throws(()=>f.observe(),error=>error===failure);
  assert.equal(f.count(),0);
  assert.equal(f.track.mode,'disabled');
  assert.deepEqual(f.titles,[]);assert.deepEqual(f.errors,[]);
});
