import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDaiSeekPolicy,DaiSeekUnavailableError} from '../src/ads/dai-seek.js';

function fixture(){
  let duration=100,position=10,vod=true,ad=false,seeking=false,usable=true,ranges=[[0,100]],rangeRead=()=>{};
  let points=[{start:0,end:5,played:true},{start:20,end:25,played:false},{start:50,end:55,played:false}];
  let query=time=>points.filter(point=>point.start<=time).at(-1)??null;
  const calls=[],errors=[],states=[];
  const policy=createDaiSeekPolicy({
    getDuration:()=>duration,getPosition:()=>position,isVod:()=>vod,isAd:()=>ad,isUsable:()=>usable,isSeeking:()=>seeking,
    isSeekable:time=>{rangeRead();return ranges.some(([start,end])=>time>=start&&time<=end)},
    previousCuePoint:time=>query(time),seek:time=>{calls.push(time);position=time},
    onChange:()=>states.push(policy.getState()),onError:error=>errors.push(error)
  });
  const update=()=>policy.updateCuePoints(points);
  return {policy,calls,errors,states,update,points:()=>points,
    position:value=>{position=value},vod:value=>{vod=value},ad:value=>{ad=value},seeking:value=>{seeking=value},
    duration:value=>{duration=value},usable:value=>{usable=value},ranges:value=>{ranges=value},
    query:fn=>{query=fn},rangeRead:fn=>{rangeRead=fn},replace:value=>{points=value;update()},
    begin(index){position=points[index].start+.1;ad=true;policy.breakStarted()},
    end(index,played=true){points[index].played=played;position=points[index].end;ad=false;policy.breakEnded();policy.advance()}
  };
}

test('direct VOD seek uses a verified SDK schedule; crossing two unplayed breaks plays each in order',()=>{
  const f=fixture(),p=f.policy;assert.equal(p.getState().ready,false);
  assert.throws(()=>p.request(12),DaiSeekUnavailableError);f.update();
  assert.equal(p.getState().ready,true);
  p.request(12);assert.deepEqual(f.calls,[12]);
  p.request(70);assert.deepEqual(f.calls,[12,20]);
  assert.equal(p.getState().target,70);assert.equal(p.getState().break.start,20);assert.equal(p.getState().pending,true);
  assert.throws(()=>p.request(80),/already pending/);
  f.begin(1);f.end(1);
  assert.deepEqual(f.calls,[12,20,50]);assert.equal(p.getState().break.start,50);
  f.begin(2);f.end(2);
  assert.deepEqual(f.calls,[12,20,50,70]);assert.equal(p.getState().pending,false);
  assert.ok(Object.isFrozen(p.getState()));assert.ok(Object.isFrozen(p.getState().cuePoints));
  p.dispose();
});

test('a later or unrelated ad-ended event cannot authorize the deferred target',()=>{
  const f=fixture(),p=f.policy;f.update();p.request(70);
  f.points()[1].played=true;f.position(25);p.breakEnded();p.advance();
  assert.deepEqual(f.calls,[20]);assert.equal(p.getState().pending,true);
  f.position(51);p.breakStarted();p.breakEnded();f.position(55);p.advance();
  assert.deepEqual(f.calls,[20]);assert.equal(p.cancel(),true);assert.equal(p.cancel(),false);
});

test('both ad ownership and fresh SDK played status must clear before continuation',()=>{
  const f=fixture(),p=f.policy;f.update();p.request(40);f.begin(1);
  f.points()[1].played=true;f.position(25);p.breakEnded();p.advance();assert.deepEqual(f.calls,[20]);
  f.points()[1].played=false;f.ad(false);p.advance();assert.deepEqual(f.calls,[20]);
  f.points()[1].played=true;
  f.position(24.99);p.advance();assert.deepEqual(f.calls,[20]);
  f.position(25);f.seeking(true);p.advance();assert.deepEqual(f.calls,[20]);
  f.seeking(false);p.advance();assert.deepEqual(f.calls,[20,40]);assert.equal(p.getState().pending,false);
});

test('seek to the interior of an unplayed cue does not snap backward after the ad completes',()=>{
  const f=fixture(),p=f.policy;f.update();p.request(22);f.begin(1);f.end(1);
  assert.deepEqual(f.calls,[20]);assert.equal(p.getState().pending,false);
});

