import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoSessionManager} from '../src/session.js';

const descriptor=src=>({kind:'custom',src});
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
function fixture(){
  const gate=deferred(),calls=[];
  function session(source){
    const player=createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){}});
    return {
      player,source,
      activate(){calls.push('activate:'+source.src)},
      destroy(){player.destroy();calls.push('destroy:'+source.src)}
    };
  }
  const manager=createVideoSessionManager({
    async openSource(source){
      calls.push('open:'+source.src);
      if(source.src==='next')await gate.promise;
      return session(source);
    },
    prepareSource(source){
      calls.push('prepare:'+source.src);
      return session(source);
    }
  });
  return {manager,gate,calls};
}

test('nested source switching during preparation descriptor resolution cannot reserve a preparation',async()=>{
  const {manager,gate,calls}=fixture();
  let switching;
  await manager.open(descriptor('old'));
  try{
    const pending=manager.prepare({
      get kind(){switching=manager.open(descriptor('next'));return 'custom'},
      src:'target'
    });
    const reserved=manager.preparationReserved;
    const failure=assert.rejects(pending,/Cannot prepare during source switching/);
    gate.resolve();
    await failure;
    await switching;
    assert.equal(reserved,false);
    assert.equal(manager.preparationReserved,false);
    assert.equal(manager.preparationId,null);
    assert.equal(manager.preparedSource,null);
    assert.equal(manager.source.src,'next');
    assert.deepEqual(calls,['open:old','destroy:old','open:next']);
  }finally{gate.resolve();await switching;await manager.destroy()}
});

test('destruction during preparation descriptor resolution cannot reserve a late slot',async()=>{
  const {manager,calls}=fixture();
  await manager.open(descriptor('old'));
  let closing;
  const pending=manager.prepare({
    get kind(){closing=manager.destroy();return 'custom'},
    src:'target'
  });
  const reserved=manager.preparationReserved;
  await assert.rejects(pending,{name:'AbortError'});
  await closing;
  assert.equal(reserved,false);
  assert.equal(manager.preparationReserved,false);
  assert.equal(manager.preparationId,null);
  assert.equal(manager.source,null);
  assert.deepEqual(calls,['open:old','destroy:old']);
});

test('ordinary preparation still reserves synchronously and adopts only its matching session',async()=>{
  const {manager,calls}=fixture();
  await manager.open(descriptor('old'));
  try{
    const pending=manager.prepare(descriptor('target'));
    assert.equal(manager.preparationReserved,true);
    assert.equal(typeof manager.preparationId,'symbol');
    assert.equal(await pending,true);
    assert.equal(manager.preparedSource.src,'target');
    await manager.open(descriptor('target'));
    assert.equal(manager.source.src,'target');
    assert.equal(manager.preparationReserved,false);
    assert.deepEqual(calls,['open:old','prepare:target','destroy:old','activate:target']);
  }finally{await manager.destroy()}
});
