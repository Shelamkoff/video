import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createVideoPlayer} from '../src/index.js';
import {createVideoAnalytics} from '../src/plugins/analytics.js';

const turn=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(options){
  let state={currentTime:0,paused:true},time=0,readError=null;
  const listeners=new Set();
  const player=createVideoPlayer({
    getState(){if(readError)throw readError;return state},
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    play(){},pause(){}
  });
  const analytics=createVideoAnalytics(player,{now:()=>time,...options});
  return {player,analytics,update(at,next,failure=null){
    time=at;state=next;readError=failure;
    for(const fn of [...listeners])fn();
  }};
}

async function snapshotScenario(){
  const failure=Error('async snapshot observer failed'),errors=[],snapshots=[];
  const f=fixture({async onSnapshot(value){snapshots.push(value);if(value.samples===1)throw failure},
    onError:error=>errors.push(error)});
  try{
    const off=f.player.use(f.analytics.plugin);
    await turn();
    assert.deepEqual(errors,[failure]);
    assert.equal(f.analytics.getMetrics().samples,1);
    f.update(500,{currentTime:.5,paused:false});
    await turn();
    assert.deepEqual(snapshots.map(value=>value.phase),['paused','playing']);
    assert.deepEqual(errors,[failure]);
    assert.equal(f.analytics.getMetrics().lastPosition,.5);
    off();
    f.update(1000,{currentTime:1,paused:false});
    await turn();
    assert.equal(snapshots.length,2);
    assert.equal(f.analytics.getMetrics().samples,2);
  }finally{f.player.destroy()}
}

async function errorScenario(){
  const failure=Error('provider observation failed'),errors=[],snapshots=[];
  const f=fixture({onSnapshot:value=>snapshots.push(value),async onError(error){
    errors.push(error);throw Error('async error observer failed');
  }});
  try{
    const off=f.player.use(f.analytics.plugin);
    await turn();
    f.update(100,{},failure);
    await turn();
    assert.deepEqual(errors,[failure]);
    assert.equal(f.analytics.getMetrics().samples,1);
    f.update(200,{currentTime:2,paused:false});
    await turn();
    assert.deepEqual(snapshots.map(value=>value.phase),['paused','playing']);
    assert.equal(f.analytics.getMetrics().lastPosition,2);
    off();
    f.update(300,{},failure);
    await turn();
    assert.deepEqual(errors,[failure]);
  }finally{f.player.destroy()}
}

// A real unhandled rejection must fail the test, not be suppressed by a
// global rejection handler or destabilize other tests in the suite.
const scenarios=new Map([['snapshot',snapshotScenario],['error',errorScenario]]);
const scenario=scenarios.get(process.argv[2]);
if(scenario){
  await scenario();
}else{
  for(const [name,description] of [
    ['snapshot','analytics reports rejected async snapshot observers and continues observing'],
    ['error','analytics isolates rejected async error observers and recovers after a failed read']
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
