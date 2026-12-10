import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoResume} from '../src/resume.js';

function deferred(){let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}

async function restoreAfterTimelineChange(change){
  let state={currentTime:25,duration:120,paused:true,ended:false,live:false};
  const started=deferred(),timeline=deferred(),seeks=[],values=new Map();
  const storage={
    getItem:key=>values.get(key)??null,
    setItem:(key,value)=>values.set(key,value),
    removeItem:key=>values.delete(key)
  };
  const player=createVideoPlayer({
    getState:()=>state,
    getTimeline(){started.resolve();return timeline.promise},
    subscribe:()=>()=>{},
    seek:time=>{seeks.push(time)},play(){},pause(){}
  });
  const resume=createVideoResume(player,{key:'episode',storage});
  try{
    assert.equal(await resume.save(),25);
    state={...state,currentTime:0};
    const pending=resume.restore();
    await started.promise;
    state={...state,...change};
    timeline.resolve({buffered:[],seekable:[[0,120]]});
    return {position:await pending,seeks};
  }finally{player.destroy()}
}

test('resume refuses a saved position if the video becomes live during a timeline read',async()=>{
  assert.deepEqual(await restoreAfterTimelineChange({live:true}),{position:null,seeks:[]});
});

test('resume refuses a saved position if the video starts loading during a timeline read',async()=>{
  assert.deepEqual(await restoreAfterTimelineChange({loading:true}),{position:null,seeks:[]});
});

test('resume refuses a saved position beyond a revised duration after a timeline read',async()=>{
  assert.deepEqual(await restoreAfterTimelineChange({duration:20}),{position:null,seeks:[]});
});

test('resume refuses a saved position inside the revised end threshold after a timeline read',async()=>{
  assert.deepEqual(await restoreAfterTimelineChange({duration:35}),{position:null,seeks:[]});
});

test('resume restores a still-valid saved position after a timeline read',async()=>{
  assert.deepEqual(await restoreAfterTimelineChange({duration:90}),{position:25,seeks:[25]});
});
