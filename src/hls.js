import { nativeTrackSelectionPolicy } from './native-track-ownership.js';
import { requireSourceKind, requireMediaUrl } from './source.js';
import { createNativeProvider } from './native.js';
import { subscribeEvents, subscribeTogether, withMediaLifetime } from './media-events.js';
import { subscribeHlsPlaybackErrors } from './media-errors.js';

const hlsEvents = ["hlsManifestParsed","hlsLevelLoaded","hlsLevelUpdated","hlsLevelsUpdated","hlsLevelSwitching","hlsLevelSwitched","hlsAudioTracksUpdated","hlsAudioTrackSwitching","hlsAudioTrackSwitched","hlsSubtitleTracksUpdated","hlsSubtitleTracksCleared","hlsSubtitleTrackSwitch","hlsError"];

export function createHlsProvider(video,hls,options){
  if(options===null)throw new TypeError("Expected native player options");
  let audioCommand=0,qualityCommand=0,subtitleCommand=0;
  let loadGeneration=0,ownedNativeCaption=null;
  const native=createNativeProvider(video,{
    ...options,
    [nativeTrackSelectionPolicy]:{
      readAudioGeneration:()=>audioCommand,
      readTextGeneration:()=>subtitleCommand,
      acceptTextSelection(track){
        ownedNativeCaption=track;
        return ++subtitleCommand;
      }
    }
  });
  function releaseNativeCaption(command){
    if(command!==subtitleCommand)return;
    const caption=ownedNativeCaption;
    ownedNativeCaption=null;
    // Do not disable arbitrary captions owned by the host or SDK, or write
    // detached tracks. Readbacks can themselves admit newer selections.
    if(caption&&Array.from(video.textTracks??[]).includes(caption)&&caption.mode==="showing"&&command===subtitleCommand){
      caption.mode="disabled";
    }
  }
  let ids=new WeakMap();
  let nextId=0;
  let audioIds=new WeakMap();
  let nextAudioId=0;
  let subtitleIds=new WeakMap();
  let nextSubtitleId=0;
  function invalidateCommands(){
    audioCommand++;
    qualityCommand++;
    subtitleCommand++;
    return ++loadGeneration;
  }
  const subtitleId=track=>{
    if(!subtitleIds.has(track))subtitleIds.set(track,'hls-text-'+(++nextSubtitleId));
    return subtitleIds.get(track);
  };
  const audioId=track=>{
    if(!audioIds.has(track))audioIds.set(track,'hls-audio-'+(++nextAudioId));
    return audioIds.get(track);
  };
  const getId=level=>{
    if(!ids.has(level))ids.set(level,`level-${++nextId}`);
    return ids.get(level);
  };
  // Do not inherit native source switching: it would detach the MSE stream.
  const {loadSource: _nativeLoad, ...nativeControls}=native;
  const controls={
    ...nativeControls,
    getPlaybackDiagnostics(){
      const observed=native.getPlaybackDiagnostics();
      const currentLevel=hls.currentLevel;
      const level=Number.isInteger(currentLevel)&&currentLevel>=0?hls.levels?.[currentLevel]:null;
      const live=hls.latestLevelDetails?.live===true;
      return {...observed,renditionId:level?getId(level):null,bitrateBps:level?.bitrate,
        bandwidthEstimateBps:hls.bandwidthEstimate,
        liveLatencySeconds:live?hls.latency:null,liveLatencyBasis:live?'live-edge':null};
    },
    getState(){
      const state=native.getState();
      const live=hls.latestLevelDetails?.live;
      return {...state,live:typeof live==="boolean"?live:state.live===true?true:null};
    },
    goLive(){
      const live=hls.latestLevelDetails?.live;
      if(live!==true){
        // No known live playlist: only native unbounded timelines can supply a fallback.
        if(live===false)throw new RangeError("Not a live stream");
        return native.goLive();
      }
      const target=hls.liveSyncPosition;
      if(!Number.isFinite(target)||target<0)throw new RangeError("HLS live sync position is unavailable");
      native.seek(target);
    },
    ...(typeof hls.loadSource==="function"?{
      loadSource(source){
        const admission=loadGeneration;
        const src=requireMediaUrl(requireSourceKind(source,"hls"),false);
        if(admission!==loadGeneration)return;
        const load=invalidateCommands();
        ids=new WeakMap();
        audioIds=new WeakMap();
        subtitleIds=new WeakMap();
        releaseNativeCaption(subtitleCommand);
        if(load!==loadGeneration)return;
        const dispatch=hls.loadSource;
        if(load===loadGeneration)dispatch.call(hls,src);
      }
    }:{}),
    ...(Array.isArray(hls.audioTracks)&&typeof hls.audioTrack==="number"?{
      getAudioTracks(){
        const tracks=hls.audioTracks,selected=hls.audioTrack;
        return tracks.map((track,index)=>{
          const language=track.lang||"";
          return {id:audioId(track),label:track.name||language||"Audio",language,active:selected===index};
        });
      },
      setAudioTrack(id){
        const admission=audioCommand;
        const index=hls.audioTracks.findIndex(track=>audioId(track)===id);
        if(admission!==audioCommand)return;
        if(index<0)throw new RangeError("Unknown HLS audio track");
        audioCommand++;
        hls.audioTrack=index;
      }
    }:{}),
    ...(Array.isArray(hls.subtitleTracks)&&typeof hls.subtitleTrack==="number"?{
      getTextTracks(){
        const external=hls.subtitleTracks;
        // A manifest without selectable external subtitles can still expose
        // native in-band captions. Do not list the same HLS track twice.
        if(!external.length)return native.getTextTracks?.()??[];
        const selected=hls.subtitleTrack;
        const visible=Number.isInteger(selected)&&selected>=0&&selected<external.length&&hls.subtitleDisplay!==false;
        return external.map((track,index)=>{
          const language=track.lang||"",characteristics=track.characteristics;
          return {
            id:subtitleId(track),label:track.name||language||"Subtitles",language,
            kind:typeof characteristics==="string"&&characteristics.includes("public.accessibility.transcribes-spoken-dialog")?"captions":"subtitles",
            active:selected===index&&visible
          };
        });
      },
      setTextTrack(id){
        const admission=subtitleCommand;
        const external=hls.subtitleTracks;
        if(admission!==subtitleCommand)return;
        if(!external.length){
          if(native.setTextTrack)return native.setTextTrack(id)
          if(id===null)return;
          throw new RangeError("Unknown HLS subtitle track");
        }
        const index=id===null?-1:external.findIndex(track=>subtitleId(track)===id);
        if(admission!==subtitleCommand)return;
        if(id!==null&&index<0)throw new RangeError("Unknown HLS subtitle track");
        const command=++subtitleCommand;
        releaseNativeCaption(command);
        if(command!==subtitleCommand)return;
        hls.subtitleTrack=index;
        // HLS.js can notify subscribers synchronously from the setter.
        // A newer selection owns visibility, including an explicit disable.
        if(command===subtitleCommand&&typeof hls.subtitleDisplay==="boolean"){
          // The SDK getter is another observable boundary.
          if(command===subtitleCommand)hls.subtitleDisplay=index>=0;
        }
      }
    }:{}),
    subscribeErrors(listener){return subscribeHlsPlaybackErrors(video,hls,listener)},
    getQualities(){
      const levels=hls.levels??[],selected=hls.manualLevel;
      return [
        {id:"auto",label:"Auto",active:selected===-1},
        ...levels.map((level,index)=>{
          const height=level.height,bandwidth=level.bitrate;
          const resolution=height>0?`${height}p`:(level.name||`Level ${index+1}`);
          const bitrate=bandwidth>0?` · ${Number((bandwidth/1000000).toFixed(2))} Mbps`:"";
          return {id:getId(level),label:resolution+bitrate,active:selected===index};
        })
      ];
    },
    setQuality(id){
      if(id==="auto"){qualityCommand++;hls.nextLevel=-1;return}
      const admission=qualityCommand;
      const index=(hls.levels??[]).findIndex(level=>getId(level)===id);
      if(admission!==qualityCommand)return;
      if(index<0)throw new RangeError("Unknown HLS quality");
      qualityCommand++;
      hls.nextLevel=index;
    },
    subscribe(listener){
      return subscribeTogether(listener,[
        notify=>native.subscribe(notify),
        (notify,revoke)=>subscribeEvents(hlsEvents,(event,fn)=>hls.on(event,fn),(event,fn)=>hls.off(event,fn),notify,revoke)
      ],"HLS subscription failed","HLS unsubscription failed");
    }
  };
  return withMediaLifetime(controls,invalidateCommands);
}
