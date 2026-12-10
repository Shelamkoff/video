import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDaiSeekPolicy} from '../src/ads/dai-seek.js';

function fixture(){
  let duration=()=>100;
  const policy=createDaiSeekPolicy({
    getDuration:()=>duration(),getPosition:()=>10,isVod:()=>true,isUsable:()=>true,
    isAd:()=>false,isSeeking:()=>false,isSeekable:()=>true,previousCuePoint:()=>null,
    seek(){throw Error('State observation must not seek')}
  });
  policy.updateCuePoints([]);
  return {policy,duration:read=>{duration=read}};
}

for(const [first,second,expected] of [[0,100,false],[100,0,true]]){
  test('DAI readiness uses one consistent duration observation ('+first+' then '+second+')',()=>{
    const f=fixture(),p=f.policy;
    try{
      let reads=0;
      f.duration(()=>++reads===1?first:second);
      assert.equal(p.getState().ready,expected);
      assert.equal(p.getState().ready,second>0);
    }finally{p.dispose()}
  });
}

test('DAI does not expose a ready snapshot after the duration observation disposes its session',()=>{
  const f=fixture(),p=f.policy;
  f.duration(()=>{p.dispose();return 100});
  const state=p.getState();
  assert.equal(state.ready,false);
  assert.equal(state.cuePoints,null);
  assert.equal(state.pending,false);
});

test('DAI discards readiness from a duration observation that replaces the cue list',()=>{
  const f=fixture(),p=f.policy,replacement=[{start:20,end:25,played:false}];
  try{
    let replaced=false;
    f.duration(()=>{
      if(!replaced){replaced=true;p.updateCuePoints(replacement)}
      return 100;
    });
    const state=p.getState();
    assert.equal(state.ready,false);
    assert.deepEqual(state.cuePoints,replacement);
    assert.equal(p.getState().ready,true);
  }finally{p.dispose()}
});
