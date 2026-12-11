import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createYouTubeProvider} from '../src/youtube.js';

// Own the platform timer boundary; exercise the real adapter's callbacks
// without wall-clock timing or changes to its public options.
function scheduler(t){
  let next=0;
  const active=new Map(),history=[];
  t.mock.method(globalThis,'setInterval',(callback,delay)=>{
    const id=++next;
    active.set(id,callback);history.push({callback,delay});
    return id;
  });
  t.mock.method(globalThis,'clearInterval',id=>active.delete(id));
  return {active,history,tick(){for(const callback of [...active.values()])callback()}};
}
function fixture(t){
  const timers=scheduler(t),cues=[];
  let position=0,reads=0;
  const sdk={
    getPlayerState:()=>2,getCurrentTime(){reads++;return position},
    getDuration:()=>120,getVolume:()=>100,isMuted:()=>false,getPlaybackRate:()=>1,
    playVideo(){},pauseVideo(){},cueVideoById(id){cues.push(id)}
  };
  const provider=createYouTubeProvider(sdk,{pollInterval:100});
  return {provider,sdk,timers,cues,reads:()=>reads,position(value){position=value}};
}
const nextSource={kind:'youtube',src:'newVideo123'};

for(const mode of ['unsubscribe','destroy']){
  test('YouTube discards a poll from a replaced subscription lifetime: '+mode,t=>{
    const f=fixture(t);
    const {provider,sdk,timers}=f;
    let oldCount=0,newCount=0,armed=true,off,nextOff;
    try{
      off=provider.subscribe(()=>oldCount++);
      const read=sdk.getCurrentTime;
      sdk.getCurrentTime=()=>{
        if(armed){
          armed=false;
          if(mode==='unsubscribe')off();else provider.destroy();
          nextOff=provider.subscribe(()=>newCount++);
        }
        return read();
      };
      timers.tick();
      assert.equal(oldCount,0);
      assert.equal(newCount,0);
      assert.equal(timers.active.size,1);
      assert.equal(timers.history.length,2);
      timers.tick();
      assert.equal(newCount,1);
      timers.tick();
      assert.equal(newCount,1);
      off(); // A retired handle cannot stop the replacement timer.
      assert.equal(timers.active.size,1);
      f.position(1);timers.tick();
      assert.equal(newCount,2);
      nextOff();assert.equal(timers.active.size,0);
    }finally{provider.destroy()}
  });
}

test('YouTube a callback from a cleared timer cannot query the SDK or notify replacement observers',t=>{
  const {provider,timers,reads}=fixture(t);
  let oldCount=0,newCount=0;
  try{
    const off=provider.subscribe(()=>oldCount++);
    assert.equal(timers.history[0].delay,100);
    const obsolete=timers.history[0].callback;
    off();
    provider.subscribe(()=>newCount++);
    obsolete();
    assert.equal(reads(),0);
    assert.equal(oldCount,0);assert.equal(newCount,0);
    timers.tick();
    assert.equal(reads(),1);assert.equal(newCount,1);
    provider.destroy();
    obsolete();timers.history[1].callback();
    assert.equal(reads(),1);assert.equal(newCount,1);
    assert.equal(timers.active.size,0);
  }finally{provider.destroy()}
});

test('YouTube discards an observation superseded by a cue during SDK reading',t=>{
  const {provider,sdk,timers,cues}=fixture(t);
  let calls=0,armed=true;
  try{
    provider.subscribe(()=>calls++);
    const read=sdk.getCurrentTime;
    sdk.getCurrentTime=()=>{
      if(armed){armed=false;provider.loadSource(nextSource)}
      return read();
    };
    timers.tick();
    assert.deepEqual(cues,[nextSource.src]);
    assert.equal(calls,0);
    timers.tick();
    assert.equal(calls,1);
    timers.tick();
    assert.equal(calls,1);
  }finally{provider.destroy()}
});

test('YouTube stops delivering an obsolete poll when a subscriber cues new content',t=>{
  const f=fixture(t),{provider,timers,cues}=f;
  let first=0,second=0,armed=true;
  try{
    provider.subscribe(()=>{first++;if(armed){armed=false;provider.loadSource(nextSource)}});
    provider.subscribe(()=>second++);
    timers.tick();
    assert.deepEqual(cues,[nextSource.src]);
    assert.deepEqual([first,second],[1,0]);
    timers.tick();
    assert.deepEqual([first,second],[2,1]);
    timers.tick();
    assert.deepEqual([first,second],[2,1]);
    assert.equal(timers.active.size,1);
  }finally{provider.destroy()}
});

test('YouTube a rejected cue does not invalidate the current observation',t=>{
  const {provider,sdk,timers}=fixture(t),failure=Error('cue rejected');
  let calls=0,armed=true;
  try{
    provider.subscribe(()=>calls++);
    sdk.cueVideoById=()=>{throw failure};
    const read=sdk.getCurrentTime;
    sdk.getCurrentTime=()=>{
      if(armed){
        armed=false;
        assert.throws(()=>provider.loadSource(nextSource),error=>error===failure);
      }
      return read();
    };
    timers.tick();assert.equal(calls,1);
    timers.tick();assert.equal(calls,1);
  }finally{provider.destroy()}
});

test('YouTube retries a failed current poll and reports the recovered observation once',t=>{
  const {provider,sdk,timers}=fixture(t),failure=Error('SDK unavailable');
  let calls=0;
  try{
    provider.subscribe(()=>calls++);
    timers.tick();assert.equal(calls,1);
    const read=sdk.getCurrentTime;
    sdk.getCurrentTime=()=>{throw failure};
    timers.tick();assert.equal(calls,1);
    assert.throws(()=>provider.getState(),error=>error===failure);
    sdk.getCurrentTime=read;
    timers.tick();assert.equal(calls,2);
    timers.tick();assert.equal(calls,2);
  }finally{provider.destroy()}
});

test('YouTube obsolete read failure does not invalidate a replacement polling cache',t=>{
  const {provider,sdk,timers}=fixture(t);
  let old=0,current=0,armed=true,off;
  try{
    off=provider.subscribe(()=>old++);
    const read=sdk.getCurrentTime;
    sdk.getCurrentTime=()=>{
      if(armed){
        armed=false;off();provider.subscribe(()=>current++);
        // A platform callback may be entered synchronously through an SDK
        // host boundary; complete the new observation before the old fails.
        timers.tick();
        throw Error('obsolete SDK read');
      }
      return read();
    };
    timers.tick();
    assert.deepEqual([old,current],[0,1]);
    timers.tick();
    assert.deepEqual([old,current],[0,1]);
  }finally{provider.destroy()}
});
