import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createLinearAdProvider} from '../src/ads/linear.js';

function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function flush(){for(let i=0;i<32;i++)await Promise.resolve()}
function media(){
  const listeners=new Map(),calls=[];
  let src='';
  const video={
    get src(){return src},
    set src(value){src=value;this.currentSrc=value;this.currentTime=0;this.readyState=1;this.ended=false;this.error=null;calls.push('src:'+value)},
    currentSrc:'',currentTime:0,readyState:0,ended:false,error:null,
    hasAttribute(name){return name==='src'&&src!==''},
    addEventListener(name,listener){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(listener)},
    removeEventListener(name,listener){listeners.get(name)?.delete(listener)},
    emit(name){for(const listener of [...(listeners.get(name)??[])])listener()},
    play(){calls.push('play');return Promise.resolve()},
    pause(){calls.push('pause')},
    removeAttribute(){src='';calls.push('remove')},
    load(){this.currentSrc='';this.readyState=0;this.ended=false;calls.push('load')}
  };
  return {video,calls,listenerCount:()=>[...listeners.values()].reduce((sum,set)=>sum+set.size,0)};
}
function request(){
  const controller=new AbortController();let started=0;
  return {controller,context:{break:{id:'pre',position:'pre'},sourceRevision:0,signal:controller.signal,markStarted(){started++;return !controller.signal.aborted}},starts:()=>started};
}

test('direct ad pods play in order and skip is scoped to the current clip and threshold',async()=>{
  const f=media(),r=request(),p=createLinearAdProvider(f.video,{resolveAds:()=>[{src:'/ad1.mp4',skippableAfter:2},{src:'/ad2.mp4'}]});
  const playing=p.playBreak(r.context);await flush();
  assert.equal(r.starts(),1);assert.equal(f.video.src,'/ad1.mp4');
  assert.equal(p.skip(r.context),false);
  f.video.currentTime=2;
  assert.equal(p.skip(request().context),false);
  assert.equal(p.skip(r.context),true);await flush();
  assert.equal(f.video.src,'/ad2.mp4');assert.equal(p.skip(r.context),false);
  f.video.ended=true;f.video.emit('ended');
  assert.equal(await playing,'skipped');
  assert.equal(r.starts(),1);assert.equal(f.listenerCount(),0);
  assert.deepEqual(f.calls,['src:/ad1.mp4','play','pause','remove','load','src:/ad2.mp4','play','pause','remove','load']);
});

test('linear skip waits for the selected resource and its metadata even past the threshold',async()=>{
  const f=media(),r=request(),p=createLinearAdProvider(f.video,{resolveAds:()=>[{src:'/ad.mp4',skippableAfter:2}]});
  const running=p.playBreak(r.context);const outcome=running.then(value=>({value}),error=>({error}));
  try{
    await flush();f.video.currentTime=2;
    f.video.currentSrc='/previous.mp4';
    assert.equal(p.skip(r.context),false);
    assert.deepEqual(f.calls,['src:/ad.mp4','play']);
    f.video.currentSrc=f.video.src;f.video.readyState=0;
    assert.equal(p.skip(r.context),false);
    assert.deepEqual(f.calls,['src:/ad.mp4','play']);
    assert.equal(f.video.src,'/ad.mp4');
    f.video.readyState=1;
    assert.equal(p.skip(r.context),true);
    assert.deepEqual(await outcome,{value:'skipped'});
    assert.deepEqual(f.calls,['src:/ad.mp4','play','pause','remove','load']);
    assert.equal(f.listenerCount(),0);
  }finally{r.controller.abort();await outcome}
});

