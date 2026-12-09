import {test} from 'node:test';
import assert from 'node:assert/strict';
import {capturePlaybackCheckpoint,waitForVideoReady} from '../src/recovery.js';

const state={currentTime:20,duration:40,paused:false,ended:false,live:false};
function fixture(){
  const listeners=new Set(),controller=new AbortController();
  let reader=()=>state,reads=0,projections=0,authorizations=0,resolveHook=()=>{},projectHook=()=>{};
  const player={sourceRevision:0,contentRevision:0,capabilities:{seek:true,timeline:true},
    getState(){reads++;if(this.destroyed)throw Error('destroyed player');return reader()},
    getTimeline:()=>({seekable:[[0,40]]}),subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)}};
  const original={player,sourceRevision:0,project(raw){projections++;projectHook();return {...raw,currentTime:8}},
    resolveSeek(seconds){authorizations++;return seconds}};
  const replacement={player,sourceRevision:0,project:raw=>({...raw,currentTime:9}),resolveSeek:seconds=>seconds};
  let mapping=original;
  const emit=()=>{for(const fn of [...listeners])fn()};
  return {player,controller,coordinates(){resolveHook();return mapping},reads:()=>reads,projections:()=>projections,
    authorizations:()=>authorizations,subscriptions:()=>listeners.size,
    hold(){let resolve;const pending=new Promise(r=>{resolve=r});reader=()=>pending;return resolve},
    invalidate(kind){if(kind==='source')player.sourceRevision++;if(kind==='mapping')mapping=null;if(kind==='destroy')player.destroyed=true;
      if(kind==='abort')controller.abort();if(kind==='replacement'){mapping=replacement;emit()}},
    onResolve(fn){resolveHook=fn},onProject(fn){projectHook=fn}};
}

test('checkpoint capture discards obsolete state before invoking content projection',async()=>{
  for(const kind of ['source','mapping','destroy']){
    const f=fixture(),release=f.hold();
    const pending=capturePlaybackCheckpoint(f.player,{coordinates:f.coordinates});
    assert.equal(f.reads(),1);
    f.invalidate(kind);release(state);
    assert.equal(await pending,null,kind);
    assert.equal(f.projections(),0,kind);
  }
});

test('checkpoint capture does not read media after its resolver destroys the player',async()=>{
  const f=fixture();f.onResolve(()=>f.invalidate('destroy'));
  assert.equal(await capturePlaybackCheckpoint(f.player,{coordinates:f.coordinates}),null);
  assert.equal(f.reads(),0);assert.equal(f.projections(),0);
});

test('current checkpoint capture preserves raw and mapped position contracts',async()=>{
  const f=fixture();
  assert.deepEqual(await capturePlaybackCheckpoint(f.player),{sourceRevision:0,contentRevision:0,position:20,resume:true});
  assert.deepEqual(await capturePlaybackCheckpoint(f.player,{coordinates:f.coordinates}),
    {sourceRevision:0,contentRevision:0,position:8,resume:true,coordinateSpace:'content'});
  assert.equal(f.projections(),1);
});

for(const kind of ['source','abort','replacement']){
  test('readiness never authorizes an obsolete seek after fresh projection triggers '+kind,async()=>{
    const f=fixture();
    f.onProject(()=>{if(f.projections()===2)f.invalidate(kind)});
    const pending=waitForVideoReady(f.player,{timeoutMs:1000,signal:f.controller.signal,position:8,coordinates:f.coordinates});
    try{
      if(kind==='replacement')assert.equal((await pending).currentTime,9);
      else await assert.rejects(pending,kind==='abort'?{name:'AbortError'}:/source changed/);
      assert.equal(f.projections(),2);
      assert.equal(f.authorizations(),0);
      assert.equal(f.subscriptions(),0);
    }finally{f.controller.abort()}
  });
}

test('current readiness still authorizes a valid content position and releases subscriptions',async()=>{
  const f=fixture();
  try{
    assert.equal((await waitForVideoReady(f.player,{timeoutMs:1000,signal:f.controller.signal,position:8,coordinates:f.coordinates})).currentTime,8);
    assert.equal(f.authorizations(),1);
    assert.equal(f.subscriptions(),0);
  }finally{f.controller.abort()}
});
