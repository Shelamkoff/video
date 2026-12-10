import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {VideoSessionCleanupError} from '../src/session.js';
import {capturePlaybackCheckpoint,recoverVideoPlayback,createPlaybackRecovery} from '../src/recovery.js';

function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function flush(){for(let i=0;i<80;i++)await Promise.resolve()}

function fixture(stage='reload'){
  const entered=deferred(),held=deferred(),calls=[],listeners=new Set(),errors=new Set();
  let state={duration:100,currentTime:25,paused:false,ended:false,live:false},loads=0;
  const emit=()=>{for(const listener of [...listeners])listener()};
  const player=createVideoPlayer({
    getState:()=>state,
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    subscribeErrors(fn){errors.add(fn);return()=>errors.delete(fn)},
    loadSource(){
      calls.push('load');
      if(++loads===2){
        state={...state,currentTime:0,paused:true};
        if(stage==='reload'){entered.resolve();return held.promise}
      }
    },
    getTimeline:()=>({buffered:[],seekable:[[0,100]]}),
    seek(position){
      calls.push('seek:'+position);
      if(stage==='seek'){entered.resolve();return held.promise}
      state={...state,currentTime:position};emit();
    },
    play(){
      calls.push('play');
      if(stage==='resume'){entered.resolve();return held.promise}
    },
    pause(){}
  });
  return {player,entered,held,calls,
    fail(){for(const fn of [...errors])fn({provider:'native',code:'network',message:'Media failure',fatal:true})}};
}

const source={kind:'native',src:'video.mp4'};

for(const stage of ['reload','seek','resume']){
  test('explicit recovery classifies a late '+stage+' rejection after cancellation as cancelled',async()=>{
    const f=fixture(stage),controller=new AbortController();
    try{
      await f.player.loadSource(source);
      const checkpoint=await capturePlaybackCheckpoint(f.player);
      const pending=recoverVideoPlayback(f.player,{checkpoint,timeoutMs:1000,signal:controller.signal});
      const outcome=pending.then(value=>({value}),error=>({error}));
      await f.entered.promise;
      controller.abort();
      f.held.reject(Error('obsolete provider rejection'));
      assert.deepEqual(await outcome,{value:{status:'cancelled',restoredPosition:stage==='resume'?25:null,resumed:false}});
      assert.deepEqual(f.calls,stage==='reload'?['load','load']:stage==='seek'?['load','load','seek:25']:['load','load','seek:25','play']);
    }finally{f.player.destroy()}
  });
}

test('explicit recovery still rejects a current ordinary provider failure',async()=>{
  const f=fixture(),controller=new AbortController(),failure=Error('provider unavailable');
  try{
    await f.player.loadSource(source);
    const checkpoint=await capturePlaybackCheckpoint(f.player);
    const pending=recoverVideoPlayback(f.player,{checkpoint,timeoutMs:1000,signal:controller.signal});
    const rejected=assert.rejects(pending,error=>error===failure);
    await f.entered.promise;
    f.held.reject(failure);
    await rejected;
    assert.deepEqual(f.calls,['load','load']);
  }finally{f.player.destroy()}
});

test('explicit cancellation cannot hide an owned session cleanup failure',async()=>{
  const f=fixture(),controller=new AbortController(),failure=new VideoSessionCleanupError([Error('cleanup failed')]);
  try{
    await f.player.loadSource(source);
    const checkpoint=await capturePlaybackCheckpoint(f.player);
    const pending=recoverVideoPlayback(f.player,{checkpoint,timeoutMs:1000,signal:controller.signal});
    const rejected=assert.rejects(pending,error=>error===failure);
    await f.entered.promise;
    controller.abort();f.held.reject(failure);
    await rejected;
    assert.deepEqual(f.calls,['load','load']);
  }finally{f.player.destroy()}
});

for(const cleanupFailure of [false,true]){
  test('automatic recovery cancellation during a rejecting reload '+(cleanupFailure?'reports cleanup failure':'publishes cancellation'),async()=>{
    const f=fixture(),results=[],errors=[];
    const recovery=createPlaybackRecovery(f.player,{timeoutMs:1000,maxRecoveries:1,shouldRecover:()=>true,
      onResult:result=>results.push(result),onError:error=>errors.push(error)});
    try{
      await f.player.loadSource(source);
      f.player.use(recovery.plugin);await flush();
      f.fail();await f.entered.promise;
      assert.equal(recovery.getState().busy,true);
      assert.equal(recovery.cancel(),true);
      const failure=cleanupFailure?new VideoSessionCleanupError([Error('cleanup failed')]):Error('obsolete provider rejection');
      f.held.reject(failure);await flush();
      assert.equal(recovery.getState().busy,false);
      assert.equal(recovery.getState().attempts,1);
      assert.equal(recovery.getState().lastOutcome,cleanupFailure?'failed':'cancelled');
      assert.deepEqual(results,cleanupFailure?[]:[{status:'cancelled',restoredPosition:null,resumed:false}]);
      assert.deepEqual(errors,cleanupFailure?[failure]:[]);
      assert.deepEqual(f.calls,['load','load']);
    }finally{f.player.destroy()}
  });
}

test('explicit cancellation preserves an unclassified aggregate provider failure',async()=>{
  const f=fixture(),controller=new AbortController(),failure=new AggregateError([Error('provider failure')]);
  try{
    await f.player.loadSource(source);
    const checkpoint=await capturePlaybackCheckpoint(f.player);
    const pending=recoverVideoPlayback(f.player,{checkpoint,timeoutMs:1000,signal:controller.signal});
    const rejected=assert.rejects(pending,error=>error===failure);
    await f.entered.promise;
    controller.abort();f.held.reject(failure);
    await rejected;
    assert.deepEqual(f.calls,['load','load']);
  }finally{f.player.destroy()}
});

test('an unclassified aggregate rejection does not notify a disposed automatic recovery observer',async()=>{
  const f=fixture(),errors=[],results=[];
  const recovery=createPlaybackRecovery(f.player,{timeoutMs:1000,maxRecoveries:1,shouldRecover:()=>true,
    onResult:result=>results.push(result),onError:error=>errors.push(error)});
  try{
    await f.player.loadSource(source);
    const remove=f.player.use(recovery.plugin);await flush();
    f.fail();await f.entered.promise;
    assert.equal(recovery.getState().busy,true);
    remove();
    f.held.reject(new AggregateError([Error('obsolete provider failure')]));
    await flush();
    assert.equal(recovery.getState().phase,'disposed');
    assert.equal(recovery.getState().busy,false);
    assert.deepEqual(errors,[]);
    assert.deepEqual(results,[]);
    assert.deepEqual(f.calls,['load','load']);
  }finally{f.player.destroy()}
});
