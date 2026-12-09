import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createCastProvider} from '../src/cast.js';

function fixture(){
  const calls=[];
  class MediaInfo{constructor(url,mime){this.contentId=url;this.contentType=mime}}
  class LoadRequest{constructor(info){this.media=info;this.autoplay=true}}
  class PlayRequest{}class PauseRequest{}class SeekRequest{}
  const api={MediaInfo,LoadRequest,PlayRequest,PauseRequest,SeekRequest};
  const media={
    playerState:'PAUSED',idleReason:null,media:{duration:120,streamType:'BUFFERED'},playbackRate:1,
    getEstimatedTime(){return 18},
    play(request,ok){calls.push('play');ok()},
    pause(request,ok){calls.push('pause');ok()},
    seek(request,ok){calls.push(request.currentTime);ok()}
  };
  let volume=.8,muted=false;
  const session={
    state:'SESSION_STARTED',getSessionState(){return this.state},getMediaSession(){return media},
    getVolume(){return volume},isMute(){return muted},
    async loadMedia(request){calls.push(request)},async setVolume(value){volume=value},async setMute(value){muted=value}
  };
  return {api,media,session,calls};
}
test('Cast issues explicit acknowledged playback commands and reads receiver volume and estimated time',async()=>{
  const f=fixture(),player=createVideoPlayer(createCastProvider(f.session,f.api));
  assert.equal((await player.getState()).currentTime,18);
  await player.play();await player.play();await player.pause();await player.seek(25);
  assert.deepEqual(f.calls,['play','play','pause',25]);
  await player.setVolume(.25);await player.setMuted(true);
  const state=await player.getState();
  assert.equal(state.volume,.25);assert.equal(state.muted,true);
  f.media.playerState='BUFFERING';
  assert.equal((await player.getState()).buffering,true);
  assert.equal((await player.getState()).paused,false);
  f.media.playerState='IDLE';f.media.idleReason='FINISHED';
  assert.equal((await player.getState()).ended,true);
  player.destroy();
});
test('Cast loads receiver-accessible absolute sources with MIME and autoplay disabled',async()=>{
  const f=fixture(),player=createVideoPlayer(createCastProvider(f.session,f.api));
  await player.loadSource({kind:'cast',src:'https://cdn.example/stream.m3u8?token=abc'});
  const request=f.calls[0];
  assert.equal(request.media.contentType,'application/vnd.apple.mpegurl');
  assert.equal(request.media.contentId,'https://cdn.example/stream.m3u8?token=abc');
  assert.equal(request.autoplay,false);
  for(const src of ['/local.mp4','blob:https://example.com/abc','https://a:b@cdn.example/video.mp4','https://cdn.example/opaque']){
    await assert.rejects(player.loadSource({kind:'cast',src}),TypeError);
  }
  assert.equal(f.calls.length,1);player.destroy();
  const custom=createVideoPlayer(createCastProvider(f.session,f.api,{contentType:()=> 'video/mp4'}));
  await custom.loadSource({kind:'cast',src:'https://cdn.example/opaque'});
  assert.equal(f.calls[1].media.contentType,'video/mp4');custom.destroy();
});
test('Cast reports missing media after disconnect and does not issue stale receiver commands',async()=>{
  const f=fixture(),player=createVideoPlayer(createCastProvider(f.session,f.api));
  f.session.state='SESSION_ENDED';
  const state=await player.getState();
  assert.equal(state.currentTime,null);assert.equal(state.paused,null);assert.equal(state.volume,null);
  await assert.rejects(player.play(),/No active Cast/);
  await assert.rejects(player.setMuted(true),/No active Cast/);
  await assert.rejects(player.loadSource({kind:'cast',src:'https://cdn.example/x.mp4'}),/No active Cast/);
  assert.deepEqual(f.calls,[]);player.destroy();
});
test('Cast propagates receiver errors and never claims failed playback succeeded',async()=>{
  const f=fixture(),failure={code:'TIMEOUT'};
  f.media.play=(request,ok,reject)=>reject(failure);
  const player=createVideoPlayer(createCastProvider(f.session,f.api));
  let received;
  try{await player.play()}catch(error){received=error}
  assert.equal(received,failure);
  assert.equal((await player.getState()).paused,true);player.destroy();
});
test('Cast polls local receiver observations only while subscribed and cleanup does not end the session',(t)=>{
  t.mock.timers.enable({apis:['setInterval']});
  const f=fixture(),player=createVideoPlayer(createCastProvider(f.session,f.api,{pollInterval:100}));
  let count=0;const remove=player.subscribe(()=>count++);
  t.mock.timers.tick(100);assert.equal(count,1);
  t.mock.timers.tick(100);assert.equal(count,1);
  f.media.playerState='PLAYING';t.mock.timers.tick(100);assert.equal(count,2);
  remove();f.media.playerState='PAUSED';t.mock.timers.tick(1000);assert.equal(count,2);
  player.subscribe(()=>count++);player.destroy();t.mock.timers.tick(1000);
  assert.equal(count,2);assert.equal(f.session.state,'SESSION_STARTED');
});


