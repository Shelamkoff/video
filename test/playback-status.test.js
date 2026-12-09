import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer,UnsupportedOperationError} from '../src/index.js';
import {createNativeProvider} from '../src/native.js';
import {createHlsProvider} from '../src/hls.js';
import {createShakaProvider} from '../src/shaka.js';
import {createYouTubeProvider} from '../src/youtube.js';
import {createVimeoProvider} from '../src/vimeo.js';

function boundary(){
  const listeners=new Map();
  const on=(name,fn)=>{if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn)};
  const off=(name,fn)=>listeners.get(name)?.delete(fn);
  return {on,off,addEventListener:on,removeEventListener:off,emit(name,...args){for(const fn of listeners.get(name)??[])fn(...args)}};
}
function media(){return {...boundary(),paused:true,ended:false,readyState:0,networkState:2,play(){},pause(){}}}
test('native loading and buffering distinguish metadata wait, paused and playable state',async()=>{
  const video=media(), p=createVideoPlayer(createNativeProvider(video));
  assert.equal((await p.getState()).loading,true);
  assert.equal((await p.getState()).buffering,false);
  video.paused=false;
  assert.equal((await p.getState()).buffering,true);
  video.readyState=3;
  const state=await p.getState();
  assert.equal(state.loading,false);assert.equal(state.buffering,false);
  p.destroy();
});

test('native asynchronous errors are frozen, independent and stop after destroy',()=>{
  const video=media(), p=createVideoPlayer(createNativeProvider(video)), errors=[];
  const listener=e=>errors.push(e);
  const a=p.subscribeErrors(listener);p.subscribeErrors(listener);
  video.error={code:3,message:'Decode failed'};video.emit('error');
  assert.equal(errors.length,2);
  assert.deepEqual(errors[0],{provider:'native',code:'3',message:'Decode failed',fatal:true});
  assert.equal(Object.isFrozen(errors[0]),true);
  a();a();video.emit('error');assert.equal(errors.length,3);
  p.destroy();video.emit('error');assert.equal(errors.length,3);
});

test('HLS and Shaka emit their own errors with severity and clean up both boundaries',()=>{
  const video=media(), engine=boundary(), errors=[];
  const hls=createVideoPlayer(createHlsProvider(video,engine));
  hls.subscribeErrors(e=>errors.push(e));
  engine.emit('hlsError','hlsError',{details:'fragLoadError',fatal:false});
  assert.deepEqual(errors[0],{provider:'hls',code:'fragLoadError',message:'fragLoadError',fatal:false});
  hls.destroy();engine.emit('hlsError','hlsError',{fatal:true});
  const shaka=createVideoPlayer(createShakaProvider(video,engine));
  shaka.subscribeErrors(e=>errors.push(e));
  engine.emit('error',{detail:{code:6001,severity:2}});
  assert.equal(errors.length,2);assert.equal(errors[1].provider,'shaka');assert.equal(errors[1].fatal,true);
  shaka.destroy();engine.emit('error',{detail:{code:6002,severity:2}});assert.equal(errors.length,2);
});

test('YouTube reports buffering without inferring paused, unknown custom states stay unknown',async()=>{
  const sdk={getPlayerState:()=>3,getDuration:()=>0,getCurrentTime:()=>0,getVolume:()=>100,isMuted:()=>false,getPlaybackRate:()=>1};
  const youtube=createVideoPlayer(createYouTubeProvider(sdk));
  assert.equal((await youtube.getState()).buffering,true);assert.equal((await youtube.getState()).paused,null);
  assert.equal(youtube.capabilities.errors,false);
  assert.throws(()=>youtube.subscribeErrors(()=>{}),UnsupportedOperationError);
  youtube.destroy();
  const player=createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){}});
  assert.equal((await player.getState()).loading,null);
  assert.equal((await player.getState()).buffering,null);
  player.destroy();
});

test('provider error snapshots normalize missing fields and unknown severity without throwing from event delivery',()=>{
  let notify;
  const p=createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},subscribeErrors(fn){notify=fn;return()=>{}}});
  const errors=[];
  p.subscribeErrors(error=>errors.push(error));
  notify(null);notify('Connection lost');
  const raw={provider:'custom',code:19,message:'Decoder error',fatal:'false'};
  notify(raw);raw.message='changed';
  notify({provider:'',code:'',message:' ',fatal:false});
  assert.deepEqual(errors,[
    {provider:'unknown',code:'error',message:'Video playback error',fatal:null},
    {provider:'unknown',code:'error',message:'Connection lost',fatal:null},
    {provider:'custom',code:'19',message:'Decoder error',fatal:null},
    {provider:'unknown',code:'error',message:'Video playback error',fatal:false}
  ]);
  assert.equal(errors.every(Object.isFrozen),true);
  p.destroy();
  notify(null);assert.equal(errors.length,4);
});


