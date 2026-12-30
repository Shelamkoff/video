import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createVideoPlayer, UnsupportedOperationError } from '../src/index.js';
import { createNativeProvider } from '../src/native.js';
import { createVimeoProvider } from '../src/vimeo.js';

function equal(actual,expected){if(!Object.is(actual,expected))throw Error(`Expected ${String(expected)}, received ${String(actual)}`)}

async function rejects(action,kind){try{await action()}catch(error){if(error instanceof kind)return;throw error}throw Error("Expected rejection")}

function boundary(){
  const listeners=new Map();
  return {addEventListener(event,fn){if(!listeners.has(event))listeners.set(event,new Set());listeners.get(event).add(fn)},removeEventListener(event,fn){listeners.get(event)?.delete(fn)},emit(event){for(const fn of listeners.get(event)??[])fn()}};
}

function ranges(values){return {length:values.length,start:i=>values[i][0],end:i=>values[i][1]}}

function nativeFixture(){
  const document={...boundary(),fullscreenElement:null,pictureInPictureElement:null,async exitFullscreen(){this.fullscreenElement=null;this.emit("fullscreenchange")},async exitPictureInPicture(){this.pictureInPictureElement=null}};
  const video={...boundary(),ownerDocument:document,currentTime:0,duration:Infinity,paused:true,ended:false,seeking:false,volume:1,muted:false,playbackRate:1,buffered:ranges([[12,20],[30,40]]),seekable:ranges([[10,50]]),play:async()=>{},pause(){},async requestFullscreen(){document.fullscreenElement=this;document.emit("fullscreenchange")},async requestPictureInPicture(){document.pictureInPictureElement=this;this.emit("enterpictureinpicture")}};
  const target={...boundary(),ownerDocument:document,async requestFullscreen(){document.fullscreenElement=this;document.emit("fullscreenchange")}};
  return {document,video,target};
}

function vimeoFixture(){
  let fullscreen=false,pip=false;
  const buffered=[[0,10]],seekable=[[0,120]];
  const sdk={getCurrentTime:async()=>1,getDuration:async()=>120,getPaused:async()=>true,getEnded:async()=>false,getSeeking:async()=>false,getVolume:async()=>1,getMuted:async()=>false,getPlaybackRate:async()=>1,on(){},off(){},play:async()=>{},pause:async()=>{},setCurrentTime:async v=>v,setVolume:async v=>v,setMuted:async v=>v,setPlaybackRate:async v=>v,
    getBuffered:async()=>buffered,getSeekable:async()=>seekable,getFullscreen:async()=>fullscreen,getPictureInPicture:async()=>pip,
    requestFullscreen:async()=>{fullscreen=true},exitFullscreen:async()=>{fullscreen=false},requestPictureInPicture:async()=>{pip=true},exitPictureInPicture:async()=>{pip=false}};
  return {sdk,buffered,seekable};
}

test("native: live timeline preserves discontinuous ranges and absolute seekable start", async()=>{const {video}=nativeFixture();const p=createVideoPlayer(createNativeProvider(video));const t=await p.getTimeline();equal(t.buffered.length,2);equal(t.buffered[1][0],30);equal(t.seekable[0][0],10);equal(t.seekable[0][1],50);equal(Object.isFrozen(t.buffered[0]),true);video.buffered=ranges([[40,45]]);equal(t.buffered[0][0],12);p.destroy()});

test("native: fullscreen follows the selected container and never exits an unrelated element", async()=>{const {video,target,document}=nativeFixture();const p=createVideoPlayer(createNativeProvider(video,{fullscreenTarget:target}));let count=0;p.subscribe(()=>count++);await p.requestFullscreen();equal((await p.getDisplayState()).fullscreen,true);equal(document.fullscreenElement,target);equal(count,1);await p.exitFullscreen();equal((await p.getDisplayState()).fullscreen,false);document.fullscreenElement=video;await p.exitFullscreen();equal(document.fullscreenElement,video);p.destroy();document.emit("fullscreenchange");equal(count,2)});

