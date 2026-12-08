import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer,UnsupportedOperationError} from '../src/index.js';
import {createNativeProvider} from '../src/native.js';
import {createHlsProvider} from '../src/hls.js';
import {createShakaProvider} from '../src/shaka.js';
import {createYouTubeProvider} from '../src/youtube.js';

function boundary(){
  const listeners=new Map();
  const on=(name,fn)=>{if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn)};
  const off=(name,fn)=>listeners.get(name)?.delete(fn);
  return {on,off,addEventListener:on,removeEventListener:off,emit(name,...args){for(const fn of listeners.get(name)??[])fn(...args)}};
}
function media(){return {...boundary(),paused:true,ended:false,readyState:0,networkState:2,play(){},pause(){}}}
test('native loading and buffering distinguish metadata wait, paused and playable state',async()=>{
  const video=media(), p=createVideoPlayer(createNativeProvider(video));
  assert.equal((await p.getState()).loading,true);
  assert.equal((await p.getState()).buffering,false);
  video.paused=false;
  assert.equal((await p.getState()).buffering,true);
  video.readyState=3;
  const state=await p.getState();
  assert.equal(state.loading,false);assert.equal(state.buffering,false);
  p.destroy();
});

test('native asynchronous errors are frozen, independent and stop after destroy',()=>{
  const video=media(), p=createVideoPlayer(createNativeProvider(video)), errors=[];
  const listener=e=>errors.push(e);
  const a=p.subscribeErrors(listener);p.subscribeErrors(listener);
  video.error={code:3,message:'Decode failed'};video.emit('error');
  assert.equal(errors.length,2);
  assert.deepEqual(errors[0],{provider:'native',code:'3',message:'Decode failed',fatal:true});
  assert.equal(Object.isFrozen(errors[0]),true);
  a();a();video.emit('error');assert.equal(errors.length,3);
  p.destroy();video.emit('error');assert.equal(errors.length,3);
});

test('HLS and Shaka emit their own errors with severity and clean up both boundaries',()=>{
  const video=media(), engine=boundary(), errors=[];
  const hls=createVideoPlayer(createHlsProvider(video,engine));
  hls.subscribeErrors(e=>errors.push(e));
  engine.emit('hlsError','hlsError',{details:'fragLoadError',fatal:false});
  assert.deepEqual(errors[0],{provider:'hls',code:'fragLoadError',message:'fragLoadError',fatal:false});
  hls.destroy();engine.emit('hlsError','hlsError',{fatal:true});
  const shaka=createVideoPlayer(createShakaProvider(video,engine));
  shaka.subscribeErrors(e=>errors.push(e));
  engine.emit('error',{detail:{code:6001,severity:2}});
  assert.equal(errors.length,2);assert.equal(errors[1].provider,'shaka');assert.equal(errors[1].fatal,true);
  shaka.destroy();engine.emit('error',{detail:{code:6002,severity:2}});assert.equal(errors.length,2);
});

test('YouTube reports buffering without inferring paused, unknown custom states stay unknown',async()=>{
  const sdk={getPlayerState:()=>3,getDuration:()=>0,getCurrentTime:()=>0,getVolume:()=>100,isMuted:()=>false,getPlaybackRate:()=>1};
  const youtube=createVideoPlayer(createYouTubeProvider(sdk));
  assert.equal((await youtube.getState()).buffering,true);assert.equal((await youtube.getState()).paused,null);
  assert.equal(youtube.capabilities.errors,false);
  assert.throws(()=>youtube.subscribeErrors(()=>{}),UnsupportedOperationError);
  youtube.destroy();
  const player=createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){}});
  assert.equal((await player.getState()).loading,null);
  assert.equal((await player.getState()).buffering,null);
  player.destroy();
});

test('provider error snapshots normalize missing fields and unknown severity without throwing from event delivery',()=>{
  let notify;
  const p=createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},subscribeErrors(fn){notify=fn;return()=>{}}});
  const errors=[];
  p.subscribeErrors(error=>errors.push(error));
  notify(null);notify('Connection lost');
  const raw={provider:'custom',code:19,message:'Decoder error',fatal:'false'};
  notify(raw);raw.message='changed';
  notify({provider:'',code:'',message:' ',fatal:false});
  assert.deepEqual(errors,[
    {provider:'unknown',code:'error',message:'Video playback error',fatal:null},
    {provider:'unknown',code:'error',message:'Connection lost',fatal:null},
    {provider:'custom',code:'19',message:'Decoder error',fatal:null},
    {provider:'unknown',code:'error',message:'Video playback error',fatal:false}
  ]);
  assert.equal(errors.every(Object.isFrozen),true);
  p.destroy();
  notify(null);assert.equal(errors.length,4);
});
