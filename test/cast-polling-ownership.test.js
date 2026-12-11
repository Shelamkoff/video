import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCastProvider} from '../src/cast.js';

function scheduler(t){
  let next=0,failure=null;
  const active=new Map(),history=[];
  t.mock.method(globalThis,'setInterval',(callback,delay)=>{
    if(failure){const error=failure;failure=null;throw error}
    const id=++next;
    active.set(id,callback);history.push({callback,delay});
    return id;
  });
  t.mock.method(globalThis,'clearInterval',id=>active.delete(id));
  return {active,history,tick(){for(const callback of [...active.values()])callback()},
    failNext(error){failure=error}};
}
function deferred(){
  let resolve,reject;
  const promise=new Promise((a,b)=>{resolve=a;reject=b});
  return {promise,resolve,reject};
}
function fixture(t){
  const timers=scheduler(t),loads=[],wait=deferred();
  let position=18,reads=0;
  const media={
    playerState:'PAUSED',media:{duration:120,streamType:'BUFFERED'},playbackRate:1,
    getEstimatedTime(){reads++;return position},play(){},pause(){},seek(){}
  };
  const session={
    getSessionState:()=> 'SESSION_STARTED',getMediaSession:()=>media,
    getVolume:()=>.8,isMute:()=>false,loadMedia(request){loads.push(request);return wait.promise},
    setVolume(){},setMute(){}
  };
  class MediaInfo{constructor(url,mime){this.contentId=url;this.contentType=mime}}
  class LoadRequest{constructor(info){this.media=info;this.autoplay=true}}
  const api={MediaInfo,LoadRequest,PlayRequest:class{},PauseRequest:class{},SeekRequest:class{}};
  const provider=createCastProvider(session,api,{pollInterval:100,contentType:()=> 'video/mp4'});
  return {provider,timers,media,session,loads,wait,reads:()=>reads,position(value){position=value}};
}
const nextSource={kind:'cast',src:'https://cdn.example/next.mp4'};

test('Cast discards a poll from a replaced subscription lifetime',t=>{
  const f=fixture(t),{provider,media,timers}=f;
  let old=0,current=0,armed=true,off,nextOff;
  try{
    off=provider.subscribe(()=>old++);
    const read=media.getEstimatedTime;
    media.getEstimatedTime=()=>{
      if(armed){armed=false;off();nextOff=provider.subscribe(()=>current++)}
      return read();
    };
    timers.tick();
    assert.deepEqual([old,current],[0,0]);
    assert.equal(timers.active.size,1);
    assert.equal(timers.history.length,2);
    timers.tick();assert.deepEqual([old,current],[0,1]);
    timers.tick();assert.deepEqual([old,current],[0,1]);
    off();assert.equal(timers.active.size,1);
    f.position(19);timers.tick();assert.equal(current,2);
    nextOff();assert.equal(timers.active.size,0);
  }finally{provider.destroy()}
});

test('Cast a retired timer cannot query the receiver or notify replacement observers',t=>{
  const {provider,timers,reads}=fixture(t);
  let old=0,current=0;
  try{
    const off=provider.subscribe(()=>old++);
    const obsolete=timers.history[0].callback;
    assert.equal(timers.history[0].delay,100);
    off();provider.subscribe(()=>current++);
    obsolete();
    assert.equal(reads(),0);assert.deepEqual([old,current],[0,0]);
    timers.tick();assert.equal(reads(),1);assert.equal(current,1);
    provider.destroy();
    obsolete();timers.history[1].callback();
    assert.equal(reads(),1);assert.equal(current,1);
    assert.equal(timers.active.size,0);
    assert.throws(()=>provider.subscribe(()=>{}),/destroyed/);
  }finally{provider.destroy()}
});

test('Cast an obsolete failed poll cannot invalidate the replacement polling cache',t=>{
  const {provider,media,timers}=fixture(t);
  let old=0,current=0,armed=true,off;
  try{
    off=provider.subscribe(()=>old++);
    const read=media.getEstimatedTime;
    media.getEstimatedTime=()=>{
      if(armed){
        armed=false;off();provider.subscribe(()=>current++);
        timers.tick();
        throw Error('obsolete receiver observation');
      }
      return read();
    };
    timers.tick();assert.deepEqual([old,current],[0,1]);
    timers.tick();assert.deepEqual([old,current],[0,1]);
  }finally{provider.destroy()}
});

