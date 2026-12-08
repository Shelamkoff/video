import { test } from 'node:test';
import { createNativeProvider } from '../src/native.js';
import { createVimeoProvider } from '../src/vimeo.js';
import { createYouTubeProvider } from '../src/youtube.js';

function equal(actual,expected){if(!Object.is(actual,expected))throw Error(`Expected ${String(expected)}, received ${String(actual)}`)}

function eventBoundary(){
  const listeners=new Map();
  return {
    on(event,fn){if(!listeners.has(event))listeners.set(event,new Set());listeners.get(event).add(fn)},
    off(event,fn){listeners.get(event)?.delete(fn)},
    emit(event){for(const fn of listeners.get(event)??[])fn()}
  };
}

function nativeFixture(){
  const boundary=eventBoundary();
  return {currentTime:0,duration:NaN,paused:true,ended:false,seeking:false,volume:1,muted:false,playbackRate:1,
    addEventListener:boundary.on,removeEventListener:boundary.off,emit:boundary.emit,
    async play(){this.paused=false;this.emit("play")},pause(){this.paused=true;this.emit("pause")}
  };
}

function vimeoFixture(){
  let currentTime=0,volume=1,muted=false,paused=true,rate=1;
  const boundary=eventBoundary();
  return {on:boundary.on,off:boundary.off,emit:boundary.emit,
    getCurrentTime:async()=>currentTime,getDuration:async()=>90,getPaused:async()=>paused,getEnded:async()=>false,
    getSeeking:async()=>false,getVolume:async()=>volume,getMuted:async()=>muted,getPlaybackRate:async()=>rate,
    play:async()=>{paused=false;boundary.emit("play")},pause:async()=>{paused=true;boundary.emit("pause")},
    setCurrentTime:async v=>{currentTime=v;return v},setVolume:async v=>{volume=v;return v},
    setMuted:async v=>{muted=v;return v},setPlaybackRate:async v=>{rate=v;return v}
  };
}

function youtubeFixture(){
  let state=-1,currentTime=0,duration=0,volume=100,muted=false,rate=1;
  return {getPlayerState:()=>state,getCurrentTime:()=>currentTime,getDuration:()=>duration,getVolume:()=>volume,
    isMuted:()=>muted,getPlaybackRate:()=>rate,
    playVideo(){state=1;duration=120},pauseVideo(){state=2},seekTo(seconds,allow){if(allow)currentTime=seconds},
    setVolume(v){volume=v},mute(){muted=true},unMute(){muted=false},setPlaybackRate(v){rate=v}};
}

test("native: observes live and unknown duration without inventing a value", async()=>{const video=nativeFixture();const p=createNativeProvider(video);equal(p.getState().duration,null);video.duration=Infinity;equal(p.getState().duration,Infinity);video.duration=0;equal(p.getState().duration,0)});

test("native: independent event subscriptions are removed", async()=>{const video=nativeFixture();const p=createNativeProvider(video);let count=0;const listener=()=>count++;const a=p.subscribe(listener);const b=p.subscribe(listener);await p.play();equal(count,2);a();a();p.pause();equal(count,3);b();video.emit("timeupdate");equal(count,3);equal(p.getState().paused,true)});

test("native: normalized controls act on the borrowed element", async()=>{const video=nativeFixture();const p=createNativeProvider(video);p.seek(32);p.setVolume(.6);p.setMuted(true);p.setPlaybackRate(2);equal(video.currentTime,32);equal(video.volume,.6);equal(video.muted,true);equal(video.playbackRate,2)});

test("vimeo: reads real results and waits for SDK requests", async()=>{const sdk=vimeoFixture();const p=createVimeoProvider(sdk);await p.play();await p.seek(24);await p.setVolume(.2);await p.setMuted(true);await p.setPlaybackRate(1.5);const s=await p.getState();equal(s.paused,false);equal(s.currentTime,24);equal(s.volume,.2);equal(s.muted,true);equal(s.playbackRate,1.5);equal(s.duration,90)});

