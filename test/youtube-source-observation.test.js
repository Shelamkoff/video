import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createYouTubeProvider} from '../src/youtube.js';

const first={kind:'youtube',src:'newVideo123'};
const second={kind:'youtube',src:'another1234'};
function fixture(withIdentity=true){
  let identity='oldVideo123',position=20;
  const calls=[];
  const sdk={
    ...(withIdentity?{getVideoUrl:()=>url(identity)}:{}),
    getPlayerState:()=>2,getCurrentTime:()=>position,getDuration:()=>120,
    getVolume:()=>100,isMuted:()=>false,getPlaybackRate:()=>1,
    getAvailablePlaybackRates:()=>[.5,1,2],
    cueVideoById(id){calls.push(id)},playVideo(){},pauseVideo(){}
  };
  const provider=createYouTubeProvider(sdk);
  return {sdk,provider,calls,identity(value){identity=value},position(value){position=value}};
}
function url(id){return 'https://www.youtube.com/watch?v='+id}
function unknown(state,loading){
  assert.deepEqual(state,{
    currentTime:null,duration:null,paused:null,ended:null,seeking:null,
    volume:null,muted:null,playbackRate:null,buffering:null,loading,live:null
  });
}

test('YouTube latest accepted nested cue retains its requested identity',()=>{
  const f=fixture(),cue=f.sdk.cueVideoById;
  f.sdk.cueVideoById=id=>{
    cue(id);
    if(id===first.src)f.provider.loadSource(second);
  };
  f.provider.loadSource(first);
  assert.deepEqual(f.calls,[first.src,second.src]);
  f.identity(first.src);
  unknown(f.provider.getState(),true);
  assert.deepEqual(f.provider.getPlaybackRates(),[]);
  f.identity(second.src);f.position(1);
  assert.equal(f.provider.getState().currentTime,1);
  assert.deepEqual(f.provider.getPlaybackRates(),[.5,1,2]);
});

test('YouTube a rejected nested cue does not supersede the accepted outer request',()=>{
  const f=fixture(),cue=f.sdk.cueVideoById,failure=Error('cue rejected');
  f.sdk.cueVideoById=id=>{
    cue(id);
    if(id===second.src)throw failure;
    assert.throws(()=>f.provider.loadSource(second),error=>error===failure);
  };
  f.provider.loadSource(first);
  f.identity(second.src);
  unknown(f.provider.getState(),true);
  f.identity(first.src);
  assert.equal(f.provider.getState().loading,null);
});

test('YouTube preserves a nested accepted cue when the outer SDK command throws',()=>{
  const f=fixture(),cue=f.sdk.cueVideoById,failure=Error('outer cue failed');
  f.sdk.cueVideoById=id=>{
    cue(id);
    if(id===first.src){f.provider.loadSource(second);throw failure}
  };
  assert.throws(()=>f.provider.loadSource(first),error=>error===failure);
  f.identity(first.src);
  unknown(f.provider.getState(),true);
  f.identity(second.src);
  assert.equal(f.provider.getState().loading,null);
});

for(const replacement of [first,second]){
  test('YouTube identity observation cannot confirm a superseding cue '+replacement.src,()=>{
    const f=fixture();
    f.provider.loadSource(first);
    const read=f.sdk.getVideoUrl;
    let armed=true;
    f.sdk.getVideoUrl=()=>{
      if(armed){armed=false;f.provider.loadSource(replacement);return url(replacement.src)}
      return read();
    };
    unknown(f.provider.getState(),true);
    unknown(f.provider.getState(),true);
    assert.deepEqual(f.provider.getPlaybackRates(),[]);
    f.identity(replacement.src);f.position(1);
    assert.equal(f.provider.getState().currentTime,1);
    assert.deepEqual(f.provider.getPlaybackRates(),[.5,1,2]);
  });
}

for(const withIdentity of [true,false]){
  for(const kind of ['state','rates']){
    for(const outcome of ['success','failure']){
      test('YouTube discards superseded '+kind+' '+outcome+' (identity '+withIdentity+')',()=>{
        const f=fixture(withIdentity);
        const read=kind==='state'?'getCurrentTime':'getAvailablePlaybackRates';
        const observe=kind==='state'?'getState':'getPlaybackRates';
        const original=f.sdk[read],failure=Error('SDK read failed');
        let armed=true;
        f.sdk[read]=()=>{
          if(armed){
            armed=false;
            f.provider.loadSource(second);
            if(outcome==='failure')throw failure;
          }
          return original();
        };
        const value=f.provider[observe]();
        if(kind==='state')unknown(value,withIdentity?true:null);
        else assert.deepEqual(value,[]);
        f.identity(second.src);f.position(1);
        assert.equal(f.provider.getState().currentTime,1);
        assert.deepEqual(f.provider.getPlaybackRates(),[.5,1,2]);
        // A current explicit read failure remains observable.
        f.sdk[read]=()=>{throw failure};
        assert.throws(()=>f.provider[observe](),error=>error===failure);
      });
    }
  }
}

test('YouTube a nested cue during identity capability inspection is not overwritten',()=>{
  const f=fixture(),read=f.sdk.getVideoUrl;
  let armed=true;
  Object.defineProperty(f.sdk,'getVideoUrl',{get(){
    if(armed){armed=false;f.provider.loadSource(second)}
    return read;
  }});
  f.provider.loadSource(first);
  assert.deepEqual(f.calls,[first.src,second.src]);
  f.identity(first.src);
  unknown(f.provider.getState(),true);
  f.identity(second.src);
  assert.equal(f.provider.getState().loading,null);
});
