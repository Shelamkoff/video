import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHlsProvider} from '../src/hls.js';
import {createShakaProvider} from '../src/shaka.js';
import {createVideoPlayer} from '../src/index.js';
import {waitForVideoReady} from '../src/recovery.js';

function media(){
  const reads={buffered:0,seekable:0};
  const video={readyState:0,play(){},pause(){}};
  let buffered=[[0,4]],seekable=[[0,12]];
  for(const key of ['buffered','seekable'])Object.defineProperty(video,key,{get(){
    reads[key]++;
    const values=key==='buffered'?buffered:seekable;
    return {length:values.length,start:i=>values[i][0],end:i=>values[i][1]};
  }});
  return {video,reads,replace(b,s){buffered=b;seekable=s}};
}

for(const [kind,create] of [
  ['HLS',video=>createHlsProvider(video,{latestLevelDetails:{live:false}})],
  ['Shaka VOD',video=>createShakaProvider(video,{isLive:()=>false})]
]){
  test(kind+' defers native ranges until metadata and discards them on a new resource',()=>{
    const f=media(),provider=create(f.video);
    assert.deepEqual(provider.getTimeline(),{buffered:[],seekable:[]});
    assert.deepEqual(f.reads,{buffered:0,seekable:0});
    f.video.readyState=1;
    assert.deepEqual(provider.getTimeline(),{buffered:[[0,4]],seekable:[[0,12]]});
    f.video.readyState=0;
    assert.deepEqual(provider.getTimeline(),{buffered:[],seekable:[]});
    assert.deepEqual(f.reads,{buffered:1,seekable:1});
    f.replace([[0,6]],[[0,30]]);f.video.readyState=4;
    assert.deepEqual(provider.getTimeline(),{buffered:[[0,6]],seekable:[[0,30]]});
    assert.deepEqual(f.reads,{buffered:2,seekable:2});
  });
}

test('Shaka live uses its confirmed SDK range independently of native metadata readiness',()=>{
  const f=media();let range={start:100,end:160};
  const provider=createShakaProvider(f.video,{isLive:()=>true,seekRange:()=>range});
  assert.deepEqual(provider.getTimeline(),{buffered:[],seekable:[[100,160]]});
  assert.deepEqual(f.reads,{buffered:0,seekable:0});
  f.replace([[120,140]],[[110,150]]);f.video.readyState=4;
  range={start:110,end:170};
  assert.deepEqual(provider.getTimeline(),{buffered:[[120,140]],seekable:[[110,170]]});
  f.video.readyState=0;range={start:0,end:0};
  assert.deepEqual(provider.getTimeline(),{buffered:[],seekable:[]});
  assert.deepEqual(f.reads,{buffered:1,seekable:1});
});

function managedShaka(){
  const video=Object.assign(new EventTarget(),{
    readyState:0,networkState:2,currentTime:0,duration:12,paused:true,ended:false,seeking:false,
    buffered:{length:1,start:()=>0,end:()=>3},seekable:{length:1,start:()=>0,end:()=>12},
    play(){this.paused=false},pause(){this.paused=true}
  });
  const engine=Object.assign(new EventTarget(),{
    async load(){video.readyState=1;video.currentTime=0},
    isLive:()=>false
  });
  const provider=createShakaProvider(video,engine);
  return {video,engine,provider,player:createVideoPlayer(provider)};
}
const settled=()=>new Promise(resolve=>setImmediate(resolve));

test('managed Shaka metadata readiness does not admit a position before initial seekability',async()=>{
  const {video,player}=managedShaka(),abort=new AbortController();
  let pending;
  try{
    await player.loadSource({kind:'shaka',src:'/manifest.mpd'});
    // Metadata-only callers do not require decoded data. Shaka's startup
    // positioning can still overwrite a seek until the initial media is ready.
    assert.equal((await waitForVideoReady(player,{timeoutMs:1000})).duration,12);
    let completed=false;
    pending=waitForVideoReady(player,{timeoutMs:1000,position:4.5,signal:abort.signal});
    pending.then(()=>{completed=true},()=>{});
    await settled();
    assert.equal(completed,false);
    assert.deepEqual((await player.getTimeline()).seekable,[]);
    video.readyState=2;
    video.dispatchEvent(new Event('loadeddata'));
    assert.equal((await pending).duration,12);
    assert.deepEqual((await player.getTimeline()).seekable,[[0,12]]);
  }finally{abort.abort();await pending?.catch(()=>{});player.destroy()}
});

