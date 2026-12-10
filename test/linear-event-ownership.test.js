import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createLinearAdProvider} from '../src/ads/linear.js';

function fixture(){
  const listeners=new Map(),calls=[];
  let src='',started;
  const invoked=new Promise(resolve=>{started=resolve});
  const video={
    get src(){return src},
    set src(value){src=value;this.currentSrc=value;this.readyState=1;this.ended=false},
    currentSrc:'',readyState:0,ended:false,error:null,
    hasAttribute(name){return name==='src'&&src!==''},
    addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn)},
    removeEventListener(name,fn){listeners.get(name)?.delete(fn)},
    play(){calls.push('play');started();return Promise.resolve()},
    pause(){calls.push('pause')},
    removeAttribute(){calls.push('remove');src=''},
    load(){calls.push('load');this.currentSrc='';this.readyState=0}
  };
  const controller=new AbortController();
  const context={signal:controller.signal,markStarted:()=>true};
  const provider=createLinearAdProvider(video,{resolveAds:()=>[{src:'/ad.mp4'}]});
  let result;
  const outcome=provider.playBreak(context).then(value=>{result={value}},error=>{result={error}});
  return {video,controller,context,provider,calls,invoked,outcome,result:()=>result,
    capture:name=>[...(listeners.get(name)??[])],
    emit(name){for(const fn of [...(listeners.get(name)??[])])fn()},
    listenerCount:()=>[...listeners.values()].reduce((sum,set)=>sum+set.size,0)};
}
async function released(f){
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(f.result(),'Terminal media observation did not settle the request');
  assert.deepEqual(f.calls,['play','pause','remove','load']);
  assert.equal(f.video.src,'');
  assert.equal(f.video.currentSrc,'');
  assert.equal(f.listenerCount(),0);
  const replacement=createLinearAdProvider(f.video,{resolveAds:()=>[]});
  assert.equal(await replacement.playBreak({signal:new AbortController().signal}),'no-fill');
}

test('linear media error uses the same observed error object that established failure',async()=>{
  const f=fixture();
  try{
    await f.invoked;
    let reads=0;
    Object.defineProperty(f.video,'error',{get(){return ++reads===1?{message:'Decode failed'}:null}});
    assert.doesNotThrow(()=>f.emit('error'));
    await released(f);
    assert.equal(f.result().error?.message,'Decode failed');
    assert.equal(reads,1);
  }finally{f.controller.abort();await f.outcome}
});

for(const [event,property] of [['error','error'],['ended','ended']]){
  test('linear '+event+' observation failure rejects and releases the active break',async()=>{
    const f=fixture(),failure=Error('media '+property+' observation failed');
    try{
      await f.invoked;
      Object.defineProperty(f.video,property,{get(){throw failure}});
      assert.doesNotThrow(()=>f.emit(event));
      await released(f);
      assert.equal(f.result().error,failure);
    }finally{f.controller.abort();await f.outcome}
  });
}

test('linear media callbacks retained by an external dispatch do not observe a released element',async()=>{
  const f=fixture();
  try{
    await f.invoked;
    const late=[...f.capture('ended'),...f.capture('error')];
    f.video.ended=true;f.emit('ended');
    await released(f);
    assert.deepEqual(f.result(),{value:'completed'});
    let reads=0;
    for(const key of ['currentSrc','error'])Object.defineProperty(f.video,key,{get(){reads++;throw Error('obsolete media observation')}});
    for(const callback of late)assert.doesNotThrow(callback);
    assert.equal(reads,0);
    assert.deepEqual(f.calls,['play','pause','remove','load']);
  }finally{f.controller.abort();await f.outcome}
});
