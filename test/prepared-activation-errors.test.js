import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoSessionManager,PreparedVideoSourceUnavailableError} from '../src/session.js';

const descriptor=src=>({kind:'custom',src});
function fixture(action){
  const calls=[],forwarded=[],observed=[],reported=[];
  const fatal={provider:'test',code:'network',message:'activation failed',fatal:true};
  let staged;
  function candidate(source,prepared){
    const errors=new Set();
    let registrations=0,removals=0;
    const emit=error=>{for(const listener of [...errors])listener(error)};
    const player=createVideoPlayer({
      getState:()=>({duration:100,paused:true}),subscribe:()=>()=>{},play(){},pause(){},
      subscribeErrors(listener){
        registrations++;errors.add(listener);
        return()=>{removals++;errors.delete(listener)};
      }
    });
    const session={
      source,player,
      async activate(){
        calls.push('activate:'+source.src);
        if(action==='fatal-sync')emit(fatal);
        else if(action==='fatal-async'){await Promise.resolve();emit(fatal)}
        else if(action==='warning')emit({...fatal,fatal:false});
        else if(action==='fallback'){
          emit(fatal);
          throw new PreparedVideoSourceUnavailableError();
        }
      },
      destroy(){player.destroy();calls.push('close:'+source.src+':'+prepared)}
    };
    return {session,errors,emit,registrations:()=>registrations,removals:()=>removals};
  }
  const manager=createVideoSessionManager({
    openSource(source){calls.push('open:'+source.src);return candidate(source,false).session},
    prepareSource(source){staged=candidate(source,true);return staged.session},
    onError:error=>reported.push(error)
  });
  manager.player.subscribeErrors(error=>forwarded.push(error));
  manager.player.subscribe(()=>observed.push(manager.source?.src??null));
  return {manager,calls,forwarded,observed,reported,fatal,staged:()=>staged};
}

for(const action of ['fatal-sync','fatal-async']){
  test('fatal SDK event during prepared '+action+' activation prevents adoption',async()=>{
    const f=fixture(action),{manager}=f,request=descriptor('next');
    try{
      assert.equal(await manager.prepare(request),true);
      await assert.rejects(manager.open(request),error=>{
        assert.equal(error.message,f.fatal.message);
        assert.deepEqual(error.cause,f.fatal);
        return true;
      });
      assert.equal(manager.source,null);
      assert.equal(manager.preparationReserved,false);
      assert.equal(f.staged().session.player.destroyed,true);
      assert.equal(f.staged().errors.size,0);
      assert.equal(f.staged().registrations(),1);
      assert.equal(f.staged().removals(),1);
      assert.equal(f.observed.includes('next'),false);
      assert.deepEqual(f.forwarded,[]);
      assert.deepEqual(f.calls,['activate:next','close:next:true']);
      await manager.open(descriptor('recovered'));
      assert.equal(manager.source.src,'recovered');
    }finally{await manager.destroy()}
  });
}

for(const action of ['normal','warning']){
  test('healthy prepared '+action+' activation retains one error subscription through adoption',async()=>{
    const f=fixture(action),{manager}=f,request=descriptor('next');
    try{
      await manager.prepare(request);
      await manager.open(request);
      assert.equal(manager.source.src,'next');
      assert.deepEqual(f.calls,['activate:next']);
      assert.deepEqual(f.forwarded,[]);
      assert.equal(f.staged().registrations(),1);
      assert.equal(f.staged().errors.size,1);
      f.staged().emit(f.fatal);
      assert.deepEqual(f.forwarded,[f.fatal]);
    }finally{await manager.destroy()}
    assert.equal(f.staged().errors.size,0);
    assert.equal(f.staged().removals(),1);
  });
}

test('explicit preactivation unavailability discards candidate errors before cold fallback',async()=>{
  const f=fixture('fallback'),{manager}=f,request=descriptor('next');
  try{
    await manager.prepare(request);
    await manager.open(request);
    assert.equal(manager.source.src,'next');
    assert.equal(manager.preparationReserved,false);
    assert.equal(f.staged().errors.size,0);
    assert.equal(f.staged().session.player.destroyed,true);
    assert.deepEqual(f.calls,['activate:next','close:next:true','open:next']);
    assert.deepEqual(f.forwarded,[]);
    assert.equal(f.reported.length,1);
    assert.ok(f.reported[0] instanceof PreparedVideoSourceUnavailableError);
  }finally{await manager.destroy()}
});
