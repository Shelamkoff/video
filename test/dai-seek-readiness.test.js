import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDaiSeekPolicy,DaiSeekUnavailableError} from '../src/ads/dai-seek.js';

function fixture(){
  let vod=true,usable=true,position=10,ad=false,rangeRead=()=>{};
  const points=[{start:20,end:25,played:false}],calls=[],errors=[];
  const policy=createDaiSeekPolicy({
    getDuration:()=>100,getPosition:()=>position,isVod:()=>vod,isUsable:()=>usable,
    isSeeking:()=>false,isAd:()=>ad,
    isSeekable:()=>{rangeRead();return true},
    previousCuePoint:time=>points.filter(point=>point.start<=time).at(-1)??null,
    seek:time=>{calls.push(time);position=time},onError:error=>errors.push(error)
  });
  policy.updateCuePoints(points);
  return {policy,calls,errors,
    lose(flag){rangeRead=()=>{if(flag==='vod')vod=false;else usable=false}},
    restore(){vod=true;usable=true;rangeRead=()=>{}},
    completeBreak(){
      position=21;ad=true;policy.breakStarted();
      points[0].played=true;position=25;ad=false;policy.breakEnded();policy.advance();
    }
  };
}

for(const flag of ['vod','usable']){
  for(const [target,destination] of [[15,15],[40,20]]){
    test('DAI rejects an initial seek when '+flag+' is lost during range observation (target '+target+')',()=>{
      const f=fixture(),p=f.policy;
      try{
        f.lose(flag);
        assert.throws(()=>p.request(target),DaiSeekUnavailableError);
        assert.deepEqual(f.calls,[]);
        assert.equal(p.getState().pending,false);
        assert.equal(p.getState().ready,false);
        f.restore();p.request(target);
        assert.deepEqual(f.calls,[destination]);
        assert.equal(p.getState().pending,target!==destination);
        assert.deepEqual(f.errors,[]);
      }finally{p.dispose()}
    });
  }
  test('DAI cancels a deferred seek when '+flag+' is lost during its final range observation',()=>{
    const f=fixture(),p=f.policy;
    try{
      p.request(40);
      assert.deepEqual(f.calls,[20]);
      f.lose(flag);f.completeBreak();
      assert.deepEqual(f.calls,[20]);
      assert.equal(p.getState().pending,false);
      assert.equal(p.getState().ready,false);
      assert.equal(f.errors.length,1);
      assert.ok(f.errors[0] instanceof DaiSeekUnavailableError);
      f.restore();p.advance();
      assert.deepEqual(f.calls,[20]);
      p.request(40);
      assert.deepEqual(f.calls,[20,40]);
      assert.equal(p.getState().pending,false);
    }finally{p.dispose()}
  });
}
