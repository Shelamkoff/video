import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createHlsProvider} from '../src/hls.js';

function fixture(){
  const video={currentTime:3,duration:12,paused:true,ended:false,seeking:false,
    volume:1,muted:false,playbackRate:1,readyState:4,networkState:1,
    buffered:{length:0},seekable:{length:1,start:()=>0,end:()=>12},
    play(){},pause(){}};
  const hls={
    levels:[{height:360,bitrate:1e6},{height:720,bitrate:2e6}],
    manualLevel:-1,currentLevel:0,bandwidthEstimate:4e6,latency:3,latestLevelDetails:{live:true},
    audioTracks:[{lang:'en'},{lang:'fr'}],audioTrack:0,
    subtitleTracks:[{lang:'en',characteristics:'public.accessibility.transcribes-spoken-dialog'},{lang:'fr'}],
    subtitleTrack:0,subtitleDisplay:true,
    liveSyncPosition:10
  };
  return {video,hls,player:createVideoPlayer(createHlsProvider(video,hls))};
}
function changing(object,key,...values){
  let reads=0;
  Object.defineProperty(object,key,{configurable:true,get(){return values[Math.min(reads++,values.length-1)]}});
  return ()=>reads;
}

test('HLS diagnostics report the validated playback level independently of manual quality',async()=>{
  const {hls,player}=fixture();
  try{
    const qualities=await player.getQualities();
    const reads=changing(hls,'currentLevel',0,1);
    const diagnostic=await player.getPlaybackDiagnostics();
    assert.equal(diagnostic.renditionId,qualities[1].id);
    assert.equal(diagnostic.bitrateBps,1e6);
    assert.equal(diagnostic.liveLatencySeconds,3);
    assert.equal(reads(),1);
  }finally{player.destroy()}
});

test('HLS quality snapshots describe one manual or automatic selection',async()=>{
  const {hls,player}=fixture();
  try{
    for(const [first,later,active] of [[-1,0,0],[0,1,1],[1,-1,2]]){
      const reads=changing(hls,'manualLevel',first,later,later);
      const choices=await player.getQualities();
      assert.deepEqual(choices.map(choice=>choice.active),[0,1,2].map(index=>index===active));
      assert.equal(reads(),1);
    }
    const height=changing(hls.levels[0],'height',360,720);
    const bitrate=changing(hls.levels[0],'bitrate',1e6,2e6);
    assert.equal((await player.getQualities())[1].label,'360p · 1 Mbps');
    assert.equal(height(),1);assert.equal(bitrate(),1);
  }finally{player.destroy()}
});

test('HLS audio snapshot uses a common selected index and consistent language fallback',async()=>{
  const {hls,player}=fixture();
  try{
    const selected=changing(hls,'audioTrack',0,1);
    const language=changing(hls.audioTracks[0],'lang','en','fr');
    const choices=await player.getAudioTracks();
    assert.deepEqual(choices.map(({active,label,language})=>({active,label,language})),[
      {active:true,label:'en',language:'en'},{active:false,label:'fr',language:'fr'}
    ]);
    assert.equal(selected(),1);assert.equal(language(),1);
  }finally{player.destroy()}
});

test('HLS subtitle snapshot preserves selection, explicit visibility and validated caption metadata',async()=>{
  const {hls,player}=fixture();
  try{
    const selected=changing(hls,'subtitleTrack',0,1);
    const visibility=changing(hls,'subtitleDisplay',true,false);
    const characteristics=changing(hls.subtitleTracks[0],'characteristics',
      'public.accessibility.transcribes-spoken-dialog',undefined);
    const language=changing(hls.subtitleTracks[0],'lang','en','fr');
    const tracks=await player.getTextTracks();
    assert.deepEqual(tracks.map(({active,kind,label,language})=>({active,kind,label,language})),[
      {active:true,kind:'captions',label:'en',language:'en'},
      {active:false,kind:'subtitles',label:'fr',language:'fr'}
    ]);
    assert.equal(selected(),1);assert.equal(visibility(),1);assert.equal(characteristics(),1);assert.equal(language(),1);
    const hidden=changing(hls,'subtitleDisplay',false,true);
    const hiddenSelection=changing(hls,'subtitleTrack',1,0);
    assert.deepEqual((await player.getTextTracks()).map(track=>track.active),[false,false]);
    assert.equal(hidden(),1);assert.equal(hiddenSelection(),1);
  }finally{player.destroy()}
});

test('HLS live state derives from the same manifest observation that passed validation',async()=>{
  const {hls,player}=fixture();
  try{
    for(const [first,later] of [[true,false],[false,true]]){
      const reads=changing(hls,'latestLevelDetails',{live:first},{live:later});
      assert.equal((await player.getState()).live,first);
      assert.equal(reads(),1);
    }
  }finally{player.destroy()}
});

test('HLS go-live rejects a confirmed VOD without consulting a contradictory later manifest sample',async()=>{
  const {video,hls,player}=fixture();
  try{
    video.duration=Infinity;
    const reads=changing(hls,'latestLevelDetails',{live:false},{live:true});
    await assert.rejects(player.goLive(),RangeError);
    assert.equal(video.currentTime,3);assert.equal(reads(),1);
    changing(hls,'latestLevelDetails',{live:true});
    await player.goLive();assert.equal(video.currentTime,10);
    changing(hls,'latestLevelDetails',null);
    await player.goLive();assert.equal(video.currentTime,12);
  }finally{player.destroy()}
});