test("vimeo: subscription cleanup preserves unrelated SDK listeners", async()=>{const sdk=vimeoFixture();const p=createVimeoProvider(sdk);let count=0;let other=0;sdk.on("play",()=>other++);const unsubscribe=p.subscribe(()=>count++);await p.play();unsubscribe();await p.play();equal(count,1);equal(other,2)});

test("youtube: normalizes percentage volume and unknown duration", async()=>{const sdk=youtubeFixture();const p=createYouTubeProvider(sdk);equal(p.getState().duration,null);p.play();p.seek(15);p.setVolume(.356);p.setMuted(true);p.setPlaybackRate(1.5);const s=p.getState();equal(s.currentTime,15);equal(s.duration,120);equal(s.paused,false);equal(s.volume,.36);equal(s.muted,true);equal(s.seeking,null);equal(s.playbackRate,1.5);p.pause();equal(p.getState().paused,true);p.setMuted(false);equal(p.getState().muted,false)});

test("youtube: does not advertise an unknown buffering state as paused", async()=>{const sdk=youtubeFixture();sdk.getPlayerState=()=>3;const p=createYouTubeProvider(sdk);equal(p.getState().paused,null);equal(p.getState().ended,false)});

test('youtube: one polling lifecycle and no notifications after unsubscribe or destroy', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const sdk = youtubeFixture();
  const provider = createYouTubeProvider(sdk, { pollInterval: 100 });
  let first = 0, second = 0;
  const a = provider.subscribe(() => first++);
  provider.subscribe(() => second++);
  t.mock.timers.tick(100);
  equal(first, 1); equal(second, 1);
  t.mock.timers.tick(100);
  equal(first, 1); equal(second, 1);
  a(); sdk.playVideo();
  t.mock.timers.tick(100);
  equal(first, 1); equal(second, 2);
  provider.destroy(); sdk.pauseVideo();
  t.mock.timers.tick(1000);
  equal(second, 2);
});

test("vimeo: correct playback rate event and observed buffering lifecycle",async()=>{
  const sdk=vimeoFixture(), p=createVimeoProvider(sdk);
  equal((await p.getState()).buffering,null);
  let count=0;const a=p.subscribe(()=>count++),b=p.subscribe(()=>{});
  sdk.emit("playbackratechange");equal(count,1);
  sdk.emit("bufferstart");equal((await p.getState()).buffering,true);
  sdk.emit("bufferend");equal((await p.getState()).buffering,false);
  sdk.emit("bufferstart");a();a();equal((await p.getState()).buffering,true);
  b();equal((await p.getState()).buffering,null);
  sdk.emit("bufferend");equal((await p.getState()).buffering,null);
  const c=p.subscribe(()=>{});
  sdk.emit("playing");equal((await p.getState()).buffering,false);
  sdk.emit("loaded");equal((await p.getState()).buffering,null);
  c();
});
test("vimeo: loading is observed while an explicit SDK load is pending",async()=>{
  const sdk=vimeoFixture();let resolve;
  sdk.loadVideo=()=>new Promise(r=>{resolve=r});
  const p=createVimeoProvider(sdk);
  const request=p.loadSource({kind:"vimeo",src:"123"});
  equal((await p.getState()).loading,true);
  resolve();await request;
  equal((await p.getState()).loading,null);
});
test("vimeo: audio tracks preserve distinguishable same-language roles and reject stale choices",async()=>{
  const sdk=vimeoFixture();
  let tracks=[
    {language:"en",kind:"main",label:"English",enabled:true},
    {language:"en",kind:"commentary",label:"Commentary",enabled:false},
    {language:"fr",kind:"translation",label:"French",enabled:false}
  ];
  sdk.getAudioTracks=async()=>tracks.map(t=>({...t}));
  sdk.selectAudioTrack=async(language,kind)=>{tracks=tracks.map(t=>({...t,enabled:t.language===language&&t.kind===kind}))};
  const p=createVimeoProvider(sdk);
  const original=await p.getAudioTracks();
  equal(original.length,3);equal(original[0].active,true);
  tracks.reverse();
  await p.setAudioTrack(original[1].id);
  equal((await p.getAudioTracks()).find(t=>t.active).label,"Commentary");
  tracks=tracks.filter(t=>t.kind!=="commentary");
  let rejected=false;try{await p.setAudioTrack(original[1].id)}catch(error){if(!(error instanceof RangeError))throw error;rejected=true}
  equal(rejected,true);
});