test('Cast discards a polling observation superseded by an admitted source load',async t=>{
  const {provider,media,timers,loads,wait}=fixture(t);
  let calls=0,armed=true,pending;
  try{
    provider.subscribe(()=>calls++);
    const read=media.getEstimatedTime;
    media.getEstimatedTime=()=>{
      if(armed){armed=false;pending=provider.loadSource(nextSource)}
      return read();
    };
    timers.tick();
    assert.equal(loads.length,1);
    assert.equal(loads[0].autoplay,false);
    assert.equal(calls,0);
    assert.equal(provider.getState().loading,true);
    timers.tick();assert.equal(calls,1);
    timers.tick();assert.equal(calls,1);
    wait.resolve();await pending;
    assert.equal(provider.getState().loading,false);
    timers.tick();assert.equal(calls,2);
  }finally{wait.resolve();await pending;provider.destroy()}
});

test('Cast stops delivering an old observation when a subscriber admits another source',async t=>{
  const {provider,timers,loads,wait}=fixture(t);
  let first=0,second=0,armed=true,pending;
  try{
    provider.subscribe(()=>{first++;if(armed){armed=false;pending=provider.loadSource(nextSource)}});
    provider.subscribe(()=>second++);
    timers.tick();assert.equal(loads.length,1);
    assert.deepEqual([first,second],[1,0]);
    timers.tick();assert.deepEqual([first,second],[2,1]);
    timers.tick();assert.deepEqual([first,second],[2,1]);
    wait.resolve();await pending;
    timers.tick();assert.deepEqual([first,second],[3,2]);
    assert.equal(timers.active.size,1);
  }finally{wait.resolve();await pending;provider.destroy()}
});

test('Cast rejected source validation does not invalidate a current observation',async t=>{
  const {provider,media,timers,loads}=fixture(t);
  let calls=0,armed=true,rejected;
  try{
    provider.subscribe(()=>calls++);
    const read=media.getEstimatedTime;
    media.getEstimatedTime=()=>{
      if(armed){
        armed=false;
        rejected=assert.rejects(provider.loadSource({kind:'native',src:'/wrong.mp4'}),TypeError);
      }
      return read();
    };
    timers.tick();await rejected;
    assert.equal(calls,1);assert.deepEqual(loads,[]);
    timers.tick();assert.equal(calls,1);
  }finally{provider.destroy()}
});

test('Cast recovers once after a current receiver observation fails',t=>{
  const {provider,media,timers}=fixture(t),failure=Error('receiver unavailable');
  let calls=0;
  try{
    provider.subscribe(()=>calls++);
    timers.tick();assert.equal(calls,1);
    const read=media.getEstimatedTime;
    media.getEstimatedTime=()=>{throw failure};
    timers.tick();assert.equal(calls,1);
    assert.throws(()=>provider.getState(),error=>error===failure);
    media.getEstimatedTime=read;
    timers.tick();assert.equal(calls,2);
    timers.tick();assert.equal(calls,2);
  }finally{provider.destroy()}
});

test('Cast retries timer registration after a platform failure',t=>{
  const {provider,timers}=fixture(t),failure=Error('timer unavailable');
  let old=0,current=0;
  try{
    timers.failNext(failure);
    assert.throws(()=>provider.subscribe(()=>old++),error=>error===failure);
    assert.equal(timers.active.size,0);
    provider.subscribe(()=>current++);
    timers.tick();assert.deepEqual([old,current],[0,1]);
    assert.equal(timers.active.size,1);
  }finally{provider.destroy()}
});

test('Cast destroying during notification revokes remaining delivery without terminating the receiver',t=>{
  const {provider,timers,session}=fixture(t);
  let first=0,second=0;
  provider.subscribe(()=>{first++;provider.destroy()});
  provider.subscribe(()=>second++);
  timers.tick();assert.deepEqual([first,second],[1,0]);
  assert.equal(timers.active.size,0);
  assert.equal(session.getSessionState(),'SESSION_STARTED');
});
