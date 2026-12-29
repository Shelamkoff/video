import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {waitForVideoReady} from '../src/recovery.js';

const fatal={provider:'test',code:'x',message:'Ordinary fatal media failure',fatal:true};
async function flush(){for(let i=0;i<60;i++)await Promise.resolve()}
function fixture(){
  const states=new Set(),errors=new Set(),retired=[];
  let registrations=0,removals=0,read=null,state={paused:true,duration:0,currentTime:0};
  const emit=()=>{for(const listener of [...states])listener()};
  const provider={getState:()=>read?read():state,subscribe(listener){states.add(listener);return()=>states.delete(listener)},play(){},pause(){}};
  const player=createVideoPlayer(provider,{dynamicCapabilities:true});
  return {player,provider,states,errors,retired,emit,
    observations(){return {registrations,removals}},
    reader(fn){read=fn;emit()},ready(){state={...state,duration:100};read=null;emit()},
    expose({immediate=false,cleanup}={}){
      provider.subscribeErrors=listener=>{
        registrations++;
        if(immediate)listener(fatal);
        errors.add(listener);
        return()=>{removals++;errors.delete(listener);retired.push(listener);if(cleanup)throw cleanup};
      };
      emit();
    }
  };
}

test('readiness follows a newly available error channel even while metadata observation is pending',async()=>{
  const f=fixture(),controller=new AbortController();
  f.reader(()=>new Promise(()=>{}));
  const pending=waitForVideoReady(f.player,{timeoutMs:1000,signal:controller.signal});
  const result=pending.catch(error=>error);
  try{
    await flush();assert.equal(f.errors.size,0);
    f.expose();await flush();
    for(let i=0;i<4;i++)f.emit();
    assert.equal(f.errors.size,1);assert.deepEqual(f.observations(),{registrations:1,removals:0});
    for(const listener of f.errors)listener({...fatal,fatal:false});
    for(const listener of f.errors)listener(fatal);
    const error=await result;
    assert.equal(error.message,fatal.message);assert.equal(error.cause.fatal,true);
    assert.deepEqual(f.observations(),{registrations:1,removals:1});
    assert.equal(f.states.size,0);assert.equal(f.errors.size,0);
  }finally{controller.abort();await result;f.player.destroy()}
});

test('readiness discards events from a revoked error channel and observes its replacement',async()=>{
  const f=fixture(),controller=new AbortController();
  f.expose();
  const pending=waitForVideoReady(f.player,{timeoutMs:1000,signal:controller.signal});
  const result=pending.catch(error=>error);
  try{
    await flush();const stale=[...f.errors][0];
    delete f.provider.subscribeErrors;f.emit();await flush();assert.equal(f.errors.size,0);
    stale(fatal);
    f.expose();await flush();assert.equal(f.errors.size,1);
    f.ready();assert.equal((await pending).duration,100);
    assert.deepEqual(f.observations(),{registrations:2,removals:2});
    assert.equal(f.states.size,0);assert.equal(f.errors.size,0);
  }finally{controller.abort();await result;f.player.destroy()}
});

test('readiness preserves synchronous fatal and cleanup errors on a newly admitted channel',async()=>{
  const f=fixture(),controller=new AbortController(),cleanup=Error('readiness unsubscribe failed');
  const pending=waitForVideoReady(f.player,{timeoutMs:1000,signal:controller.signal});
  const result=pending.catch(error=>error);
  try{
    await flush();f.expose({immediate:true,cleanup});
    const error=await result;
    assert.ok(error instanceof AggregateError);assert.equal(error.errors[0].message,fatal.message);assert.equal(error.errors[1],cleanup);
    assert.equal(f.states.size,0);assert.equal(f.errors.size,0);
    assert.deepEqual(f.observations(),{registrations:1,removals:1});
  }finally{controller.abort();await result;f.player.destroy()}
});