test('streaming errors preserve SDK details, missing values and all severity states',()=>{
  const video=media(), engine=boundary(), errors=[];
  const hls=createVideoPlayer(createHlsProvider(video,engine));
  hls.subscribeErrors(error=>errors.push(error));
  engine.emit('hlsError','hlsError',{type:'networkError',error:new Error('Network failed'),fatal:true});
  engine.emit('hlsError','hlsError',{});
  engine.emit('hlsError');
  assert.deepEqual(errors,[
    {provider:'hls',code:'networkError',message:'Network failed',fatal:true},
    {provider:'hls',code:'error',message:'HLS playback error',fatal:null},
    {provider:'hls',code:'error',message:'HLS playback error',fatal:null}
  ]);
  hls.destroy();
  errors.length=0;
  const shaka=createVideoPlayer(createShakaProvider(video,engine));
  shaka.subscribeErrors(error=>errors.push(error));
  engine.emit('error',{detail:{code:1001,message:'Retryable',severity:1}});
  engine.emit('error',{detail:{severity:9}});
  engine.emit('error');
  assert.deepEqual(errors,[
    {provider:'shaka',code:'1001',message:'Retryable',fatal:false},
    {provider:'shaka',code:'error',message:'Shaka playback error',fatal:null},
    {provider:'shaka',code:'error',message:'Shaka playback error',fatal:null}
  ]);
  shaka.destroy();
});

for(const [kind,createProvider] of [['HLS',createHlsProvider],['Shaka',createShakaProvider]]){
  test(kind+' rolls back the native error subscription when SDK registration fails',()=>{
    const video=media(), engine=boundary();
    const failure=new Error('SDK registration failed');
    let installed=0,removed=0;
    const add=video.addEventListener,remove=video.removeEventListener;
    video.addEventListener=(...args)=>{installed++;add(...args)};
    video.removeEventListener=(...args)=>{removed++;remove(...args)};
    if(kind==='HLS')engine.on=()=>{throw failure};
    else engine.addEventListener=()=>{throw failure};
    const provider=createProvider(video,engine);
    assert.throws(()=>provider.subscribeErrors(()=>{}),error=>error===failure);
    assert.equal(installed,1);
    assert.equal(removed,1);
    video.removeEventListener=(...args)=>{remove(...args);throw new Error('native cleanup failed')};
    assert.throws(()=>provider.subscribeErrors(()=>{}),error=>
      error instanceof AggregateError&&error.errors[0]===failure&&error.errors[1].message==='native cleanup failed');
  });

  test(kind+' attempts both boundaries even if error subscription cleanup fails',()=>{
    const video=media(), engine=boundary();
    const nativeRemove=video.removeEventListener;
    const engineRemove=kind==='HLS'?engine.off:engine.removeEventListener;
    let nativeRemoved=0,engineRemoved=0;
    const provider=createProvider(video,engine);
    const off=provider.subscribeErrors(()=>{});
    video.removeEventListener=(...args)=>{nativeRemoved++;nativeRemove(...args);throw new Error('native cleanup failed')};
    const removeEngine=(...args)=>{engineRemoved++;engineRemove(...args);throw new Error('SDK cleanup failed')};
    if(kind==='HLS')engine.off=removeEngine;
    else engine.removeEventListener=removeEngine;
    assert.throws(off,error=>error instanceof AggregateError&&error.errors.length===2);
    assert.equal(nativeRemoved,1);
    assert.equal(engineRemoved,1);
  });

  test(kind+' rolls back failed SDK state observation registration',()=>{
    const video=media(), engine=boundary();
    const add=kind==='HLS'?engine.on:engine.addEventListener;
    const remove=kind==='HLS'?engine.off:engine.removeEventListener;
    const failure=new Error('state registration failed');
    const events=[];
    const failAdd=(name,fn)=>{add(name,fn);throw failure};
    const trackRemove=(name,fn)=>{events.push(name);remove(name,fn)};
    if(kind==='HLS'){engine.on=failAdd;engine.off=trackRemove}
    else{engine.addEventListener=failAdd;engine.removeEventListener=trackRemove}
    const provider=createProvider(video,engine);
    let count=0;
    assert.throws(()=>provider.subscribe(()=>count++),error=>error===failure);
    assert.equal(events.length,1);
    engine.emit(events[0]);
    video.emit('timeupdate');
    assert.equal(count,0);
  });
}