test("native: fullscreen follows the target's current tree and preserves document fallback",async()=>{
  const {video,target,document}=nativeFixture();
  const host={},tree={fullscreenElement:null},other={};
  let root=tree,entries=0,exits=0;
  target.getRootNode=()=>root;
  target.requestFullscreen=async()=>{entries++;document.fullscreenElement=root===tree?host:target;if(root===tree)tree.fullscreenElement=target};
  document.exitFullscreen=async()=>{exits++;document.fullscreenElement=null;tree.fullscreenElement=null};
  const player=createVideoPlayer(createNativeProvider(video,{fullscreenTarget:target}));
  try{
    await player.requestFullscreen();
    assert.equal((await player.getDisplayState()).fullscreen,true);
    await player.requestFullscreen();
    assert.equal(entries,1);
    await player.exitFullscreen();
    assert.equal(exits,1);
    assert.equal((await player.getDisplayState()).fullscreen,false);
    tree.fullscreenElement=other;document.fullscreenElement=host;
    await player.exitFullscreen();
    assert.equal(exits,1);
    assert.equal((await player.getDisplayState()).fullscreen,false);
    // Reparent the target; the adapter must not retain its retired tree.
    root=document;tree.fullscreenElement=null;document.fullscreenElement=null;
    await player.requestFullscreen();
    assert.equal((await player.getDisplayState()).fullscreen,true);
    await player.exitFullscreen();
    assert.equal(exits,2);
    // Structural media hosts without a root fullscreen property still
    // use their document's native observation.
    root={};await player.requestFullscreen();
    assert.equal((await player.getDisplayState()).fullscreen,true);
    await player.exitFullscreen();
    assert.equal(exits,3);
  }finally{player.destroy()}
});

test("native: picture-in-picture exit is scoped to the video", async()=>{const {video,target,document}=nativeFixture();const p=createVideoPlayer(createNativeProvider(video));await p.requestPictureInPicture();equal((await p.getDisplayState()).pictureInPicture,true);await p.exitPictureInPicture();equal((await p.getDisplayState()).pictureInPicture,false);document.pictureInPictureElement=target;await p.exitPictureInPicture();equal(document.pictureInPictureElement,target);p.destroy()});

test('native: picture-in-picture follows the video’s current tree and preserves document fallback',async()=>{
  const {video,target,document}=nativeFixture();
  const host={},tree={pictureInPictureElement:null},other={};
  let root=tree,entries=0,exits=0;
  video.getRootNode=()=>root;
  video.requestPictureInPicture=async()=>{
    entries++;
    document.pictureInPictureElement=root===tree?host:video;
    if(root===tree)tree.pictureInPictureElement=video;
  };
  document.exitPictureInPicture=async()=>{
    exits++;document.pictureInPictureElement=null;tree.pictureInPictureElement=null;
  };
  // The fullscreen target can be a different element and must not be used
  // to look up picture-in-picture ownership.
  target.getRootNode=()=>document;
  const player=createVideoPlayer(createNativeProvider(video,{fullscreenTarget:target}));
  try{
    await player.requestPictureInPicture();
    assert.equal((await player.getDisplayState()).pictureInPicture,true);
    await player.requestPictureInPicture();
    assert.equal(entries,1);
    await player.exitPictureInPicture();
    assert.equal(exits,1);
    assert.equal((await player.getDisplayState()).pictureInPicture,false);

    tree.pictureInPictureElement=other;document.pictureInPictureElement=host;
    await player.exitPictureInPicture();
    assert.equal(exits,1);
    assert.equal((await player.getDisplayState()).pictureInPicture,false);

    root=document;tree.pictureInPictureElement=null;document.pictureInPictureElement=null;
    await player.requestPictureInPicture();
    assert.equal((await player.getDisplayState()).pictureInPicture,true);
    await player.exitPictureInPicture();
    assert.equal(exits,2);

    root={};await player.requestPictureInPicture();
    assert.equal((await player.getDisplayState()).pictureInPicture,true);
    await player.exitPictureInPicture();
    assert.equal(exits,3);

  }finally{player.destroy()}
});

