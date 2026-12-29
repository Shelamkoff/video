import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoAnalytics} from '../src/plugins/analytics.js';
import {createVideoQoE} from '../src/plugins/qoe.js';

async function flush(){for(let i=0;i<80;i++)await Promise.resolve()}

test('analytics and QoE follow same-source error capability changes and release retired listeners',async()=>{
  const states=new Set(),errors=new Set(),retired=[];
  let registrations=0,removals=0;
  const emit=()=>{for(const listener of [...states])listener()};
  const provider={
    getState:()=>({paused:true,currentTime:0}),
    subscribe(listener){states.add(listener);return()=>states.delete(listener)},
    play(){},pause(){},loadSource(){emit()}
  };
  const expose=()=>{provider.subscribeErrors=listener=>{
    registrations++;errors.add(listener);
    return()=>{removals++;errors.delete(listener);retired.push(listener)};
  }};
  const failure=fatal=>({provider:'test',code:'x',message:'Playback failed',fatal});
  const player=createVideoPlayer(provider,{dynamicCapabilities:true});
  const analytics=createVideoAnalytics(player),qoe=createVideoQoE(player);
  const counters=()=>[analytics,qoe].map(metrics=>{
    const {fatalErrors,recoverableErrors,unknownErrors}=metrics.getMetrics();
    return [fatalErrors,recoverableErrors,unknownErrors];
  });
  const a=player.use(analytics.plugin),b=player.use(qoe.plugin);
  try{
    await flush();assert.equal(errors.size,0);
    expose();emit();await flush();
    assert.equal(player.sourceRevision,0);
    assert.equal(errors.size,2);
    for(const listener of [...errors])listener(failure(true));
    assert.deepEqual(counters(),[[1,0,0],[1,0,0]]);
    for(let i=0;i<5;i++)emit();await flush();
    assert.equal(registrations,2);
    delete provider.subscribeErrors;
    for(const listener of [...errors])listener(failure(true));
    assert.deepEqual(counters(),[[1,0,0],[1,0,0]]);
    emit();await flush();assert.equal(errors.size,0);assert.equal(removals,2);
    expose();emit();await flush();assert.equal(registrations,4);
    for(const listener of retired)listener(failure(true));
    for(const listener of [...errors])listener(failure(false));
    assert.deepEqual(counters(),[[1,1,0],[1,1,0]]);
    await player.loadSource({kind:'custom',src:'replacement'});await flush();
    assert.equal(registrations,4);
    for(const listener of [...errors])listener(failure(null));
    assert.deepEqual(counters(),[[0,0,1],[0,0,1]]);
    a();assert.equal(errors.size,1);
    b();assert.equal(errors.size,0);assert.equal(removals,4);
    assert.equal(states.size,0);
  }finally{player.destroy()}
});

test('dynamic metric channel releases a registration completed after synchronous capability withdrawal',async()=>{
  const states=new Set(),errors=new Set(),retired=[];
  let registrations=0,removals=0;
  const emit=()=>{for(const listener of [...states])listener()};
  const provider={getState:()=>({paused:true}),subscribe(listener){states.add(listener);return()=>states.delete(listener)},play(){},pause(){}};
  const player=createVideoPlayer(provider,{dynamicCapabilities:true});
  const analytics=createVideoAnalytics(player),qoe=createVideoQoE(player);
  player.use(analytics.plugin);player.use(qoe.plugin);
  const expose=revoke=>{provider.subscribeErrors=listener=>{
    registrations++;
    if(revoke){delete provider.subscribeErrors;emit()}
    errors.add(listener);
    return()=>{removals++;errors.delete(listener);retired.push(listener)};
  }};
  try{
    expose(true);emit();await flush();
    assert.equal(registrations,1);assert.equal(removals,1);assert.equal(errors.size,0);
    expose(false);emit();await flush();
    assert.equal(registrations,3);assert.equal(errors.size,2);
    for(const listener of retired)listener({provider:'test',code:'x',message:'Obsolete playback error',fatal:true});
    assert.equal(analytics.getMetrics().fatalErrors,0);assert.equal(qoe.getMetrics().fatalErrors,0);
  }finally{player.destroy()}
  assert.equal(removals,3);assert.equal(states.size,0);assert.equal(errors.size,0);
});