test("native: a pending resource switch does not expose the previous source's terminal state or timeline",()=>{
  const sdk=nativeFixture();
  const ranges={length:1,start:()=>0,end:()=>90};
  Object.assign(sdk,{src:"https://cdn.example/old.mp4",currentSrc:"https://cdn.example/old.mp4",readyState:4,networkState:1,duration:90,currentTime:90,ended:true,buffered:ranges,seekable:ranges,load(){}});
  const provider=createNativeProvider(sdk);
  provider.loadSource({kind:"native",src:"https://cdn.example/new.mp4"});
  const pending=provider.getState();
  equal(pending.loading,true);equal(pending.ended,null);equal(pending.currentTime,null);equal(pending.duration,null);
  equal(provider.getTimeline().seekable.length,0);
  sdk.currentSrc=sdk.src;sdk.readyState=0;
  equal(provider.getState().loading,true);
  sdk.readyState=1;sdk.currentTime=0;sdk.duration=120;sdk.ended=false;
  equal(provider.getState().ended,false);equal(provider.getState().duration,120);
  equal(provider.getTimeline().seekable.length,1);
});
test("native: external replacement and terminal load failure do not leave a managed transition stuck",()=>{
  const sdk=nativeFixture();
  Object.assign(sdk,{src:"https://cdn.example/old.mp4",currentSrc:"https://cdn.example/old.mp4",readyState:4,networkState:1,duration:90,load(){}});
  const provider=createNativeProvider(sdk);
  provider.loadSource({kind:"native",src:"https://cdn.example/new.mp4"});
  equal(provider.getState().loading,true);
  sdk.src="https://cdn.example/external.mp4";sdk.currentSrc=sdk.src;sdk.duration=150;
  equal(provider.getState().duration,150);
  provider.loadSource({kind:"native",src:"https://cdn.example/missing.mp4"});
  sdk.networkState=3;sdk.error={code:4};sdk.readyState=0;sdk.duration=NaN;
  equal(provider.getState().loading,false);
});

test("YouTube suppresses old-source state and rates until the requested identity is observed",()=>{
  const sdk=youtubeFixture();
  let current='oldVideo123',requested,reads=0;
  sdk.getVideoUrl=()=> 'https://www.youtube.com/watch?v='+current;
  sdk.cueVideoById=id=>{requested=id};
  sdk.getPlayerState=()=>{reads++;return 0};
  sdk.getDuration=()=>90;sdk.getCurrentTime=()=>90;
  sdk.getAvailablePlaybackRates=()=>[.5,1,2];
  const provider=createYouTubeProvider(sdk);
  equal(provider.getState().ended,true);equal(reads,1);
  provider.loadSource({kind:"youtube",src:"newVideo123"});
  equal(requested,"newVideo123");
  const pending=provider.getState();
  equal(pending.loading,true);equal(pending.ended,null);equal(pending.currentTime,null);equal(pending.duration,null);
  equal(provider.getPlaybackRates().length,0);equal(reads,1);
  sdk.getVideoUrl=()=>"";equal(provider.getState().loading,true);
  sdk.getVideoUrl=()=>{throw Error("SDK not ready")};equal(provider.getState().loading,true);
  sdk.getVideoUrl=()=> "https://www.youtube.com.evil.example/watch?v=newVideo123";
  equal(provider.getState().loading,true);
  sdk.getVideoUrl=()=> "https://youtu.be/newVideo123";
  sdk.getPlayerState=()=>5;sdk.getCurrentTime=()=>0;sdk.getDuration=()=>0;
  equal(provider.getState().loading,null);equal(provider.getState().ended,false);
  equal(provider.getPlaybackRates().length,3);
  // External SDK changes after confirmation are borrowed state, not managed loads.
  sdk.getVideoUrl=()=> "https://www.youtube.com/watch?v=another1234";
  equal(provider.getState().loading,null);
  provider.destroy();
});
test("YouTube without identity API retains compatibility and a rejected cue leaves the prior state readable",()=>{
  const sdk=youtubeFixture();
  sdk.cueVideoById=()=>{};
  const provider=createYouTubeProvider(sdk);
  provider.loadSource({kind:"youtube",src:"newVideo123"});
  equal(provider.getState().loading,null);
  sdk.getVideoUrl=()=> "https://www.youtube.com/watch?v=oldVideo123";
  sdk.cueVideoById=()=>{throw Error("cue failed")};
  let rejected=false;try{provider.loadSource({kind:"youtube",src:"newVideo123"})}catch(error){if(error.message!=="cue failed")throw error;rejected=true}
  equal(rejected,true);equal(provider.getState().loading,null);
  provider.destroy();
});