test("native: unsupported display APIs are explicit", async()=>{const {video,document}=nativeFixture();delete video.requestPictureInPicture;delete video.requestFullscreen;delete document.pictureInPictureElement;const p=createVideoPlayer(createNativeProvider(video));equal(p.capabilities.pictureInPicture,false);equal((await p.getDisplayState()).pictureInPicture,null);await rejects(()=>p.requestPictureInPicture(),UnsupportedOperationError);p.destroy()});

test("vimeo: timeline and display state use SDK observations and immutable copies", async()=>{const {sdk,buffered}=vimeoFixture();const p=createVideoPlayer(createVimeoProvider(sdk));const t=await p.getTimeline();buffered[0][0]=5;equal(t.buffered[0][0],0);await p.requestFullscreen();await p.requestPictureInPicture();const s=await p.getDisplayState();equal(s.fullscreen,true);equal(s.pictureInPicture,true);await p.exitFullscreen();await p.exitPictureInPicture();equal((await p.getDisplayState()).fullscreen,false);equal((await p.getDisplayState()).pictureInPicture,false);p.destroy()});

test('native display capabilities honor explicit browser permissions',async()=>{
  const document={fullscreenEnabled:false,pictureInPictureEnabled:false,exitFullscreen(){throw Error('disabled')},exitPictureInPicture(){throw Error('disabled')}};
  const video={ownerDocument:document,requestFullscreen(){throw Error('disabled')},requestPictureInPicture(){throw Error('disabled')}};
  const provider=createNativeProvider(video);
  if(provider.requestFullscreen!==undefined||provider.requestPictureInPicture!==undefined)throw Error('Disabled display capability exposed');
});

test("timeline snapshots normalize unsorted overlapping ranges without filling gaps or mutating input",async()=>{
  const buffered=[[40,45],[8,12],[0,8],[5,10],[25,25],[42,50]];
  const seekable=[[90,110],[20,60],[55,70]];
  const p=createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},getTimeline:()=>({buffered,seekable})});
  const result=await p.getTimeline();
  assert.deepEqual(result,{buffered:[[0,12],[40,50]],seekable:[[20,70],[90,110]]});
  assert.deepEqual(buffered,[[40,45],[8,12],[0,8],[5,10],[25,25],[42,50]]);
  assert.ok(Object.isFrozen(result)&&Object.isFrozen(result.seekable)&&Object.isFrozen(result.seekable[0]));
  buffered[0][0]=42;assert.deepEqual(result.buffered,[[0,12],[40,50]]);
  p.destroy();
});

test("timeline rejects malformed and nonfinite ranges before exposing them",async()=>{
  for(const range of [[-1,2],[5,4],[0,Infinity],[NaN,2],["1",2],[1],[1,2,3],null]){
    const p=createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},getTimeline:()=>({buffered:[range],seekable:[]})});
    await assert.rejects(p.getTimeline(),error=>error instanceof RangeError||error instanceof TypeError);
    p.destroy();
  }
});

test("display snapshots use null for unknown or nonboolean SDK observations",async()=>{
  const p=createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},getDisplayState:()=>({fullscreen:"false",pictureInPicture:undefined})});
  assert.deepEqual(await p.getDisplayState(),{fullscreen:null,pictureInPicture:null});
  p.destroy();
});

test("Vimeo accepts SDK object ranges as well as tuple ranges and normalizes them through the controller",async()=>{
  const {sdk}=vimeoFixture();
  const buffered=[{start:20,end:40},{start:0,end:10},[8,15]];
  const seekable=[{start:5,end:100}];
  sdk.getBuffered=async()=>buffered;
  sdk.getSeekable=async()=>seekable;
  const p=createVideoPlayer(createVimeoProvider(sdk));
  const result=await p.getTimeline();
  assert.deepEqual(result,{buffered:[[0,15],[20,40]],seekable:[[5,100]]});
  seekable[0].end=80;assert.deepEqual(result.seekable,[[5,100]]);
  sdk.getSeekable=async()=>[{start:10,end:2}];
  await assert.rejects(p.getTimeline(),RangeError);
  p.destroy();
});
