import {test} from 'node:test';
import assert from 'node:assert/strict';
import {capturePlaybackCheckpoint} from '../src/recovery.js';

function fixture(){
  const state={currentTime:20,duration:40,paused:false,ended:false,live:false};
  const failure=Error('provider observation failed');
  let reject;
  const waiting=new Promise((_,fail)=>{reject=fail});
  let read=()=>waiting;
  const player={sourceRevision:0,contentRevision:0,getState:()=>read()};
  const original={player,sourceRevision:0,project:raw=>({...raw,currentTime:8}),resolveSeek:seconds=>seconds};
  const replacement={player,sourceRevision:0,project:raw=>({...raw,currentTime:9}),resolveSeek:seconds=>seconds};
  let mapping=original;
  return {player,failure,coordinates:()=>mapping,fail:()=>reject(failure),
    invalidate(kind){
      if(kind==='mapping')mapping=null;
      if(kind==='replacement')mapping=replacement;
      if(kind==='source')player.sourceRevision++;
      if(kind==='destroy')player.destroyed=true;
    },
    restore(){read=()=>state}
  };
}

for(const kind of ['mapping','replacement','source','destroy']){
  test('checkpoint capture discards a failed read after '+kind+' invalidates ownership',async()=>{
    const f=fixture();
    const pending=capturePlaybackCheckpoint(f.player,{coordinates:f.coordinates});
    f.invalidate(kind);f.fail();
    assert.equal(await pending,null);
    if(kind==='replacement'){
      f.restore();
      assert.deepEqual(await capturePlaybackCheckpoint(f.player,{coordinates:f.coordinates}),
        {sourceRevision:0,contentRevision:0,position:9,resume:true,coordinateSpace:'content'});
    }
  });
}

test('checkpoint capture preserves the exact error from a current raw or mapped observation',async()=>{
  for(const mapped of [false,true]){
    const f=fixture();
    const pending=capturePlaybackCheckpoint(f.player,mapped?{coordinates:f.coordinates}:{});
    f.fail();
    await assert.rejects(pending,error=>error===f.failure);
    f.restore();
    const expected={sourceRevision:0,contentRevision:0,position:mapped?8:20,resume:true,
      ...(mapped?{coordinateSpace:'content'}:{})};
    assert.deepEqual(await capturePlaybackCheckpoint(f.player,mapped?{coordinates:f.coordinates}:{}),expected);
  }
});
