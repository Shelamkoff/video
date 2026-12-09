import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createNextItemCountdown} from '../src/countdown.js';

function context(){
  const controller=new AbortController();
  return {controller,value:{sourceRevision:4,signal:controller.signal,next:{id:'b',title:'Episode 2'}}};
}

test('clock failures reject with the original reason, including undefined, and leave the gate reusable',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const phase of ['initial','first tick','timer']){
    for(const reason of [undefined,null,Error('clock failed')]){
      const target=phase==='initial'?1:phase==='first tick'?2:3;
      let reads=0;
      const countdown=createNextItemCountdown({delayMs:1000,now(){
        if(++reads===target)throw reason;
        return 0;
      }});
      try{
        const r=context();
        const pending=countdown.wait(r.value).then(
          value=>({status:'fulfilled',value}),
          error=>({status:'rejected',error})
        );
        if(phase==='timer'){
          assert.equal(countdown.getState().phase,'waiting');
          t.mock.timers.tick(1000);
        }
        const outcome=await pending;
        assert.equal(outcome.status,'rejected',phase);
        assert.equal(outcome.error,reason);
        assert.equal(countdown.getState().phase,'idle');
        assert.equal(countdown.advance(),false);
        const before=reads;
        t.mock.timers.tick(5000);
        assert.equal(reads,before);
        r.controller.abort();
        const next=countdown.wait(context().value);
        assert.equal(countdown.advance(),true);
        assert.equal(await next,true);
      }finally{countdown.destroy()}
    }
  }
});
