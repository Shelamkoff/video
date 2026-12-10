import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDaiSeekPolicy,DaiSeekUnavailableError} from '../src/ads/dai-seek.js';

function fixture(){
  const point={start:20,end:25,played:false};
  let position=10,ad=false;
  let readPosition=()=>position,rangeRead=()=>{};
  const queries=[],calls=[],errors=[];
  let query=time=>time>=20?point:null;
  const policy=createDaiSeekPolicy({
    getDuration:()=>100,getPosition:()=>readPosition(),isVod:()=>true,isUsable:()=>true,
    isAd:()=>ad,isSeeking:()=>false,isSeekable:()=>{rangeRead();return true},
    previousCuePoint(time){queries.push(time);return query(time)},
    seek(time){calls.push(time);position=time},onError:error=>errors.push(error)
  });
  policy.updateCuePoints([point]);
  return {policy,point,queries,calls,errors,query:fn=>{query=fn},positionReader:fn=>{readPosition=fn},rangeReader:fn=>{rangeRead=fn},
    complete(){ad=true;position=21;policy.breakStarted();ad=false;position=25;point.played=true;policy.breakEnded()}};
}

test('DAI does not inspect a cue returned after the SDK closes the session',()=>{
  const f=fixture(),p=f.policy;
  let reads=0;
  f.query(()=>{
    p.dispose();
    return {get start(){reads++;return 20},end:25,played:false};
  });
  assert.throws(()=>p.request(40),DaiSeekUnavailableError);
  assert.equal(reads,0);
  assert.deepEqual(f.queries,[40]);
  assert.deepEqual(f.calls,[]);
  assert.equal(p.getState().ready,false);
});

test('DAI stops probing a cue when its list is replaced during the first probe',()=>{
  const f=fixture(),p=f.policy;
  try{
    f.query(time=>{
      if(time===40)return f.point;
      if(time===22.5){p.updateCuePoints([{start:30,end:35,played:false}]);return null}
      return f.point;
    });
    assert.throws(()=>p.request(40),DaiSeekUnavailableError);
    assert.deepEqual(f.queries,[40,22.5]);
    assert.deepEqual(f.calls,[]);
    assert.deepEqual(p.getState().cuePoints,[{start:30,end:35,played:false}]);
    assert.equal(p.getState().pending,false);
  }finally{p.dispose()}
});

test('DAI stops reading a cue when its deferred continuation is cancelled by the SDK',()=>{
  const f=fixture(),p=f.policy;
  try{
    p.request(40);f.complete();f.queries.length=0;
    let reads=0;
    f.query(()=>{
      p.cancel();
      return {get start(){reads++;throw Error('obsolete cue')},end:25,played:true};
    });
    p.advance();
    assert.deepEqual(f.queries,[22.5]);
    assert.equal(reads,0);
    assert.deepEqual(f.calls,[20]);
    assert.deepEqual(f.errors,[]);
    assert.equal(p.getState().pending,false);
  }finally{p.dispose()}
});

test('DAI does not call the SDK if position observation cancels a deferred seek',()=>{
  const f=fixture(),p=f.policy;
  try{
    p.request(40);f.complete();f.queries.length=0;
    f.positionReader(()=>{p.cancel();return 25});
    p.advance();
    assert.deepEqual(f.queries,[]);
    assert.deepEqual(f.calls,[20]);
    assert.deepEqual(f.errors,[]);
    assert.equal(p.getState().pending,false);
  }finally{p.dispose()}
});

test('DAI still uses a cue end probe when the current SDK query has no interior result',()=>{
  const f=fixture(),p=f.policy;
  try{
    f.query(time=>time===22.5?null:f.point);
    p.request(40);
    assert.deepEqual(f.queries,[40,22.5,25]);
    assert.deepEqual(f.calls,[20]);
    assert.equal(p.getState().pending,true);
    f.complete();p.advance();
    assert.deepEqual(f.calls,[20,40]);
    assert.equal(p.getState().pending,false);
    assert.deepEqual(f.errors,[]);
  }finally{p.dispose()}
});

test('DAI rejects a seek when the final range observation replaces its cue list',()=>{
  const f=fixture(),p=f.policy;
  try{
    const replacement=[{start:30,end:35,played:false}];
    f.rangeReader(()=>p.updateCuePoints(replacement));
    assert.throws(()=>p.request(40),DaiSeekUnavailableError);
    assert.deepEqual(f.calls,[]);
    assert.equal(p.getState().pending,false);
    assert.deepEqual(p.getState().cuePoints,replacement);
  }finally{p.dispose()}
});

test('DAI cannot restore a deferred seek cancelled during its final range observation',()=>{
  const f=fixture(),p=f.policy;
  try{
    p.request(40);f.complete();
    f.rangeReader(()=>p.cancel());
    p.advance();
    assert.deepEqual(f.calls,[20]);
    assert.equal(p.getState().pending,false);
    assert.equal(f.errors.length,1);
    assert.ok(f.errors[0] instanceof DaiSeekUnavailableError);
  }finally{p.dispose()}
});

test('DAI ignores a failed SDK probe after the deferred seek was cancelled',()=>{
  const f=fixture(),p=f.policy;
  try{
    p.request(40);f.complete();f.queries.length=0;
    f.query(()=>{p.cancel();throw Error('obsolete SDK probe failure')});
    p.advance();
    assert.deepEqual(f.queries,[22.5]);
    assert.deepEqual(f.calls,[20]);
    assert.deepEqual(f.errors,[]);
    assert.equal(p.getState().pending,false);
  }finally{p.dispose()}
});

test('DAI ignores a cue accessor failure that closes its session during normalization',()=>{
  const f=fixture(),p=f.policy;
  p.request(40);f.complete();f.queries.length=0;
  f.query(()=>({get start(){p.dispose();throw Error('obsolete cue accessor failure')},end:25,played:true}));
  p.advance();
  assert.deepEqual(f.queries,[22.5]);
  assert.deepEqual(f.calls,[20]);
  assert.deepEqual(f.errors,[]);
  assert.equal(p.getState().ready,false);
  assert.equal(p.getState().pending,false);
});

test('DAI preserves a valid deferred seek when a replaced cue list invalidates a failing probe',()=>{
  const f=fixture(),p=f.policy;
  try{
    p.request(40);f.complete();f.queries.length=0;
    f.query(()=>{
      p.updateCuePoints([{...f.point}]);
      throw Error('obsolete SDK probe failure');
    });
    p.advance();
    assert.deepEqual(f.queries,[22.5]);
    assert.deepEqual(f.calls,[20]);
    assert.deepEqual(f.errors,[]);
    assert.equal(p.getState().pending,true);
    f.query(time=>time>=20?f.point:null);
    p.advance();
    assert.deepEqual(f.calls,[20,40]);
    assert.equal(p.getState().pending,false);
    assert.deepEqual(f.errors,[]);
  }finally{p.dispose()}
});

test('DAI reports a current SDK probe failure once and releases the failed deferred seek',()=>{
  const f=fixture(),p=f.policy,failure=Error('current SDK probe failure');
  try{
    p.request(40);f.complete();f.queries.length=0;
    f.query(()=>{throw failure});
    p.advance();p.advance();
    assert.deepEqual(f.queries,[22.5]);
    assert.deepEqual(f.calls,[20]);
    assert.deepEqual(f.errors,[failure]);
    assert.equal(p.getState().pending,false);
    f.query(time=>time>=20?f.point:null);
    p.request(40);
    assert.deepEqual(f.calls,[20,40]);
  }finally{p.dispose()}
});
