import { requireSourceKind, requireMediaUrl } from './source.js';
import { createNativeProvider } from './native.js';
import { subscribeEvents } from './media-events.js';

const hlsEvents = ["hlsManifestParsed","hlsLevelsUpdated","hlsLevelSwitching","hlsLevelSwitched","hlsError"];

export function createHlsProvider(video,hls,options){
  const native=createNativeProvider(video,options);
  let ids=new WeakMap();
  let nextId=0;
  const getId=level=>{
    if(!ids.has(level))ids.set(level,`level-${++nextId}`);
    return ids.get(level);
  };
  // Do not inherit native source switching: it would detach the MSE stream.
  const {loadSource: _nativeLoad, ...nativeControls}=native;
  return {
    ...nativeControls,
    ...(typeof hls.loadSource==="function"?{
      loadSource(source){
        const src=requireMediaUrl(requireSourceKind(source,"hls"),false);
        hls.loadSource(src);
        ids=new WeakMap();
      }
    }:{}),
    getQualities(){
      const levels=hls.levels;
      return [
        {id:"auto",label:"Auto",active:hls.manualLevel===-1},
        ...levels.map((level,index)=>{
          const resolution=level.height>0?`${level.height}p`:(level.name||`Level ${index+1}`);
          const bitrate=level.bitrate>0?` · ${Number((level.bitrate/1000000).toFixed(2))} Mbps`:"";
          return {id:getId(level),label:resolution+bitrate,active:hls.manualLevel===index};
        })
      ];
    },
    setQuality(id){
      if(id==="auto"){hls.nextLevel=-1;return}
      const index=hls.levels.findIndex(level=>getId(level)===id);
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