test('linear provider releases its element when a media error has no message',async()=>{
  const f=media(),r=request(),p=createLinearAdProvider(f.video,{resolveAds:()=>[{src:'/ad.mp4'}]});
  const running=p.playBreak(r.context),rejected=assert.rejects(running,{message:'Advertisement playback failed'});
  try{
    await flush();f.video.error={message:''};f.video.emit('error');await rejected;
    assert.deepEqual(f.calls,['src:/ad.mp4','play','pause','remove','load']);
    assert.equal(f.video.src,'');assert.equal(f.listenerCount(),0);
    const replacement=createLinearAdProvider(f.video,{resolveAds:()=>[]});
    assert.equal(await replacement.playBreak(request().context),'no-fill');
  }finally{r.controller.abort();await rejected}
});

test('linear provider does not touch media if markStarted refuses without abort',async()=>{
  const f=media(),r=request(),p=createLinearAdProvider(f.video,{resolveAds:()=>[{src:'/ad.mp4'}]});
  let attempts=0;r.context.markStarted=()=>{attempts++;return false};
  const running=p.playBreak(r.context),outcome=running.then(value=>({value}),error=>({error}));
  try{
    await flush();
    assert.equal(attempts,1);
    assert.deepEqual(f.calls,[]);
    const result=await outcome;
    assert.equal(result.error?.message,'Advertising request is no longer current');
    assert.equal(f.listenerCount(),0);
    const replacement=createLinearAdProvider(f.video,{resolveAds:()=>[]});
    assert.equal(await replacement.playBreak(request().context),'no-fill');
  }finally{r.controller.abort();await outcome}
});

test('direct provider validates all clips before playback and leaves no-fill media untouched',async()=>{
  const f=media(),r=request(),empty=createLinearAdProvider(f.video,{resolveAds:()=>[]});
  assert.equal(await empty.playBreak(r.context),'no-fill');
  for(const clip of [{src:'javascript:alert(1)'},{src:'/ad.mp4',skippableAfter:-1}]){
    const p=createLinearAdProvider(f.video,{resolveAds:()=>[{src:'/valid.mp4'},clip]});
    await assert.rejects(p.playBreak(r.context));
  }
  assert.equal(r.starts(),0);assert.deepEqual(f.calls,[]);
});

test('abort releases media and observation ownership and rejects overlapping owners',async()=>{
  const f=media(),r=request(),p=createLinearAdProvider(f.video,{resolveAds:()=>[{src:'/ad.mp4'}]});
  const other=createLinearAdProvider(f.video,{resolveAds:()=>[]});
  const running=p.playBreak(r.context),failure=assert.rejects(running,{name:'AbortError'});
  await flush();await assert.rejects(other.playBreak(request().context),/reserved/);
  r.controller.abort();await failure;
  assert.equal(f.video.src,'');assert.equal(f.listenerCount(),0);
  assert.deepEqual(f.calls,['src:/ad.mp4','play','pause','remove','load']);
  assert.equal(await other.playBreak(request().context),'no-fill');
});

test('late resolver or late play rejection cannot resurrect an aborted request',async()=>{
  const f=media(),r=request(),wait=deferred(),p=createLinearAdProvider(f.video,{resolveAds:()=>wait.promise});
  const opening=p.playBreak(r.context),failure=assert.rejects(opening,{name:'AbortError'});
  r.controller.abort();wait.resolve([{src:'/ad.mp4'}]);await failure;
  assert.equal(f.calls.length,0);
  const next=request(),late=deferred();
  f.video.play=()=>late.promise;
  const direct=createLinearAdProvider(f.video,{resolveAds:()=>[{src:'/ad.mp4'}]});
  const running=direct.playBreak(next.context),rejected=assert.rejects(running,{name:'AbortError'});
  await flush();next.controller.abort();await rejected;
  late.reject(Error('late rejection'));await flush();
  assert.equal(f.listenerCount(),0);assert.equal(f.video.src,'');
});

