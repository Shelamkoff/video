import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createLinearAdProvider} from '../src/ads/linear.js';

function fixture(action){
  const controller=new AbortController(),events=new EventTarget(),calls=[];
  const reason=Error('content changed during play');
  let src='',started,failPlay;
  const invoked=new Promise(resolve=>{started=resolve});
  const video={
    get src(){return src},
    set src(value){src=value;this.currentSrc=value;this.readyState=1;this.ended=false},
    currentSrc:'',readyState:0,ended:false,paused:true,
    hasAttribute(name){return name==='src'&&src!==''},
    addEventListener:events.addEventListener.bind(events),
    removeEventListener:events.removeEventListener.bind(events),
    play(){
      calls.push('play');
      if(action==='cancel')controller.abort(reason);
      if(action==='complete'){this.ended=true;events.dispatchEvent(new Event('ended'))}
      // A borrowed media implementation may continue its synchronous play
      // operation after notifying observers. Cleanup must be the last writer.
      this.paused=false;
      started();
      return new Promise((_,reject)=>{failPlay=reject});
    },
    pause(){calls.push('pause');this.paused=true},
    removeAttribute(){calls.push('remove');src=''},
    load(){calls.push('load');this.currentSrc='';this.readyState=0}
  };
  const context={signal:controller.signal,markStarted:()=>true};
  const provider=createLinearAdProvider(video,{resolveAds:()=>[{src:'/ad.mp4'}]});
  return {controller,video,provider,context,reason,calls,invoked,rejectPlay:error=>failPlay(error)};
}

for(const action of ['cancel','complete']){
  test('linear ad '+action+' during play leaves the media paused and reusable',async()=>{
    const f=fixture(action);
    const running=f.provider.playBreak(f.context);
    const outcome=running.then(value=>({value}),error=>({error}));
    try{
      await f.invoked;
      assert.deepEqual(await outcome,action==='cancel'?{error:f.reason}:{value:'completed'});
      assert.equal(f.video.paused,true);
      assert.equal(f.video.src,'');
      assert.equal(f.video.currentSrc,'');
      assert.deepEqual(f.calls,['play','pause','remove','load']);
      const next=createLinearAdProvider(f.video,{resolveAds:()=>[]});
      assert.equal(await next.playBreak({signal:new AbortController().signal}),'no-fill');
    }finally{f.controller.abort();await outcome;f.rejectPlay(Error('late play rejection'))}
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(f.calls,['play','pause','remove','load']);
  });
}

test('linear ad cancellation does not wait for an unsettled play promise',async()=>{
  const f=fixture('pending');
  const running=f.provider.playBreak(f.context);
  const outcome=running.then(value=>({value}),error=>({error}));
  try{
    await f.invoked;
    f.controller.abort(f.reason);
    assert.deepEqual(await outcome,{error:f.reason});
    assert.equal(f.video.paused,true);
    assert.equal(f.video.src,'');
    assert.deepEqual(f.calls,['play','pause','remove','load']);
  }finally{f.controller.abort();await outcome;f.rejectPlay(Error('late play rejection'))}
});
