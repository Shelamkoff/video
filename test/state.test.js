import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';

function playerFrom(state){
  return createVideoPlayer({getState:()=>state,subscribe:()=>()=>{},play(){},pause(){}});
}
test('incomplete or invalid observations are represented by null, never undefined or NaN',async()=>{
  const p=playerFrom({currentTime:NaN,duration:-1,paused:'false',ended:0,seeking:undefined,volume:2,muted:null,playbackRate:0,buffering:1});
  assert.deepEqual(await p.getState(),{currentTime:null,duration:null,paused:null,ended:null,seeking:null,volume:null,muted:null,playbackRate:null,buffering:null,loading:null,live:null});
  p.destroy();
});
test('finite positions and volumes, boolean false, and infinite live duration remain observable',async()=>{
  const p=playerFrom({currentTime:0,duration:Infinity,paused:false,ended:false,seeking:false,volume:0,muted:false,playbackRate:1.5,buffering:false,loading:true});
  assert.deepEqual(await p.getState(),{currentTime:0,duration:Infinity,paused:false,ended:false,seeking:false,volume:0,muted:false,playbackRate:1.5,buffering:false,loading:true,live:true});
  p.destroy();
});
test('a provider returning no state object fails explicitly',async()=>{
  const p=playerFrom(null);
  await assert.rejects(p.getState(),TypeError);
  p.destroy();
});
