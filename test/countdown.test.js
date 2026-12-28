import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createNextItemCountdown} from '../src/countdown.js';

function context(){
  const controller=new AbortController();
  return {controller,value:{sourceRevision:4,signal:controller.signal,next:{id:'b',title:'Episode 2'}}};
}

test('countdown uses a monotonic deadline rather than counting timer callbacks',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let time=100;
  const countdown=createNextItemCountdown({delayMs:2500,now:()=>time}),r=context(),states=[];
  countdown.subscribe(state=>states.push(state));
  const pending=countdown.wait(r.value);
  r.value.next.title='changed';
  assert.equal(countdown.getState().remainingSeconds,3);
  assert.equal(countdown.getState().next.title,'Episode 2');
  assert.equal(Object.isFrozen(countdown.getState().next),true);
  time=600;t.mock.timers.tick(500);
  assert.equal(countdown.getState().remainingSeconds,2);
  // A throttled/background tab delivers a timer after the deadline.
  time=4100;t.mock.timers.tick(1000);
  assert.equal(await pending,true);
  assert.deepEqual(states.map(s=>s.remainingSeconds),[3,2,0]);
  assert.equal(countdown.getState().phase,'idle');
  assert.equal(countdown.advance(),false);
  countdown.destroy();
});

test('explicit advance and cancellation are one-shot and overlapping waits reject',async()=>{
  const countdown=createNextItemCountdown(),r=context();
  const first=countdown.wait(r.value);
  await assert.rejects(countdown.wait(context().value),/already pending/);
  assert.equal(countdown.advance(),true);assert.equal(countdown.advance(),false);
  assert.equal(await first,true);
  const second=countdown.wait(r.value);
  assert.equal(countdown.cancel(),true);assert.equal(countdown.cancel(),false);
  assert.equal(await second,false);
  const third=countdown.wait(r.value);r.controller.abort();
  assert.equal(await third,false);
  assert.equal(await countdown.wait(r.value),false);
  countdown.destroy();
});

test('destroy cancels the decision and subscriptions, including a reentrant observer',async()=>{
  const countdown=createNextItemCountdown(),r=context(),states=[];
  countdown.subscribe(state=>{if(state.phase==='waiting')countdown.destroy()});
  countdown.subscribe(state=>states.push(state.phase));
  assert.equal(await countdown.wait(r.value),false);
  assert.deepEqual(states,['disposed']);
  assert.equal(countdown.getState().phase,'disposed');
  assert.equal(countdown.cancel(),false);
  assert.throws(()=>countdown.subscribe(()=>{}),/disposed/);
  await assert.rejects(countdown.wait(r.value),/disposed/);
  countdown.destroy();
});

test('observer failures cannot change the decision; subscriptions are independent',async()=>{
  const errors=[],failure=Error('observer failed');
  const countdown=createNextItemCountdown({onError:error=>{errors.push(error);return Promise.reject(Error('report failed'))}});
  let observed=0;
  countdown.subscribe(()=>{throw failure});
  const listener=()=>observed++;
  const off=countdown.subscribe(listener);countdown.subscribe(listener);off();off();
  const pending=countdown.wait(context().value);
  countdown.advance();
  assert.equal(await pending,true);
  assert.deepEqual(errors,[failure,failure]);assert.equal(observed,2);
  countdown.destroy();
});

test('delay, context, and monotonic clock validation; zero delay needs no timer',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const delayMs of [-1,NaN,Infinity,2147483648])assert.throws(()=>createNextItemCountdown({delayMs}),RangeError);
  assert.throws(()=>createNextItemCountdown({now:null}),TypeError);
  const instant=createNextItemCountdown({delayMs:0,now:()=>{throw Error('unused clock')}});
  assert.equal(await instant.wait(context().value),true);instant.destroy();
  const invalid=createNextItemCountdown({now:()=>NaN});
  await assert.rejects(invalid.wait(context().value),RangeError);
  await assert.rejects(invalid.wait({...context().value,sourceRevision:-1}),TypeError);
  assert.throws(()=>invalid.subscribe(null),TypeError);invalid.destroy();
  let time=10;
  const countdown=createNextItemCountdown({delayMs:1000,now:()=>time});
  const pending=countdown.wait(context().value),rejection=assert.rejects(pending,/monotonic/);
  time=9;t.mock.timers.tick(1000);await rejection;
  assert.equal(countdown.getState().phase,'idle');countdown.destroy();
});


test('cancellation from a waiting observer cannot publish stale waiting state to other observers',async()=>{
  const countdown=createNextItemCountdown(),r=context(),states=[];
  countdown.subscribe(state=>{if(state.phase==='waiting')countdown.cancel()});
  countdown.subscribe(state=>states.push(state.phase));
  assert.equal(await countdown.wait(r.value),false);
  assert.deepEqual(states,['idle']);
  assert.equal(countdown.getState().phase,'idle');
  countdown.destroy();
});

