import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createLinearAdProvider} from '../src/ads/linear.js';

function context(){
  return {break:{id:'pre',position:'pre'},sourceRevision:0,signal:new AbortController().signal,markStarted:()=>true};
}

// A dedicated media double exposes the failure and resource ownership boundaries.
function media(cleanup){
  const events=new EventTarget();
  let src='',playCalled;
  const started=new Promise(resolve=>{playCalled=resolve});
  const video={
    get src(){return src},
    set src(value){src=value;this.currentSrc=value},
    currentSrc:'',readyState:1,currentTime:0,ended:false,
    addEventListener:events.addEventListener.bind(events),
    removeEventListener:events.removeEventListener.bind(events),
    hasAttribute(name){return name==='src'&&src!==''},
    play(){playCalled();return Promise.resolve()},
    pause(){throw cleanup},
    removeAttribute(){src=''},
    load(){this.currentSrc=''}
  };
  return {video,started,end(){video.ended=true;events.dispatchEvent(new Event('ended'))}};
}

test('linear ad cleanup aggregates a failed playback reason even when it is undefined',async()=>{
  const cleanup=Error('pause failed');
  for(const reason of [undefined,null,Error('play failed')]){
    const {video}=media(cleanup);
    video.play=()=>Promise.reject(reason);
    const provider=createLinearAdProvider(video,{resolveAds:()=>[{src:'/ad.mp4'}]});
    await assert.rejects(provider.playBreak(context()),error=>{
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(error.errors,[reason,cleanup]);
      return true;
    });
    assert.equal(video.src,'');
    assert.equal(video.currentSrc,'');
    const replacement=createLinearAdProvider(video,{resolveAds:()=>[]});
    assert.equal(await replacement.playBreak(context()),'no-fill');
  }
});

test('linear ad cleanup after successful playback does not invent a playback failure',async()=>{
  const cleanup=Error('pause failed'),f=media(cleanup);
  const provider=createLinearAdProvider(f.video,{resolveAds:()=>[{src:'/ad.mp4'}]});
  const pending=provider.playBreak(context());
  const rejection=assert.rejects(pending,error=>{
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors,[cleanup]);
    return true;
  });
  await f.started;f.end();await rejection;
  assert.equal(f.video.src,'');
  assert.equal(f.video.currentSrc,'');
});
