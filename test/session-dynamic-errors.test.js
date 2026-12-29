import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoSessionManager} from '../src/session.js';

const failure={provider:'test',code:'x',message:'Ordinary playback failed',fatal:true};
const source=src=>({kind:'native',src});
function entry(request,initiallySupported=false,failDuringRegistration=false){
  const states=new Set(),errors=new Set(),retired=[];
  let registrations=0,removals=0;
  const emit=()=>{for(const listener of [...states])listener()};
  const provider={getState:()=>({paused:true,duration:20}),play(){},pause(){},
    subscribe(listener){
      states.add(listener);
      if(failDuringRegistration){
        expose(false);listener();
        for(const notify of [...errors])notify(failure);
      }
      return()=>states.delete(listener);
    }
  };
  function expose(notify=true){
    provider.subscribeErrors=listener=>{
      registrations++;errors.add(listener);
      return()=>{removals++;errors.delete(listener);retired.push(listener)};
    };
    if(notify)emit();
  }
  if(initiallySupported)expose(false);
  const player=createVideoPlayer(provider,{dynamicCapabilities:true});
  return {player,provider,states,errors,retired,emit,expose,
    counts:()=>({registrations,removals}),
    session:{source:request,player,activate(){},async destroy(){player.destroy()}}};
}

for(const prepared of [false,true]){
  test('routed session renews its dynamic playback error subscription ('+(prepared?'prepared':'cold')+')',async()=>{
    const opened=[],forwarded=[];
    function open(request){
      const f=entry(request,request.src==='replacement');opened.push(f);return f.session;
    }
    const manager=createVideoSessionManager({openSource:open,prepareSource:open});
    const off=manager.player.subscribeErrors(error=>forwarded.push(error));
    try{
      if(prepared)await manager.prepare(source('initial'));
      await manager.open(source('initial'));
      const first=opened[0];
      assert.equal(first.errors.size,0);assert.equal(manager.player.capabilities.errors,true);
      first.expose();assert.equal(first.errors.size,1);
      const old=[...first.errors][0];
      old(failure);assert.deepEqual(forwarded,[failure]);
      for(let i=0;i<5;i++)first.emit();
      assert.deepEqual(first.counts(),{registrations:1,removals:0});
      delete first.provider.subscribeErrors;old(failure);first.emit();
      assert.equal(first.errors.size,0);assert.equal(forwarded.length,1);
      first.expose();old(failure);
      const replacementListener=[...first.errors][0];
      replacementListener({...failure,fatal:false});
      assert.deepEqual(forwarded,[failure,{...failure,fatal:false}]);
      await manager.open(source('replacement'));
      assert.deepEqual(first.counts(),{registrations:2,removals:2});
      assert.equal(first.states.size,0);assert.equal(first.errors.size,0);
      replacementListener(failure);
      const next=opened[1];
      assert.equal(next.errors.size,1);
      for(const listener of next.errors)listener(failure);
      assert.equal(forwarded.length,3);
    }finally{off();await manager.destroy()}
    assert.equal(opened.every(f=>f.states.size===0&&f.errors.size===0&&f.player.destroyed),true);
  });
}

test('session rejects a fatal error on a channel admitted during cold candidate state registration',async()=>{
  const candidate=entry(source('candidate'),false,true);
  const manager=createVideoSessionManager({openSource:()=>candidate.session});
  try{
    await assert.rejects(manager.open(source('candidate')),error=>{
      assert.equal(error.message,failure.message);
      assert.deepEqual(error.cause,failure);
      return true;
    });
    assert.equal(manager.source,null);assert.equal(candidate.player.destroyed,true);
    assert.equal(candidate.states.size,0);assert.equal(candidate.errors.size,0);
    assert.deepEqual(candidate.counts(),{registrations:1,removals:1});
  }finally{await manager.destroy()}
});

test('a failed error subscription during state registration cannot publish the candidate',async()=>{
  const candidate=entry(source('candidate'));
  const subscribe=candidate.provider.subscribe;
  candidate.provider.subscribe=listener=>{
    const remove=subscribe(listener);
    candidate.provider.subscribeErrors=()=>{throw false};
    listener();
    return remove;
  };
  const manager=createVideoSessionManager({openSource:()=>candidate.session});
  try{
    await assert.rejects(manager.open(source('candidate')),reason=>reason===false);
    assert.equal(manager.source,null);
    assert.equal(candidate.player.destroyed,true);
    assert.equal(candidate.states.size,0);
  }finally{await manager.destroy()}
});

test('active error registration failures are reported once and a renewed channel can recover',async()=>{
  const active=entry(source('active')),reports=[],forwarded=[];
  const manager=createVideoSessionManager({openSource:()=>active.session,onError:error=>reports.push(error)});
  const off=manager.player.subscribeErrors(error=>forwarded.push(error));
  try{
    await manager.open(source('active'));
    const registration=new Error('error observer unavailable');
    active.provider.subscribeErrors=()=>{throw registration};
    active.emit();active.emit();
    assert.deepEqual(reports,[registration]);
    assert.equal(manager.source.src,'active');
    delete active.provider.subscribeErrors;
    active.emit();active.expose();
    for(const listener of active.errors)listener(failure);
    assert.deepEqual(forwarded,[failure]);
  }finally{off();await manager.destroy()}
  assert.equal(active.errors.size,0);
});
