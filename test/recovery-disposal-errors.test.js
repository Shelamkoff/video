import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPlaybackRecovery} from '../src/recovery.js';
import {VideoSessionCleanupError} from '../src/session.js';

function fixture({failReadinessCleanup=false,holdReload=false}={}){
  const state={currentTime:20,duration:40,paused:false,ended:false,live:false};
  const failure=Error('readiness unsubscribe failed');
  const listeners=new Set(),errors=new Set(),cleanups=[],commands=[];
  let started,resolveReload,rejectReload;
  const reading=new Promise(resolve=>{started=resolve});
  const reload=new Promise((resolve,reject)=>{resolveReload=resolve;rejectReload=reject});
  function subscribe(set,kind,listener){
    const waiting=player.sourceRevision>0;
    set.add(listener);
    return ()=>{
      set.delete(listener);
      if(waiting){
        cleanups.push(kind);
        if(kind==='state'&&failReadinessCleanup)throw failure;
      }
    };
  }
  const emit=()=>{for(const listener of [...listeners])listener()};
  const player={sourceRevision:0,contentRevision:0,capabilities:{errors:true,seek:true,timeline:true},
    getState(){if(player.sourceRevision===0)return state;started();return new Promise(()=>{})},
    getTimeline(){return {seekable:[[0,40]]}},
    subscribe(listener){return subscribe(listeners,'state',listener)},
    subscribeErrors(listener){return subscribe(errors,'errors',listener)},
    reloadSource(){
      commands.push('reload');player.sourceRevision++;emit();
      if(holdReload){started();return reload}
    },
    seek(position){commands.push(['seek',position])},play(){commands.push('play')}
  };
  return {player,failure,reading,resolveReload,rejectReload,cleanups,commands,
    subscriptions:()=>listeners.size+errors.size,
    fail(){for(const listener of [...errors])listener({fatal:true,message:'Playback failed'})}
  };
}

for(const scenario of ['readiness-cleanup','readiness-cancelled','session-cleanup','ordinary-rejection','reload-completed']){
  test('disposed recovery preserves only owned cleanup failures: '+scenario,async()=>{
    const holdReload=['session-cleanup','ordinary-rejection','reload-completed'].includes(scenario);
    const f=fixture({failReadinessCleanup:scenario==='readiness-cleanup',holdReload});
    const reports=[],results=[],publications=[],removers=[];
    const recovery=createPlaybackRecovery(f.player,{timeoutMs:1000,maxRecoveries:1,shouldRecover:()=>true,
      onError:error=>reports.push(error),onResult:result=>results.push(result)});
    recovery.subscribe(snapshot=>publications.push(snapshot));
    recovery.plugin.setup({player:f.player,onCleanup:remove=>removers.push(remove)});
    try{
      await new Promise(resolve=>setImmediate(resolve));
      f.fail();await f.reading;
      assert.equal(recovery.getState().busy,true);
      for(const remove of removers.splice(0).reverse())remove();
      const count=publications.length;
      const cleanupError=new VideoSessionCleanupError([f.failure]);
      if(scenario==='session-cleanup')f.rejectReload(cleanupError);
      if(scenario==='ordinary-rejection')f.rejectReload(Error('obsolete reload failed'));
      if(scenario==='reload-completed')f.resolveReload();
      await new Promise(resolve=>setImmediate(resolve));
      if(scenario==='readiness-cleanup'){
        assert.equal(reports.length,1);
        assert.ok(reports[0] instanceof AggregateError);
        assert.equal(reports[0].errors[1],f.failure);
      }else if(scenario==='session-cleanup')assert.deepEqual(reports,[cleanupError]);
      else assert.deepEqual(reports,[]);
      assert.deepEqual(results,[]);
      assert.equal(publications.length,count);
      assert.equal(recovery.getState().phase,'disposed');
      assert.equal(recovery.getState().busy,false);
      assert.equal(recovery.getState().lastOutcome,null);
      assert.deepEqual(f.commands,['reload']);
      assert.deepEqual(f.cleanups,holdReload?[]:['errors','state']);
      assert.equal(f.subscriptions(),0);
    }finally{for(const remove of removers.reverse())remove();if(holdReload)f.resolveReload()}
  });
}
