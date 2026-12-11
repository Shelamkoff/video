import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createCastProvider} from '../src/cast.js';

function deferred(){
  let resolve,reject;
  const promise=new Promise((a,b)=>{resolve=a;reject=b});
  return {promise,resolve,reject};
}
function fixture(){
  const loads=[];
  const media={
    playerState:'PAUSED',media:{duration:120,streamType:'BUFFERED'},
    playbackRate:1,getEstimatedTime:()=>18,play(){},pause(){},seek(){}
  };
  const session={
    getSessionState:()=> 'SESSION_STARTED',getMediaSession:()=>media,
    getVolume:()=>.8,isMute:()=>false,setVolume(){},setMute(){},
    loadMedia(request){
      const wait=deferred();loads.push({request,wait});return wait.promise;
    }
  };
  class MediaInfo{constructor(url,mime){this.contentId=url;this.contentType=mime}}
  class LoadRequest{constructor(info){this.media=info;this.autoplay=true}}
  const api={MediaInfo,LoadRequest,PlayRequest:class{},PauseRequest:class{},SeekRequest:class{}};
  const provider=createCastProvider(session,api,{pollInterval:100,contentType:()=> 'video/mp4'});
  return {provider,session,loads,media};
}
const source=n=>({kind:'cast',src:'https://cdn.example/video-'+n+'.mp4'});

for(const order of [[0,1],[1,0]]){
  for(const outcome of ['resolve','reject']){
    test('Cast direct overlapping loads remain pending until all settle: '+order.join(',')+' '+outcome,async()=>{
      const f=fixture(),{provider,loads}=f;
      try{
        const pending=[provider.loadSource(source(1)),provider.loadSource(source(2))];
        assert.equal(loads.length,2);
        assert.deepEqual(loads.map(x=>x.request.media.contentId),[source(1).src,source(2).src]);
        assert.equal(provider.getState().loading,true);
        const first=order[0],last=order[1];
        if(outcome==='reject'){
          const failure=Error('receiver rejected first settled request');
          const rejected=assert.rejects(pending[first],error=>error===failure);
          loads[first].wait.reject(failure);
          await rejected;
        }else{
          loads[first].wait.resolve();
          await pending[first];
        }
        assert.equal(provider.getState().loading,true);
        loads[last].wait.resolve();
        await pending[last];
        assert.equal(provider.getState().loading,false);
        const next=provider.loadSource(source(3));
        assert.equal(provider.getState().loading,true);
        loads[2].wait.resolve();await next;
        assert.equal(provider.getState().loading,false);
      }finally{provider.destroy()}
    });
  }
}

test('Cast intermediate load settlement does not republish unchanged loading state',async t=>{
  let next=0;
  const callbacks=new Map();
  t.mock.method(globalThis,'setInterval',fn=>{callbacks.set(++next,fn);return next});
  t.mock.method(globalThis,'clearInterval',id=>callbacks.delete(id));
  const tick=()=>{for(const fn of [...callbacks.values()])fn()};
  const {provider,loads,media}=fixture();
  const states=[];
  try{
    provider.subscribe(()=>states.push(provider.getState()));
    tick();assert.equal(states.length,1);assert.equal(states[0].loading,false);
    const first=provider.loadSource(source(1)),second=provider.loadSource(source(2));
    tick();assert.equal(states.length,2);assert.equal(states[1].loading,true);
    loads[0].wait.resolve();await first;
    tick();assert.equal(states.length,2);
    // A real media change must still be observed while another load is pending.
    media.playerState='PLAYING';
    tick();assert.equal(states.length,3);assert.equal(states[2].paused,false);
    assert.equal(states[2].loading,true);
    loads[1].wait.resolve();await second;
    tick();assert.equal(states.length,4);assert.equal(states[3].loading,false);
    tick();assert.equal(states.length,4);
  }finally{provider.destroy()}
});

test('Cast a synchronous receiver failure releases only its own load admission',async()=>{
  const {provider,loads,session}=fixture(),failure=Error('synchronous SDK failure');
  try{
    const first=provider.loadSource(source(1));
    session.loadMedia=()=>{throw failure};
    await assert.rejects(provider.loadSource(source(2)),error=>error===failure);
    assert.equal(provider.getState().loading,true);
    loads[0].wait.resolve();await first;
    assert.equal(provider.getState().loading,false);
    await assert.rejects(provider.loadSource(source(3)),error=>error===failure);
    assert.equal(provider.getState().loading,false);
  }finally{provider.destroy()}
});

test('Cast rejected source validation does not change outstanding load ownership',async()=>{
  const {provider,loads}=fixture();
  try{
    const first=provider.loadSource(source(1));
    await assert.rejects(provider.loadSource({kind:'native',src:'/wrong.mp4'}),TypeError);
    assert.equal(loads.length,1);
    assert.equal(provider.getState().loading,true);
    loads[0].wait.resolve();await first;
    assert.equal(provider.getState().loading,false);
  }finally{provider.destroy()}
});

test('Cast nested direct load admission retains both pending requests',async()=>{
  const {provider,loads,session}=fixture();
  let nested;
  const load=session.loadMedia.bind(session);
  session.loadMedia=request=>{
    const pending=load(request);
    if(request.media.contentId===source(1).src)nested=provider.loadSource(source(2));
    return pending;
  };
  try{
    const outer=provider.loadSource(source(1));
    assert.ok(nested);assert.equal(loads.length,2);
    loads[1].wait.resolve();await nested;
    assert.equal(provider.getState().loading,true);
    loads[0].wait.resolve();await outer;
    assert.equal(provider.getState().loading,false);
  }finally{provider.destroy()}
});

test('Cast outer player still rejects overlapping source commands before SDK admission',async()=>{
  const {provider,loads}=fixture();
  const player=createVideoPlayer(provider);
  try{
    const first=player.loadSource(source(1));
    await assert.rejects(player.loadSource(source(2)),/source.*(progress|pending)/i);
    assert.equal(loads.length,1);
    assert.equal(player.sourceLoading,true);
    assert.equal((await player.getState()).loading,true);
    loads[0].wait.resolve();await first;
    assert.equal(player.sourceLoading,false);
    assert.equal((await player.getState()).loading,false);
  }finally{player.destroy()}
});
