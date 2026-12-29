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
      if(emitDuringRegistration&&name==='bufferstart')listener();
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
  return {provider:createVimeoProvider(sdk),sdk,failure,
    replayBufferStart(){emitDuringRegistration=true},
    failNext({registration=false,rollback=false}={}){
      reject=true;emitDuringRegistration=registration;emitDuringRollback=rollback;
    },
    restore(){reject=false;emitDuringRegistration=false;emitDuringRollback=false},
    emit(name){for(const listener of [...(listeners.get(name)??[])])listener()},
    count(){return [...listeners.values()].reduce((sum,group)=>sum+group.size,0)}
  };
}

test('Vimeo stops reading display state when the first SDK read closes the adapter',async()=>{
  const reads=[];
  const provider=createVimeoProvider({
    async getFullscreen(){reads.push('fullscreen');provider.destroy();return false},
    async getPictureInPicture(){reads.push('picture in picture');return false}
  });
  await assert.rejects(provider.getDisplayState(),/destroyed/);
  assert.deepEqual(reads,['fullscreen']);
});

test('Vimeo provider cleanup releases state and error observers but leaves host listeners intact',()=>{
  const {provider,sdk,emit,count}=fixture();
  const events=[];
  sdk.on('error',()=>events.push('host'));
  const off=provider.subscribe(()=>events.push('state'));
  const offErrors=provider.subscribeErrors(()=>events.push('error'));
  emit('error');
  provider.destroy();
  provider.destroy();
  emit('error');
  assert.deepEqual(events,['host','state','error','host']);
  assert.equal(count(),1);
  offErrors();off();
  assert.equal(count(),1);
});

test('Vimeo revokes all observers before cleanup and still removes them when the SDK throws',()=>{
  const {provider,sdk,emit,count}=fixture();
  const failure=Error('Vimeo off failed'),off=sdk.off;
  const events=[];
  provider.subscribe(()=>events.push('state'));
  provider.subscribeErrors(()=>events.push('error'));
  sdk.off=(event,listener)=>{
    off(event,listener);
    if(event==='play'){
      emit('error');
      throw failure;
    }
  };
  assert.throws(()=>provider.destroy(),AggregateError);
  assert.deepEqual(events,[]);
  assert.equal(count(),0);
  provider.destroy();
});

test('Vimeo releases a subscription closed during SDK registration and refuses new observers',()=>{
  const f=fixture();
  f.replayBufferStart();
  const off=f.provider.subscribe(()=>f.provider.destroy());
  assert.equal(f.count(),0);
  off();
  assert.throws(()=>f.provider.subscribe(()=>{}),/destroyed/);
  assert.throws(()=>f.provider.subscribeErrors(()=>{}),/destroyed/);
  assert.equal(f.count(),0);
});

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

test('Vimeo failed registration cannot overwrite an existing buffering observation',async()=>{
  const f=fixture();
  const off=f.provider.subscribe(()=>{});
  try{
    f.emit('bufferend');
    f.failNext({registration:true});
    assert.throws(()=>f.provider.subscribe(()=>{}),error=>error===f.failure);
    assert.equal((await f.provider.getState()).buffering,false);
  }finally{off()}
});

test('Vimeo keeps the latest buffering event across successful subscription setup',async()=>{
  const f=fixture();
  f.replayBufferStart();
  const first=f.provider.subscribe(()=>{});
  assert.equal((await f.provider.getState()).buffering,true);
  // The first listener already observes bufferend while the second is still binding.
  const second=f.provider.subscribe(()=>f.emit('bufferend'));
  try{
    assert.equal((await f.provider.getState()).buffering,false);
  }finally{second();first()}
});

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
