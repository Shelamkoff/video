import { requireSourceKind } from './source.js';
import { subscribeEvents } from './media-events.js';
import { subscribeVimeoPlaybackErrors } from './media-errors.js';

const vimeoEvents = ["loaded","loadedmetadata","durationchange","timeupdate","play","playing","pause","ended","seeking","seeked","volumechange","playbackratechange","bufferstart","bufferend","error","progress","fullscreenchange","enterpictureinpicture","leavepictureinpicture","qualitychange","texttrackchange","chapterchange"];

// Vimeo's SDK declarations expose {start,end}, while older integrations
// may supply the documented array values as tuples.
function readRanges(ranges){
  if(!Array.isArray(ranges))throw new TypeError("Invalid Vimeo time ranges");
  return ranges.map(range=>Array.isArray(range)?range:[range?.start,range?.end]);
}

// Reserve invocation order before awaiting SDK discovery. A newer valid
// command supersedes older lookups, but a rejected id does not cancel them.
// Already dispatched SDK mutations retain their own completion semantics.
function createTrackSelector(read,select,readGeneration,missing,disable){
  let sequence=0,accepted=0;
  return async id=>{
    const command=++sequence,generation=readGeneration();
    const current=()=>command>accepted&&generation===readGeneration();
    if(id===null&&disable){
      accepted=command;
      await disable();
      return;
    }
    let track;
    try{track=(await read()).find(track=>track.id===id)}
    catch(error){if(current())throw error;return}
    if(!current())return;
    if(!track)throw new RangeError(missing);
    accepted=command;
    await select(track.language,track.kind);
  };
}

function createVimeoFeatures(player,readGeneration){
  const features={};
  if(typeof player.getBuffered==="function"&&typeof player.getSeekable==="function"){
    features.getTimeline=async()=>{
      const [buffered,seekable]=await Promise.all([player.getBuffered(),player.getSeekable()]);
      return {buffered:readRanges(buffered),seekable:readRanges(seekable)};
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
      features.setTextTrack=createTrackSelector(
        features.getTextTracks,(language,kind)=>player.enableTextTrack(language,kind),
        readGeneration,"Unknown text track",()=>player.disableTextTrack()
      );
    }
  }
  if(typeof player.getAudioTracks==="function"){
    const readAudio=async()=>{
      const unique=new Map();
      for(const {language,kind,label,enabled} of await player.getAudioTracks()){
        // Vimeo's selector is addressed by language and kind, not provenance.
        const id=JSON.stringify([language,kind]);
        const old=unique.get(id);
        if(!old||enabled===true)unique.set(id,{id,label:label||language,language,kind,active:enabled===true});
      }
      return [...unique.values()];
    };
    features.getAudioTracks=async()=>(await readAudio()).map(({id,label,language,active})=>({id,label,language,active}));
    if(typeof player.selectAudioTrack==="function"){
      features.setAudioTrack=createTrackSelector(
        readAudio,(language,kind)=>player.selectAudioTrack(language,kind),
        readGeneration,"Unknown Vimeo audio track"
      );
    }
  }
  if(typeof player.getQualities==="function")features.getQualities=()=>player.getQualities();
  if(typeof player.setQuality==="function")features.setQuality=async id=>{await player.setQuality(id)};
  return features;
}

export function createVimeoProvider(player){
  // Buffering is an observed event state, not inferred from paused or time.
  // When nobody observes events we cannot know whether it changed.
  let buffering=null;
  let subscriptions=0;
  let pendingLoads=0,generation=0;
  return {
    ...createVimeoFeatures(player,()=>generation),
    ...(typeof player.loadVideo==="function"?{
      async loadSource(source){
        const src=requireSourceKind(source,"vimeo");
        let value;
        if(/^\d+$/.test(src)){
          value=Number(src);
          if(!Number.isSafeInteger(value)||value<=0)throw new RangeError("Invalid Vimeo video id");
        }else{
          const url=new URL(src);
          if(url.protocol!=="https:"||!["vimeo.com","www.vimeo.com","player.vimeo.com"].includes(url.hostname)||url.port||url.username||url.password)throw new TypeError("Expected a Vimeo HTTPS URL or numeric video id");
          value=url.href;
        }
        generation++;
        buffering=null;
        pendingLoads++;
        try{await player.loadVideo(value)}
        finally{pendingLoads--}
      }
    }:{}),
    async getState(){
      const [currentTime,duration,paused,ended,seeking,volume,muted,playbackRate]=await Promise.all([
        player.getCurrentTime(),player.getDuration(),player.getPaused(),player.getEnded(),
        player.getSeeking(),player.getVolume(),player.getMuted(),player.getPlaybackRate()
      ]);
      return {currentTime,duration,paused,ended,seeking,volume,muted,playbackRate,buffering,loading:pendingLoads>0?true:null};
    },
    subscribeErrors(listener){return subscribeVimeoPlaybackErrors(player,listener)},
    subscribe(listener){
      const handlers=new Map();
      let active=true;
      const remove=subscribeEvents(vimeoEvents,(event,notify)=>{
        const handler=()=>{
          if(!active)return;
          if(event==="bufferstart")buffering=true;
          else if(event==="bufferend"||event==="playing")buffering=false;
          else if(event==="loaded")buffering=null;
          notify();
        };
        handlers.set(event,handler);
        player.on(event,handler);
      },event=>{
        const handler=handlers.get(event);
        handlers.delete(event);
        if(handler)player.off(event,handler);
      },listener,()=>{
        // Revoke the adapter wrapper before SDK rollback can invoke it.
        active=false;
        if(subscriptions===0)buffering=null;
      });
      subscriptions++;
      return()=>{
        if(!active)return;
        active=false;
        if(--subscriptions===0)buffering=null;
        remove();
      };
    },
    async play(){await player.play()},
    async pause(){await player.pause()},
    async seek(seconds){await player.setCurrentTime(seconds)},
    async setVolume(volume){await player.setVolume(volume)},
    async setMuted(muted){await player.setMuted(muted)},
    async setPlaybackRate(rate){await player.setPlaybackRate(rate)}
  };
}
