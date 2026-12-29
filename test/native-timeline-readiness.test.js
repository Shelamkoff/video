import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createNativeProvider} from '../src/native.js';

function ranges(values){
  return {length:values.length,start:index=>values[index][0],end:index=>values[index][1]};
}
function fixture(readyState=0){
  let buffered=[[0,4]],seekable=[[0,12]];
  const reads={buffered:0,seekable:0};
  const video=Object.assign(new EventTarget(),{
    readyState,networkState:2,src:'https://example.test/first.mp4',
    currentSrc:'https://example.test/first.mp4',srcObject:null,load(){},play(){},pause(){}
  });
  for(const key of ['buffered','seekable'])Object.defineProperty(video,key,{get(){
    reads[key]++;
    return ranges(key==='buffered'?buffered:seekable);
  }});
  return {video,reads,provider:createNativeProvider(video),replace(b,s){buffered=b;seekable=s}};
}

test('native timeline is empty without touching media ranges before initial metadata',()=>{
  const {provider,reads}=fixture();
  assert.deepEqual(provider.getTimeline(),{buffered:[],seekable:[]});
  assert.deepEqual(reads,{buffered:0,seekable:0});
});

test('native timeline reads actual VOD and live ranges as soon as metadata is available',()=>{
  const f=fixture(1);
  assert.deepEqual(f.provider.getTimeline(),{buffered:[[0,4]],seekable:[[0,12]]});
  f.video.readyState=4;f.replace([[100,115]],[[90,120]]);
  assert.deepEqual(f.provider.getTimeline(),{buffered:[[100,115]],seekable:[[90,120]]});
  assert.deepEqual(f.reads,{buffered:2,seekable:2});
});

test('native timeline stops and resumes range observation across an external resource change',()=>{
  const f=fixture(4),observations=[];
  const stop=f.provider.subscribe(()=>observations.push(f.provider.getTimeline()));
  try{
    assert.deepEqual(f.provider.getTimeline(),{buffered:[[0,4]],seekable:[[0,12]]});
    f.video.readyState=0;f.video.src='https://example.test/replacement.mp4';
    f.video.dispatchEvent(new Event('loadstart'));
    assert.deepEqual(observations,[{buffered:[],seekable:[]}]);
    assert.deepEqual(f.reads,{buffered:1,seekable:1});
    f.video.currentSrc=f.video.src;f.video.readyState=1;f.replace([[0,2]],[[0,30]]);
    f.video.dispatchEvent(new Event('loadedmetadata'));
    assert.deepEqual(observations,[{buffered:[],seekable:[]},{buffered:[[0,2]],seekable:[[0,30]]}]);
    assert.deepEqual(f.reads,{buffered:2,seekable:2});
  }finally{stop()}
});

test('native timeline still suppresses old metadata during a managed source transition',()=>{
  const f=fixture(4);
  f.provider.loadSource({kind:'native',src:'https://example.test/replacement.mp4'});
  assert.deepEqual(f.provider.getTimeline(),{buffered:[],seekable:[]});
  f.video.currentSrc=f.video.src;f.video.readyState=0;
  assert.deepEqual(f.provider.getTimeline(),{buffered:[],seekable:[]});
  assert.deepEqual(f.reads,{buffered:0,seekable:0});
  f.video.readyState=1;f.replace([[0,3]],[[0,20]]);
  assert.deepEqual(f.provider.getTimeline(),{buffered:[[0,3]],seekable:[[0,20]]});
  assert.deepEqual(f.reads,{buffered:1,seekable:1});
});

test('native goLive never seeks using a retiring resource or missing replacement metadata',async()=>{
  const f=fixture(4),player=createVideoPlayer(f.provider);
  Object.assign(f.video,{duration:Infinity,currentTime:4});
  try{
    await player.loadSource({kind:'native',src:'https://example.test/replacement.mp4'});
    assert.equal(player.sourceLoading,false);
    await assert.rejects(player.goLive(),RangeError);
    assert.deepEqual(f.reads,{buffered:0,seekable:0});
    assert.equal(f.video.currentTime,4);

    f.video.currentSrc=f.video.src;f.video.readyState=0;
    await assert.rejects(player.goLive(),RangeError);
    assert.deepEqual(f.reads,{buffered:0,seekable:0});
    assert.equal(f.video.currentTime,4);

    f.video.readyState=1;f.replace([[30,40]],[[30,70]]);
    await player.goLive();assert.equal(f.video.currentTime,70);
    f.video.duration=80;
    await assert.rejects(player.goLive(),RangeError);
  }finally{player.destroy()}
});
