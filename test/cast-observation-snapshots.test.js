import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCastProvider} from '../src/cast.js';

function fixture(media){
  class Request{}
  return createCastProvider({
    getMediaSession:()=>media,getVolume:()=>1,isMute:()=>false,
    async loadMedia(){},async setVolume(){},async setMute(){}
  },{MediaInfo:Request,LoadRequest:Request,PlayRequest:Request,PauseRequest:Request,SeekRequest:Request});
}
function mediaWith(info){
  return {media:info,playerState:'PLAYING',playbackRate:1,getEstimatedTime:()=>10};
}

for(const [streamType,nextType,duration,live] of [
  ['BUFFERED','LIVE',120,false],['LIVE','BUFFERED',Infinity,true],
  ['UNKNOWN','BUFFERED',120,null]
]){
  test('Cast duration and live status agree with the sampled '+streamType+' stream type',()=>{
    let reads=0;
    const provider=fixture(mediaWith({duration:120,get streamType(){return ++reads===1?streamType:nextType}}));
    try{
      const state=provider.getState();
      assert.deepEqual({duration:state.duration,live:state.live},{duration,live});
    }finally{provider.destroy()}
  });
}

test('Cast does not combine duration and stream type from different media descriptors',()=>{
  const media=mediaWith(null);
  let reads=0;
  Object.defineProperty(media,'media',{get(){return ++reads===1?{duration:120,streamType:'BUFFERED'}:{duration:42,streamType:'LIVE'}}});
  const provider=fixture(media);
  try{
    const state=provider.getState();
    assert.deepEqual({duration:state.duration,live:state.live},{duration:120,live:false});
  }finally{provider.destroy()}
});
