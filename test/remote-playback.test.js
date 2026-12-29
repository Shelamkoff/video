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
test('AirPlay honors a present disable attribute on media without the reflected property',async()=>{
  let disabled=true,prompts=0;
  const media={...boundary(),hasAttribute:name=>disabled&&name==='disableremoteplayback',
    webkitShowPlaybackTargetPicker(){prompts++}};
  const controller=createRemotePlayback(media);
  try{
    assert.equal(controller.getState().supported,false);
    await assert.rejects(controller.prompt(),/unavailable/);
    disabled=false;
    await controller.prompt();
    assert.equal(prompts,1);
  }finally{controller.destroy()}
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

function policyFixture(initiallyDisabled=false,airplay=false){
  const watches=new Map(),observers=new Set(),cancelled=[];
  let disabled=initiallyDisabled,next=0;
  const remote={...boundary(),state:'disconnected',prompt(){},
    watchAvailability(callback){const id=++next;watches.set(id,callback);return Promise.resolve(id)},
    cancelWatchAvailability(id){
      cancelled.push(id);
      if(!watches.delete(id))return Promise.reject(Object.assign(new Error('Already cleared'),{name:'NotFoundError'}));
      return Promise.resolve();
    }};
  class Observer{
    constructor(callback){this.callback=callback}
    observe(target,options){
      assert.equal(target,video);
      assert.deepEqual(options.attributeFilter,airplay?['disableremoteplayback','x-webkit-airplay']:['disableremoteplayback']);
      observers.add(this);
    }
    disconnect(){observers.delete(this)}
  }
  const video={...boundary(),...(airplay?{webkitShowPlaybackTargetPicker(){}}:{remote}),ownerDocument:{defaultView:{MutationObserver:Observer}},
    get disableRemotePlayback(){return disabled}};
  return {video,watches,observers,cancelled,
    setDisabled(value){disabled=value;if(value)watches.clear()},
    deliver(){for(const observer of [...observers])observer.callback([{attributeName:'disableremoteplayback'}])},
    publish(value){for(const callback of [...watches.values()])callback(value)},
    registrations:()=>next};
}

test('standard remote availability watches recover on host policy changes while subscribed',async()=>{
  const f=policyFixture(),states=[],errors=[],controller=createRemotePlayback(f.video,{onError:error=>errors.push(error)});
  const off=controller.subscribe(state=>states.push(state));
  const other=controller.subscribe(()=>{});
  try{
    await flush();assert.equal(f.watches.size,1);
    const stale=[...f.watches.values()][0];
    f.publish(false);assert.equal(controller.getState().available,false);
    f.setDisabled(true);f.deliver();await flush();
    assert.equal(controller.getState().supported,false);
    assert.equal(states.at(-1).supported,false);
    await assert.rejects(controller.prompt(),/unavailable/);
    f.setDisabled(false);f.deliver();await flush();
    assert.equal(f.watches.size,1);
    assert.equal(controller.getState().available,null);
    stale(true);assert.equal(controller.getState().available,null);
    f.publish(true);assert.equal(states.at(-1).available,true);

    // Attribute notifications can coalesce a disable and re-enable within one turn.
    f.setDisabled(true);f.setDisabled(false);f.deliver();await flush();
    assert.equal(f.watches.size,1);assert.equal(f.registrations(),3);
    other();assert.equal(f.watches.size,1);
    off();await flush();
    assert.equal(f.watches.size,0);assert.equal(f.observers.size,0);
    assert.deepEqual(errors,[]);
  }finally{controller.destroy()}
});

for(const airplay of [false,true])test((airplay?'AirPlay':'standard remote')+' picker mounted while disabled becomes visible after policy re-enable',async()=>{
  const f=policyFixture(true,airplay),children=[];
  const document={createElement(){
    return {...boundary(),setAttribute(){},remove(){children.splice(children.indexOf(this),1)}};
  }};
  const slot={ownerDocument:document,append(button){children.push(button)}};
  const player=createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){}});
  try{
    player.use(createRemotePlaybackPlugin(f.video,slot));
    assert.equal(children.length,1);assert.equal(children[0].hidden,true);assert.equal(f.watches.size,0);
    f.setDisabled(false);f.deliver();await flush();
    f.publish(true);assert.equal(children[0].hidden,false);assert.equal(f.watches.size,airplay?0:1);
    f.setDisabled(true);f.deliver();await flush();
    assert.equal(children[0].hidden,true);
  }finally{player.destroy()}
  await flush();assert.equal(children.length,0);assert.equal(f.watches.size,0);assert.equal(f.observers.size,0);
});

