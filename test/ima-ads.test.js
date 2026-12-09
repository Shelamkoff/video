import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createImaAdProvider} from '../src/ads/ima.js';

const sdk={
  AdsManagerLoadedEvent:{Type:{ADS_MANAGER_LOADED:'manager'}},
  AdErrorEvent:{Type:{AD_ERROR:'error'}},
  AdEvent:{Type:{LOADED:'loaded',LINEAR_CHANGED:'linear',STARTED:'started',COMPLETE:'complete',SKIPPED:'skipped',ALL_ADS_COMPLETED:'all'}},
  AdError:{ErrorCode:{VAST_EMPTY_RESPONSE:1009,VAST_NO_ADS_AFTER_WRAPPER:303}}
};
function boundary(){
  const listeners=new Map();
  return {
    addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn)},
    removeEventListener(name,fn){listeners.get(name)?.delete(fn)},
    emit(name,event){for(const fn of [...(listeners.get(name)??[])])fn(event)},
    count(){return [...listeners.values()].reduce((sum,set)=>sum+set.size,0)}
  };
}
function fixture(options={}){
  const calls=[];
  const manager={...boundary(),getCuePoints:()=>[],init(w,h){calls.push(['init',w,h])},start(){calls.push('start')},destroy(){calls.push('destroy')}};
  let key;
  const loader={...boundary(),requestAds(request,context){key=context;calls.push(['request',request])},contentComplete(){calls.push('contentComplete')}};
  const request={adTagUrl:'https://ads.example/vast'};
  const provider=createImaAdProvider(sdk,loader,{createRequest:()=>request,getSize:()=>({width:640,height:360}),...options});
  return {calls,loader,manager,provider,request,key:()=>key,
    load(context=key){loader.emit('manager',{getUserRequestContext:()=>context,getAdsManager(playhead){assert.equal(playhead.currentTime,0);calls.push('manager');return manager}})},
    error(code,context=key){loader.emit('error',{getUserRequestContext:()=>context,getError:()=>({getErrorCode:()=>code,getMessage:()=> 'SDK failure'})})}};
}
function context(){
  const controller=new AbortController();let started=0;
  const value={break:{id:'pre',position:'pre'},sourceRevision:0,signal:controller.signal,markStarted(){started++;return !controller.signal.aborted}};
  return {controller,value,started:()=>started};
}
async function flush(){for(let i=0;i<24;i++)await Promise.resolve()}
const linear={getAd:()=>({isLinear:()=>true})};

test('IMA reuses a borrowed loader and waits for the entire linear ad pod',async()=>{
  const f=fixture(),r=context();
  const pending=f.provider.playBreak(r.value);await flush();
  assert.deepEqual(f.calls,[['request',f.request]]);
  f.load({});f.error(1009,{});assert.equal(r.started(),0);
  f.load();
  assert.equal(r.started(),1);
  assert.deepEqual(f.calls,[['request',f.request],'manager',['init',640,360],'start']);
  f.manager.emit('loaded',linear);f.manager.emit('started',linear);f.manager.emit('complete');
  let done=false;pending.then(()=>{done=true});await flush();assert.equal(done,false);
  f.manager.emit('started',linear);f.manager.emit('skipped');f.manager.emit('all');
  assert.equal(await pending,'skipped');
  assert.deepEqual(f.calls.slice(-2),['destroy','contentComplete']);
  assert.equal(f.loader.count()+f.manager.count(),0);
  const oldKey=f.key(),next=context(),second=f.provider.playBreak(next.value);await flush();
  assert.notEqual(f.key(),oldKey);
  f.error(303,oldKey);f.load();f.manager.emit('started',linear);f.manager.emit('all');
  assert.equal(await second,'completed');assert.equal(next.started(),1);
  assert.equal(f.loader.count()+f.manager.count(),0);
});

