import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer,UnsupportedOperationError} from '../src/index.js';
import {createNativeProvider} from '../src/native.js';
import {createHlsProvider} from '../src/hls.js';
import {createShakaProvider} from '../src/shaka.js';
import {createYouTubeProvider} from '../src/youtube.js';

const ranges=items=>({length:items.length,start:i=>items[i][0],end:i=>items[i][1]});
function media(duration=120){return {duration,currentTime:40,paused:true,ended:false,seeking:false,volume:1,muted:false,playbackRate:1,buffered:ranges([[30,50]]),seekable:ranges([[30,60]]),play(){},pause(){}}}
test('native live seeks to the latest valid range and VOD cannot go live',async()=>{
  const video=media(Infinity),p=createVideoPlayer(createNativeProvider(video));
  assert.equal((await p.getState()).live,true);
  await p.goLive();assert.equal(video.currentTime,60);
  video.seekable=ranges([]);
  await assert.rejects(p.goLive(),RangeError);
  video.duration=120;
  assert.equal((await p.getState()).live,false);
  await assert.rejects(p.goLive(),RangeError);
  p.destroy();
});
test('HLS finite duration is independent from live classification and go-live uses SDK sync target',async()=>{
  const video=media(),hls={latestLevelDetails:{live:true},liveSyncPosition:55};
  const p=createVideoPlayer(createHlsProvider(video,hls));
  const state=await p.getState();
  assert.equal(state.duration,120);assert.equal(state.live,true);
  await p.goLive();assert.equal(video.currentTime,55);
  hls.liveSyncPosition=null;await assert.rejects(p.goLive(),RangeError);
  hls.latestLevelDetails={live:false};assert.equal((await p.getState()).live,false);
  await assert.rejects(p.goLive(),RangeError);p.destroy();
});
test('Shaka live seek range is authoritative and goToLive delegates to its engine',async()=>{
  const video=media();let live=true,calls=0;
  const engine={isLive:()=>live,seekRange:()=>({start:200,end:250}),goToLive(){calls++}};
  const p=createVideoPlayer(createShakaProvider(video,engine));
  assert.equal((await p.getState()).live,true);
  assert.deepEqual((await p.getTimeline()).seekable,[[200,250]]);
  await p.goLive();assert.equal(calls,1);
  live=false;
  assert.equal((await p.getState()).live,false);
  assert.deepEqual((await p.getTimeline()).seekable,[[30,60]]);
  await assert.rejects(p.goLive(),RangeError);p.destroy();
});
test('YouTube finite duration does not prove a VOD and unknown state codes remain unknown',async()=>{
  const sdk={getPlayerState:()=>99,getDuration:()=>120,getCurrentTime:()=>20,getVolume:()=>100,isMuted:()=>false,getPlaybackRate:()=>1};
  const p=createVideoPlayer(createYouTubeProvider(sdk));
  const state=await p.getState();
  assert.equal(state.duration,120);assert.equal(state.live,null);
  assert.equal(state.ended,null);assert.equal(state.buffering,null);
  assert.equal(p.capabilities.goLive,false);
  await assert.rejects(p.goLive(),UnsupportedOperationError);p.destroy();
});
