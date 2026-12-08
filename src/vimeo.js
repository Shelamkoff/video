import { requireSourceKind } from './source.js';
import { subscribeEvents } from './media-events.js';

const vimeoEvents = ["loaded","durationchange","timeupdate","play","playing","pause","ended","seeking","seeked","volumechange","ratechange","bufferstart","bufferend","error","progress","fullscreenchange","enterpictureinpicture","leavepictureinpicture","qualitychange","texttrackchange"];

function createVimeoFeatures(player){
  const features={};
  if(typeof player.getBuffered==="function"&&typeof player.getSeekable==="function"){
    features.getTimeline=async()=>{
      const [buffered,seekable]=await Promise.all([player.getBuffered(),player.getSeekable()]);
      return {buffered,seekable};
    };
  }
  if(typeof player.getFullscreen==="function"||typeof player.getPictureInPicture==="function"){
    features.getDisplayState=async()=>{
      const [fullscreen,pictureInPicture]=await Promise.all([player.getFullscreen?.()??null,player.getPictureInPicture?.()??null]);
      return {fullscreen,pictureInPicture};
    };
  }
  for(const name of ["requestFullscreen","exitFullscreen","requestPictureInPicture","exitPictureInPicture"]){
    if(typeof player[name]==="function")features[name]=async()=>{await player[name]()};
  }
  if(typeof player.getTextTracks==="function"){
    features.getTextTracks=async()=>{
      const tracks=await player.getTextTracks();
      const unique=new Map();
      for(const {language,kind,label,mode} of tracks){
        if(kind!=="captions"&&kind!=="subtitles")continue;
        const id=JSON.stringify([language,kind]);
        const existing=unique.get(id);
        if(!existing||mode==="showing")unique.set(id,{id,language,kind,label,active:mode==="showing"});
      }
      return [...unique.values()];
    };
    if(typeof player.enableTextTrack==="function"&&typeof player.disableTextTrack==="function"){
      features.setTextTrack=async id=>{
        if(id===null){await player.disableTextTrack();return}
        const track=(await features.getTextTracks()).find(track=>track.id===id);
        if(!track)throw new RangeError("Unknown text track");
        await player.enableTextTrack(track.language,track.kind);
      };
    }
  }
  if(typeof player.getQualities==="function")features.getQualities=()=>player.getQualities();
  if(typeof player.setQuality==="function")features.setQuality=async id=>{await player.setQuality(id)};
  return features;
}

export function createVimeoProvider(player){
  return {
    ...createVimeoFeatures(player),
    ...(typeof player.loadVideo==="function"?{
      async loadSource(source){
        const src=requireSourceKind(source,"vimeo");
        if(/^\d+$/.test(src)){
          const id=Number(src);
          if(!Number.isSafeInteger(id)||id<=0)throw new RangeError("Invalid Vimeo video id");
          await player.loadVideo(id);
          return;
        }
        const url=new URL(src);
        if(url.protocol!=="https:"||!["vimeo.com","www.vimeo.com","player.vimeo.com"].includes(url.hostname)||url.port||url.username||url.password)throw new TypeError("Expected a Vimeo HTTPS URL or numeric video id");
        await player.loadVideo(url.href);
      }
    }:{}),
    async getState(){
      const [currentTime,duration,paused,ended,seeking,volume,muted,playbackRate]=await Promise.all([
        player.getCurrentTime(),player.getDuration(),player.getPaused(),player.getEnded(),
        player.getSeeking(),player.getVolume(),player.getMuted(),player.getPlaybackRate()
      ]);
      return {currentTime,duration,paused,ended,seeking,volume,muted,playbackRate};
    },
    subscribeErrors(listener){
      const onError=error=>listener({provider:"vimeo",code:String(error?.name??"error"),message:String(error?.message??"Vimeo playback error"),fatal:null});
      player.on("error",onError);
      return()=>player.off("error",onError);
    },
    subscribe(listener){return subscribeEvents(vimeoEvents,(event,fn)=>player.on(event,fn),(event,fn)=>player.off(event,fn),listener)},
    async play(){await player.play()},
    async pause(){await player.pause()},
    async seek(seconds){await player.setCurrentTime(seconds)},
    async setVolume(volume){await player.setVolume(volume)},
    async setMuted(muted){await player.setMuted(muted)},
    async setPlaybackRate(rate){await player.setPlaybackRate(rate)}
  };
}
