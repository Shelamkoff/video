import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createRemotePlayback,createRemotePlaybackPlugin} from '../src/remote-playback.js';

function boundary(){
  const listeners=new Map();
  return {addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn)},
    removeEventListener(name,fn){listeners.get(name)?.delete(fn)},
    emit(name,event){for(const fn of listeners.get(name)??[])fn(event)}};
}
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function flush(){for(let i=0;i<8;i++)await Promise.resolve()}
test('standard remote playback reports availability and connection and only cancels its own watch',async()=>{
  let callback,prompts=0;
  const cancels=[], states=[];
  const remote={...boundary(),state:'disconnected',prompt(){prompts++;return Promise.resolve()},watchAvailability(fn){callback=fn;return Promise.resolve(7)},cancelWatchAvailability(id){cancels.push(id);return Promise.resolve()}};
  const media={...boundary(),remote};
  const controller=createRemotePlayback(media);
  const a=controller.subscribe(s=>states.push(s));
  const b=controller.subscribe(()=>{});
  await flush();
  callback(true);
  remote.state='connecting';remote.emit('connecting');
  remote.state='connected';remote.emit('connect');
  assert.deepEqual(states.map(s=>s.state),['disconnected','connecting','connected']);
  assert.equal(controller.getState().available,true);
  assert.equal(Object.isFrozen(states[0]),true);
  await controller.prompt();assert.equal(prompts,1);
  a();assert.deepEqual(cancels,[]);
  b();b();await flush();assert.deepEqual(cancels,[7]);
  callback(false);assert.equal(controller.getState().available,null);
  controller.destroy();controller.destroy();
  await assert.rejects(controller.prompt(),/destroyed/);
});
test('late watch registration is cancelled by exact id after teardown and cannot notify',async()=>{
  const wait=deferred(),cancels=[];let callback,notices=0;
  const remote={...boundary(),state:'disconnected',prompt(){},watchAvailability(fn){callback=fn;return wait.promise},cancelWatchAvailability(id){cancels.push(id)}};
  const controller=createRemotePlayback({...boundary(),remote});
  controller.subscribe(()=>notices++);
  controller.destroy();
  callback(true);wait.resolve(91);await flush();
  assert.equal(notices,0);assert.deepEqual(cancels,[91]);
});
test('unsupported monitoring leaves availability unknown without disabling route picker',async()=>{
  let prompts=0;
  const remote={...boundary(),state:'disconnected',watchAvailability(){return Promise.reject(Error('not supported'))},cancelWatchAvailability(){},prompt(){prompts++}};
  const controller=createRemotePlayback({...boundary(),remote});
  controller.subscribe(()=>{});await flush();
  assert.equal(controller.getState().available,null);
  await controller.prompt();assert.equal(prompts,1);controller.destroy();
});
test('Safari AirPlay fallback observes wireless target and cleans all listeners',async()=>{
  let prompts=0,notices=0;
  const video={...boundary(),webkitCurrentPlaybackTargetIsWireless:false,webkitShowPlaybackTargetPicker(){prompts++}};
  const controller=createRemotePlayback(video);
  controller.subscribe(()=>notices++);
  video.emit('webkitplaybacktargetavailabilitychanged',{availability:'available'});
  video.webkitCurrentPlaybackTargetIsWireless=true;video.emit('webkitcurrentplaybacktargetiswirelesschanged');
  assert.deepEqual(controller.getState(),{mode:'airplay',supported:true,available:true,state:'connected'});
  await controller.prompt();assert.equal(prompts,1);
  controller.destroy();video.emit('webkitcurrentplaybacktargetiswirelesschanged');
  assert.equal(notices,2);
});
test('disabled and unavailable playback cannot prompt or install monitoring',async()=>{
  let watched=0;
  const remote={...boundary(),prompt(){throw Error('must not prompt')},watchAvailability(){watched++},cancelWatchAvailability(){}};
  const controller=createRemotePlayback({...boundary(),remote,disableRemotePlayback:true});
  controller.subscribe(()=>{});assert.equal(watched,0);
  assert.equal(controller.getState().supported,false);
  await assert.rejects(controller.prompt(),/unavailable/);controller.destroy();
  const unsupported=createRemotePlayback(boundary());
  assert.equal(unsupported.getState().mode,null);unsupported.destroy();
});

test('route picker plugin removes its button and ignores late prompt rejection after uninstall',async()=>{
  const wait=deferred(),errors=[],children=[];
  let availability;
  const remote={...boundary(),state:'disconnected',prompt:()=>wait.promise,watchAvailability(fn){availability=fn;return Promise.resolve(7)},cancelWatchAvailability(){}};
  const media={...boundary(),remote};
  const document={createElement(){
    return {...boundary(),setAttribute(){},remove(){const i=children.indexOf(this);if(i>=0)children.splice(i,1)}};
  }};
  const slot={ownerDocument:document,append(button){children.push(button)}};
  const player=createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){}});
  const remove=player.use(createRemotePlaybackPlugin(media,slot,{onError:error=>errors.push(error)}));
  await flush();
  assert.equal(children.length,1);
  availability(false);assert.equal(children[0].hidden,true);
  availability(true);assert.equal(children[0].hidden,false);
  children[0].emit('click');
  remove();assert.equal(children.length,0);
  wait.reject(Error('late prompt error'));await flush();
  assert.deepEqual(errors,[]);
  player.destroy();
});
