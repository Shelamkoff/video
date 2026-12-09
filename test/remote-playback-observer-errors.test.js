import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createRemotePlayback} from '../src/remote-playback.js';

const turn=()=>new Promise(resolve=>setImmediate(resolve));
function boundary(){
  const listeners=new Map();
  return {
    addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn)},
    removeEventListener(name,fn){listeners.get(name)?.delete(fn)},
    emit(name,event){for(const fn of [...(listeners.get(name)??[])])fn(event)}
  };
}

async function subscriberScenario(){
  const failure=Error('async subscriber failed'),errors=[],states=[],cancelled=[];
  let availability;
  const remote={...boundary(),state:'disconnected',prompt(){},watchAvailability(fn){availability=fn;return Promise.resolve(7)},
    cancelWatchAvailability(id){cancelled.push(id)}};
  const controller=createRemotePlayback({...boundary(),remote},{onError:error=>errors.push(error)});
  try{
    const off=controller.subscribe(async()=>{throw failure});
    controller.subscribe(state=>states.push(state));
    await turn();
    availability(true);
    await turn();
    assert.deepEqual(errors,[failure]);
    assert.deepEqual(states.map(state=>state.available),[true]);
    off();
    availability(false);
    await turn();
    assert.deepEqual(errors,[failure]);
    assert.deepEqual(states.map(state=>state.available),[true,false]);
    assert.equal(controller.getState().available,false);
  }finally{controller.destroy()}
  assert.deepEqual(cancelled,[7]);
}

async function errorCallbackScenario(){
  const observerFailure=Error('observer failed'),cleanupFailure=Error('watch cancellation failed');
  const errors=[],states=[],cancelled=[];
  let availability;
  const remote={...boundary(),state:'disconnected',prompt(){},watchAvailability(fn){availability=fn;return Promise.resolve(0)},
    cancelWatchAvailability(id){cancelled.push(id);return Promise.reject(cleanupFailure)}};
  const controller=createRemotePlayback({...boundary(),remote},{async onError(error){errors.push(error);throw Error('async error callback failed')}});
  try{
    controller.subscribe(()=>{throw observerFailure});
    controller.subscribe(state=>states.push(state));
    await turn();
    availability(true);
    await turn();
    assert.deepEqual(errors,[observerFailure]);
    assert.deepEqual(states.map(state=>state.available),[true]);
  }finally{controller.destroy()}
  await turn();
  assert.deepEqual(errors,[observerFailure,cleanupFailure]);
  assert.deepEqual(cancelled,[0]);
  availability(false);
  await turn();
  assert.equal(states.length,1);
}

// An unhandled rejection is a process-level failure. Run real promises in
// an isolated process so that the test can assert the observable outcome
// without installing a global rejection handler or destabilizing the suite.
const scenarios=new Map([
  ['subscriber',subscriberScenario],['error-callback',errorCallbackScenario]
]);
const scenario=scenarios.get(process.argv[2]);
if(scenario){
  await scenario();
}else{
  for(const [name,description] of [
    ['subscriber','remote playback reports rejected async subscribers without interrupting other observers'],
    ['error-callback','remote playback isolates rejected async error callbacks during observation and cleanup']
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
