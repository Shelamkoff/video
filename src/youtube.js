import { requireSourceKind } from './source.js';

export function createYouTubeProvider(player,{pollInterval=250}={}){
  if(!Number.isFinite(pollInterval)||pollInterval<100||pollInterval>60000)throw new RangeError("pollInterval must be between 100 and 60000 ms");
  const listeners=new Set();
  let timer;
  let previous;
  const getState=()=>{
    const state=player.getPlayerState();
    const duration=player.getDuration();
    const currentTime=player.getCurrentTime();
    const knownState=[-1,0,1,2,3,5].includes(state);
    return {
      currentTime:Number.isFinite(currentTime)&&currentTime>=0?currentTime:null,
      duration:Number.isFinite(duration)&&duration>0?duration:null,
      paused:state===1?false:[-1,0,2,5].includes(state)?true:null,
      ended:knownState?state===0:null,seeking:null,buffering:knownState?state===3:null,loading:null,live:null,
      volume:player.getVolume()/100,muted:player.isMuted(),playbackRate:player.getPlaybackRate()
    };
  };
  const poll=()=>{
    let current;
    // A borrowed SDK may become temporarily unavailable; explicit reads still reject.
    try{current=getState()}catch{previous=undefined;return}
    const changed=!previous||Object.keys(current).some(key=>!Object.is(current[key],previous[key]));
    previous=current;
    if(changed)for(const listener of [...listeners])if(listeners.has(listener))listener();
  };
  const stop=()=>{if(timer!==undefined){clearInterval(timer);timer=undefined}previous=undefined};
  return {
    ...(typeof player.cueVideoById==="function"?{
      loadSource(source){
        const id=requireSourceKind(source,"youtube");
        if(!/^[A-Za-z0-9_-]{11}$/.test(id))throw new TypeError("Expected an 11-character YouTube video id");
        player.cueVideoById(id);
        previous=undefined;
      }
    }:{}),
    ...(typeof player.getAvailablePlaybackRates==="function"?{getPlaybackRates:()=>player.getAvailablePlaybackRates()}:{}),
    getState,
    subscribe(listener){
      const subscription=()=>listener();
      listeners.add(subscription);
      if(timer===undefined){
        try{timer=setInterval(poll,pollInterval)}
        catch(error){listeners.delete(subscription);throw error}
      }
      return()=>{listeners.delete(subscription);if(!listeners.size)stop()};
    },
    play(){player.playVideo()},
    pause(){player.pauseVideo()},
    seek(seconds){player.seekTo(seconds,true)},
    setVolume(volume){player.setVolume(Math.round(volume*100))},
    setMuted(muted){if(muted)player.mute();else player.unMute()},
    setPlaybackRate(rate){player.setPlaybackRate(rate)},
    destroy(){listeners.clear();stop()}
  };
}