test('unknown, live, blocked, invalid or nonseekable observations do not issue commands',()=>{
  const f=fixture(),p=f.policy;f.update();
  f.vod(false);assert.throws(()=>p.request(15),/not ready/);f.vod(true);
  f.usable(false);assert.throws(()=>p.request(15),/not available/);f.usable(true);
  f.duration(Infinity);assert.throws(()=>p.request(15),/not ready/);f.duration(100);
  f.position(NaN);assert.throws(()=>p.request(15),/position is not available/);f.position(10);
  f.ad(true);assert.throws(()=>p.request(15),/owns seeking/);f.ad(false);
  f.seeking(true);assert.throws(()=>p.request(15),/already pending/);f.seeking(false);
  f.position(21);assert.throws(()=>p.request(15),/inside a DAI ad break/);f.position(10);
  for(const time of [-1,101,NaN])assert.throws(()=>p.request(time),RangeError);
  f.ranges([[0,19],[26,100]]);
  assert.throws(()=>p.request(40),/destination is not available/);
  assert.deepEqual(f.calls,[]);
  p.dispose();assert.throws(()=>p.request(10),DaiSeekUnavailableError);
});

test('malformed, changed and stale SDK cuepoint metadata fails closed',()=>{
  const f=fixture(),p=f.policy;f.update();
  const original=f.points()[1];assert.equal(p.getState().cuePoints[1].played,false);
  original.played=true;assert.equal(p.getState().cuePoints[1].played,false);
  p.request(40);assert.deepEqual(f.calls,[40]);
  f.query(()=>({start:17,end:19,played:true}));
  assert.throws(()=>p.request(42),/list changed/);
  f.query(()=>null);
  assert.throws(()=>p.request(42),/status could not be verified/);
  for(const input of [null,[null],[{start:1,end:1,played:false}],[{start:1,end:2,played:1}],
    [{start:1,end:4,played:false},{start:3,end:6,played:false}]]){
    p.updateCuePoints(input);assert.equal(p.getState().ready,false);assert.throws(()=>p.request(12),DaiSeekUnavailableError);
  }
  assert.equal(f.errors.length,5);
  f.replace([]);p.request(10);assert.deepEqual(f.calls,[40,10]);
});

test('cancelled or invalidated snapback cannot issue a late continuation',()=>{
  for(const action of ['cancel','replace','dispose','unknown']){
    const f=fixture(),p=f.policy;f.update();p.request(40);f.begin(1);
    if(action==='cancel')p.cancel();
    else if(action==='replace')p.updateCuePoints([f.points()[0],f.points()[2]]);
    else if(action==='dispose')p.dispose();
    else p.updateCuePoints(null);
    f.end(1);
    assert.deepEqual(f.calls,[20]);assert.equal(p.getState().pending,false);
  }
});

test('continuation revalidates the target and reports a terminal seek decision without retry',()=>{
  const f=fixture(),p=f.policy;f.update();p.request(40);f.begin(1);
  f.ranges([[0,30]]);f.end(1);
  assert.equal(f.errors[0].name,'DaiSeekUnavailableError');assert.equal(p.getState().pending,false);
  f.ranges([[0,100]]);p.advance();assert.deepEqual(f.calls,[20]);
});

test('an SDK boundary that returns the previous point only after its end is supported',()=>{
  const f=fixture(),p=f.policy;f.update();
  f.query(time=>f.points().filter(point=>point.end<=time).at(-1)??null);
  p.request(40);assert.deepEqual(f.calls,[20]);f.begin(1);f.end(1);
  assert.deepEqual(f.calls,[20,40]);
});


test('SDK start may precede the cue boundary; only an observation within that active break arms snapback',()=>{
  const f=fixture(),p=f.policy;f.update();p.request(40);
  f.position(19.99);f.ad(true);p.breakStarted();
  f.position(20.01);p.advance();assert.deepEqual(f.calls,[20]);
  f.end(1);assert.deepEqual(f.calls,[20,40]);assert.equal(p.getState().pending,false);
  const wrong=fixture(),other=wrong.policy;wrong.update();other.request(40);
  wrong.position(10);wrong.ad(true);other.breakStarted();
  wrong.ad(false);other.breakEnded();
  wrong.position(20.01);other.advance();
  wrong.points()[1].played=true;wrong.position(25);other.advance();
  assert.deepEqual(wrong.calls,[20]);assert.equal(other.getState().pending,true);
});

