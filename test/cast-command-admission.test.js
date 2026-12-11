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
