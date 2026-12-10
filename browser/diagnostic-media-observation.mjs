// A test-only provider decorator. Every variant observes the same real
// player and view; only queries before HAVE_METADATA may be suppressed.
export function observeMetadataReads(provider,video,gate){
  if(!['none','state','timeline','both'].includes(gate))throw new TypeError('Unknown diagnostic gate');
  const reads={state:{early:0,suppressed:0,delegated:0},timeline:{early:0,suppressed:0,delegated:0}};
  function suppress(key){
    const count=reads[key],early=video.readyState===0;
    if(early)count.early++;
    if(early&&(gate===key||gate==='both')){count.suppressed++;return true}
    count.delegated++;return false;
  }
  return {observed:{...provider,
    getState(){
      if(!suppress('state'))return provider.getState();
      const paused=video.paused,ended=video.ended;
      return {currentTime:null,duration:null,live:null,paused,ended,seeking:video.seeking,
        volume:video.volume,muted:video.muted,playbackRate:video.playbackRate,
        buffering:!paused&&!ended,loading:video.networkState===2};
    },
    getTimeline(){
      if(!suppress('timeline'))return provider.getTimeline();
      return {buffered:[],seekable:[]};
    }
  },reads};
}
