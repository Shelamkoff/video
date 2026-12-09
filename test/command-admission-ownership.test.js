import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer,SourceLoadInProgressError} from '../src/index.js';

function deferred(){let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
const descriptor=src=>({kind:'custom',src});
function fixture(extra={},options={}){
  const calls=[];
  const provider={getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},
    loadSource(value){calls.push(value.src)},...extra};
  return {player:createVideoPlayer(provider,options),provider,calls};
}

test('destroying during source descriptor normalization does not admit a source load',async()=>{
  const {player,provider,calls}=fixture({},{dynamicCapabilities:true});
  let capabilityReads=0;
  Object.defineProperty(provider,'loadSource',{get(){
    capabilityReads++;
    return ()=>calls.push('load');
  }});
  await assert.rejects(player.loadSource({get kind(){player.destroy();return 'custom'},src:'next'}),/destroyed/);
  assert.equal(player.sourceRevision,0);
  assert.equal(player.contentRevision,0);
  assert.equal(player.sourceLoading,false);
  assert.equal(capabilityReads,0);
  assert.deepEqual(calls,[]);
});

test('destroying during dynamic capability discovery leaves source revisions unchanged',async()=>{
  const {player,provider,calls}=fixture({},{dynamicCapabilities:true});
  const load=provider.loadSource;
  let armed=true;
  Object.defineProperty(provider,'loadSource',{get(){
    if(armed){armed=false;player.destroy()}
    return load;
  }});
  await assert.rejects(player.loadSource(descriptor('next')),/destroyed/);
  assert.equal(player.sourceRevision,0);
  assert.equal(player.contentRevision,0);
  assert.equal(player.sourceLoading,false);
  assert.deepEqual(calls,[]);
});

test('nested load admitted during capability discovery retains the source reservation',async()=>{
  const gate=deferred(),{player,provider,calls}=fixture({},{dynamicCapabilities:true});
  let armed=true,nested;
  const load=function(value){calls.push(value.src);return value.src==='nested'?gate.promise:undefined};
  Object.defineProperty(provider,'loadSource',{get(){
    if(armed){armed=false;nested=player.loadSource(descriptor('nested'))}
    return load;
  }});
  try{
    await assert.rejects(player.loadSource(descriptor('outer')),SourceLoadInProgressError);
    assert.equal(player.sourceRevision,1);
    assert.equal(player.contentRevision,1);
    assert.equal(player.sourceLoading,true);
    assert.deepEqual(calls,['nested']);
  }finally{gate.resolve();await nested;player.destroy()}
});

for(const [name,args] of [['play',[]],['seek',[12]],['pause',[]],['setVolume',[.5]]]){
  test(name+' invokes exactly the validated method with its provider receiver',async()=>{
    const {player,provider}=fixture({[name](){}});
    let reads=0,receiver;
    const calls=[];
    Object.defineProperty(provider,name,{get(){
      reads++;
      return reads===1?function(...values){receiver=this;calls.push(values)}:()=>calls.push('wrong method');
    }});
    try{
      await player[name](...args);
      assert.equal(reads,1);
      assert.equal(receiver,provider);
      assert.deepEqual(calls,[args]);
    }finally{player.destroy()}
  });
}

for(const [name,args] of [['pause',[]],['seek',[10]]]){
  test(name+' cannot invoke a provider method after its accessor destroys the controller',async()=>{
    const {player,provider}=fixture({[name](){}});
    let calls=0;
    Object.defineProperty(provider,name,{get(){player.destroy();return ()=>calls++}});
    await assert.rejects(player[name](...args),/destroyed/);
    assert.equal(calls,0);
  });
}
