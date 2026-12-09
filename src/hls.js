import { requireSourceKind, requireMediaUrl } from './source.js';
import { createNativeProvider } from './native.js';
import { subscribeEvents } from './media-events.js';
import { subscribeHlsPlaybackErrors } from './media-errors.js';

const hlsEvents = ["hlsManifestParsed","hlsLevelLoaded","hlsLevelUpdated","hlsLevelsUpdated","hlsLevelSwitching","hlsLevelSwitched","hlsAudioTracksUpdated","hlsAudioTrackSwitching","hlsAudioTrackSwitched","hlsSubtitleTracksUpdated","hlsSubtitleTracksCleared","hlsSubtitleTrackSwitch","hlsError"];

export function createHlsProvider(video,hls,options){
  const native=createNativeProvider(video,options);
  let ids=new WeakMap();
  let nextId=0;
  let audioIds=new WeakMap();
  let nextAudioId=0;
  let subtitleIds=new WeakMap();
  let nextSubtitleId=0;
  let subtitleCommand=0;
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
  return {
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
        const src=requireMediaUrl(requireSourceKind(source,"hls"),false);
        ids=new WeakMap();
        audioIds=new WeakMap();
        subtitleIds=new WeakMap();
        subtitleCommand++;
        hls.loadSource(src);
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
        const index=hls.audioTracks.findIndex(track=>audioId(track)===id);
        if(index<0)throw new RangeError("Unknown HLS audio track");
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
        const external=hls.subtitleTracks;
        if(!external.length){
          if(native.setTextTrack){subtitleCommand++;return native.setTextTrack(id)}
          if(id===null)return;
          throw new RangeError("Unknown HLS subtitle track");
        }
        const index=id===null?-1:external.findIndex(track=>subtitleId(track)===id);
        if(id!==null&&index<0)throw new RangeError("Unknown HLS subtitle track");
        const command=++subtitleCommand;
        hls.subtitleTrack=index;
        // HLS.js can notify subscribers synchronously from the setter.
        // A newer selection owns visibility, including an explicit disable.
        if(command===subtitleCommand&&typeof hls.subtitleDisplay==="boolean")hls.subtitleDisplay=index>=0;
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
      if(id==="auto"){hls.nextLevel=-1;return}
      const index=(hls.levels??[]).findIndex(level=>getId(level)===id);
      if(index<0)throw new RangeError("Unknown HLS quality");
      hls.nextLevel=index;
    },
    subscribe(listener){
      const removeNative=native.subscribe(listener);
      let removeHls;
      try{removeHls=subscribeEvents(hlsEvents,(event,fn)=>hls.on(event,fn),(event,fn)=>hls.off(event,fn),listener)}
      catch(error){
        try{removeNative()}catch(cleanup){throw new AggregateError([error,cleanup],"HLS subscription failed")}
        throw error;
      }
      return()=>{
        const failures=[];
        for(const remove of [removeNative,removeHls]){try{remove()}catch(error){failures.push(error)}}
        if(failures.length)throw new AggregateError(failures,"HLS unsubscription failed");
      };
    }
  };
}
