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
function fixture(getSize,onStart=()=>{}){
  const controller=new AbortController(),calls=[];
  let requested;
  const request=new Promise(resolve=>{requested=resolve});
  const manager={...boundary(),getCuePoints:()=>[],init(w,h){calls.push(['init',w,h])},start(){calls.push('start')},destroy(){calls.push('destroy')}};
  const loader={...boundary(),requestAds(_request,key){requested(key)},contentComplete(){calls.push('contentComplete')}};
  const provider=createImaAdProvider(sdk,loader,{createRequest:()=>({}),getSize});
  const context={signal:controller.signal,markStarted(){calls.push('markStarted');onStart();return !controller.signal.aborted}};
  return {controller,calls,manager,loader,provider,context,request,
    async load(){const key=await request;loader.emit('manager',{getUserRequestContext:()=>key,getAdsManager:()=>manager})},
    complete(){manager.emit('started',{getAd:()=>({isLinear:()=>true})});manager.emit('all')},
    clean(){assert.equal(loader.count()+manager.count(),0);assert.equal(calls.filter(v=>v==='destroy').length,1);assert.equal(calls.filter(v=>v==='contentComplete').length,1)}};
}

test('IMA initializes using the validated dimensions even when a start observer mutates the slot object',async()=>{
  const size={width:640,height:360},f=fixture(()=>size,()=>{size.width=0;size.height=NaN});
  const pending=f.provider.playBreak(f.context);
  await f.load();f.complete();
  assert.equal(await pending,'completed');
  assert.deepEqual(f.calls,['markStarted',['init',640,360],'start','destroy','contentComplete']);
  f.clean();
});

test('IMA obtains each slot dimension once and passes that validated pair to initialization',async()=>{
  let widthReads=0,heightReads=0;
  const f=fixture(()=>({get width(){return ++widthReads===1?640:0},get height(){return ++heightReads===1?360:0}}));
  const pending=f.provider.playBreak(f.context).then(value=>({value}),error=>({error}));
  await f.load();f.complete();
  assert.deepEqual(await pending,{value:'completed'});
  assert.equal(widthReads,1);assert.equal(heightReads,1);
  assert.deepEqual(f.calls,['markStarted',['init',640,360],'start','destroy','contentComplete']);
  f.clean();
});

test('IMA stops inspecting dimensions when a dimension getter cancels the request',async()=>{
  let heightReads=0,f;
  const reason=Error('content changed during size observation');
  f=fixture(()=>({get width(){f.controller.abort(reason);return 640},get height(){heightReads++;return 360}}));
  const pending=f.provider.playBreak(f.context),rejected=assert.rejects(pending,error=>error===reason);
  await f.load();await rejected;
  assert.equal(heightReads,0);
  assert.deepEqual(f.calls,['destroy','contentComplete']);
  f.clean();
  const next=createImaAdProvider(sdk,f.loader,{createRequest:()=>null,getSize:()=>({width:1,height:1})});
  assert.equal(await next.playBreak({signal:new AbortController().signal}),'no-fill');
});

test('IMA rejects a genuinely invalid slot before starting playback and releases the manager',async()=>{
  for(const size of [null,{width:0,height:360},{width:640,height:Infinity}]){
    const f=fixture(()=>size);
    const pending=f.provider.playBreak(f.context),rejected=assert.rejects(pending,RangeError);
    await f.load();await rejected;
    assert.deepEqual(f.calls,['destroy','contentComplete']);
    f.clean();
  }
});
