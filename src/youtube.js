import { requireSourceKind } from './source.js';

export function createYouTubeProvider(player,{pollInterval=250}={}){
  if(!Number.isFinite(pollInterval)||pollInterval<100||pollInterval>60000)throw new RangeError("pollInterval must be between 100 and 60000 ms");
  const listeners=new Set();
  let polling,observationRevision=0;
  let previous;
  let requestedId=null;
  // getVideoUrl is a documented IFrame API, unlike getVideoData.
  // Identity confirmation is not a guarantee of decoder readiness.
  const transitioning=()=>{
    const expected=requestedId,revision=observationRevision;
    if(expected===null)return false;
    let id;
    try{
      const url=new URL(player.getVideoUrl());
      if(url.protocol==="https:"||url.protocol==="http:"){
        if(["youtube.com","www.youtube.com","m.youtube.com","music.youtube.com"].includes(url.hostname)&&url.pathname==="/watch")id=url.searchParams.get("v");
        else if(url.hostname==="youtu.be")id=url.pathname.slice(1).replace(/\/$/,"");
        else if(["youtube.com","www.youtube.com","youtube-nocookie.com","www.youtube-nocookie.com"].includes(url.hostname))id=/^\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{11})\/?$/.exec(url.pathname)?.[1];
      }
    }catch{/* Unknown identity during asynchronous cueing. */}
    // Identity discovery belongs to the cue that initiated the observation.
    if(revision!==observationRevision)return true;
    if(id===expected){requestedId=null;return false}
    return true;
  };
  const unavailableState=()=>({
    currentTime:null,duration:null,paused:null,ended:null,seeking:null,
    volume:null,muted:null,playbackRate:null,buffering:null,loading:requestedId===null?null:true,live:null
  });
  const getState=()=>{
    const revision=observationRevision;
    if(transitioning())return unavailableState();
    try{
      const state=player.getPlayerState();
      const duration=player.getDuration();
      const currentTime=player.getCurrentTime();
      const knownState=[-1,0,1,2,3,5].includes(state);
      const snapshot={
        currentTime:Number.isFinite(currentTime)&&currentTime>=0?currentTime:null,
        duration:Number.isFinite(duration)&&duration>0?duration:null,
        paused:state===1?false:[-1,0,2,5].includes(state)?true:null,
        ended:knownState?state===0:null,seeking:null,buffering:knownState?state===3:null,loading:null,live:null,
        volume:player.getVolume()/100,muted:player.isMuted(),playbackRate:player.getPlaybackRate()
      };
      return revision===observationRevision?snapshot:unavailableState();
    }catch(error){
      if(revision===observationRevision)throw error;
      return unavailableState();
    }
  };
  const getPlaybackRates=()=>{
    const revision=observationRevision;
    if(transitioning())return [];
    try{
      const rates=player.getAvailablePlaybackRates();
      return revision===observationRevision?rates:[];
    }catch(error){
      if(revision===observationRevision)throw error;
      return [];
    }
  };
  const ownsObservation=(owner,revision)=>polling===owner&&revision===observationRevision;
  const poll=owner=>{
    if(polling!==owner)return;
    const revision=observationRevision;
    let current;
    // A borrowed SDK may become temporarily unavailable; explicit reads still reject.
    try{current=getState()}catch{
      if(ownsObservation(owner,revision))previous=undefined;
      return;
    }
    // A synchronous SDK callback can replace the source or polling lifetime
    // during the read. Do not populate the replacement's cache or notify it.
    if(!ownsObservation(owner,revision))return;
    const changed=!previous||Object.keys(current).some(key=>!Object.is(current[key],previous[key]));
    previous=current;
    if(changed)for(const listener of [...listeners]){
      if(!ownsObservation(owner,revision))break;
      if(listeners.has(listener))listener();
    }
  };
  const stop=()=>{
    const owner=polling;
    polling=undefined;previous=undefined;
    if(owner)clearInterval(owner.timer);
  };
  return {
    ...(typeof player.cueVideoById==="function"?{
      loadSource(source){
        const id=requireSourceKind(source,"youtube");
        if(!/^[A-Za-z0-9_-]{11}$/.test(id))throw new TypeError("Expected an 11-character YouTube video id");
        // Do not change the tracked identity if the SDK rejects synchronously.
        const revision=observationRevision;
        player.cueVideoById(id);
        const nextId=typeof player.getVideoUrl==="function"?id:null;
        // A nested, accepted cue owns the identity even if the outer SDK
        // invocation completes afterwards.
        if(revision!==observationRevision)return;
        requestedId=nextId;
        observationRevision++;
        previous=undefined;
      }
    }:{}),
    ...(typeof player.getAvailablePlaybackRates==="function"?{getPlaybackRates}:{}),
    getState,
    subscribe(listener){
      const subscription=()=>listener();
      listeners.add(subscription);
      if(!polling){
        const owner={timer:undefined};
        polling=owner;
        try{owner.timer=setInterval(()=>poll(owner),pollInterval)}
        catch(error){polling=undefined;listeners.delete(subscription);throw error}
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
