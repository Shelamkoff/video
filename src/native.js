import { nativeTrackSelectionPolicy } from './native-track-ownership.js';
import { requireSourceKind, requireMediaUrl } from './source.js';
import { subscribeEvents, withMediaLifetime } from './media-events.js';
import { subscribeNativePlaybackErrors } from './media-errors.js';
import { nativePlaybackDiagnostics } from './diagnostics.js';

const nativeEvents = ["loadedmetadata","durationchange","timeupdate","play","playing","pause","ended","seeking","seeked","volumechange","ratechange","emptied","loadstart","loadeddata","canplay","canplaythrough","stalled","suspend","waiting","error","progress"];

function timeRanges(ranges){
  const result=[];
  for(let i=0;i<ranges.length;i++)result.push([ranges.start(i),ranges.end(i)]);
  return result;
}

function createNativeDisplayFeatures(video,target){
  const document=video.ownerDocument;
  if(target.ownerDocument!==document)throw new TypeError("Fullscreen target must belong to the same document");
  // Fullscreen is retargeted to a shadow host at the document boundary.
  // Read the target's current tree instead, including closed shadow roots.
  const fullscreenElement=()=>{
    const root=typeof target.getRootNode==="function"?target.getRootNode():null;
    return root&&"fullscreenElement" in root?root.fullscreenElement:document?.fullscreenElement;
  };
  // Picture-in-picture is likewise retargeted, but belongs to the video,
  // not the independently configurable fullscreen target.
  const pictureInPictureElement=()=>{
    const root=typeof video.getRootNode==="function"?video.getRootNode():null;
    return root&&"pictureInPictureElement" in root?root.pictureInPictureElement:document?.pictureInPictureElement;
  };
  const provider={
    getDisplayState(){
      return {
        fullscreen:document&&"fullscreenElement" in document?fullscreenElement()===target:null,
        pictureInPicture:document&&"pictureInPictureElement" in document?pictureInPictureElement()===video:null
      };
    }
  };
  if(document&&document.fullscreenEnabled!==false&&typeof target.requestFullscreen==="function"&&typeof document.exitFullscreen==="function"){
    provider.requestFullscreen=async()=>{if(fullscreenElement()!==target)await target.requestFullscreen()};
    provider.exitFullscreen=async()=>{if(fullscreenElement()===target)await document.exitFullscreen()};
  }
  if(document&&document.pictureInPictureEnabled!==false&&typeof video.requestPictureInPicture==="function"&&typeof document.exitPictureInPicture==="function"){
    provider.requestPictureInPicture=async()=>{if(pictureInPictureElement()!==video)await video.requestPictureInPicture()};
    provider.exitPictureInPicture=async()=>{if(pictureInPictureElement()===video)await document.exitPictureInPicture()};
  }
  return provider;
}

function createNativeTextTrackFeatures(video,readGeneration,transitioning,acceptSelection){
  if(!video.textTracks)return {};
  const ids=new WeakMap();
  let nextId=0;
  let selection=0;
  const getTracks=()=>Array.from(video.textTracks).filter(track=>track.kind==="captions"||track.kind==="subtitles");
  const getId=track=>{
    if(!ids.has(track))ids.set(track,`track-${++nextId}`);
    return ids.get(track);
  };
  return {
    getTextTracks(){
      if(transitioning())return [];
      return getTracks().map(track=>({id:getId(track),label:track.label,language:track.language,kind:track.kind,active:track.mode==="showing"}));
    },
    setTextTrack(id){
      if(transitioning())throw new RangeError("Native text tracks are unavailable");
      const admission=selection;
      let generation=readGeneration();
      const tracks=getTracks();
      const selected=id===null?null:tracks.find(track=>getId(track)===id);
      if(admission!==selection||generation!==readGeneration())return;
      if(id!==null&&!selected)throw new RangeError("Unknown text track");
      const command=++selection;
      if(acceptSelection)generation=acceptSelection(selected);
      for(const track of tracks){
        if(generation!==readGeneration())return;
        if(command!==selection)return;
        track.mode=track===selected?"showing":"disabled";
      }
    }
  };
}

function createNativeAudioTrackFeatures(video,readGeneration,transitioning) {
  if (!video.audioTracks) return {};
  const ids = new WeakMap();
  let nextId = 0;
  let selection=0;
  const getId = track => {
    if (!ids.has(track)) ids.set(track, 'audio-' + (++nextId));
    return ids.get(track);
  };
  return {
    getAudioTracks() {
      if(transitioning())return [];
      return Array.from(video.audioTracks).map(track => ({
        id: getId(track),
        label: track.label || track.language || 'Audio',
        language: track.language || '',
        active: track.enabled === true
      }));
    },
    setAudioTrack(id) {
      if(transitioning())throw new RangeError("Native audio tracks are unavailable");
      const admission=selection,generation=readGeneration();
      const tracks = Array.from(video.audioTracks);
      const selected = tracks.find(track => getId(track) === id);
      if(admission!==selection||generation!==readGeneration())return;
      if (!selected) throw new RangeError('Unknown native audio track');
      const command=++selection;
      for (const track of tracks){
        if(generation!==readGeneration())return;
        if(command!==selection)return;
        track.enabled=track===selected;
      }
    }
  };
}

