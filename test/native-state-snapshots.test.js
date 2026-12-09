import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createNativeProvider} from '../src/native.js';

function media(observations){
  const counts={};
  const video={currentTime:0,duration:12,paused:true,ended:false,seeking:false,
    readyState:4,networkState:1,volume:.5,muted:false,playbackRate:1,play(){},pause(){}};
  for(const [name,first,next] of observations){
    counts[name]=0;
    Object.defineProperty(video,name,{get(){return ++counts[name]===1?first:next}});
  }
  return {video,counts};
}

test('native position retains the finite observation it validated',async()=>{
  for(const [first,later,expected] of [[2,NaN,2],[0,9,0],[NaN,2,null]]){
    const {video,counts}=media([['currentTime',first,later]]);
    const p=createVideoPlayer(createNativeProvider(video));
    try{
      assert.equal((await p.getState()).currentTime,expected);
      assert.equal(counts.currentTime,1);
    }finally{p.destroy()}
  }
});

test('native duration and live classification use the same observation',async()=>{
  for(const [duration,later,expected,live] of [
    [12,Infinity,12,false],[Infinity,12,Infinity,true],[NaN,12,null,null],[0,Infinity,0,null]
  ]){
    const {video,counts}=media([['duration',duration,later]]);
    const p=createVideoPlayer(createNativeProvider(video));
    try{
      const state=await p.getState();
      assert.equal(state.duration,expected);
      assert.equal(state.live,live);
      assert.equal(counts.duration,1);
    }finally{p.destroy()}
  }
});

test('native buffering uses the playback flags in the returned state',async()=>{
  for(const [paused,ended,nextPaused,nextEnded,expected] of [
    [false,false,true,false,true],[false,false,false,true,true],
    [true,false,false,false,false],[false,true,false,false,false]
  ]){
    const {video,counts}=media([
      ['paused',paused,nextPaused],['ended',ended,nextEnded],['readyState',2,2]
    ]);
    const p=createVideoPlayer(createNativeProvider(video));
    try{
      const state=await p.getState();
      assert.equal(state.paused,paused);
      assert.equal(state.ended,ended);
      assert.equal(state.buffering,expected);
      assert.deepEqual(counts,{paused:1,ended:1,readyState:1});
    }finally{p.destroy()}
  }
});

test('native loading and buffering share the observed readiness and network state',async()=>{
  for(const [ready,nextReady,network,nextNetwork,buffering,loading] of [
    [0,4,2,1,true,true],[4,0,2,2,false,false],[2,4,1,2,true,false]
  ]){
    const {video,counts}=media([
      ['paused',false,false],['readyState',ready,nextReady],['networkState',network,nextNetwork]
    ]);
    const p=createVideoPlayer(createNativeProvider(video));
    try{
      const state=await p.getState();
      assert.equal(state.buffering,buffering);
      assert.equal(state.loading,loading);
      assert.deepEqual(counts,{paused:1,readyState:1,networkState:1});
    }finally{p.destroy()}
  }
});

test('native stable and unavailable observations preserve existing state semantics',async()=>{
  for(const [patch,expected] of [
    [{paused:false,readyState:2,networkState:2},{buffering:true,loading:false,live:false,duration:12}],
    [{paused:true,readyState:0,networkState:2,duration:NaN},{buffering:false,loading:true,live:null,duration:null}],
    [{readyState:undefined,networkState:undefined,duration:0},{buffering:null,loading:null,live:null,duration:0}]
  ]){
    const {video}=media([]);
    Object.assign(video,patch);
    const p=createVideoPlayer(createNativeProvider(video));
    try{
      const {buffering,loading,live,duration}=await p.getState();
      assert.deepEqual({buffering,loading,live,duration},expected);
    }finally{p.destroy()}
  }
});