function errorTarget({failAdd=false,failRemove=false}={}){
  const retained=new Set(),calls=[];
  const registration=new Error('registration failed'),cleanup=new Error('cleanup failed');
  const on=(event,handler)=>{
    calls.push(['add',event]);retained.add(handler);
    if(failAdd)throw registration;
  };
  const off=(event,handler)=>{
    calls.push(['remove',event]);
    if(failRemove)throw cleanup;
    retained.delete(handler);
  };
  return {on,off,addEventListener:on,removeEventListener:off,retained,calls,registration,cleanup,
    emit(...args){for(const handler of [...retained])handler(...args)}};
}
function errorFixture(kind,video,engine){
  if(kind==='Native')return createNativeProvider(video);
  if(kind==='HLS')return createHlsProvider(video,engine);
  if(kind==='Shaka')return createShakaProvider(video,engine);
  return createVimeoProvider(engine);
}
const errorArgs={
  Native:[],HLS:['hlsError',{details:'failed',fatal:true}],
  Shaka:[{detail:{code:6001,severity:2}}],Vimeo:[{name:'PlaybackError',message:'failed'}]
};

for(const kind of ['Native','HLS','Shaka','Vimeo']){
  test(kind+' error registration rolls back the attempted foreign handler and disables late delivery',()=>{
    for(const failRemove of [false,true]){
      const native=errorTarget({failAdd:kind==='Native',failRemove:kind==='Native'&&failRemove});
      const sdk=errorTarget({failAdd:kind!=='Native',failRemove});
      const video={...media(),...native,error:{code:3,message:'failed'}};
      const provider=errorFixture(kind,video,sdk),errors=[];
      const failed=kind==='Native'?native:sdk;
      assert.throws(()=>provider.subscribeErrors(error=>errors.push(error)),error=>{
        if(!failRemove)return error===failed.registration;
        return error instanceof AggregateError&&error.errors.includes(failed.registration)&&error.errors.includes(failed.cleanup);
      });
      assert.deepEqual(failed.calls.map(call=>call[0]),['add','remove']);
      assert.equal(native.retained.size,kind==='Native'&&failRemove?1:0);
      assert.equal(sdk.retained.size,kind!=='Native'&&failRemove?1:0);
      native.emit();sdk.emit(...errorArgs[kind]);
      assert.deepEqual(errors,[]);
    }
  });

  test(kind+' error cleanup silences retained callbacks and remains one-shot after failure',()=>{
    const native=errorTarget({failRemove:true}),sdk=errorTarget({failRemove:true});
    const video={...media(),...native,error:{code:3,message:'failed'}};
    const provider=errorFixture(kind,video,sdk),errors=[];
    const off=provider.subscribeErrors(error=>errors.push(error));
    if(kind!=='Vimeo')native.emit();
    if(kind!=='Native')sdk.emit(...errorArgs[kind]);
    const expected=kind==='Native'||kind==='Vimeo'?1:2;
    assert.equal(errors.length,expected);
    assert.throws(off,error=>error instanceof AggregateError&&error.errors.length===expected);
    off();
    native.emit();sdk.emit(...errorArgs[kind]);
    assert.equal(errors.length,expected);
    assert.equal(native.calls.filter(call=>call[0]==='remove').length,kind==='Vimeo'?0:1);
    assert.equal(sdk.calls.filter(call=>call[0]==='remove').length,kind==='Native'?0:1);
  });
}

test('streaming error rollback attempts the SDK and native boundary even when both retain their handlers',()=>{
  for(const kind of ['HLS','Shaka']){
    const native=errorTarget({failRemove:true}),sdk=errorTarget({failAdd:true,failRemove:true});
    const video={...media(),...native,error:{code:3,message:'failed'}};
    const errors=[],provider=errorFixture(kind,video,sdk);
    assert.throws(()=>provider.subscribeErrors(error=>errors.push(error)),error=>
      error instanceof AggregateError&&error.errors.length===3&&
      error.errors[0]===sdk.registration&&error.errors.includes(native.cleanup)&&error.errors.includes(sdk.cleanup));
    native.emit();sdk.emit(...errorArgs[kind]);
    assert.deepEqual(errors,[]);
    assert.equal(native.calls.filter(call=>call[0]==='remove').length,1);
    assert.equal(sdk.calls.filter(call=>call[0]==='remove').length,1);
  }
});

test('native error observation checks subscription lifetime after reading the error',()=>{
  const video=media(),provider=createNativeProvider(video),errors=[];
  const off=provider.subscribeErrors(error=>errors.push(error));
  Object.defineProperty(video,'error',{get(){off();return {code:3,message:'late'}}});
  video.emit('error');
  assert.deepEqual(errors,[]);
});
