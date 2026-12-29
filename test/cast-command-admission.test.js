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
        let mediaReads=0;
        f.session.getMediaSession=()=>{mediaReads++;return f.media};
        duringLookup(f.media,name,()=>invalidate(f,action));
        await assert.rejects(f.player[name](25),expected(action));
        assert.equal(mediaReads,1);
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

for(const name of ['play','pause','seek']){
  for(const id of [undefined,11]){
    test('Cast '+name+' rejects withdrawn media on a connected receiver, id '+id,async()=>{
      const f=fixture();
      try{
        f.media.mediaSessionId=id;
        const read=f.session.getMediaSession;
        duringLookup(f.media,name,()=>{f.session.getMediaSession=()=>null});
        await assert.rejects(f.player[name](25),/No active Cast media session|Cast media session changed/);
        assert.deepEqual(f.calls,[]);
        // The borrowed receiver session remains available once it has media again.
        f.session.getMediaSession=read;
        await f.player[name](25);
        assert.deepEqual(f.calls,[name]);
      }finally{f.player.destroy()}
    });
  }
}

test('Cast still accepts a second anonymous wrapper when media remains present',async()=>{
  const f=fixture();
  let reads=0;
  try{
    f.session.getMediaSession=()=>++reads===1?f.media:{
      play(request,ok){f.calls.push('replacement');ok()}
    };
    await f.player.play();
    assert.equal(reads,2);
    assert.deepEqual(f.calls,['play']);
  }finally{f.player.destroy()}
});

test('Cast anonymous media withdrawal during request construction prevents dispatch',async()=>{
  const f=fixture();
  try{
    f.api.SeekRequest=class{constructor(){f.session.getMediaSession=()=>null}};
    await assert.rejects(f.player.seek(25),/No active Cast media session/);
    assert.deepEqual(f.calls,[]);
  }finally{f.player.destroy()}
});

test('Cast seek does not follow a media change during request construction',async()=>{
  const f=fixture();
  try{
    f.media.mediaSessionId=1;
    const next={
      mediaSessionId:2,
      seek(request,ok){f.calls.push(['new seek',request.currentTime]);ok()}
    };
    f.api.SeekRequest=class{
      constructor(){f.session.getMediaSession=()=>next}
    };
    await assert.rejects(f.player.seek(25),/Cast media session changed/);
    assert.deepEqual(f.calls,[]);
    await f.player.seek(10);
    assert.deepEqual(f.calls,[['new seek',10]]);
  }finally{f.player.destroy()}
});

test('Cast does not construct a playback request if reading the target id closes the player',async()=>{
  const f=fixture();
  f.api.PlayRequest=class{constructor(){f.calls.push('request')}};
  duringLookup(f.media,'mediaSessionId',()=>f.player.destroy());
  await assert.rejects(f.player.play(),/destroyed/);
  assert.deepEqual(f.calls,[]);
});

test('Cast seek does not populate a request after its constructor closes the player',async()=>{
  const f=fixture();
  f.api.SeekRequest=class{
    constructor(){f.player.destroy()}
    set currentTime(seconds){f.calls.push(seconds)}
  };
  await assert.rejects(f.player.seek(25),/destroyed/);
  assert.deepEqual(f.calls,[]);
});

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

test('Cast a new load cancels a pause being built but preserves the dispatched play result',async()=>{
  const f=fixture(),failure=Error('receiver rejected playback');
  let loading,failPlay;
  f.media.play=(request,ok,fail)=>{f.calls.push('play');failPlay=fail};
  f.api.PauseRequest=class{
    constructor(){loading=f.provider.loadSource(source)}
  };
  const playing=f.player.play();
  const pausing=f.player.pause();
  f.player.destroy();
  failPlay(failure);
  await Promise.all([
    loading,
    assert.rejects(playing,error=>error===failure),
    assert.rejects(pausing,/Cast media session changed/)
  ]);
  assert.deepEqual(f.calls,['play','loadMedia']);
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

test('Cast destroyed during media discovery does not inspect the retired media',async()=>{
  const f=fixture();
  const reads=[];
  try{
    const method=f.media.play;
    Object.defineProperties(f.media,{
      mediaSessionId:{get(){reads.push('id');return 5}},
      play:{get(){reads.push('play');return method}}
    });
    f.session.getMediaSession=()=>{f.player.destroy();return f.media};
    await assert.rejects(f.player.play(),/destroyed/);
    assert.deepEqual(reads,[]);assert.deepEqual(f.calls,[]);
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
