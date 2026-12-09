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
function fixture(){
  const calls=[];
  let requested;
  const request=new Promise(resolve=>{requested=resolve});
  const manager={...boundary(),getCuePoints:()=>[],init(){calls.push('init')},start(){calls.push('start')},destroy(){calls.push('destroy')}};
  const loader={...boundary(),requestAds(_request,key){requested(key)},contentComplete(){calls.push('contentComplete')}};
  const provider=createImaAdProvider(sdk,loader,{createRequest:()=>({}),getSize:()=>({width:640,height:360})});
  const context={signal:new AbortController().signal,markStarted(){calls.push('markStarted');return true}};
  return {calls,request,loader,manager,provider,context};
}

for(const code of [1009,402]){
  test('IMA cannot acquire a manager after a nested '+(code===1009?'no-fill':'terminal error')+' settles the request',async()=>{
    const f=fixture();
    const pending=f.provider.playBreak(f.context);
    const outcome=pending.then(value=>({value}),error=>({error}));
    const key=await f.request;
    f.loader.emit('manager',{
      getUserRequestContext(){
        f.loader.emit('error',{getUserRequestContext:()=>key,getError:()=>({getErrorCode:()=>code,getMessage:()=> 'SDK failure'})});
        return key;
      },
      getAdsManager(){f.calls.push('acquire');return f.manager}
    });
    const result=await outcome;
    if(code===1009)assert.deepEqual(result,{value:'no-fill'});
    else{assert.equal(result.error?.name,'ImaAdError');assert.equal(result.error?.code,402)}
    assert.deepEqual(f.calls,['contentComplete']);
    assert.equal(f.loader.count()+f.manager.count(),0);
    const next=createImaAdProvider(sdk,f.loader,{createRequest:()=>null,getSize:()=>({width:1,height:1})});
    assert.equal(await next.playBreak({signal:new AbortController().signal}),'no-fill');
  });
}
