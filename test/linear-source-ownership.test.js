import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createLinearAdProvider} from '../src/ads/linear.js';

function fixture(phase,cleanupFailure){
  const controller=new AbortController(),events=new EventTarget(),calls=[];
  const reason=Error('content changed during source assignment');
  let src='';
  const video={
    get src(){return src},
    set src(value){
      calls.push('assign');
      if(phase==='before')controller.abort(reason);
      src=value;this.currentSrc=value;
      if(phase==='after')controller.abort(reason);
    },
    currentSrc:'',readyState:1,currentTime:0,ended:false,
    hasAttribute(name){return name==='src'&&src!==''},
    addEventListener:events.addEventListener.bind(events),
    removeEventListener:events.removeEventListener.bind(events),
    play(){calls.push('play');return Promise.resolve()},
    pause(){calls.push('pause');if(cleanupFailure)throw cleanupFailure},
    removeAttribute(){src='';calls.push('remove')},
    load(){this.currentSrc='';calls.push('load')}
  };
  const context={signal:controller.signal,markStarted:()=>true};
  const provider=createLinearAdProvider(video,{resolveAds:()=>[{src:'/ad.mp4'}]});
  return {video,context,provider,reason,calls};
}

for(const phase of ['before','after']){
  test('linear ad cancellation '+phase+' source assignment releases the assigned resource',async()=>{
    const f=fixture(phase);
    await assert.rejects(f.provider.playBreak(f.context),error=>error===f.reason);
    assert.equal(f.video.src,'');
    assert.equal(f.video.currentSrc,'');
    assert.deepEqual(f.calls,['assign','pause','remove','load']);
    const next=createLinearAdProvider(f.video,{resolveAds:()=>[]});
    assert.equal(await next.playBreak({signal:new AbortController().signal}),'no-fill');
  });
}

test('linear ad cancellation during source assignment still attempts all cleanup and preserves cleanup failure',async()=>{
  const cleanup=Error('pause failed'),f=fixture('before',cleanup);
  await assert.rejects(f.provider.playBreak(f.context),error=>{
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors,[f.reason,cleanup]);
    return true;
  });
  assert.equal(f.video.src,'');
  assert.equal(f.video.currentSrc,'');
  assert.deepEqual(f.calls,['assign','pause','remove','load']);
  const next=createLinearAdProvider(f.video,{resolveAds:()=>[]});
  assert.equal(await next.playBreak({signal:new AbortController().signal}),'no-fill');
});
