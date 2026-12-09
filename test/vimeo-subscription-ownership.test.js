import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVimeoProvider} from '../src/vimeo.js';

function fixture(){
  const listeners=new Map();
  const failure=Error('Vimeo registration failed');
  let reject=false,emitDuringRegistration=false,emitDuringRollback=false;
  const sdk={
    on(name,listener){
      if(!listeners.has(name))listeners.set(name,new Set());
      listeners.get(name).add(listener);
      if(reject&&emitDuringRegistration&&name==='bufferstart')listener();
      if(reject&&name==='error')throw failure;
    },
    off(name,listener){
      if(reject&&emitDuringRollback&&name==='bufferstart')listener();
      listeners.get(name)?.delete(listener);
    },
    getCurrentTime:async()=>10,getDuration:async()=>60,getPaused:async()=>false,
    getEnded:async()=>false,getSeeking:async()=>false,getVolume:async()=>1,
    getMuted:async()=>false,getPlaybackRate:async()=>1
  };
  return {provider:createVimeoProvider(sdk),failure,
    failNext({registration=false,rollback=false}={}){
      reject=true;emitDuringRegistration=registration;emitDuringRollback=rollback;
    },
    restore(){reject=false},
    emit(name){for(const listener of [...(listeners.get(name)??[])])listener()},
    count(){return [...listeners.values()].reduce((sum,group)=>sum+group.size,0)}
  };
}

for(const existing of [false,true]){
  test('Vimeo failed subscription rollback cannot publish buffering'+(existing?' over an existing observer':''),async()=>{
    const f=fixture();
    let notifications=0,existingNotifications=0;
    const off=existing?f.provider.subscribe(()=>existingNotifications++):()=>{};
    if(existing)f.emit('bufferend');
    const before=f.count();
    assert.equal((await f.provider.getState()).buffering,existing?false:null);
    f.failNext({rollback:true});
    assert.throws(()=>f.provider.subscribe(()=>notifications++),error=>error===f.failure);
    assert.equal(notifications,0);
    assert.equal(existingNotifications,existing?1:0);
    assert.equal(f.count(),before);
    assert.equal((await f.provider.getState()).buffering,existing?false:null);
    f.restore();
    const next=f.provider.subscribe(()=>notifications++);
    f.emit('bufferstart');
    assert.equal((await f.provider.getState()).buffering,true);
    assert.equal(notifications,1);
    next();off();
    assert.equal(f.count(),0);
    assert.equal((await f.provider.getState()).buffering,null);
  });
}

test('Vimeo drops provisional buffering when the first subscription cannot be installed',async()=>{
  const f=fixture();
  f.failNext({registration:true});
  assert.throws(()=>f.provider.subscribe(()=>{}),error=>error===f.failure);
  assert.equal(f.count(),0);
  assert.equal((await f.provider.getState()).buffering,null);
  f.restore();
  const off=f.provider.subscribe(()=>{});
  assert.equal((await f.provider.getState()).buffering,null);
  f.emit('bufferend');
  assert.equal((await f.provider.getState()).buffering,false);
  off();
});
