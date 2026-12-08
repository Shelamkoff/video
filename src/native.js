import { subscribeEvents } from './media-events.js';

const nativeEvents = ["loadedmetadata","durationchange","timeupdate","play","playing","pause","ended","seeking","seeked","volumechange","ratechange","emptied","waiting","error","progress"];

export function createNativeProvider(video){
  return {
    getState(){
      return {
        currentTime:Number.isFinite(video.currentTime)?video.currentTime:null,
        duration:Number.isNaN(video.duration)?null:video.duration,
        paused:video.paused,ended:video.ended,seeking:video.seeking,
        volume:video.volume,muted:video.muted,playbackRate:video.playbackRate
      };
    },
    subscribe(listener){return subscribeEvents(nativeEvents,(event,fn)=>video.addEventListener(event,fn),(event,fn)=>video.removeEventListener(event,fn),listener)},
    play:()=>video.play(),
    pause:()=>video.pause(),
    seek(seconds){video.currentTime=seconds},
    setVolume(volume){video.volume=volume},
    setMuted(muted){video.muted=muted},
    setPlaybackRate(rate){video.playbackRate=rate}
  };
}