test('media error, autoplay rejection and failed cleanup never leave the ad element reserved',async()=>{
  const f=media(),r=request(),p=createLinearAdProvider(f.video,{resolveAds:()=>[{src:'/ad.mp4'}]});
  const running=p.playBreak(r.context),failed=assert.rejects(running,/Decode failed/);
  await flush();f.video.error={message:'Decode failed'};f.video.emit('error');await failed;
  assert.equal(f.listenerCount(),0);assert.equal(f.video.src,'');
  f.video.play=()=>Promise.reject(Error('autoplay blocked'));
  await assert.rejects(p.playBreak(request().context),/autoplay blocked/);
  f.video.pause=()=>{throw Error('pause cleanup failed')};
  await assert.rejects(p.playBreak(request().context),error=>error instanceof AggregateError&&error.errors.length===2);
  assert.equal(f.video.src,'');assert.equal(f.listenerCount(),0);
  const other=createLinearAdProvider(f.video,{resolveAds:()=>[]});
  assert.equal(await other.playBreak(request().context),'no-fill');
});


test('direct ad pod ignores ended observations from an obsolete or not yet ready resource',async()=>{
  const f=media(),r=request(),p=createLinearAdProvider(f.video,{resolveAds:()=>[{src:'/first.mp4'},{src:'/second.mp4'}]});
  const running=p.playBreak(r.context);
  let settled=false;
  void running.then(()=>{settled=true},()=>{settled=true});
  await flush();
  f.video.ended=true;f.video.emit('ended');
  await flush();
  assert.equal(f.video.src,'/second.mp4');
  // Model the media transition boundary: src has changed, but currentSrc
  // and the observed ended state still belong to the previous resource.
  f.video.currentSrc='/first.mp4';f.video.readyState=4;f.video.ended=true;
  f.video.emit('ended');await flush();
  assert.equal(settled,false);
  assert.equal(f.video.src,'/second.mp4');
  // Identity alone does not establish that the replacement has metadata.
  f.video.currentSrc='/second.mp4';f.video.readyState=0;
  f.video.emit('ended');await flush();
  assert.equal(settled,false);
  assert.equal(f.video.src,'/second.mp4');
  f.video.readyState=4;f.video.ended=true;f.video.emit('ended');
  assert.equal(await running,'completed');
  assert.equal(r.starts(),1);assert.equal(f.listenerCount(),0);
  assert.deepEqual(f.calls,['src:/first.mp4','play','pause','remove','load','src:/second.mp4','play','pause','remove','load']);
});

test('direct ad provider still settles a terminal load error before resource metadata',async()=>{
  const f=media(),r=request(),p=createLinearAdProvider(f.video,{resolveAds:()=>[{src:'/missing.mp4'}]});
  const running=p.playBreak(r.context),failed=assert.rejects(running,/Source unavailable/);
  await flush();
  f.video.currentSrc='';f.video.readyState=0;f.video.error={message:'Source unavailable'};
  f.video.emit('error');await failed;
  assert.equal(f.listenerCount(),0);assert.equal(f.video.src,'');
  assert.deepEqual(f.calls,['src:/missing.mp4','play','pause','remove','load']);
});


test('direct ad completion observes cancellation during terminal media cleanup',async()=>{
  for(const skipped of [false,true]){
    const f=media(),r=request(),reason=Error('content changed during cleanup');
    const p=createLinearAdProvider(f.video,{resolveAds:()=>[{src:'/ad.mp4',skippableAfter:0}]});
    const pause=f.video.pause.bind(f.video);
    f.video.pause=()=>{pause();r.controller.abort(reason)};
    const running=p.playBreak(r.context);
    const rejected=assert.rejects(running,error=>error===reason);
    await flush();
    if(skipped)assert.equal(p.skip(r.context),true);
    else{f.video.ended=true;f.video.emit('ended')}
    await rejected;
    assert.equal(f.listenerCount(),0);
    assert.deepEqual(f.calls,['src:/ad.mp4','play','pause','remove','load']);
    const replacement=createLinearAdProvider(f.video,{resolveAds:()=>[]});
    assert.equal(await replacement.playBreak(request().context),'no-fill');
  }
});
