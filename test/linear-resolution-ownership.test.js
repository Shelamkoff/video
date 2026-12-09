import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createLinearAdProvider} from '../src/ads/linear.js';

function fixture(){
  const controller=new AbortController(),calls=[];
  const video={addEventListener(){calls.push('listen')},removeEventListener(){calls.push('unlisten')},
    play(){calls.push('play')},pause(){calls.push('pause')},removeAttribute(){calls.push('remove')},load(){calls.push('load')}};
  const context={signal:controller.signal,markStarted(){calls.push('markStarted');return true}};
  const create=resolveAds=>createLinearAdProvider(video,{resolveAds});
  let release;
  const pending=new Promise(resolve=>{release=resolve});
  return {controller,calls,context,create,release,pending};
}

test('cancelled linear ad requests never inspect a late resolved clip list',async()=>{
  const f=fixture(),reason=Error('content changed');let inspections=0;
  const provider=f.create(()=>f.pending),next=f.create(()=>[]);
  const running=provider.playBreak(f.context),rejected=assert.rejects(running,error=>error===reason);
  f.controller.abort(reason);
  // The pending resolver retains its reservation until it settles.
  const fresh={signal:new AbortController().signal};
  await assert.rejects(next.playBreak(fresh),/reserved/);
  f.release([{get src(){inspections++;return '/ad.mp4'}}]);
  await rejected;
  assert.equal(inspections,0);
  assert.deepEqual(f.calls,[]);
  assert.equal(await next.playBreak(fresh),'no-fill');
});

test('late invalid ad data does not replace the cancellation reason',async()=>{
  const f=fixture(),reason=Error('cancelled while resolving');
  const running=f.create(()=>f.pending).playBreak(f.context),rejected=assert.rejects(running,error=>error===reason);
  f.controller.abort(reason);f.release(null);
  await rejected;
  assert.deepEqual(f.calls,[]);
});

test('current linear ad requests still validate the entire clip list and distinguish no-fill',async()=>{
  const f=fixture();
  assert.equal(await f.create(()=>[]).playBreak(f.context),'no-fill');
  await assert.rejects(f.create(()=>null).playBreak(f.context),TypeError);
  await assert.rejects(f.create(()=>[{src:'/valid.mp4'},{src:'/invalid.mp4',skippableAfter:-1}]).playBreak(f.context),RangeError);
  assert.deepEqual(f.calls,[]);
});
