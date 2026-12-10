import {test} from 'node:test';
import assert from 'node:assert/strict';
import {waitForVideoReady} from '../src/recovery.js';

function fixture(){
  let state={duration:100,currentTime:0,paused:true,ended:false,live:false,loading:false};
  const listeners=new Set(),controller=new AbortController();
  let release,started;
  const range=new Promise(resolve=>{release=resolve});
  const reading=new Promise(resolve=>{started=resolve});
  const timeline={buffered:[],seekable:[[0,100]]};
  const player={sourceRevision:0,capabilities:{seek:true,timeline:true},
    getState:()=>state,getTimeline(){started();return range},
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)}};
  return {player,controller,reading,release:()=>release(timeline),
    update(patch){state={...state,...patch};for(const fn of [...listeners])fn()},
    subscriptions:()=>listeners.size};
}

for(const change of [{duration:20},{duration:Infinity,live:true}]){
  test('raw readiness refuses a saved position invalidated during timeline observation: '+JSON.stringify(change),async()=>{
    const f=fixture();
    const pending=waitForVideoReady(f.player,{timeoutMs:1000,signal:f.controller.signal,position:30});
    try{
      await f.reading;
      f.update(change);f.release();
      await assert.rejects(pending,RangeError);
      assert.equal(f.subscriptions(),0);
    }finally{f.controller.abort();await pending.catch(()=>{})}
  });
}

test('raw readiness waits for current metadata after a range read outlives loading',async()=>{
  const f=fixture();
  const pending=waitForVideoReady(f.player,{timeoutMs:1000,signal:f.controller.signal,position:30});
  let settled=false;
  void pending.then(()=>{settled=true},()=>{settled=true});
  try{
    await f.reading;
    f.update({duration:0,loading:true});f.release();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(settled,false);
    assert.equal(f.subscriptions(),1);
    f.update({duration:80,loading:false});
    assert.equal((await pending).duration,80);
    assert.equal(f.subscriptions(),0);
  }finally{f.controller.abort();await pending.catch(()=>{})}
});

test('raw readiness returns the current valid state after observing the timeline',async()=>{
  const f=fixture();
  const pending=waitForVideoReady(f.player,{timeoutMs:1000,signal:f.controller.signal,position:30});
  try{
    await f.reading;
    f.update({duration:80,currentTime:3});f.release();
    const ready=await pending;
    assert.equal(ready.duration,80);
    assert.equal(ready.currentTime,3);
    assert.equal(f.subscriptions(),0);
  }finally{f.controller.abort();await pending.catch(()=>{})}
});

test('raw readiness does not settle after the source changes during final state observation',async()=>{
  const f=fixture();
  const read=f.player.getState;
  let reads=0,started,release;
  const reading=new Promise(resolve=>{started=resolve});
  const fresh=new Promise(resolve=>{release=resolve});
  f.player.getState=()=>{
    if(++reads===1)return read();
    started();return fresh;
  };
  const pending=waitForVideoReady(f.player,{timeoutMs:1000,signal:f.controller.signal,position:30});
  const outcome=pending.then(value=>({value}),error=>({error}));
  try{
    await f.reading;f.release();
    const stage=await Promise.race([reading.then(()=> 'reading'),outcome.then(()=> 'settled')]);
    assert.equal(stage,'reading');
    f.player.sourceRevision++;
    release(read());
    assert.match((await outcome).error?.message??'',/source changed/);
    assert.equal(f.subscriptions(),0);
  }finally{f.controller.abort();release(read());await outcome}
});