test('IMA only returns no-fill for explicit pre-start empty requests and loader errors',async()=>{
  const empty=fixture({createRequest:()=>null}),r=context();
  assert.equal(await empty.provider.playBreak(r.value),'no-fill');
  assert.deepEqual(empty.calls,[]);assert.equal(r.started(),0);
  for(const code of [1009,303,402]){
    const f=fixture(),r=context(),pending=f.provider.playBreak(r.value);
    const result=code===402?assert.rejects(pending,error=>error.name==='ImaAdError'&&error.code===402):pending;
    await flush();f.error(code);
    if(code===402)await result;else assert.equal(await result,'no-fill');
    assert.equal(r.started(),0);
    assert.deepEqual(f.calls.slice(-1),['contentComplete']);
    assert.equal(f.loader.count(),0);
  }
});

test('IMA rejects scheduled rules and non-linear creatives without claiming successful playback',async()=>{
  const scheduled=fixture(),r=context();scheduled.manager.getCuePoints=()=>[0,30,-1];
  const pending=scheduled.provider.playBreak(r.value),rejected=assert.rejects(pending,/VMAP/);
  await flush();scheduled.load();await rejected;
  assert.equal(r.started(),0);
  assert.deepEqual(scheduled.calls.slice(-2),['destroy','contentComplete']);
  for(const event of ['loaded','linear','started']){
    const f=fixture(),r=context(),pending=f.provider.playBreak(r.value),rejected=assert.rejects(pending,/Non-linear/);
    await flush();f.load();f.manager.emit(event,{getAd:()=>({isLinear:()=>false})});await rejected;
    assert.equal(r.started(),1);assert.equal(f.loader.count()+f.manager.count(),0);
  }
  const f=fixture(),pending2=f.provider.playBreak(context().value),rejected2=assert.rejects(pending2,/without confirmed/);
  await flush();f.load();f.manager.emit('all');await rejected2;
  assert.deepEqual(f.calls.slice(-2),['destroy','contentComplete']);
});

test('abort during SDK load preserves the reservation until the matching response',async()=>{
  const f=fixture(),r=context(),pending=f.provider.playBreak(r.value),rejected=assert.rejects(pending,{name:'AbortError'});
  await flush();r.controller.abort();
  const second=createImaAdProvider(sdk,f.loader,{createRequest:()=>null,getSize:()=>({width:1,height:1})});
  await assert.rejects(second.playBreak(context().value),/reserved/);
  f.error(1009,{});assert.equal(f.loader.count(),2);
  f.load();await rejected;
  assert.equal(r.started(),0);
  assert.deepEqual(f.calls,[['request',f.request],'manager','destroy','contentComplete']);
  assert.equal(await second.playBreak(context().value),'no-fill');
  assert.equal(f.loader.count()+f.manager.count(),0);
});

test('abort during playback destroys only its manager and ignores late events',async()=>{
  const f=fixture(),r=context(),pending=f.provider.playBreak(r.value),rejected=assert.rejects(pending,{name:'AbortError'});
  await flush();f.load();f.manager.emit('started',linear);
  r.controller.abort();await rejected;f.manager.emit('all');
  assert.equal(r.started(),1);
  assert.deepEqual(f.calls.slice(-2),['destroy','contentComplete']);
  assert.equal(f.loader.count()+f.manager.count(),0);
});

test('IMA SDK errors, invalid size and cleanup failures release all possible resources',async()=>{
  const size=fixture({getSize:()=>({width:0,height:100})}),r=context();
  const pending=size.provider.playBreak(r.value),rejected=assert.rejects(pending,RangeError);
  await flush();size.load();await rejected;assert.equal(r.started(),0);
  const f=fixture(),pending2=f.provider.playBreak(context().value),rejected2=assert.rejects(pending2,error=>error.code===405);
  await flush();f.load();f.manager.emit('error',{getError:()=>({getErrorCode:()=>405,getMessage:()=> 'decode'})});await rejected2;
  assert.equal(f.loader.count()+f.manager.count(),0);
  const bad=fixture();bad.manager.destroy=()=>{throw Error('destroy failed')};bad.loader.contentComplete=()=>{throw Error('complete failed')};
  const pending3=bad.provider.playBreak(context().value),rejected3=assert.rejects(pending3,error=>error instanceof AggregateError&&error.errors.length===2);
  await flush();bad.load();bad.manager.emit('started',linear);bad.manager.emit('all');await rejected3;
  assert.equal(bad.loader.count()+bad.manager.count(),0);
});

