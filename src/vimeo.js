import { subscribeEvents } from './media-events.js';

const vimeoEvents = ["loaded","durationchange","timeupdate","play","playing","pause","ended","seeking","seeked","volumechange","ratechange","bufferstart","bufferend","error","progress","fullscreenchange","enterpictureinpicture","leavepictureinpicture"];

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
  return features;
}

export function createVimeoProvider(player){
  return {
    ...createVimeoFeatures(player),
    async getState(){
      const [currentTime,duration,paused,ended,seeking,volume,muted,playbackRate]=await Promise.all([
        player.getCurrentTime(),player.getDuration(),player.getPaused(),player.getEnded(),
        player.getSeeking(),player.getVolume(),player.getMuted(),player.getPlaybackRate()
      ]);
      return {currentTime,duration,paused,ended,seeking,volume,muted,playbackRate};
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
