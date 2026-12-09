import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPlaybackRecovery} from '../src/recovery.js';

const state={currentTime:20,duration:40,paused:false,ended:false,live:false};
const failure={provider:'custom',code:'network',message:'Network failure',fatal:true};
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(mapped=true){
  const listeners=new Set(),errorListeners=new Set(),cleanups=[],errors=[],classified=[],reloads=[];
  let reads=0,projections=0,reader=()=>state,gate=()=>false,resolveHook=()=>{};
  const player={sourceRevision:0,contentRevision:0,capabilities:{errors:true},
    getState(){reads++;return reader()},reloadSource(){reloads.push('reload')},
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    subscribeErrors(fn){errorListeners.add(fn);return()=>errorListeners.delete(fn)}};
  const original={player,sourceRevision:0,project(raw){projections++;return {...raw,currentTime:8}},resolveSeek:time=>time};
  let mapping=original;
  const controller=createPlaybackRecovery(player,{timeoutMs:1000,maxRecoveries:1,
    blocked:()=>gate(),shouldRecover(error,checkpoint){classified.push([error,checkpoint]);return false},
    ...(mapped?{coordinates(){resolveHook();return mapping}}:{}),onError:error=>errors.push(error)});
  controller.plugin.setup({player,onCleanup:fn=>cleanups.push(fn)});
  const dispose=()=>{while(cleanups.length)cleanups.pop()()};
  return {controller,player,errors,classified,reloads,dispose,reads:()=>reads,projections:()=>projections,
    emit(){for(const fn of [...listeners])fn()},fail(){for(const fn of [...errorListeners])fn(failure)},
    setGate(fn){gate=fn},onResolve(fn){resolveHook=fn},removeMapping(){mapping=null},
    hold(){let resolve,reject;const pending=new Promise((a,b)=>{resolve=a;reject=b});reader=()=>pending;return {resolve,reject}}};
}

for(const mapped of [false,true]){
  test('automatic recovery does not read media after its admission gate removes the plugin (mapped='+mapped+')',async()=>{
    const f=fixture(mapped);
    try{
      await settle();const before=f.reads();
      f.setGate(()=>{f.dispose();return false});
      f.emit();await settle();
      assert.equal(f.controller.getState().phase,'disposed');
      assert.equal(f.reads(),before);
      assert.deepEqual(f.errors,[]);assert.deepEqual(f.reloads,[]);
    }finally{f.dispose()}
  });
}

for(const callback of ['gate','resolver']){
  test('automatic recovery discards a late state before projection when '+callback+' removes the plugin',async()=>{
    const f=fixture();
    try{
      await settle();const before=f.projections(),reads=f.reads(),held=f.hold();f.emit();
      assert.equal(f.reads(),reads+1);
      let resolutions=0;
      if(callback==='gate'){
        f.setGate(()=>{f.dispose();return false});
        f.onResolve(()=>{resolutions++});
      }else f.onResolve(()=>f.dispose());
      held.resolve(state);await settle();
      assert.equal(f.controller.getState().phase,'disposed');
      assert.equal(f.projections(),before);
      if(callback==='gate')assert.equal(resolutions,0);
      assert.deepEqual(f.errors,[]);assert.deepEqual(f.reloads,[]);
    }finally{f.dispose()}
  });
}

test('automatic recovery does not report a rejected observation belonging to obsolete content metadata',async()=>{
  const f=fixture();
  try{
    await settle();const held=f.hold();f.emit();f.removeMapping();
    held.reject(Error('obsolete state read'));await settle();
    assert.deepEqual(f.errors,[]);f.fail();assert.deepEqual(f.classified,[]);assert.deepEqual(f.reloads,[]);
  }finally{f.dispose()}
});

test('automatic recovery retains current checkpoint semantics and reports an actual current read failure',async()=>{
  for(const mapped of [false,true]){
    const f=fixture(mapped);
    try{
      await settle();f.fail();
      const checkpoint={sourceRevision:0,contentRevision:0,position:mapped?8:20,resume:true,...(mapped?{coordinateSpace:'content'}:{})};
      assert.deepEqual(f.classified,[[failure,checkpoint]]);
      const held=f.hold(),error=Error('current state read');f.emit();held.reject(error);await settle();
      assert.deepEqual(f.errors,[error]);assert.deepEqual(f.reloads,[]);
    }finally{f.dispose()}
  }
});