for(const [kind,withdraw] of [['analytics',false],['qoe',true]]){
  test(kind+' recovers from a failed dynamic error subscription after a capability cycle',async()=>{
    const states=new Set(),errors=new Set(),reports=[];
    let attempts=0,position=0;
    const emit=()=>{for(const listener of [...states])listener()};
    const provider={getState:()=>({paused:true,currentTime:position}),subscribe(listener){states.add(listener);return()=>states.delete(listener)},play(){},pause(){}};
    const player=createVideoPlayer(provider,{dynamicCapabilities:true});
    const options={onError:error=>reports.push(error)};
    const metrics=kind==='analytics'?createVideoAnalytics(player,options):createVideoQoE(player,options);
    const failure=Error('Provider could not register playback errors');
    player.use(metrics.plugin);
    try{
      await flush();
      provider.subscribeErrors=()=>{
        attempts++;
        if(withdraw){delete provider.subscribeErrors;emit()}
        throw failure;
      };
      emit();await flush();
      assert.deepEqual(reports,[failure]);assert.equal(attempts,1);
      position=3;emit();await flush();
      assert.equal(metrics.getMetrics().lastPosition,3);assert.equal(attempts,1);
      if(!withdraw){delete provider.subscribeErrors;emit();await flush()}
      provider.subscribeErrors=listener=>{attempts++;errors.add(listener);return()=>errors.delete(listener)};
      emit();await flush();assert.equal(attempts,2);assert.equal(errors.size,1);
      for(const listener of errors)listener({provider:'test',code:'x',message:'Playback failed',fatal:true});
      assert.equal(metrics.getMetrics().fatalErrors,1);
    }finally{player.destroy()}
    assert.equal(states.size,0);assert.equal(errors.size,0);
  });
}

test('retired error notification during subscription replacement is inert before its disposer returns',async()=>{
  const states=new Set(),errors=new Set();
  let registrations=0,removals=0,probes=0,staleProbes=null;
  const emit=()=>{for(const listener of [...states])listener()};
  const provider={getState:()=>({paused:true}),subscribe(listener){states.add(listener);return()=>states.delete(listener)},play(){},pause(){}};
  const player=createVideoPlayer(provider,{dynamicCapabilities:true});
  const metrics=createVideoAnalytics(player);
  player.use(metrics.plugin);
  const register=listener=>{
    registrations++;errors.add(listener);
    return()=>{removals++;errors.delete(listener)};
  };
  try{
    await flush();
    provider.subscribeErrors=listener=>{
      registrations++;
      // The old registration is still on the stack, but the state channel
      // admits a different capability generation before it can return.
      delete provider.subscribeErrors;emit();
      Object.defineProperty(provider,'subscribeErrors',{configurable:true,get(){probes++;return register}});
      emit();
      const before=probes;
      listener({provider:'test',code:'x',message:'Retired playback error',fatal:true});
      staleProbes=probes-before;
      errors.add(listener);
      return()=>{removals++;errors.delete(listener)};
    };
    emit();await flush();
    assert.equal(staleProbes,0);
    assert.equal(registrations,2);assert.equal(removals,1);assert.equal(errors.size,1);
    assert.equal(metrics.getMetrics().fatalErrors,0);
    for(const listener of errors)listener({provider:'test',code:'x',message:'Current playback error',fatal:true});
    assert.equal(metrics.getMetrics().fatalErrors,1);
  }finally{player.destroy()}
  assert.equal(removals,2);assert.equal(states.size,0);assert.equal(errors.size,0);
});