export function createNativeProvider(video,{fullscreenTarget=video,[nativeTrackSelectionPolicy]:tracks}={}){
  const document=video.ownerDocument;
  let requestedSrc=null,generation=0;
  const readGeneration=()=>generation;
  function transitioning(){
    // currentSrc can still refer to the previous resource after src is
    // assigned. Do not attribute its terminal state to the new request.
    if(requestedSrc===null||typeof video.currentSrc!=="string")return false;
    // Direct external changes are outside the managed load contract.
    if(video.src!==requestedSrc||video.srcObject!=null){requestedSrc=null;return false}
    if(video.currentSrc===requestedSrc&&video.readyState>=1){requestedSrc=null;return false}
    // Terminal media errors must remain observable without waiting forever.
    if(video.error&&video.networkState===3){requestedSrc=null;return false}
    return true;
  }
  const controls={
    ...createNativeDisplayFeatures(video,fullscreenTarget),
    ...createNativeTextTrackFeatures(video,tracks?.readTextGeneration??readGeneration,transitioning,tracks?.acceptTextSelection),
    ...createNativeAudioTrackFeatures(video,tracks?.readAudioGeneration??readGeneration,transitioning),
    getPlaybackDiagnostics(){return transitioning()?{}:nativePlaybackDiagnostics(video)},
    getTimeline(){
      // HAVE_NOTHING has no media timeline. Avoid querying native ranges
      // before metadata, which can disturb WebKit's media initialization.
      if(transitioning()||video.readyState===0)return {buffered:[],seekable:[]};
      return {buffered:timeRanges(video.buffered),seekable:timeRanges(video.seekable)};
    },
    getState(){
      if(transitioning())return {
        currentTime:null,duration:null,live:null,paused:null,ended:null,seeking:null,
        volume:video.volume,muted:video.muted,playbackRate:video.playbackRate,buffering:null,loading:true
      };
      // Read each native observation once. In particular, do not repeat
      // media-backend queries to derive live, buffering or loading flags.
      const currentTime=video.currentTime,duration=video.duration;
      const paused=video.paused,ended=video.ended,seeking=video.seeking;
      const readyState=video.readyState,networkState=video.networkState;
      return {
        currentTime:Number.isFinite(currentTime)?currentTime:null,
        duration:Number.isNaN(duration)?null:duration,
        live:duration===Infinity?true:Number.isFinite(duration)&&duration>0?false:null,
        paused,ended,seeking,
        volume:video.volume,muted:video.muted,playbackRate:video.playbackRate,
        buffering:typeof readyState==="number"?!paused&&!ended&&readyState<3:null,
        loading:typeof networkState==="number"?networkState===2&&readyState===0:null
      };
    },
    subscribeErrors(listener){return subscribeNativePlaybackErrors(video,listener)},
    subscribe(listener){
      const events=[...nativeEvents,"enterpictureinpicture","leavepictureinpicture"];
      if(document)events.push("fullscreenchange");
      const trackEvents=["change","addtrack","removetrack"];
      // Cleanup must use the same event targets as registration.
      const textTracks=video.textTracks,audioTracks=video.audioTracks;
      if(textTracks)events.push(...trackEvents);
      if(audioTracks)events.push(...trackEvents.map(event=>"audio:"+event));
      const target=event=>event==="fullscreenchange"?document:event.startsWith("audio:")?audioTracks:trackEvents.includes(event)?textTracks:video;
      const eventName=event=>event.startsWith("audio:")?event.slice(6):event;
      return subscribeEvents(events,(event,fn)=>target(event).addEventListener(eventName(event),fn),(event,fn)=>target(event).removeEventListener(eventName(event),fn),listener);
    },
    ...(typeof video.load==="function"?{
      loadSource(source){
        const admission=generation;
        const src=requireMediaUrl(requireSourceKind(source,"native"),true);
        if(admission!==generation)return;
        // A managed load supersedes in-flight selections, even if the
        // browser retains the original track objects across resources.
        const load=++generation;
        if(video.srcObject!=null&&load===generation)video.srcObject=null;
        if(load!==generation)return;
        // Setting src already runs HTML's media element load algorithm.
        video.src=src;
        if(load===generation)requestedSrc=video.src;
      }
    }:{}),
    goLive(){
      if(transitioning()||video.readyState===0)throw new RangeError("Live seek range is unavailable");
      if(video.duration!==Infinity)throw new RangeError("No known native live stream");
      const ranges=video.seekable;
      if(!ranges?.length)throw new RangeError("Live seek range is unavailable");
      const last=ranges.length-1,start=ranges.start(last),end=ranges.end(last);
      if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start)throw new RangeError("Live seek range is unavailable");
      video.currentTime=end;
    },
    play:()=>video.play(),
    pause:()=>video.pause(),
    seek(seconds){video.currentTime=seconds},
    setVolume(volume){video.volume=volume},
    setMuted(muted){video.muted=muted},
    setPlaybackRate(rate){video.playbackRate=rate}
  };
  // Streaming adapters own their combined native and SDK subscriptions.
  return tracks?controls:withMediaLifetime(controls,()=>{generation++});
}
