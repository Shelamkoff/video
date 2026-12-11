import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVimeoProvider} from '../src/vimeo.js';

function deferred(){
  let resolve,reject;
  const promise=new Promise((a,b)=>{resolve=a;reject=b});
  return {promise,resolve,reject};
}
function fixture(){
  const loads=[];
  const sdk={
    on(){},off(){},play(){},pause(){},
    getCurrentTime:async()=>18,getDuration:async()=>120,getPaused:async()=>true,
    getEnded:async()=>false,getSeeking:async()=>false,getVolume:async()=>1,
    getMuted:async()=>false,getPlaybackRate:async()=>1,
    loadVideo(id){const wait=deferred();loads.push({id,wait});return wait.promise}
  };
  return {sdk,loads,provider:createVimeoProvider(sdk)};
}
const source=n=>({kind:'vimeo',src:String(n)});

for(const order of [[0,1],[1,0]]){
  for(const outcome of ['resolve','reject']){
    test('Vimeo direct overlapping loads retain pending ownership: '+order.join(',')+' '+outcome,async()=>{
      const {provider,loads}=fixture();
      const pending=[provider.loadSource(source(123)),provider.loadSource(source(456))];
      assert.deepEqual(loads.map(x=>x.id),[123,456]);
      assert.equal((await provider.getState()).loading,true);
      const first=order[0],last=order[1];
      if(outcome==='reject'){
        const failure=Error('SDK load rejected');
        const rejected=assert.rejects(pending[first],error=>error===failure);
        loads[first].wait.reject(failure);await rejected;
      }else{
        loads[first].wait.resolve();await pending[first];
      }
      assert.equal((await provider.getState()).loading,true);
      loads[last].wait.resolve();await pending[last];
      assert.equal((await provider.getState()).loading,null);
      const next=provider.loadSource(source(789));
      assert.equal((await provider.getState()).loading,true);
      loads[2].wait.resolve();await next;
      assert.equal((await provider.getState()).loading,null);
    });
  }
}

test('Vimeo synchronous SDK rejection releases only its own load',async()=>{
  const {provider,loads,sdk}=fixture(),failure=Error('SDK failure');
  const first=provider.loadSource(source(123));
  sdk.loadVideo=()=>{throw failure};
  await assert.rejects(provider.loadSource(source(456)),error=>error===failure);
  assert.equal((await provider.getState()).loading,true);
  loads[0].wait.resolve();await first;
  assert.equal((await provider.getState()).loading,null);
  await assert.rejects(provider.loadSource(source(789)),error=>error===failure);
  assert.equal((await provider.getState()).loading,null);
});

test('Vimeo invalid direct source does not revoke pending load ownership',async()=>{
  const {provider,loads}=fixture();
  const first=provider.loadSource(source(123));
  await assert.rejects(provider.loadSource(source(0)),RangeError);
  assert.deepEqual(loads.map(x=>x.id),[123]);
  assert.equal((await provider.getState()).loading,true);
  loads[0].wait.resolve();await first;
  assert.equal((await provider.getState()).loading,null);
});

test('Vimeo nested direct load retains both SDK requests',async()=>{
  const {provider,loads,sdk}=fixture();
  let nested;
  const load=sdk.loadVideo.bind(sdk);
  sdk.loadVideo=id=>{
    const pending=load(id);
    if(id===123)nested=provider.loadSource(source(456));
    return pending;
  };
  const outer=provider.loadSource(source(123));
  assert.ok(nested);assert.deepEqual(loads.map(x=>x.id),[123,456]);
  loads[1].wait.resolve();await nested;
  assert.equal((await provider.getState()).loading,true);
  loads[0].wait.resolve();await outer;
  assert.equal((await provider.getState()).loading,null);
});

test('Vimeo controller still rejects overlapping managed loads before SDK admission',async()=>{
  const {provider,loads}=fixture();
  const player=createVideoPlayer(provider);
  try{
    const first=player.loadSource(source(123));
    await assert.rejects(player.loadSource(source(456)),/source.*(progress|pending)/i);
    assert.deepEqual(loads.map(x=>x.id),[123]);
    assert.equal(player.sourceLoading,true);
    assert.equal((await player.getState()).loading,true);
    loads[0].wait.resolve();await first;
    assert.equal(player.sourceLoading,false);
    assert.equal((await player.getState()).loading,null);
  }finally{player.destroy()}
});