test('AirPlay respects the host policy and starts fresh after a disabled interval',async()=>{
  const f=policyFixture(false,true),states=[];
  let policy=null,prompts=0;
  f.video.getAttribute=name=>name==='x-webkit-airplay'?policy:null;
  f.video.webkitShowPlaybackTargetPicker=()=>{prompts++};
  const controller=createRemotePlayback(f.video),off=controller.subscribe(state=>states.push(state));
  const available=value=>f.video.emit('webkitplaybacktargetavailabilitychanged',{availability:value});
  try{
    available('available');
    assert.equal(states.at(-1).available,true);
    policy='DENY';
    await assert.rejects(controller.prompt(),/unavailable/);
    f.deliver();
    assert.equal(states.at(-1).supported,false);
    const count=states.length;
    available('available');
    assert.equal(states.length,count);
    policy=null;f.deliver();
    assert.equal(states.at(-1).supported,true);
    assert.equal(states.at(-1).available,null);
    available('not-available');
    assert.equal(states.at(-1).available,false);
    available('available');await controller.prompt();
    assert.equal(prompts,1);
    off();assert.equal(f.observers.size,0);
    const final=states.length;
    available('not-available');f.deliver();
    assert.equal(states.length,final);
  }finally{controller.destroy()}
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


test('remote playback validates input and tolerates unknown SDK observations',async()=>{
  for(const video of [null,{}])assert.throws(()=>createRemotePlayback(video),TypeError);
  assert.throws(()=>createRemotePlayback(boundary(),{onError:null}),TypeError);
  const remote={...boundary(),state:'unexpected',prompt(){}};
  const media={...boundary(),remote};
  const controller=createRemotePlayback(media);
  assert.deepEqual(controller.getState(),{mode:'remote',supported:true,available:null,state:null});
  assert.throws(()=>controller.subscribe(null),TypeError);
  const off=controller.subscribe(()=>{});
  remote.state='disconnected';remote.emit('disconnect');
  assert.equal(controller.getState().state,'disconnected');
  media.disableRemotePlayback=true;
  assert.equal(controller.getState().supported,false);
  await assert.rejects(controller.prompt(),/unavailable/);
  off();controller.destroy();
  assert.throws(()=>controller.getState(),/destroyed/);
  assert.throws(()=>controller.subscribe(()=>{}),/destroyed/);
});

test('remote availability registration failure leaves the route picker usable',async()=>{
  let prompts=0;
  const remote={...boundary(),state:'disconnected',prompt(){prompts++},watchAvailability(){throw Error('registration failed')},cancelWatchAvailability(){}};
  const controller=createRemotePlayback({...boundary(),remote});
  const off=controller.subscribe(()=>{});
  assert.equal(controller.getState().available,null);
  await controller.prompt();assert.equal(prompts,1);
  off();controller.destroy();
});

test('remote observers and cancellation failures are isolated from other subscribers',async()=>{
  for(const asynchronous of [false,true]){
    const failure=new Error('cancel failed'),observerFailure=new Error('observer failed');
    let availability,received=0;
    const errors=[];
    const remote={...boundary(),state:'disconnected',prompt(){},watchAvailability(fn){availability=fn;return Promise.resolve(0)},cancelWatchAvailability(id){assert.equal(id,0);if(asynchronous)return Promise.reject(failure);throw failure}};
    const controller=createRemotePlayback({...boundary(),remote},{onError(error){errors.push(error);throw Error('report failed')}});
    controller.subscribe(()=>{throw observerFailure});
    controller.subscribe(()=>{received++});
    await flush();
    availability('unknown');
    assert.equal(controller.getState().available,null);
    assert.equal(received,1);
    controller.destroy();await flush();
    assert.deepEqual(errors,[observerFailure,failure]);
    availability(true);assert.equal(received,1);
  }
});

test('AirPlay reports unavailable, unknown and disconnected states separately',()=>{
  const video={...boundary(),webkitShowPlaybackTargetPicker(){}};
  const controller=createRemotePlayback(video);
  const states=[];
  const off=controller.subscribe(state=>states.push(state));
  video.emit('webkitplaybacktargetavailabilitychanged',{availability:'not-available'});
  video.emit('webkitplaybacktargetavailabilitychanged',{availability:'unexpected'});
  assert.deepEqual(states.map(s=>s.available),[false,null]);
  assert.equal(states[0].state,'disconnected');
  off();video.emit('webkitplaybacktargetavailabilitychanged',{availability:'available'});
  assert.equal(states.length,2);
  assert.equal(controller.getState().available,null);
  controller.destroy();
});

test('remote route button reports non-cancellation errors and reflects connection state',async()=>{
  const children=[],errors=[];
  let failure=Object.assign(new Error('denied'),{name:'NotAllowedError'});
  const remote={...boundary(),state:'disconnected',prompt(){return Promise.reject(failure)}};
  const document={createElement(){
    const attributes={};
    return {...boundary(),attributes,setAttribute(name,value){attributes[name]=value},remove(){children.splice(children.indexOf(this),1)}};
  }};
  const slot={ownerDocument:document,append(button){children.push(button)}};
  const player=createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){}});
  const remove=player.use(createRemotePlaybackPlugin({...boundary(),remote},slot,{onError(error){errors.push(error);throw Error('observer failure')}}));
  const button=children[0];
  assert.equal(button.attributes['aria-label'],'Remote playback');
  remote.state='connecting';remote.emit('connecting');
  assert.equal(button.disabled,true);
  remote.state='connected';remote.emit('connect');
  assert.equal(button.disabled,false);
  assert.equal(button.attributes['aria-pressed'],'true');
  button.emit('click');await flush();assert.deepEqual(errors,[]);
  failure=Object.assign(new Error('cancelled'),{name:'AbortError'});
  button.emit('click');await flush();assert.deepEqual(errors,[]);
  failure=new Error('route failed');
  button.emit('click');await flush();assert.deepEqual(errors,[failure]);
  remove();assert.equal(children.length,0);
  player.use(createRemotePlaybackPlugin(boundary(),slot));
  assert.equal(children.length,0);
  player.destroy();
});