test('IMA validates setup, invalid request and aborted factory results',async()=>{
  const f=fixture();
  assert.throws(()=>createImaAdProvider(sdk,f.loader,{createRequest:()=>null}),TypeError);
  assert.throws(()=>createImaAdProvider({},f.loader,{createRequest:()=>null,getSize:()=>({width:1,height:1})}),TypeError);
  assert.throws(()=>createImaAdProvider(sdk,{}, {createRequest:()=>null,getSize:()=>({width:1,height:1})}),TypeError);
  const invalid=fixture({createRequest:()=>undefined});
  await assert.rejects(invalid.provider.playBreak(context().value),TypeError);
  let resolve;
  const delayed=fixture({createRequest:()=>new Promise(r=>{resolve=r})}),r=context();
  const pending=delayed.provider.playBreak(r.value),rejected=assert.rejects(pending,{name:'AbortError'});
  r.controller.abort();resolve({});await rejected;
  assert.deepEqual(delayed.calls,[]);
  await assert.rejects(delayed.provider.playBreak(r.value),{name:'AbortError'});
});


test('IMA abort during cue point inspection or slot sizing stops initialization and releases the loader',async()=>{
  for(const phase of ['cue points','slot size']){
    const r=context(),reason=Error('opening cancelled during '+phase);
    let sizeReads=0,sizePropertyReads=0,registrations=0;
    const f=fixture({getSize(){
      sizeReads++;
      if(phase==='slot size')r.controller.abort(reason);
      return {get width(){sizePropertyReads++;return 640},height:360};
    }});
    const add=f.manager.addEventListener;
    f.manager.addEventListener=(...args)=>{registrations++;add(...args)};
    if(phase==='cue points')f.manager.getCuePoints=()=>{r.controller.abort(reason);return []};
    const pending=f.provider.playBreak(r.value),rejected=assert.rejects(pending,error=>error===reason);
    await flush();f.load();await rejected;
    assert.equal(sizeReads,phase==='cue points'?0:1);
    assert.equal(sizePropertyReads,0);
    assert.equal(registrations,0);
    assert.equal(r.started(),0);
    assert.deepEqual(f.calls,[['request',f.request],'manager','destroy','contentComplete']);
    assert.equal(f.loader.count()+f.manager.count(),0);
    const next=createImaAdProvider(sdk,f.loader,{createRequest:()=>null,getSize:()=>({width:1,height:1})});
    assert.equal(await next.playBreak(context().value),'no-fill');
  }
});

test('IMA cancellation during manager event registration prevents all remaining registrations',async()=>{
  const f=fixture(),r=context(),reason=Error('registration interrupted'),installed=[];
  const add=f.manager.addEventListener;
  f.manager.addEventListener=(name,fn)=>{
    installed.push(name);
    add(name,fn);
    if(installed.length===1)r.controller.abort(reason);
  };
  const pending=f.provider.playBreak(r.value),rejected=assert.rejects(pending,error=>error===reason);
  await flush();f.load();await rejected;
  assert.deepEqual(installed,['error']);
  assert.equal(f.loader.count()+f.manager.count(),0);
  assert.equal(r.started(),0);
  assert.deepEqual(f.calls,[['request',f.request],'manager','destroy','contentComplete']);
  const next=createImaAdProvider(sdk,f.loader,{createRequest:()=>null,getSize:()=>({width:1,height:1})});
  assert.equal(await next.playBreak(context().value),'no-fill');
});


