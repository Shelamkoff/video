import {test} from 'node:test';
import assert from 'node:assert/strict';
import {recoverVideoPlayback,createPlaybackRecovery} from '../src/recovery.js';

function fixture(failCleanup){
  const state={currentTime:20,duration:40,paused:false,ended:false,live:false};
  const failure=Error('readiness unsubscribe failed');
  const listeners=new Set(),errors=new Set(),cleanups=[],commands=[];
  let started;
  const reading=new Promise(resolve=>{started=resolve});
  const pending=new Promise(()=>{});
  function subscribe(set,kind,listener){
    const waiting=player.sourceRevision>0;
    set.add(listener);
    return ()=>{
      set.delete(listener);
      if(waiting){
        cleanups.push(kind);
        if(kind==='state'&&failCleanup)throw failure;
      }
    };
  }
  const emit=()=>{for(const listener of [...listeners])listener()};
  const player={sourceRevision:0,contentRevision:0,capabilities:{errors:true,seek:true,timeline:true},
    getState(){if(player.sourceRevision===0)return state;started();return pending},
    getTimeline(){return {seekable:[[0,40]]}},
    subscribe(listener){return subscribe(listeners,'state',listener)},
    subscribeErrors(listener){return subscribe(errors,'errors',listener)},
    reloadSource(){commands.push('reload');player.sourceRevision++;emit()},
    seek(position){commands.push(['seek',position])},play(){commands.push('play')}
  };
  return {player,failure,reading,cleanups,commands,subscriptions:()=>listeners.size+errors.size,
    checkpoint:{sourceRevision:0,contentRevision:0,position:20,resume:true},
    replace(){player.sourceRevision++;player.contentRevision++;emit()},
    fail(){for(const listener of [...errors])listener({fatal:true,message:'Playback failed'})}
  };
}

for(const change of ['abort','source']){
  test('explicit recovery preserves readiness cleanup failures after '+change,async()=>{
    const f=fixture(true),controller=new AbortController(),reason=Error('cancelled by host');
    const pending=recoverVideoPlayback(f.player,{checkpoint:f.checkpoint,signal:controller.signal,timeoutMs:1000});
    const outcome=pending.then(value=>({value}),error=>({error}));
    await f.reading;
    if(change==='abort')controller.abort(reason);else f.replace();
    const {error}=await outcome;
    assert.ok(error instanceof AggregateError);
    assert.equal(error.message,'Video readiness cleanup failed');
    assert.equal(error.errors.length,2);
    if(change==='abort')assert.equal(error.errors[0],reason);
    else assert.match(error.errors[0].message,/source changed/);
    assert.equal(error.errors[1],f.failure);
    assert.deepEqual(f.cleanups,['errors','state']);
    assert.deepEqual(f.commands,['reload']);
    assert.equal(f.subscriptions(),0);
  });
}

test('explicit recovery with successful cleanup still cancels without seeking or resuming',async()=>{
  const f=fixture(false),controller=new AbortController();
  const pending=recoverVideoPlayback(f.player,{checkpoint:f.checkpoint,signal:controller.signal,timeoutMs:1000});
  await f.reading;controller.abort();
  assert.deepEqual(await pending,{status:'cancelled',restoredPosition:null,resumed:false});
  assert.deepEqual(f.cleanups,['errors','state']);
  assert.deepEqual(f.commands,['reload']);
  assert.equal(f.subscriptions(),0);
});

for(const failCleanup of [true,false]){
  test('automatic recovery cancellation '+(failCleanup?'reports cleanup failure':'reports ordinary cancellation'),async()=>{
    const f=fixture(failCleanup),reports=[],results=[],removers=[];
    const recovery=createPlaybackRecovery(f.player,{timeoutMs:1000,maxRecoveries:1,shouldRecover:()=>true,
      onError:error=>reports.push(error),onResult:result=>results.push(result)});
    recovery.plugin.setup({player:f.player,onCleanup:remove=>removers.push(remove)});
    try{
      await new Promise(resolve=>setImmediate(resolve));
      f.fail();await f.reading;
      assert.equal(recovery.cancel(),true);
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(recovery.getState().busy,false);
      assert.deepEqual(f.commands,['reload']);
      assert.deepEqual(f.cleanups,['errors','state']);
      assert.equal(f.subscriptions(),2);
      if(failCleanup){
        assert.equal(reports.length,1);
        assert.ok(reports[0] instanceof AggregateError);
        assert.equal(reports[0].errors[1],f.failure);
        assert.deepEqual(results,[]);
        assert.equal(recovery.getState().lastOutcome,'failed');
      }else{
        assert.deepEqual(reports,[]);
        assert.deepEqual(results,[{status:'cancelled',restoredPosition:null,resumed:false}]);
        assert.equal(recovery.getState().lastOutcome,'cancelled');
      }
    }finally{for(const remove of removers.reverse())remove()}
    assert.equal(f.subscriptions(),0);
  });
}
