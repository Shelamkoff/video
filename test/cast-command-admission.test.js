import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createCastProvider} from '../src/cast.js';

function fixture(){
  const calls=[];
  class MediaInfo{constructor(url,mime){this.contentId=url;this.contentType=mime}}
  class LoadRequest{constructor(info){this.media=info;this.autoplay=true}}
  const api={MediaInfo,LoadRequest,PlayRequest:class{},PauseRequest:class{},SeekRequest:class{}};
  const media={
    playerState:'PAUSED',media:{duration:120,streamType:'BUFFERED'},playbackRate:1,
    getEstimatedTime:()=>18,
    play(request,ok){assert.equal(this,media);calls.push('play');ok()},
    pause(request,ok){assert.equal(this,media);calls.push('pause');ok()},
    seek(request,ok){assert.equal(this,media);calls.push('seek');ok()}
  };
  const session={
    state:'SESSION_STARTED',getSessionState(){return this.state},getMediaSession(){return media},
    getVolume:()=>1,isMute:()=>false,
    loadMedia(){assert.equal(this,session);calls.push('loadMedia')},
    setVolume(){assert.equal(this,session);calls.push('setVolume')},
    setMute(){assert.equal(this,session);calls.push('setMute')}
  };
  const provider=createCastProvider(session,api,{contentType:()=> 'video/mp4'});
  const player=createVideoPlayer(provider);
  return {api,media,session,provider,player,calls};
}
const source={kind:'cast',src:'https://cdn.example/next.mp4'};
function invalidate(f,action){
  if(action==='destroy')f.player.destroy();
  else f.session.state='SESSION_ENDED';
}
function duringLookup(object,key,callback){
  const value=object[key];
  let armed=true;
  Object.defineProperty(object,key,{configurable:true,get(){
    if(armed){armed=false;callback()}
    return value;
  }});
}
const expected=action=>action==='destroy'?/destroyed/:/No active Cast/;

for(const action of ['destroy','disconnect']){
  for(const name of ['play','pause','seek']){
    test('Cast '+name+' does not reach SDK after '+action+' during media lookup',async()=>{
      const f=fixture();
      try{
        const read=f.session.getMediaSession;
        f.session.getMediaSession=function(){
          const media=read.call(this);
          invalidate(f,action);
          return media;
        };
        await assert.rejects(f.player[name](25),expected(action));
        assert.deepEqual(f.calls,[]);
      }finally{f.player.destroy()}
    });
    test('Cast '+name+' rechecks admission after SDK method lookup: '+action,async()=>{
      const f=fixture();
      try{
        duringLookup(f.media,name,()=>invalidate(f,action));
        await assert.rejects(f.player[name](25),expected(action));
        assert.deepEqual(f.calls,[]);
      }finally{f.player.destroy()}
    });
  }

  for(const [name,method,value] of [
    ['loadSource','loadMedia',source],['setVolume','setVolume',.5],['setMuted','setMute',true]
  ]){
    test('Cast '+name+' rechecks admission after receiver method lookup: '+action,async()=>{
      const f=fixture();
      try{
        duringLookup(f.session,method,()=>invalidate(f,action));
        await assert.rejects(f.player[name](value),expected(action));
        assert.deepEqual(f.calls,[]);
        if(action==='disconnect')assert.equal(f.provider.getState().loading,false);
      }finally{f.player.destroy()}
    });
  }
}

for(const name of ['play','pause','seek']){
  test('Cast '+name+' rejects a replaced media session even on the same connected receiver',async()=>{
    const f=fixture();
    try{
      f.media.mediaSessionId=1;
      const next={mediaSessionId:2,[name](request,ok){f.calls.push('new '+name);ok()}};
      duringLookup(f.media,name,()=>{f.session.getMediaSession=()=>next});
      await assert.rejects(f.player[name](25),/Cast media session changed/);
      assert.deepEqual(f.calls,[]);
      await f.player[name](25);
      assert.deepEqual(f.calls,['new '+name]);
    }finally{f.player.destroy()}
  });
}

