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
function createTrackSelector({player,readGeneration,assertActive,getMethod},{read,select,missing,disable}){
  let sequence=0,accepted=0;
  return async id=>{
    assertActive();
    const command=++sequence,generation=readGeneration();
    const current=()=>command>accepted&&generation===readGeneration();
    const disabling=id===null&&disable!==undefined;
    let track,method;
    try{
      if(!disabling){
        track=(await read()).find(track=>track.id===id);
        if(!current())return;
        if(!track)throw new RangeError(missing);
      }
      method=getMethod(disabling?disable:select);
    }catch(error){if(current())throw error;return}
    // SDK method lookup can synchronously close the player or change the selection.
    if(!current())return;
    accepted=command;
    await Reflect.apply(method,player,disabling?[]:[track.language,track.kind]);
  };
}

function createVimeoFeatures(sdk){
  const {player,invoke,getMethod}=sdk;
  const features={};
  if(typeof player.getBuffered==="function"&&typeof player.getSeekable==="function"){
    features.getTimeline=async()=>{
      const [buffered,seekable]=await Promise.all([invoke("getBuffered"),invoke("getSeekable")]);
      return {buffered:readRanges(buffered),seekable:readRanges(seekable)};
    };
  }
  if(typeof player.getFullscreen==="function"||typeof player.getPictureInPicture==="function"){
    const read=async name=>getMethod(name)?.call(player)??null;
    features.getDisplayState=async()=>{
      const [fullscreen,pictureInPicture]=await Promise.all([read("getFullscreen"),read("getPictureInPicture")]);
      return {fullscreen,pictureInPicture};
    };
  }
  for(const name of ["requestFullscreen","exitFullscreen","requestPictureInPicture","exitPictureInPicture"]){
    if(typeof player[name]==="function")features[name]=async()=>{await invoke(name)};
  }
  if(typeof player.getTextTracks==="function"){
    features.getTextTracks=async()=>{
      const tracks=await invoke("getTextTracks");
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
      features.setTextTrack=createTrackSelector(sdk,{
        read:features.getTextTracks,select:"enableTextTrack",disable:"disableTextTrack",missing:"Unknown text track"
      });
    }
  }
  if(typeof player.getAudioTracks==="function"){
    const readAudio=async()=>{
      const unique=new Map();
      for(const {language,kind,label,enabled} of await invoke("getAudioTracks")){
        // Vimeo's selector is addressed by language and kind, not provenance.
        const id=JSON.stringify([language,kind]);
        const old=unique.get(id);
        if(!old||enabled===true)unique.set(id,{id,label:label||language,language,kind,active:enabled===true});
      }
      return [...unique.values()];
    };
    features.getAudioTracks=async()=>(await readAudio()).map(({id,label,language,active})=>({id,label,language,active}));
    if(typeof player.selectAudioTrack==="function"){
      features.setAudioTrack=createTrackSelector(sdk,{
        read:readAudio,select:"selectAudioTrack",missing:"Unknown Vimeo audio track"
      });
    }
  }
  if(typeof player.getQualities==="function")features.getQualities=()=>invoke("getQualities");
  if(typeof player.setQuality==="function")features.setQuality=async id=>{await invoke("setQuality",id)};
  return features;
}

export function createVimeoProvider(player){
  // Buffering is an observed event state, not inferred from paused or time.
  // When nobody observes events we cannot know whether it changed.
  let buffering=null,bufferRevision=0;
  const setBuffering=value=>{buffering=value;bufferRevision++};
  let subscriptions=0;
  let pendingLoads=0,generation=0,destroyed=false;
  const removers=new Set();
  function assertActive(){
    if(destroyed)throw new Error("Vimeo provider has been destroyed");
  }
  function getMethod(name){
    assertActive();
    const method=player[name];
    assertActive();
    return method;
  }
  async function invoke(name,...args){
    return Reflect.apply(getMethod(name),player,args);
  }
  function own(remove){
    const unsubscribe=()=>{if(removers.delete(unsubscribe))remove()};
    removers.add(unsubscribe);
    // A synchronous SDK callback can destroy us before registration returns.
    if(destroyed)unsubscribe();
    return unsubscribe;
  }
  return {
    ...createVimeoFeatures({player,invoke,getMethod,assertActive,readGeneration:()=>generation}),
    ...(typeof player.loadVideo==="function"?{
      async loadSource(source){
        assertActive();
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
        setBuffering(null);
        pendingLoads++;
        try{await invoke("loadVideo",value)}
        finally{pendingLoads--}
      }
    }:{}),
    async getState(){
      const [currentTime,duration,paused,ended,seeking,volume,muted,playbackRate]=await Promise.all([
        invoke("getCurrentTime"),invoke("getDuration"),invoke("getPaused"),invoke("getEnded"),
        invoke("getSeeking"),invoke("getVolume"),invoke("getMuted"),invoke("getPlaybackRate")
      ]);
      return {currentTime,duration,paused,ended,seeking,volume,muted,playbackRate,buffering,loading:pendingLoads>0?true:null};
    },
    subscribeErrors(listener){
      assertActive();
      return own(subscribeVimeoPlaybackErrors(player,error=>{if(!destroyed)listener(error)}));
    },
    subscribe(listener){
      assertActive();
      const handlers=new Map();
      let phase="registering",provisional;
      // Some SDKs replay an event from on(). Commit it only if all bindings succeed.
      const observe=value=>{
        if(phase==="registering")provisional={value,revision:bufferRevision};
        else setBuffering(value);
      };
      const remove=subscribeEvents(vimeoEvents,(event,notify)=>{
        if(destroyed)return;
        const handler=()=>{
          if(phase==="closed"||destroyed)return;
          if(event==="bufferstart")observe(true);
          else if(event==="bufferend"||event==="playing")observe(false);
          else if(event==="loaded")observe(null);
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
        phase="closed";
      });
      phase="active";
      if(provisional?.revision===bufferRevision)setBuffering(provisional.value);
      subscriptions++;
      return own(()=>{
        phase="closed";
        if(--subscriptions===0)setBuffering(null);
        remove();
      });
    },
    async play(){await invoke("play")},
    async pause(){await invoke("pause")},
    async seek(seconds){await invoke("setCurrentTime",seconds)},
    async setVolume(volume){await invoke("setVolume",volume)},
    async setMuted(muted){await invoke("setMuted",muted)},
    async setPlaybackRate(rate){await invoke("setPlaybackRate",rate)},
    // Revoke pending track discovery without destroying the borrowed SDK.
    destroy(){
      if(destroyed)return;
      destroyed=true;generation++;
      const failures=[];
      for(const remove of removers){
        try{remove()}catch(error){failures.push(error)}
      }
      if(failures.length)throw new AggregateError(failures,"Vimeo listener cleanup failed");
    }
  };
}
