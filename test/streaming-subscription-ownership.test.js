import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHlsProvider} from '../src/hls.js';
import {createShakaProvider} from '../src/shaka.js';
import {createNativeProvider} from '../src/native.js';

function boundary(){
  const listeners=new Map(),retained=[],removed=[];
  const add=(name,fn)=>{
    if(!listeners.has(name))listeners.set(name,new Set());
    listeners.get(name).add(fn);retained.push(fn);
  };
  const remove=(name,fn)=>{removed.push(name);listeners.get(name)?.delete(fn)};
  return {on:add,off:remove,addEventListener:add,removeEventListener:remove,
    retained,removed,
    emit(name){for(const fn of [...(listeners.get(name)??[])])fn()},
    count(){return [...listeners.values()].reduce((sum,list)=>sum+list.size,0)}};
}

for(const [kind,create] of [
  ['native',video=>createNativeProvider(video)],
  ['HLS',createHlsProvider],
  ['Shaka',createShakaProvider]
]){
  test(`${kind} teardown releases direct state and error subscriptions without touching host listeners`,()=>{
    const video={...boundary(),play(){},pause(){}},sdk=boundary();
    const events=[];
    video.addEventListener('timeupdate',()=>events.push('host'));
    const provider=create(video,sdk);
    const stop=provider.subscribe(()=>events.push('state'));
    const stopErrors=provider.subscribeErrors(()=>events.push('error'));
    video.emit('timeupdate');
    provider.destroy();
    provider.destroy();
    video.error={code:4,message:'unavailable'};
    video.emit('timeupdate');video.emit('error');
    assert.deepEqual(events,['host','state','host']);
    assert.equal(video.count(),1);
    assert.equal(sdk.count(),0);
    stop();stopErrors();
  });

  test(`${kind} teardown silences every listener and finishes cleanup after a removal failure`,()=>{
    const video={...boundary(),play(){},pause(){}},sdk=boundary();
    const provider=create(video,sdk);
    const events=[];
    provider.subscribe(()=>events.push('state'));
    provider.subscribeErrors(()=>events.push('error'));
    const remove=video.removeEventListener;
    video.removeEventListener=(name,fn)=>{
      remove(name,fn);
      if(name==='timeupdate'){
        video.error={code:4,message:'unavailable'};
        video.emit('error');
        throw Error('remove failed');
      }
    };
    assert.throws(()=>provider.destroy(),AggregateError);
    assert.deepEqual(events,[]);
    assert.equal(video.count(),0);
    assert.equal(sdk.count(),0);
    provider.destroy();
  });

  for(const [method,event] of [['subscribe','play'],['subscribeErrors','error']]){
    test(`${kind} cleans up when ${method} closes the provider during registration`,()=>{
      const video={...boundary(),play(){},pause(){},error:{code:4}},sdk=boundary();
      const provider=create(video,sdk);
      const add=video.addEventListener;
      video.addEventListener=(name,fn)=>{
        add(name,fn);
        if(name===event)fn();
      };
      const off=provider[method](()=>provider.destroy());
      assert.equal(video.count(),0);
      assert.equal(sdk.count(),0);
      off();
      assert.throws(()=>provider[method](()=>{}),/destroyed/);
    });
  }

  test(`${kind} retired controls cannot affect a new owner of the media`,()=>{
    const calls=[];
    const video={...boundary(),play(){calls.push('play')},pause(){calls.push('pause')}};
    const sdk={...boundary(),destroy(){calls.push('destroy')}};
    const provider=create(video,sdk);
    const {play,getState}=provider;
    provider.destroy();
    const next=create(video,sdk);
    assert.throws(play,/destroyed/);
    assert.throws(getState,/destroyed/);
    next.play();
    next.destroy();
    assert.deepEqual(calls,['play']);
  });
}

for(const [kind,create,event] of [
  ['HLS',createHlsProvider,'hlsManifestParsed'],
  ['Shaka',createShakaProvider,'loaded']
]){
  for(const fail of [false,true]){
    test(kind+' closes both state boundaries before native cleanup'+(fail?' fails':''),()=>{
      const native=boundary(),sdk=boundary(),video={...native,play(){},pause(){}};
      const provider=create(video,sdk);
      let count=0,otherCount=0,armed=true;
      const remove=video.removeEventListener;
      const failure=Error('native cleanup failed');
      const off=provider.subscribe(()=>count++);
      const other=provider.subscribe(()=>otherCount++);
      video.emit('timeupdate');sdk.emit(event);
      assert.equal(count,2);assert.equal(otherCount,2);
      video.removeEventListener=(name,fn)=>{
        remove(name,fn);
        if(armed){
          armed=false;
          // The SDK can synchronously publish state from native teardown.
          sdk.emit(event);
          if(fail)throw failure;
        }
      };
      if(fail)assert.throws(off,error=>error instanceof AggregateError&&
        error.errors.some(cause=>cause instanceof AggregateError&&cause.errors.includes(failure)));
      else off();
      assert.equal(count,2);
      assert.equal(otherCount,3);
      const nativeRemovals=native.removed.length,sdkRemovals=sdk.removed.length;
      off();
      assert.equal(native.removed.length,nativeRemovals);
      assert.equal(sdk.removed.length,sdkRemovals);
      video.emit('timeupdate');sdk.emit(event);
      assert.equal(count,2);assert.equal(otherCount,5);
      other();
      assert.equal(native.count(),0);assert.equal(sdk.count(),0);
      for(const fn of [...native.retained,...sdk.retained])fn();
      assert.equal(count,2);assert.equal(otherCount,5);
    });
  }

  test(kind+' suppresses native state notifications while rolling back failed SDK registration',()=>{
    const native=boundary(),sdk=boundary(),video={...native,play(){},pause(){}};
    const failure=Error('SDK registration failed');
    const add=kind==='HLS'?sdk.on:sdk.addEventListener;
    const remove=kind==='HLS'?sdk.off:sdk.removeEventListener;
    let count=0;
    const failAdd=(name,fn)=>{add(name,fn);throw failure};
    const rollback=(name,fn)=>{remove(name,fn);video.emit('timeupdate')};
    if(kind==='HLS'){sdk.on=failAdd;sdk.off=rollback}
    else{sdk.addEventListener=failAdd;sdk.removeEventListener=rollback}
    const provider=create(video,sdk);
    assert.throws(()=>provider.subscribe(()=>count++),error=>error===failure);
    assert.equal(native.count(),0);assert.equal(sdk.count(),0);
    for(const fn of [...native.retained,...sdk.retained])fn();
    assert.equal(count,0);
  });
}