test('loss of confirmed VOD metadata cancels pending continuation before ad completion',()=>{
  const f=fixture(),p=f.policy;f.update();p.request(40);
  f.vod(false);p.advance();assert.equal(p.getState().pending,false);
  f.vod(true);f.begin(1);f.end(1);
  assert.deepEqual(f.calls,[20]);
});


test('seek planning reserves before synchronous SDK cue queries',()=>{
  const f=fixture(),p=f.policy;f.update();
  let nestedError,entered=false;
  f.query(target=>{
    if(!entered){
      entered=true;
      try{p.request(11)}catch(error){nestedError=error}
    }
    return f.points().filter(point=>point.start<=target).at(-1)??null;
  });
  p.request(40);
  assert.ok(nestedError instanceof DaiSeekUnavailableError);
  assert.match(nestedError.message,/already pending/);
  assert.deepEqual(f.calls,[20]);
  assert.equal(p.getState().target,40);
  p.dispose();
});

test('a replaced cue list invalidates a seek decision made during an SDK query',()=>{
  const f=fixture(),p=f.policy;f.update();
  let changed=false;
  const previous=f.points().map(value=>({...value}));
  f.query(target=>{
    const sampled=previous.filter(point=>point.start<=target).at(-1)??null;
    if(!changed){
      changed=true;
      f.replace(previous.map(value=>({...value})));
    }
    return sampled;
  });
  assert.throws(()=>p.request(40),DaiSeekUnavailableError);
  assert.deepEqual(f.calls,[]);
  assert.equal(p.getState().pending,false);
  assert.equal(p.getState().ready,true);
  f.query(target=>f.points().filter(point=>point.start<=target).at(-1)??null);
  p.request(40);assert.deepEqual(f.calls,[20]);
  p.dispose();
});

test('cancellation during the final SDK query cannot resurrect a deferred continuation',()=>{
  const f=fixture(),p=f.policy;f.update();p.request(40);f.begin(1);
  let queries=0;
  f.query(target=>{
    const sampled=f.points().filter(point=>point.start<=target).at(-1)??null;
    // The first query verifies the just-completed cue. The next one
    // starts planning the continuation and can synchronously cancel it.
    if(++queries===2)assert.equal(p.cancel(),true);
    return sampled;
  });
  f.end(1);
  assert.equal(queries>=2,true);
  assert.deepEqual(f.calls,[20]);
  assert.equal(p.getState().pending,false);
  p.advance();assert.deepEqual(f.calls,[20]);
  p.dispose();
});


function changingCuePoint(){
  const reads={start:0,end:0,played:0};
  return {reads,value:{
    get start(){return ++reads.start===1?20:NaN},
    get end(){return ++reads.end===1?25:Infinity},
    get played(){return ++reads.played===1?false:true}
  }};
}

test('DAI announces exactly the cue snapshot that passed validation',()=>{
  const f=fixture(),p=f.policy,point=changingCuePoint();
  p.updateCuePoints([point.value]);
  assert.equal(p.getState().ready,true);
  assert.deepEqual(p.getState().cuePoints,[{start:20,end:25,played:false}]);
  assert.deepEqual(point.reads,{start:1,end:1,played:1});
  assert.deepEqual(f.errors,[]);
  p.dispose();
});

test('DAI planning uses the validated geometry and played flag from each SDK cue query',()=>{
  const f=fixture(),p=f.policy,observations=[];
  f.replace([{start:20,end:25,played:false}]);
  f.query(()=>{const point=changingCuePoint();observations.push(point);return point.value});
  p.request(40);
  assert.deepEqual(f.calls,[20]);
  assert.equal(p.getState().pending,true);
  assert.deepEqual(p.getState().break,{start:20,end:25,played:false});
  assert.ok(observations.length>0);
  for(const point of observations)assert.deepEqual(point.reads,{start:1,end:1,played:1});
  p.dispose();
});