test('IMA releases the manager returned after a reentrant matched loader error',async()=>{
  for(const cleanupFailure of [false,true]){
    const f=fixture(),r=context(),cleanup=Error('manager cleanup failed');
    if(cleanupFailure)f.manager.destroy=()=>{f.calls.push('destroy');throw cleanup};
    const pending=f.provider.playBreak(r.value),rejected=assert.rejects(pending,error=>{
      if(cleanupFailure)return error instanceof AggregateError&&error.errors.length===2&&
        error.errors[0].name==='ImaAdError'&&error.errors[0].code===402&&error.errors[1]===cleanup;
      return error.name==='ImaAdError'&&error.code===402;
    });
    await flush();
    f.loader.emit('manager',{
      getUserRequestContext:()=>f.key(),
      getAdsManager(){
        f.calls.push('manager');
        f.error(402);
        // Terminal delivery has occurred, but the SDK acquisition has not
        // returned its owned resource yet. Cleanup cannot finish here.
        assert.deepEqual(f.calls,[['request',f.request],'manager']);
        return f.manager;
      }
    });
    await rejected;
    assert.equal(r.started(),0);
    assert.deepEqual(f.calls,[['request',f.request],'manager','destroy','contentComplete']);
    assert.equal(f.loader.count()+f.manager.count(),0);
    const next=createImaAdProvider(sdk,f.loader,{createRequest:()=>null,getSize:()=>({width:1,height:1})});
    assert.equal(await next.playBreak(context().value),'no-fill');
  }
});

test('IMA ignores duplicate manager-loaded events during synchronous manager acquisition',async()=>{
  const f=fixture(),r=context();let acquisitions=0;
  const duplicate={
    getUserRequestContext:()=>f.key(),
    getAdsManager(){
      acquisitions++;
      return f.manager;
    }
  };
  const pending=f.provider.playBreak(r.value);
  const outcome=pending.then(value=>({value}),error=>({error}));
  await flush();
  try{
    f.loader.emit('manager',{
      getUserRequestContext:()=>f.key(),
      getAdsManager(){
        acquisitions++;
        f.calls.push('manager');
        f.loader.emit('manager',duplicate);
        return f.manager;
      }
    });
    assert.equal(acquisitions,1);
    assert.equal(r.started(),1);
    assert.deepEqual(f.calls,[['request',f.request],'manager',['init',640,360],'start']);
    f.manager.emit('started',linear);f.manager.emit('all');
    assert.deepEqual(await outcome,{value:'completed'});
    assert.deepEqual(f.calls.slice(-2),['destroy','contentComplete']);
    assert.equal(f.loader.count()+f.manager.count(),0);
  }finally{r.controller.abort();await outcome}
});


test('IMA completion observes cancellation during terminal SDK cleanup',async()=>{
  for(const outcome of ['completed','skipped','no-fill']){
    const f=fixture(),r=context(),reason=Error('content changed during SDK cleanup');
    const complete=f.loader.contentComplete.bind(f.loader);
    f.loader.contentComplete=()=>{complete();r.controller.abort(reason)};
    const running=f.provider.playBreak(r.value);
    const rejected=assert.rejects(running,error=>error===reason);
    await flush();
    if(outcome==='no-fill')f.error(1009);
    else{
      f.load();f.manager.emit('started',linear);
      f.manager.emit(outcome==='skipped'?'skipped':'complete');
      f.manager.emit('all');
    }
    await rejected;
    assert.equal(f.loader.count()+f.manager.count(),0);
    assert.equal(f.calls.filter(call=>call==='contentComplete').length,1);
    assert.equal(f.calls.filter(call=>call==='destroy').length,outcome==='no-fill'?0:1);
    const next=createImaAdProvider(sdk,f.loader,{createRequest:()=>null,getSize:()=>({width:1,height:1})});
    assert.equal(await next.playBreak(context().value),'no-fill');
  }
});

test('IMA preserves terminal cleanup errors when cleanup also cancels the request',async()=>{
  const f=fixture(),r=context(),failure=Error('cleanup failed');
  f.loader.contentComplete=()=>{r.controller.abort(Error('cancelled'));throw failure};
  const running=f.provider.playBreak(r.value);
  const rejected=assert.rejects(running,error=>error instanceof AggregateError&&error.errors.includes(failure));
  await flush();f.load();f.manager.emit('started',linear);f.manager.emit('all');
  await rejected;
  assert.equal(f.loader.count()+f.manager.count(),0);
});
