import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createLinearAdProvider} from '../src/ads/linear.js';

function fixture(resolveAds){
  const controller=new AbortController(),calls=[];
  const reason=Error('content changed during clip normalization');
  const video={
    addEventListener(){calls.push('listen')},removeEventListener(){calls.push('unlisten')},
    play(){calls.push('play')},pause(){calls.push('pause')},
    removeAttribute(){calls.push('remove')},load(){calls.push('load')}
  };
  const context={signal:controller.signal,markStarted(){calls.push('markStarted');return true}};
  const cancel=()=>controller.abort(reason);
  const provider=createLinearAdProvider(video,{resolveAds:()=>resolveAds(cancel)});
  return {provider,video,context,reason,calls};
}

for(const invalid of [false,true]){
  test('linear ad normalization stops after cancellation in a '+(invalid?'malformed':'valid')+' source observation',async()=>{
    const inspected=[];
    const f=fixture(cancel=>[
      {get src(){cancel();return invalid?null:'/ad.mp4'},get skippableAfter(){inspected.push('delay');return 0}},
      {get src(){inspected.push('next source');return '/next.mp4'}}
    ]);
    await assert.rejects(f.provider.playBreak(f.context),error=>error===f.reason);
    assert.deepEqual(inspected,[]);
    assert.deepEqual(f.calls,[]);
    const next=createLinearAdProvider(f.video,{resolveAds:()=>[]});
    assert.equal(await next.playBreak({signal:new AbortController().signal}),'no-fill');
  });
}

test('linear ad normalization does not inspect the next clip after cancellation during skip-delay observation',async()=>{
  let inspected=0;
  const f=fixture(cancel=>{
    const clips=[{src:'/ad.mp4',get skippableAfter(){cancel();return 0}}];
    Object.defineProperty(clips,1,{get(){inspected++;return {src:'/next.mp4'}}});
    return clips;
  });
  await assert.rejects(f.provider.playBreak(f.context),error=>error===f.reason);
  assert.equal(inspected,0);
  assert.deepEqual(f.calls,[]);
});

test('linear ad cancellation takes precedence over an obsolete clip accessor failure',async()=>{
  const f=fixture(cancel=>[{get src(){cancel();throw Error('obsolete source lookup')}}]);
  await assert.rejects(f.provider.playBreak(f.context),error=>error===f.reason);
  assert.deepEqual(f.calls,[]);
});

test('linear ad normalization does not inspect a clip returned after cancellation during array access',async()=>{
  let inspected=0;
  const f=fixture(cancel=>{
    const clips=[];
    Object.defineProperty(clips,0,{get(){cancel();return {get src(){inspected++;return '/ad.mp4'}}}});
    return clips;
  });
  await assert.rejects(f.provider.playBreak(f.context),error=>error===f.reason);
  assert.equal(inspected,0);
  assert.deepEqual(f.calls,[]);
});