test("vimeo: missing optional observations and duplicate audio choices remain explicit",async()=>{
  const sdk=vimeoFixture();
  sdk.getPictureInPicture=async()=>true;
  sdk.getAudioTracks=async()=>[
    {language:"en",kind:"main",label:"",enabled:false},
    {language:"en",kind:"main",label:"English",enabled:true},
    {language:"fr",kind:"main",label:"",enabled:false}
  ];
  const p=createVimeoProvider(sdk);
  const display=await p.getDisplayState();
  equal(display.fullscreen,null);equal(display.pictureInPicture,true);
  const audio=await p.getAudioTracks();
  equal(audio.length,2);equal(audio[0].active,true);equal(audio[0].label,"English");
  equal(audio[1].label,"fr");equal(audio[1].active,false);
  equal(typeof p.setAudioTrack,"undefined");
  equal(typeof p.getTimeline,"undefined");
});

test("vimeo: a rejected load clears loading and propagates the original SDK error",async()=>{
  const sdk=vimeoFixture();
  const failure=Object.assign(new Error("Cannot play source"),{name:"PlaybackError"});
  sdk.loadVideo=async()=>{throw failure};
  const p=createVimeoProvider(sdk);
  let reason;
  try{await p.loadSource({kind:"vimeo",src:"123"})}catch(error){reason=error}
  equal(reason,failure);
  equal((await p.getState()).loading,null);
  for(const src of ["0","9007199254740992","https://vimeo.com:444/123","http://vimeo.com/123","https://user:pass@vimeo.com/123","https://example.com/123"]){
    reason=undefined;
    try{await p.loadSource({kind:"vimeo",src})}catch(error){reason=error}
    equal(reason instanceof TypeError||reason instanceof RangeError,true);
  }
  equal((await p.getState()).loading,null);
});

test("vimeo: failed state subscription rolls back listeners and does not retain buffering observation",async()=>{
  const sdk=vimeoFixture(),on=sdk.on,off=sdk.off;
  const failure=new Error("registration failed");
  const installed=[],removed=[];
  sdk.on=(event,listener)=>{on(event,listener);installed.push(event);if(event==="bufferstart")throw failure};
  sdk.off=(event,listener)=>{off(event,listener);removed.push(event)};
  const p=createVimeoProvider(sdk);
  let reason,count=0;
  try{p.subscribe(()=>count++)}catch(error){reason=error}
  equal(reason,failure);
  equal(JSON.stringify(removed),JSON.stringify(installed));
  sdk.emit("play");sdk.emit("bufferstart");
  equal(count,0);
  equal((await p.getState()).buffering,null);
  sdk.on=on;
  const unsubscribe=p.subscribe(()=>count++);
  sdk.emit("bufferstart");
  equal(count,1);
  equal((await p.getState()).buffering,true);
  unsubscribe();
  equal((await p.getState()).buffering,null);
});