test('Shaka does not qualify a replacement range using established data while its SDK load is pending',async()=>{
  const {video,engine,provider}=managedShaka();
  let resolve;
  engine.load=()=>new Promise(done=>{resolve=done});
  video.readyState=4;
  try{
    const pending=provider.loadSource({kind:'shaka',src:'/replacement.mpd'});
    // Direct adapter callers may inspect during its borrowed SDK load.
    // The old resource's readiness must not qualify the next one.
    assert.deepEqual(provider.getTimeline().seekable,[]);
    video.readyState=1;
    resolve();
    await pending;
    assert.deepEqual(provider.getTimeline().seekable,[]);
    video.readyState=2;
    assert.deepEqual(provider.getTimeline().seekable,[[0,12]]);
  }finally{resolve?.();provider.destroy()}
});

test('Shaka initial range admission stays established across subsequent seeks and resets on the next managed load',async()=>{
  const {video,player}=managedShaka();
  try{
    await player.loadSource({kind:'shaka',src:'/first.mpd'});
    video.readyState=2;
    // A public seek can be the first observation of initial data readiness,
    // before any timeline read. Its transient buffering must not revoke it.
    await player.seek(4.5);
    video.readyState=1;
    assert.deepEqual((await player.getTimeline()).seekable,[[0,12]]);
    await player.reloadSource();
    assert.equal((await waitForVideoReady(player,{timeoutMs:1000})).duration,12);
    assert.deepEqual((await player.getTimeline()).seekable,[]);
    const abort=new AbortController();
    const waiting=waitForVideoReady(player,{position:4.5,timeoutMs:1000,signal:abort.signal});
    const rejected=assert.rejects(waiting,{name:'AbortError'});
    abort.abort();
    await rejected;
    await assert.rejects(waitForVideoReady(player,{position:4.5,timeoutMs:10}),/timeout/);
    video.readyState=2;
    assert.deepEqual((await player.getTimeline()).seekable,[[0,12]]);
    video.readyState=1;
    assert.deepEqual((await player.getTimeline()).seekable,[[0,12]]);
  }finally{player.destroy()}
});

test('managed Shaka live retains its SDK seek range and goLive before native initial data',async()=>{
  const {video,engine,player}=managedShaka();
  engine.isLive=()=>true;
  engine.seekRange=()=>({start:10,end:30});
  try{
    await player.loadSource({kind:'shaka',src:'/live.mpd'});
    assert.equal(video.readyState,1);
    assert.deepEqual((await player.getTimeline()).seekable,[[10,30]]);
    await player.goLive();
    assert.equal(video.currentTime,30);
  }finally{player.destroy()}
});

test('retired Shaka load settlement cannot qualify a newer pending source',async()=>{
  const {video,engine,provider}=managedShaka();
  const finishes=[];
  engine.load=()=>new Promise(resolve=>finishes.push(resolve));
  try{
    const first=provider.loadSource({kind:'shaka',src:'/first.mpd'});
    const second=provider.loadSource({kind:'shaka',src:'/second.mpd'});
    video.readyState=4;
    finishes[0]();
    await first;
    assert.deepEqual(provider.getTimeline().seekable,[]);
    video.readyState=1;
    finishes[1]();
    await second;
    assert.deepEqual(provider.getTimeline().seekable,[]);
    video.readyState=2;
    assert.deepEqual(provider.getTimeline().seekable,[[0,12]]);
  }finally{finishes.forEach(finish=>finish());provider.destroy()}
});
