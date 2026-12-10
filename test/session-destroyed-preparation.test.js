import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoSessionManager,PreparedVideoSourceUnavailableError,VideoSessionCleanupError} from '../src/session.js';

const source={kind:'native',src:'next.mp4'};

function fixture(phase,{failDisposal=false}={}){
  const calls=[],reports=[],entries=[];
  const failure=Error('prepared disposal failed');
  let staged;
  function make(request,prepared){
    const errors=new Set();
    const player=createVideoPlayer({
      getState:()=>({duration:100,paused:true}),subscribe:()=>()=>{},
      subscribeErrors(listener){
        errors.add(listener);
        if(prepared&&phase==='error-registration')player.destroy();
        return()=>errors.delete(listener);
      },
      play(){},pause(){}
    });
    const session={
      source:request,player,
      activate(){calls.push('activate:prepared')},
      destroy(){
        player.destroy();
        calls.push(prepared?'dispose:prepared':'dispose:cold');
        if(prepared&&failDisposal)throw failure;
      }
    };
    entries.push({session,errors});
    return session;
  }
  const manager=createVideoSessionManager({
    openSource(request){calls.push('open:cold');return make(request,false)},
    prepareSource(request){staged=make(request,true);return staged},
    onError:error=>reports.push(error)
  });
  return {manager,calls,reports,entries,failure,staged:()=>staged};
}

for(const phase of ['before-adoption','error-registration']){
  test('destroyed prepared player is discarded before activation ('+phase+')',async()=>{
    const f=fixture(phase),{manager}=f;
    try{
      assert.equal(await manager.prepare(source),true);
      if(phase==='before-adoption')f.staged().player.destroy();
      await manager.open(source);
      assert.deepEqual(manager.source,source);
      assert.deepEqual(f.calls,['dispose:prepared','open:cold']);
      assert.equal(f.staged().player.destroyed,true);
      assert.equal(f.entries[0].errors.size,0);
      assert.equal(f.entries[1].session.player.destroyed,false);
      assert.equal(manager.preparationReserved,false);
      assert.equal(f.reports.length,1);
      assert.ok(f.reports[0] instanceof PreparedVideoSourceUnavailableError);
    }finally{await manager.destroy()}
    assert.deepEqual(f.calls,['dispose:prepared','open:cold','dispose:cold']);
    assert.equal(f.entries.every(entry=>entry.session.player.destroyed&&entry.errors.size===0),true);
  });
}

test('destroyed prepared player with failed disposal cannot open a replacement',async()=>{
  const f=fixture('before-adoption',{failDisposal:true}),{manager}=f;
  try{
    await manager.prepare(source);
    f.staged().player.destroy();
    await assert.rejects(manager.open(source),error=>{
      assert.ok(error instanceof VideoSessionCleanupError);
      assert.ok(error.errors[0] instanceof PreparedVideoSourceUnavailableError);
      assert.deepEqual(error.errors[1].errors,[f.failure]);
      return true;
    });
    assert.equal(manager.source,null);
    assert.deepEqual(f.calls,['dispose:prepared']);
    assert.equal(manager.preparationReserved,false);
    await assert.rejects(manager.open(source),/requires replacement/);
    await assert.rejects(manager.prepare(source),/requires replacement/);
  }finally{await manager.destroy()}
});

test('a live prepared player still activates without a duplicate open',async()=>{
  const f=fixture('healthy'),{manager}=f;
  try{
    await manager.prepare(source);
    await manager.open(source);
    assert.deepEqual(manager.source,source);
    assert.deepEqual(f.calls,['activate:prepared']);
    assert.equal(f.staged().player.destroyed,false);
    assert.equal(f.entries[0].errors.size,1);
    assert.equal(manager.preparationReserved,false);
    assert.deepEqual(f.reports,[]);
  }finally{await manager.destroy()}
  assert.deepEqual(f.calls,['activate:prepared','dispose:prepared']);
  assert.equal(f.entries[0].errors.size,0);
});
