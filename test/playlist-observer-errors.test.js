import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createVideoPlayer} from '../src/index.js';
import {createVideoPlaylist} from '../src/playlist.js';

const turn=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(onListenerError){
  const loads=[];let plays=0;
  const player=createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},
    loadSource(source){loads.push(source.src)},play(){plays++},pause(){}});
  const playlist=createVideoPlaylist(player,['a','b','c'].map(id=>({id,source:{kind:'custom',src:id}})),
    {initialIndex:0,onListenerError});
  return {player,playlist,loads,plays:()=>plays};
}

async function subscriberScenario(){
  const failure=Error('async playlist observer failed'),errors=[],states=[];
  let reject;
  const pending=new Promise((_,fail)=>{reject=fail});
  const f=fixture(error=>errors.push(error));
  try{
    const off=f.playlist.subscribe(state=>state.pendingIndex===1?pending:undefined);
    f.playlist.subscribe(state=>states.push([state.currentIndex,state.pendingIndex]));
    // Observers cannot delay source admission or follow-up playback.
    const selected=await f.playlist.next({play:true});
    assert.equal(selected.currentIndex,1);
    assert.deepEqual(f.loads,['b']);
    assert.equal(f.plays(),1);
    assert.deepEqual(states,[[0,1],[1,null]]);
    off();
    reject(failure);
    await turn();
    assert.deepEqual(errors,[failure]);
    await f.playlist.next();
    assert.deepEqual(f.loads,['b','c']);
    assert.deepEqual(states,[[0,1],[1,null],[1,2],[2,null]]);
    assert.deepEqual(errors,[failure]);
  }finally{f.playlist.destroy();f.player.destroy()}
}

async function errorScenario(){
  const failure=Error('playlist observer failed'),errors=[],states=[];
  const f=fixture(async error=>{errors.push(error);throw Error('async error observer failed')});
  try{
    const off=f.playlist.subscribe(()=>{throw failure});
    f.playlist.subscribe(state=>states.push([state.currentIndex,state.pendingIndex]));
    const first=f.playlist.next({play:true}),second=f.playlist.next({play:true});
    assert.equal((await first).currentIndex,1);
    assert.equal((await second).currentIndex,2);
    await turn();
    assert.deepEqual(errors,[failure,failure,failure,failure]);
    assert.deepEqual(states,[[0,1],[1,null],[1,2],[2,null]]);
    assert.deepEqual(f.loads,['b','c']);
    assert.equal(f.plays(),2);
    off();
    await f.playlist.previous();
    await turn();
    assert.equal(f.playlist.getState().currentIndex,1);
    assert.deepEqual(f.loads,['b','c','b']);
    assert.equal(errors.length,4);
  }finally{f.playlist.destroy();f.player.destroy()}
}

// A real unhandled rejection must fail the test, not be suppressed by a
// global rejection handler or destabilize other tests in the suite.
const scenarios=new Map([['subscriber',subscriberScenario],['error',errorScenario]]);
const scenario=scenarios.get(process.argv[2]);
if(scenario){
  await scenario();
}else{
  for(const [name,description] of [
    ['subscriber','playlist reports late subscriber rejections without blocking navigation'],
    ['error','playlist isolates rejected error callbacks without interrupting queued navigation']
  ]){
    test(description,()=>{
      const result=spawnSync(process.execPath,['--unhandled-rejections=strict',fileURLToPath(import.meta.url),name],{
        encoding:'utf8',timeout:5000
      });
      assert.ifError(result.error);
      assert.equal(result.signal,null);
      assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
    });
  }
}