test('Cast checks the sampled media id even if the SDK reuses the same object',async()=>{
  const f=fixture();
  try{
    f.media.mediaSessionId=0;
    duringLookup(f.media,'play',()=>{f.media.mediaSessionId=3});
    await assert.rejects(f.player.play(),/Cast media session changed/);
    assert.deepEqual(f.calls,[]);
  }finally{f.player.destroy()}
});

test('Cast does not dispatch an old command after a direct provider load during lookup',async()=>{
  const f=fixture();
  let loading;
  try{
    duringLookup(f.media,'seek',()=>{loading=f.provider.loadSource(source)});
    await assert.rejects(f.player.seek(10),/Cast media session changed/);
    await loading;
    assert.deepEqual(f.calls,['loadMedia']);
  }finally{f.player.destroy()}
});

test('Cast accepts another wrapper for the same id and keeps a dispatched acknowledgement',async()=>{
  const f=fixture();
  let finish,id=7;
  f.session.getMediaSession=()=>({
    mediaSessionId:id,
    play(request,ok){f.calls.push('play');finish=ok}
  });
  try{
    const playing=f.player.play();
    assert.deepEqual(f.calls,['play']);
    id=8;finish();
    await playing;
  }finally{f.player.destroy()}
});

test('Cast disconnecting during the final media id check prevents dispatch',async()=>{
  const f=fixture();
  let reads=0;
  f.media.mediaSessionId=4;
  f.session.getMediaSession=()=>{
    if(++reads===2)f.session.state='SESSION_ENDED';
    return f.media;
  };
  try{
    await assert.rejects(f.player.play(),/No active Cast/);
    assert.deepEqual(f.calls,[]);
  }finally{f.player.destroy()}
});

test('Cast checks provider lifetime after observing connection before looking up media',async()=>{
  const f=fixture();
  let mediaReads=0;
  try{
    f.session.getSessionState=()=>{f.player.destroy();return 'SESSION_STARTED'};
    f.session.getMediaSession=()=>{mediaReads++;return f.media};
    await assert.rejects(f.player.play(),/destroyed/);
    assert.equal(mediaReads,0);assert.deepEqual(f.calls,[]);
  }finally{f.player.destroy()}
});

test('Cast destroyed during media discovery does not inspect a retired SDK method',async()=>{
  const f=fixture();
  let methodReads=0;
  try{
    const method=f.media.play;
    Object.defineProperty(f.media,'play',{get(){methodReads++;return method}});
    f.session.getMediaSession=()=>{f.player.destroy();return f.media};
    await assert.rejects(f.player.play(),/destroyed/);
    assert.equal(methodReads,0);assert.deepEqual(f.calls,[]);
  }finally{f.player.destroy()}
});

test('Cast rejected SDK admission leaves the connected receiver available for a later command',async()=>{
  const f=fixture();
  try{
    duringLookup(f.media,'play',()=>invalidate(f,'disconnect'));
    await assert.rejects(f.player.play(),/No active Cast/);
    assert.deepEqual(f.calls,[]);
    f.session.state='SESSION_RESUMED';
    await f.player.play();
    assert.deepEqual(f.calls,['play']);
  }finally{f.player.destroy()}
});

for(const outcome of ['success','failure']){
  test('Cast accepted receiver command preserves its acknowledgement after disconnect: '+outcome,async()=>{
    const f=fixture(),failure=Error('receiver rejected playback');
    let complete,reject;
    try{
      f.media.play=(request,ok,fail)=>{f.calls.push('play');complete=ok;reject=fail};
      const pending=f.player.play();
      f.session.state='SESSION_ENDED';
      if(outcome==='success'){complete();await pending}
      else{
        const rejected=assert.rejects(pending,error=>error===failure);
        reject(failure);await rejected;
      }
      assert.deepEqual(f.calls,['play']);
      assert.equal((await f.player.getState()).currentTime,null);
    }finally{f.player.destroy()}
  });
}