test('clock initialization owns the decision before invoking application code',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let countdown,nested,reads=0;
  countdown=createNextItemCountdown({delayMs:1000,now(){
    reads++;
    if(reads===1)nested=countdown.wait(context().value);
    return 0;
  }});
  const waiting=countdown.wait(context().value);
  try{
    // Observe rejection before awaiting a possibly abandoned nested decision.
    // The test must also terminate when the admission guard is absent.
    let outcome;
    nested.then(value=>{outcome=value},error=>{outcome=error});
    await Promise.resolve();
    assert.match(outcome?.message??'',/already pending/);
    assert.equal(countdown.getState().phase,'waiting');
    assert.equal(reads,2);
    assert.equal(countdown.advance(),true);
    assert.equal(await waiting,true);
  }finally{countdown.destroy()}
});

test('settling from the clock during initialization or a tick cannot revive a countdown',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const phase of ['initial','tick','timer']){
    for(const action of ['cancel','advance','abort','destroy']){
      const r=context(),states=[];
      const target=phase==='initial'?1:phase==='tick'?2:3;
      let countdown,reads=0;
      countdown=createNextItemCountdown({delayMs:2500,now(){
        reads++;
        if(reads===target){
          if(action==='abort')r.controller.abort();
          else countdown[action]();
        }
        return reads<=2?0:500;
      }});
      countdown.subscribe(value=>states.push(value.phase));
      const waiting=countdown.wait(r.value);
      try{
        if(phase==='timer'){
          assert.equal(countdown.getState().phase,'waiting');
          t.mock.timers.tick(500);
        }
        // A leaked decision must fail the visible-state contract immediately,
        // rather than leave the test waiting for a promise that cannot settle.
        assert.equal(countdown.getState().phase,action==='destroy'?'disposed':'idle',phase+': '+action);
        assert.equal(countdown.getState().next,null);
        assert.equal(countdown.getState().remainingSeconds,0);
        let outcome;
        waiting.then(value=>{outcome=value},error=>{outcome=error});
        for(let i=0;i<8;i++)await Promise.resolve();
        assert.equal(outcome,action==='advance',phase+': '+action);
        assert.deepEqual(states,phase==='timer'?['waiting',action==='destroy'?'disposed':'idle']:[action==='destroy'?'disposed':'idle']);
        const before=reads;
        t.mock.timers.tick(5000);
        assert.equal(reads,before);
      }finally{countdown.destroy()}
    }
  }
});

test('a clock-triggered replacement keeps the new decision instead of publishing an obsolete tick',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const first=context(),second=context();second.value.next={id:'c',title:'Episode 3'};
  let reads=0,replacement,countdown;
  countdown=createNextItemCountdown({delayMs:2500,now(){
    reads++;
    if(reads===3){
      assert.equal(countdown.cancel(),true);
      replacement=countdown.wait(second.value);
    }
    return reads<=2?0:500;
  }});
  const original=countdown.wait(first.value);
  t.mock.timers.tick(500);
  assert.equal(await original,false);
  assert.equal(countdown.getState().phase,'waiting');
  assert.equal(countdown.getState().next.id,'c');
  assert.equal(countdown.getState().remainingSeconds,3);
  assert.equal(countdown.advance(),true);
  assert.equal(await replacement,true);
  countdown.destroy();
});

test('reading the next item cannot restart a disposed countdown or replace a nested wait',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const action of ['destroy','wait']){
    const countdown=createNextItemCountdown(),outer=context(),inner=context();
    let pending;
    outer.value.next={id:'a',get title(){
      if(action==='destroy')countdown.destroy();
      else pending??=countdown.wait(inner.value);
      return 'Episode 1';
    }};
    try{
      const result=countdown.wait(outer.value);
      assert.equal(countdown.getState().next?.id,action==='destroy'?undefined:'b');
      await assert.rejects(result,action==='destroy'?/disposed/:/already pending/);
      if(pending){
        assert.equal(countdown.advance(),true);
        assert.equal(await pending,true);
      }
    }finally{countdown.destroy()}
  }
});

test('abort takes priority over an earlier signal listener trying to advance',async()=>{
  const countdown=createNextItemCountdown(),r=context();
  let advanced;
  r.value.signal.addEventListener('abort',()=>{advanced=countdown.advance()});
  const result=countdown.wait(r.value);
  r.controller.abort();
  assert.equal(await result,false);
  assert.equal(advanced,false);
  assert.equal(countdown.getState().phase,'idle');
  countdown.destroy();
});
