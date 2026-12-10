import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoSessionManager} from '../src/session.js';
import {createVideoPlaylist} from '../src/playlist.js';
import {createPlaylistPreload} from '../src/plugins/preload.js';

async function flush(){for(let i=0;i<120;i++)await Promise.resolve()}

function fixture({noOp=false,cancelOnFailure=false,legacy=false}={}){
  const calls=[],reports=[],prepared=[];
  const failure=Error('speculative network failure');
  let notify,preload,cancellation;
  let state={duration:100,currentTime:0,paused:false,ended:false,live:false};
  const actual=createVideoSessionManager({
    openSource(source){
      calls.push('open:'+source.src);
      const player=createVideoPlayer({
        getState:()=>state,subscribe(fn){notify=fn;return()=>{}},play(){},pause(){}
      });
      return {source,player,destroy(){player.destroy();calls.push('close:'+source.src)}};
    },
    prepareSource(source){
      calls.push('prepare:'+source.src);
      throw failure;
    }
  });
  const manager={
    player:actual.player,
    get preparationReserved(){return actual.preparationReserved},
    get preparedSource(){return actual.preparedSource},
    prepare(source){
      // A host may notify state listeners after terminal slot release but
      // before delivering the preparation promise's result to the plugin.
      return actual.prepare(source).then(result=>{
        notify();return result;
      },error=>{
        notify();
        if(cancelOnFailure)cancellation=preload.cancel();
        throw error;
      });
    },
    clearPrepared:id=>actual.clearPrepared(id)
  };
  if(!legacy)Object.defineProperty(manager,'preparationId',{get:()=>actual.preparationId});
  const list=createVideoPlaylist(actual.player,['a','b'].map(id=>({
    id,source:{kind:'native',src:noOp?'a':id}
  })));
  preload=createPlaylistPreload(manager,list,{leadSeconds:10,shouldPrepare:()=>true,
    onError:error=>reports.push(error),onPrepared:context=>prepared.push(context)});
  actual.player.use(preload.plugin);
  return {actual,list,preload,calls,reports,prepared,failure,
    update(position){state={...state,currentTime:position};notify()},
    cancelled:()=>cancellation,
    async destroy(){list.destroy();await actual.destroy()}
  };
}

for(const legacy of [false,true]){
  test('a terminal preparation failure survives a state notification before rejection ('+(legacy?'legacy':'identified')+' manager)',async()=>{
    const f=fixture({legacy});
    try{
      await f.list.next();await flush();
      f.update(95);await flush();
      assert.equal(f.actual.preparationReserved,false);
      assert.equal(f.preload.getState().phase,'failed');
      assert.deepEqual(f.reports,[f.failure]);
      assert.deepEqual(f.calls,['open:a','prepare:b']);
      assert.deepEqual(f.prepared,[]);
      f.update(98);f.preload.refresh();await flush();
      assert.deepEqual(f.calls,['open:a','prepare:b']);
      assert.deepEqual(f.reports,[f.failure]);
    }finally{await f.destroy()}
  });
}

test('a same-source no-op remains skipped when a state notification precedes completion',async()=>{
  const f=fixture({noOp:true});
  try{
    await f.list.next();await flush();
    f.update(95);await flush();
    assert.equal(f.actual.preparationReserved,false);
    assert.equal(f.preload.getState().phase,'skipped');
    assert.deepEqual(f.calls,['open:a']);
    assert.deepEqual(f.reports,[]);
    assert.deepEqual(f.prepared,[]);
    f.update(98);await flush();
    assert.deepEqual(f.calls,['open:a']);
  }finally{await f.destroy()}
});

test('explicit cancellation before a failed preparation result suppresses the obsolete failure',async()=>{
  const f=fixture({cancelOnFailure:true});
  try{
    await f.list.next();await flush();
    f.update(95);await flush();
    assert.ok(f.cancelled());await f.cancelled();
    assert.equal(f.preload.getState().phase,'idle');
    assert.equal(f.actual.preparationReserved,false);
    assert.deepEqual(f.reports,[]);
    assert.deepEqual(f.calls,['open:a','prepare:b']);
    f.update(98);await flush();
    assert.deepEqual(f.calls,['open:a','prepare:b']);
  }finally{await f.destroy()}
});