for(const kind of ['dispose','replace','replace-invalid','replace-throw']){
  test('DAI discards an invalidated cue update during '+kind,()=>{
    const f=fixture(),p=f.policy,replacement=[{start:40,end:45,played:true}];
    f.update();f.states.length=0;
    let reads=0;
    const point={
      get start(){
        reads++;
        if(kind==='dispose')p.dispose();
        else f.replace(replacement);
        if(kind==='replace-throw')throw Error('obsolete cue accessor');
        return kind==='replace-invalid'?NaN:20;
      },
      end:25,played:false
    };
    p.updateCuePoints([point]);
    assert.equal(reads,1);
    assert.deepEqual(p.getState().cuePoints,kind==='dispose'?null:replacement);
    assert.equal(p.getState().ready,kind!=='dispose');
    assert.equal(f.states.length,kind==='dispose'?0:1);
    assert.deepEqual(f.errors,[]);
    p.dispose();
  });
}

test('a nested authoritative cue update preserves a still-valid deferred seek',()=>{
  const f=fixture(),p=f.policy;
  f.update();p.request(40);
  const replacement=f.points().map(value=>({...value}));
  p.updateCuePoints([{
    get start(){f.replace(replacement);return 70},
    end:75,played:false
  }]);
  assert.deepEqual(p.getState().cuePoints,replacement);
  assert.equal(p.getState().pending,true);
  assert.equal(p.getState().break.start,20);
  f.begin(1);f.end(1);
  assert.deepEqual(f.calls,[20,40]);
  assert.equal(p.getState().pending,false);
  p.dispose();
});

test('a replacement published by an error observer is notified only once',()=>{
  const replacement=[{start:40,end:45,played:false}],states=[],errors=[];
  let p;
  p=createDaiSeekPolicy({
    getDuration:()=>100,getPosition:()=>10,isVod:()=>true,isSeeking:()=>false,
    isAd:()=>false,isUsable:()=>true,isSeekable:()=>true,previousCuePoint:()=>null,seek:()=>{},
    onChange:()=>states.push(p.getState()),
    onError:error=>{errors.push(error);p.updateCuePoints(replacement)}
  });
  p.updateCuePoints(null);
  assert.equal(errors.length,1);
  assert.ok(errors[0] instanceof TypeError);
  assert.deepEqual(p.getState().cuePoints,replacement);
  assert.equal(states.length,1);
  assert.deepEqual(states[0],p.getState());
  p.dispose();
});


for(const kind of ['direct','deferred']){
  test('DAI refuses '+kind+' seek when SDK cue queries shorten the stream',()=>{
    const f=fixture(),p=f.policy;
    const points=[{start:20,end:25,played:kind==='direct'}];
    f.replace(points);
    let queried=false;
    f.query(time=>{
      if(!queried){queried=true;f.duration(30)}
      return points.filter(point=>point.start<=time).at(-1)??null;
    });
    assert.throws(()=>p.request(40),DaiSeekUnavailableError);
    assert.deepEqual(f.calls,[]);
    assert.equal(p.getState().pending,false);
    // A stable valid request remains admissible without stale reservations.
    f.duration(100);p.request(40);
    assert.deepEqual(f.calls,[kind==='direct'?40:20]);
    p.dispose();
  });
}

test('DAI checks duration after the final seekable-range observation',()=>{
  const f=fixture(),p=f.policy;
  f.replace([]);
  f.rangeRead(()=>f.duration(30));
  assert.throws(()=>p.request(40),DaiSeekUnavailableError);
  assert.deepEqual(f.calls,[]);
  assert.equal(p.getState().pending,false);
  p.dispose();
});

test('DAI rechecks the deferred destination after continuation cue queries',()=>{
  const f=fixture(),p=f.policy;
  f.update();p.request(70);f.begin(1);
  let queries=0;
  f.query(time=>{
    const sampled=f.points().filter(point=>point.start<=time).at(-1)??null;
    if(++queries===2)f.duration(60);
    return sampled;
  });
  f.end(1);
  assert.deepEqual(f.calls,[20]);
  assert.equal(p.getState().pending,false);
  assert.equal(f.errors.length,1);
  assert.ok(f.errors[0] instanceof DaiSeekUnavailableError);
  p.advance();assert.deepEqual(f.calls,[20]);
  p.dispose();
});

test('DAI retains exact finite stream-end seeks when duration is unchanged',()=>{
  const f=fixture(),p=f.policy;
  f.replace([]);p.request(100);
  assert.deepEqual(f.calls,[100]);
  assert.equal(p.getState().pending,false);
  p.dispose();
});