test('remote and AirPlay listener registration failures roll back partially installed handlers',async()=>{
  for(const mode of ['remote','airplay']){
    const failure=Error('partial registration failed'),installed=[],removed=[],handlers=new Map();
    let fail=true;
    const target={
      addEventListener(name,fn){
        installed.push(name);handlers.set(name,fn);
        if(fail&&installed.length===2)throw failure;
      },
      removeEventListener(name,fn){removed.push(name);if(handlers.get(name)===fn)handlers.delete(name)}
    };
    const remote={...target,state:'disconnected',prompt(){}};
    const video=mode==='remote'?{...boundary(),remote}:{...target,webkitShowPlaybackTargetPicker(){}};
    const controller=createRemotePlayback(video),states=[];
    assert.throws(()=>controller.subscribe(state=>states.push(state)),error=>error===failure);
    assert.deepEqual(removed,installed);assert.equal(handlers.size,0);
    fail=false;
    const off=controller.subscribe(state=>states.push(state));
    assert.equal(handlers.size,mode==='remote'?3:2);
    off();assert.equal(handlers.size,0);
    assert.deepEqual(states,[]);
    controller.destroy();
  }
});

test('a failed availability watch invalidates its provisional observations but preserves route selection',async()=>{
  for(const asynchronous of [false,true]){
    const hold=deferred(),states=[],cancels=[];
    let callback,prompts=0;
    const remote={...boundary(),state:'disconnected',prompt(){prompts++},
      watchAvailability(fn){
        callback=fn;fn(true);
        if(!asynchronous)throw Error('registration failed');
        return hold.promise;
      },cancelWatchAvailability(id){cancels.push(id)}};
    const controller=createRemotePlayback({...boundary(),remote});
    const off=controller.subscribe(state=>states.push(state));
    if(asynchronous){assert.equal(controller.getState().available,true);hold.reject(Error('registration failed'))}
    await flush();
    assert.equal(controller.getState().available,null);
    assert.deepEqual(states.map(value=>value.available),[true,null]);
    callback(false);callback(true);
    assert.equal(states.length,2);
    remote.state='connected';remote.emit('connect');
    assert.equal(states.at(-1).state,'connected');assert.equal(states.at(-1).available,null);
    await controller.prompt();assert.equal(prompts,1);
    off();assert.deepEqual(cancels,[]);controller.destroy();
  }
});

