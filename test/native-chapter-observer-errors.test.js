import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {observeNativeChapters} from '../src/chapters.js';

const turn=()=>new Promise(resolve=>setImmediate(resolve));
function boundary(){
  const listeners=new Map();
  return {addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn)},
    removeEventListener(name,fn){listeners.get(name)?.delete(fn)},
    emit(name){for(const fn of [...(listeners.get(name)??[])])fn()},
    count(){return [...listeners.values()].reduce((sum,set)=>sum+set.size,0)}};
}
function fixture(){
  const track={...boundary(),kind:'chapters',language:'en',mode:'disabled',cues:[{startTime:0,endTime:5,text:'Intro'}]};
  const list=Object.assign([track],boundary()),video={...boundary(),textTracks:list};
  return {track,video,replace(text){track.cues=[{startTime:0,endTime:5,text}];track.emit('cuechange')},
    count:()=>track.count()+list.count()+video.count()};
}

async function listenerScenario(){
  const f=fixture(),failure=Error('async chapter observer failed'),errors=[],titles=[];
  let reject;
  const pending=new Promise((_,fail)=>{reject=fail});
  const off=observeNativeChapters(f.video,index=>{
    const title=index.at(0)?.title;titles.push(title);
    if(title==='Intro')return pending;
  },{onError:error=>errors.push(error)});
  try{
    f.replace('Finale');assert.deepEqual(titles,['Intro','Finale']);
    assert.equal(f.track.mode,'hidden');
    off();assert.equal(f.track.mode,'disabled');assert.equal(f.count(),0);
    reject(failure);await turn();
    assert.deepEqual(errors,[failure]);
    f.replace('Later');assert.deepEqual(titles,['Intro','Finale']);
  }finally{off()}
}

async function reporterScenario(){
  const f=fixture(),failure=Error('chapter observer failed'),errors=[],titles=[];
  const off=observeNativeChapters(f.video,index=>{
    const title=index.at(0)?.title;titles.push(title);
    if(title==='Intro')throw failure;
  },{onError:async error=>{errors.push(error);throw Error('async reporter failed')}});
  try{
    f.replace('Finale');await turn();
    assert.deepEqual(titles,['Intro','Finale']);assert.deepEqual(errors,[failure]);
  }finally{off()}
  assert.equal(f.track.mode,'disabled');assert.equal(f.count(),0);
}

async function absentScenario(){
  const failure=Error('empty chapter observer failed');
  for(const video of [{},{textTracks:[]}]){
    for(const asyncFailure of [false,true]){
      const errors=[],snapshots=[];
      const off=observeNativeChapters(video,index=>{
        snapshots.push(index.items);
        if(asyncFailure)return Promise.reject(failure);
        throw failure;
      },{onError:error=>errors.push(error)});
      off();off();await turn();
      assert.deepEqual(snapshots,[[]]);assert.deepEqual(errors,[failure]);
    }
  }
}

// A real unhandled rejection fails the isolated process. Do not mask it with
// a process-wide rejection listener or rely on timing of the test runner.
const scenarios=new Map([['listener',listenerScenario],['reporter',reporterScenario],['absent',absentScenario]]);
const scenario=scenarios.get(process.argv[2]);
if(scenario){await scenario()}
else for(const [name,description] of [
  ['listener','native chapters report late rejected observers without blocking later observations or cleanup'],
  ['reporter','native chapters isolate rejected error observers'],
  ['absent','native chapters isolate observers even when native track support is absent']
]){
  test(description,()=>{
    const result=spawnSync(process.execPath,['--unhandled-rejections=strict',fileURLToPath(import.meta.url),name],{encoding:'utf8',timeout:5000});
    assert.ifError(result.error);assert.equal(result.signal,null);
    assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
  });
}
