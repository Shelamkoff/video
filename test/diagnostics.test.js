import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createNativeProvider} from '../src/native.js';
import {createHlsProvider} from '../src/hls.js';
import {createShakaProvider} from '../src/shaka.js';
import {createVideoSessionManager} from '../src/session.js';

const basic={getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){}};
const empty={width:null,height:null,renditionId:null,bitrateBps:null,bandwidthEstimateBps:null,totalVideoFrames:null,droppedVideoFrames:null,liveLatencySeconds:null,liveLatencyBasis:null,sdkTimeToFirstFrameSeconds:null};
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
const source=src=>({kind:'native',src});
function video(){
  return {videoWidth:640,videoHeight:360,readyState:4,currentTime:1,duration:12,paused:true,ended:false,
    getVideoPlaybackQuality(){return {totalVideoFrames:100,droppedVideoFrames:3}},play(){},pause(){},load(){}};
}
test('diagnostics normalize sparse or malformed observations, preserving unknown and zero counters',async()=>{
  let value={width:1920,height:1080,renditionId:'a',bitrateBps:4e6,bandwidthEstimateBps:8e6,totalVideoFrames:0,droppedVideoFrames:0,liveLatencySeconds:0,liveLatencyBasis:'live-edge',sdkTimeToFirstFrameSeconds:0};
  const player=createVideoPlayer({...basic,getPlaybackDiagnostics:()=>value});
  assert.equal(player.capabilities.diagnostics,true);
  const snapshot=await player.getPlaybackDiagnostics();assert.deepEqual(snapshot,value);assert.equal(Object.isFrozen(snapshot),true);
  value={width:0,height:Infinity,renditionId:' ',bitrateBps:-1,bandwidthEstimateBps:NaN,totalVideoFrames:10,droppedVideoFrames:11,liveLatencySeconds:5,liveLatencyBasis:'unknown',sdkTimeToFirstFrameSeconds:-1};
  assert.deepEqual(await player.getPlaybackDiagnostics(),empty);
  value={totalVideoFrames:1.5,droppedVideoFrames:0,liveLatencySeconds:NaN,liveLatencyBasis:'live-edge'};
  assert.deepEqual(await player.getPlaybackDiagnostics(),empty);
  value=null;await assert.rejects(player.getPlaybackDiagnostics(),TypeError);
  player.destroy();
  const unsupported=createVideoPlayer(basic);assert.equal(unsupported.capabilities.diagnostics,false);
  await assert.rejects(unsupported.getPlaybackDiagnostics(),{name:'UnsupportedOperationError'});unsupported.destroy();
});

test('native observations use actual dimensions and frame counters, not a guessed bitrate',async()=>{
  const v=video(),player=createVideoPlayer(createNativeProvider(v));
  assert.deepEqual(await player.getPlaybackDiagnostics(),{...empty,width:640,height:360,totalVideoFrames:100,droppedVideoFrames:3});
  v.readyState=0;assert.deepEqual(await player.getPlaybackDiagnostics(),empty);
  v.readyState=4;delete v.getVideoPlaybackQuality;
  assert.deepEqual(await player.getPlaybackDiagnostics(),{...empty,width:640,height:360});
  player.destroy();
});

test('HLS reports current playback level independently of the automatic/manual selection',async()=>{
  const v=video(),levels=[{height:360,bitrate:1e6},{height:720,bitrate:2e6}];
  const hls={levels,currentLevel:0,manualLevel:-1,bandwidthEstimate:5e6,latestLevelDetails:{live:true},latency:4};
  const player=createVideoPlayer(createHlsProvider(v,hls));
  const first=await player.getPlaybackDiagnostics();
  assert.equal(first.renditionId,(await player.getQualities())[1].id);
  assert.equal(first.bitrateBps,1e6);assert.equal(first.bandwidthEstimateBps,5e6);
  assert.equal(first.liveLatencySeconds,4);assert.equal(first.liveLatencyBasis,'live-edge');
  hls.currentLevel=1;hls.manualLevel=0;hls.latestLevelDetails.live=false;
  const second=await player.getPlaybackDiagnostics();
  assert.notEqual(second.renditionId,first.renditionId);assert.equal(second.bitrateBps,2e6);assert.equal(second.liveLatencySeconds,null);
  hls.currentLevel=-1;assert.equal((await player.getPlaybackDiagnostics()).renditionId,null);
  player.destroy();
});

test('Shaka exposes the selected variant and optional SDK observations without fabricating decoded-frame data',async()=>{
  const v=video(),variants=[{id:1,height:360,bandwidth:1e6,active:true,audioId:1},{id:2,height:720,bandwidth:2e6,active:false,audioId:1}];
  let live=true;
  const sdk={getVariantTracks:()=>variants,getStats:()=>({estimatedBandwidth:6e6,liveLatency:3,timeToFirstFrame:.4}),isLive:()=>live,
    getConfiguration:()=>({abr:{enabled:true}})};
  const player=createVideoPlayer(createShakaProvider(v,sdk));
  const first=await player.getPlaybackDiagnostics();assert.equal(first.renditionId,(await player.getQualities())[1].id);
  assert.equal(first.bitrateBps,1e6);assert.equal(first.bandwidthEstimateBps,6e6);assert.equal(first.sdkTimeToFirstFrameSeconds,.4);
  assert.equal(first.liveLatencyBasis,'capture-to-display');assert.equal(first.liveLatencySeconds,3);assert.equal(first.totalVideoFrames,100);
  live=false;variants[0].active=false;variants[1].active=true;
  const second=await player.getPlaybackDiagnostics();assert.notEqual(first.renditionId,second.renditionId);assert.equal(second.liveLatencySeconds,null);
  delete sdk.getStats;assert.equal((await player.getPlaybackDiagnostics()).sdkTimeToFirstFrameSeconds,null);
  player.destroy();
});

test('diagnostics from an obsolete media revision cannot escape through a stable controller',async()=>{
  const hold=deferred(),loading=deferred();
  const player=createVideoPlayer({...basic,getPlaybackDiagnostics:()=>hold.promise,loadSource:()=>loading.promise});
  const old=player.getPlaybackDiagnostics(),pending=player.loadSource(source('b'));
  assert.deepEqual(await player.getPlaybackDiagnostics(),empty);
  loading.resolve();await pending;hold.resolve({width:1920});
  assert.deepEqual(await old,empty);player.destroy();
  const gate=deferred();
  const manager=createVideoSessionManager({openSource(request){
    const player=createVideoPlayer({...basic,...(request.src==='a'?{getPlaybackDiagnostics:()=>gate.promise}:{})});
    return {player,source:request,async destroy(){player.destroy()}};
  }});
  await manager.open(source('a'));assert.equal(manager.player.capabilities.diagnostics,true);
  const read=manager.player.getPlaybackDiagnostics();
  await manager.open(source('b'));assert.equal(manager.player.capabilities.diagnostics,false);
  gate.resolve({width:1920});assert.deepEqual(await read,empty);
  await manager.destroy();
});
