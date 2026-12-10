import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDaiSeekPolicy} from '../src/ads/dai-seek.js';

function fixture(disposeAt){
  const point={start:20,end:25,played:false};
  const calls=[],states=[],errors=[];
  let position=10,ad=false;
  const policy=createDaiSeekPolicy({
    getDuration:()=>100,getPosition:()=>position,isVod:()=>true,isUsable:()=>true,
    isAd:()=>ad,isSeeking:()=>false,isSeekable:()=>true,
    previousCuePoint:time=>time>=20?point:null,
    seek(time){
      calls.push(time);position=time;
      if(time===disposeAt)policy.dispose();
    },
    onChange:()=>states.push(policy.getState()),onError:error=>errors.push(error)
  });
  policy.updateCuePoints([point]);
  states.length=0;
  return {policy,calls,states,errors,complete(){
    position=21;ad=true;policy.breakStarted();
    position=25;ad=false;point.played=true;policy.breakEnded();policy.advance();
  }};
}

test('DAI does not notify a disposed session after a direct seek returns',()=>{
  const f=fixture(15),p=f.policy;
  p.request(15);
  assert.deepEqual(f.calls,[15]);
  assert.deepEqual(f.states,[]);
  assert.deepEqual(f.errors,[]);
  assert.equal(p.getState().ready,false);
  assert.equal(p.getState().pending,false);
});

test('DAI does not notify a disposed session after deferred seek continuation returns',()=>{
  const f=fixture(40),p=f.policy;
  p.request(40);
  assert.deepEqual(f.calls,[20]);
  assert.equal(f.states.length,1);
  assert.equal(f.states[0].target,40);
  f.states.length=0;
  f.complete();
  assert.deepEqual(f.calls,[20,40]);
  assert.deepEqual(f.states,[]);
  assert.deepEqual(f.errors,[]);
  assert.equal(p.getState().ready,false);
  assert.equal(p.getState().pending,false);
});

test('DAI publishes the pending and completed states of an active deferred seek',()=>{
  const f=fixture(),p=f.policy;
  try{
    p.request(40);
    f.complete();
    assert.deepEqual(f.calls,[20,40]);
    assert.deepEqual(f.states.map(state=>[state.ready,state.pending,state.target]),[[true,true,40],[true,false,null]]);
    assert.deepEqual(f.errors,[]);
  }finally{p.dispose()}
});
