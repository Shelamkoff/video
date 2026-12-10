import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHlsProvider} from '../src/hls.js';
import {createShakaProvider} from '../src/shaka.js';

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