test('Cast does not infer a known playback or end state from absent receiver observations',async()=>{
  const f=fixture(),player=createVideoPlayer(createCastProvider(f.session,f.api));
  for(const status of [undefined,null,'UNRECOGNIZED']){
    f.media.playerState=status;
    const state=await player.getState();
    assert.equal(state.paused,null);
    assert.equal(state.ended,null);
    assert.equal(state.buffering,null);
  }
  f.media.playerState='IDLE';
  f.media.idleReason=null;
  assert.equal((await player.getState()).ended,null);
  for(const reason of ['CANCELLED','INTERRUPTED','ERROR']){
    f.media.idleReason=reason;
    assert.equal((await player.getState()).ended,false);
  }
  f.media.idleReason='FINISHED';
  assert.equal((await player.getState()).ended,true);
  f.media.playerState='PLAYING';
  assert.equal((await player.getState()).ended,false);
  assert.equal((await player.getState()).buffering,false);
  player.destroy();
});

test('Cast validates constructor contracts and distinguishes missing and invalid observations',async()=>{
  const f=fixture();
  for(const pollInterval of [NaN,Infinity,99,60001])assert.throws(()=>createCastProvider(f.session,f.api,{pollInterval}),RangeError);
  assert.throws(()=>createCastProvider(f.session,f.api,{contentType:null}),TypeError);
  assert.throws(()=>createCastProvider(null,f.api),TypeError);
  assert.throws(()=>createCastProvider(f.session,{}),TypeError);
  const player=createVideoPlayer(createCastProvider(f.session,f.api));
  f.session.state='SESSION_RESUMED';
  f.media.media.streamType='LIVE';
  assert.equal((await player.getState()).live,true);
  assert.equal((await player.getState()).duration,Infinity);
  f.media.media={streamType:'UNKNOWN',duration:-1};
  f.media.getEstimatedTime=()=>Infinity;
  f.media.playbackRate=0;
  f.session.getVolume=()=>2;
  f.session.isMute=()=>null;
  const state=await player.getState();
  assert.equal(state.live,null);assert.equal(state.duration,null);
  assert.equal(state.currentTime,null);assert.equal(state.playbackRate,null);
  assert.equal(state.volume,null);assert.equal(state.muted,null);
  f.session.state='SESSION_ENDED';
  await assert.rejects(player.setVolume(.5),/No active Cast session/);
  player.destroy();
});

test('Cast rechecks its lifetime after resolving content type and constructing a load request',async()=>{
  for(const phase of ['resolver','request']){
    const f=fixture();
    let player;
    const api=phase==='request'?{...f.api,LoadRequest:class extends f.api.LoadRequest{
      constructor(info){super(info);player.destroy()}
    }}:f.api;
    player=createVideoPlayer(createCastProvider(f.session,api,{contentType(){
      if(phase==='resolver')player.destroy();
      return 'video/mp4';
    }}));
    await assert.rejects(player.loadSource({kind:'cast',src:'https://cdn.example/movie.mp4'}),/destroyed/);
    assert.deepEqual(f.calls,[]);
    assert.equal(player.destroyed,true);
    assert.equal(f.session.state,'SESSION_STARTED');
  }
});

test('Cast rechecks receiver connection after the host content type resolver',async()=>{
  const f=fixture();
  let disconnect=true;
  const player=createVideoPlayer(createCastProvider(f.session,f.api,{contentType(){
    if(disconnect)f.session.state='SESSION_ENDED';
    return 'video/mp4';
  }}));
  const source={kind:'cast',src:'https://cdn.example/movie.mp4'};
  await assert.rejects(player.loadSource(source),/No active Cast session/);
  assert.deepEqual(f.calls,[]);
  assert.equal((await player.getState()).loading,false);
  disconnect=false;f.session.state='SESSION_RESUMED';
  await player.loadSource(source);
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].media.contentId,source.src);
  player.destroy();
});
