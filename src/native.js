import { requireSourceKind, requireMediaUrl } from './source.js';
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

function createNativeTextTrackFeatures(video){
  if(!video.textTracks)return {};
  const ids=new WeakMap();
  let nextId=0;
  const getTracks=()=>Array.from(video.textTracks).filter(track=>track.kind==="captions"||track.kind==="subtitles");
  const getId=track=>{
    if(!ids.has(track))ids.set(track,`track-${++nextId}`);
    return ids.get(track);
  };
  return {
    getTextTracks(){
      return getTracks().map(track=>({id:getId(track),label:track.label,language:track.language,kind:track.kind,active:track.mode==="showing"}));
    },
    setTextTrack(id){
      const tracks=getTracks();
      const selected=id===null?null:tracks.find(track=>getId(track)===id);
      if(id!==null&&!selected)throw new RangeError("Unknown text track");
      for(const track of tracks)track.mode=track===selected?"showing":"disabled";
    }
  };
}

export function createNativeProvider(video,{fullscreenTarget=video}={}){
  const document=video.ownerDocument;
  return {
    ...createNativeDisplayFeatures(video,fullscreenTarget),
    ...createNativeTextTrackFeatures(video),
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
      const trackEvents=["change","addtrack","removetrack"];
      if(video.textTracks)events.push(...trackEvents);
      const target=event=>event==="fullscreenchange"?document:trackEvents.includes(event)?video.textTracks:video;
      return subscribeEvents(events,(event,fn)=>target(event).addEventListener(event,fn),(event,fn)=>target(event).removeEventListener(event,fn),listener);
    },
    ...(typeof video.load==="function"?{
      loadSource(source){
        const src=requireMediaUrl(requireSourceKind(source,"native"),true);
        if("srcObject" in video&&video.srcObject!==null)video.srcObject=null;
        video.src=src;
        video.load();
      }
    }:{}),
    play:()=>video.play(),
    pause:()=>video.pause(),
    seek(seconds){video.currentTime=seconds},
    setVolume(volume){video.volume=volume},
    setMuted(muted){video.muted=muted},
    setPlaybackRate(rate){video.playbackRate=rate}
  };
}
