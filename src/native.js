import { subscribeEvents } from './media-events.js';

const nativeEvents = ["loadedmetadata","durationchange","timeupdate","play","playing","pause","ended","seeking","seeked","volumechange","ratechange","emptied","waiting","error","progress"];

function timeRanges(ranges){
  const result=[];
  for(let i=0;i<ranges.length;i++)result.push([ranges.start(i),ranges.end(i)]);
  return result;
}

function createNativeDisplayFeatures(video,target){
  const document=video.ownerDocument;
  if(target.ownerDocument!==document)throw new TypeError("Fullscreen target must belong to the same document");
  const provider={
    getDisplayState(){
      return {
        fullscreen:document&&"fullscreenElement" in document?document.fullscreenElement===target:null,
        pictureInPicture:document&&"pictureInPictureElement" in document?document.pictureInPictureElement===video:null
      };
    }
  };
  if(document&&typeof target.requestFullscreen==="function"&&typeof document.exitFullscreen==="function"){
    provider.requestFullscreen=async()=>{if(document.fullscreenElement!==target)await target.requestFullscreen()};
    provider.exitFullscreen=async()=>{if(document.fullscreenElement===target)await document.exitFullscreen()};
  }
  if(document&&typeof video.requestPictureInPicture==="function"&&typeof document.exitPictureInPicture==="function"){
    provider.requestPictureInPicture=async()=>{if(document.pictureInPictureElement!==video)await video.requestPictureInPicture()};
    provider.exitPictureInPicture=async()=>{if(document.pictureInPictureElement===video)await document.exitPictureInPicture()};
  }
  return provider;
}

export function createNativeProvider(video,{fullscreenTarget=video}={}){
  const document=video.ownerDocument;
  return {
    ...createNativeDisplayFeatures(video,fullscreenTarget),
    getTimeline(){return {buffered:timeRanges(video.buffered),seekable:timeRanges(video.seekable)}},
    getState(){
      return {
        currentTime:Number.isFinite(video.currentTime)?video.currentTime:null,
        duration:Number.isNaN(video.duration)?null:video.duration,
        paused:video.paused,ended:video.ended,seeking:video.seeking,
        volume:video.volume,muted:video.muted,playbackRate:video.playbackRate
      };
    },
    subscribe(listener){
      const events=[...nativeEvents,"enterpictureinpicture","leavepictureinpicture"];
      if(document)events.push("fullscreenchange");
      const target=event=>event==="fullscreenchange"?document:video;
      return subscribeEvents(events,(event,fn)=>target(event).addEventListener(event,fn),(event,fn)=>target(event).removeEventListener(event,fn),listener);
    },
    play:()=>video.play(),
    pause:()=>video.pause(),
    seek(seconds){video.currentTime=seconds},
    setVolume(volume){video.volume=volume},
    setMuted(muted){video.muted=muted},
    setPlaybackRate(rate){video.playbackRate=rate}
  };
}
