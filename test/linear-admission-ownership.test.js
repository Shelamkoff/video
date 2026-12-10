import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createLinearAdProvider} from '../src/ads/linear.js';

function context(){
  return {signal:new AbortController().signal,markStarted:()=>true};
}
function media(){
  return {addEventListener(){},removeEventListener(){},play(){},pause(){},removeAttribute(){},load(){},hasAttribute(){return false}};
}

for(const sameProvider of [false,true]){
  test('linear ad admission reserves the media before inspecting it ('+(sameProvider?'same':'different')+' provider)',async()=>{
    const video=media(),calls=[];
    const ownerContext=context(),nestedContext=context();
    const owner=createLinearAdProvider(video,{resolveAds(value){calls.push(value);return []}});
    const nested=sameProvider?owner:createLinearAdProvider(video,{resolveAds(value){calls.push(value);return []}});
    let attempted=false,outcome;
    video.hasAttribute=()=>{
      if(!attempted){
        attempted=true;
        outcome=nested.playBreak(nestedContext).then(value=>({value}),error=>({error}));
      }
      return false;
    };
    assert.equal(await owner.playBreak(ownerContext),'no-fill');
    const result=await outcome;
    assert.match(result.error?.message??'',/reserved/);
    assert.deepEqual(calls,[ownerContext]);
    assert.equal(await nested.playBreak(nestedContext),'no-fill');
    assert.deepEqual(calls,[ownerContext,nestedContext]);
  });
}

test('linear ad admission never invokes the resolver after cancellation during media inspection',async()=>{
  const controller=new AbortController(),reason=Error('content changed during media inspection');
  const video=media(),calls=[];
  video.hasAttribute=()=>{controller.abort(reason);return false};
  const provider=createLinearAdProvider(video,{resolveAds(value){calls.push(value);return []}});
  await assert.rejects(provider.playBreak({signal:controller.signal,markStarted:()=>true}),error=>error===reason);
  assert.deepEqual(calls,[]);
  video.hasAttribute=()=>false;
  assert.equal(await provider.playBreak(context()),'no-fill');
  assert.equal(calls.length,1);
});

test('linear ad admission releases its reservation after media inspection rejects',async()=>{
  const video=media(),failure=Error('media inspection failed');
  let requests=0;
  const provider=createLinearAdProvider(video,{resolveAds(){requests++;return []}});
  video.hasAttribute=()=>{throw failure};
  await assert.rejects(provider.playBreak(context()),error=>error===failure);
  video.hasAttribute=()=>true;
  await assert.rejects(provider.playBreak(context()),/empty, non-looping/);
  assert.equal(requests,0);
  video.hasAttribute=()=>false;
  const next=createLinearAdProvider(video,{resolveAds(){requests++;return []}});
  assert.equal(await next.playBreak(context()),'no-fill');
  assert.equal(requests,1);
});
