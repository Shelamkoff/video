import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDaiSeekPolicy} from '../src/ads/dai-seek.js';

function fixture(){
  const points=[{start:20,end:25,played:false},{start:50,end:55,played:false}];
  let position=10,ad=false;
  const lookup=time=>points.filter(point=>point.start<=time).at(-1)??null;
  let query=lookup;
  const calls=[],errors=[];
  const policy=createDaiSeekPolicy({
    getDuration:()=>100,getPosition:()=>position,isVod:()=>true,isUsable:()=>true,
    isAd:()=>ad,isSeeking:()=>false,isSeekable:()=>true,previousCuePoint:time=>query(time),
    seek(time){calls.push(time);position=time},onError:error=>errors.push(error)
  });
  policy.updateCuePoints(points);
  policy.request(70);
  position=21;ad=true;policy.breakStarted();
  points[0].played=true;position=25;ad=false;policy.breakEnded();
  return {policy,calls,errors,points,lookup,query:fn=>{query=fn}};
}

test('DAI retains a pending continuation when a replacement cue list invalidates its target query',()=>{
  const f=fixture(),p=f.policy;
  try{
    f.query(time=>{
      if(time===70){p.updateCuePoints(f.points);throw Error('obsolete target query')}
      return f.lookup(time);
    });
    p.advance();
    assert.deepEqual(f.calls,[20]);
    assert.deepEqual(f.errors,[]);
    assert.equal(p.getState().target,70);
    f.query(f.lookup);p.advance();
    assert.deepEqual(f.calls,[20,50]);
    assert.equal(p.getState().break.start,50);
  }finally{p.dispose()}
});

test('DAI does not report a planning failure from a cancelled continuation',()=>{
  const f=fixture(),p=f.policy;
  try{
    f.query(time=>{
      if(time===70){p.cancel();return f.lookup(time)}
      return f.lookup(time);
    });
    p.advance();p.advance();
    assert.deepEqual(f.calls,[20]);
    assert.deepEqual(f.errors,[]);
    assert.equal(p.getState().pending,false);
  }finally{p.dispose()}
});

test('DAI reports a current continuation planning failure once and allows a new seek',()=>{
  const f=fixture(),p=f.policy,failure=Error('current target query failed');
  try{
    f.query(time=>{
      if(time===70)throw failure;
      return f.lookup(time);
    });
    p.advance();p.advance();
    assert.deepEqual(f.calls,[20]);
    assert.deepEqual(f.errors,[failure]);
    assert.equal(p.getState().pending,false);
    f.query(f.lookup);p.request(70);
    assert.deepEqual(f.calls,[20,50]);
    assert.equal(p.getState().break.start,50);
  }finally{p.dispose()}
});