test('nested route updates never deliver the obsolete snapshot after the new state',async()=>{
  let callback;
  const remote={...boundary(),state:'disconnected',prompt(){},watchAvailability(fn){callback=fn;return Promise.resolve(7)},cancelWatchAvailability(){}};
  const controller=createRemotePlayback({...boundary(),remote}),seen=[];
  controller.subscribe(state=>{if(state.available===true)callback(false)});
  controller.subscribe(state=>seen.push(state.available));
  await flush();callback(true);
  assert.deepEqual(seen,[false]);assert.equal(controller.getState().available,false);
  controller.destroy();
});

test('destruction during remote event registration prevents further registrations or availability watches',()=>{
  let controller,watchCalls=0,notices=0;
  const handlers=new Map(),installed=[],removed=[];
  const remote={state:'connecting',prompt(){},watchAvailability(){watchCalls++;return Promise.resolve(4)},cancelWatchAvailability(){},
    addEventListener(name,fn){handlers.set(name,fn);installed.push(name);fn()},
    removeEventListener(name,fn){if(handlers.get(name)===fn)handlers.delete(name);removed.push(name)}};
  controller=createRemotePlayback({...boundary(),remote});
  const off=controller.subscribe(()=>{notices++;controller.destroy()});
  assert.equal(notices,1);assert.deepEqual(installed,['connecting']);assert.deepEqual(removed,installed);
  assert.equal(handlers.size,0);assert.equal(watchCalls,0);
  off();
});

test('destroy during route registration releases handlers even if the target stores them after notifying',()=>{
  for(const mode of ['remote','airplay']){
    const handlers=new Map();
    const target={
      addEventListener(name,fn){fn({availability:'available'});handlers.set(name,fn)},
      removeEventListener(name,fn){if(handlers.get(name)===fn)handlers.delete(name)}
    };
    const video=mode==='remote'?{...boundary(),remote:{...target,prompt(){}}}:{...target,webkitShowPlaybackTargetPicker(){}};
    const controller=createRemotePlayback(video);
    controller.subscribe(()=>controller.destroy());
    assert.equal(handlers.size,0,mode);
  }
});

test('a route event raised while reading state supersedes the older observation',()=>{
  let transition=false;
  const remote={...boundary(),state:'connecting',prompt(){}};
  const media={...boundary(),remote,get disableRemotePlayback(){
    if(transition){
      transition=false;
      remote.state='connected';
      remote.emit('connect');
    }
    return false;
  }};
  const controller=createRemotePlayback(media),states=[];
  controller.subscribe(value=>states.push(value.state));
  transition=true;
  remote.emit('connecting');
  assert.deepEqual(states,['connected']);
  controller.destroy();
});

test('route state exposes only the value that passed validation',()=>{
  let state='connected';
  const remote={...boundary(),prompt(){},get state(){
    const value=state;
    state='unknown';
    return value;
  }};
  const controller=createRemotePlayback({...boundary(),remote});
  assert.equal(controller.getState().state,'connected');
  assert.equal(controller.getState().state,null);
  controller.destroy();
});

test('destroying a route controller during admission prevents monitoring and prompting',async()=>{
  for(const operation of ['subscribe','prompt']){
    const calls=[];
    const remote={prompt(){calls.push('prompt')},addEventListener(name){calls.push(name)},removeEventListener(){}};
    const controller=createRemotePlayback({...boundary(),remote,get disableRemotePlayback(){
      controller.destroy();
      return false;
    }});
    if(operation==='subscribe')controller.subscribe(()=>{});
    else await assert.rejects(controller.prompt(),/destroyed/);
    assert.deepEqual(calls,[]);
  }
});
