import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createLinearAdProvider} from '../src/ads/linear.js';

function fixture(){
  const controller=new AbortController(),events=new EventTarget(),calls=[];
  let src='',started;
  const ready=new Promise(resolve=>{started=resolve});
  const video={
    get src(){return src},
    set src(value){src=value;this.currentSrc=value;this.readyState=1;this.ended=false},
    currentSrc:'',readyState:0,currentTime:0,ended:false,
    addEventListener:events.addEventListener.bind(events),
    removeEventListener:events.removeEventListener.bind(events),
    hasAttribute(name){return name==='src'&&src!==''},
    play(){calls.push('play');started();return Promise.resolve()},
    pause(){calls.push('pause')},
    removeAttribute(){src='';calls.push('remove')},
    load(){this.currentSrc='';this.readyState=0;calls.push('load')}
  };
  const context={signal:controller.signal,markStarted:()=>true};
  const provider=createLinearAdProvider(video,{resolveAds:()=>[{src:'/ad.mp4',skippableAfter:2}]});
  const end=()=>{video.ended=true;events.dispatchEvent(new Event('ended'))};
  return {controller,context,video,provider,ready,calls,end};
}

for(const [initial,later,allowed] of [[1,NaN,false],[2,1,true]]){
  test('linear skip uses the same finite position to decide eligibility at '+initial+' seconds',async()=>{
    const f=fixture(),running=f.provider.playBreak(f.context);
    const outcome=running.then(value=>({value}),error=>({error}));
    await f.ready;
    try{
      let reads=0;
      Object.defineProperty(f.video,'currentTime',{configurable:true,get(){return ++reads===1?initial:later}});
      assert.equal(f.provider.skip(f.context),allowed);
      if(!allowed){
        assert.equal(f.video.src,'/ad.mp4');
        assert.deepEqual(f.calls,['play']);
        f.end();
      }
      assert.deepEqual(await outcome,{value:allowed?'skipped':'completed'});
      assert.deepEqual(f.calls,['play','pause','remove','load']);
    }finally{f.controller.abort();await outcome}
  });
}

for(const action of ['cancel','end']){
  test('linear skip cannot claim success when '+action+' settles its clip during observation',async()=>{
    const f=fixture(),reason=Error('content changed'),running=f.provider.playBreak(f.context);
    const outcome=running.then(value=>({value}),error=>({error}));
    await f.ready;
    try{
      Object.defineProperty(f.video,'currentTime',{configurable:true,get(){
        if(action==='cancel')f.controller.abort(reason);else f.end();
        return 2;
      }});
      assert.equal(f.provider.skip(f.context),false);
      assert.deepEqual(await outcome,action==='cancel'?{error:reason}:{value:'completed'});
      assert.deepEqual(f.calls,['play','pause','remove','load']);
      assert.equal(f.provider.skip(f.context),false);
      const next=createLinearAdProvider(f.video,{resolveAds:()=>[]});
      assert.equal(await next.playBreak({signal:new AbortController().signal}),'no-fill');
    }finally{f.controller.abort();await outcome}
  });
}
