// Internal playback error boundary shared by native, streaming and embed
// providers. Error observation is independent of readiness or track discovery.
function observeErrors(bindings,listener,label){
  let active=true;
  const removers=[];
  function release(){
    active=false;
    const failures=[];
    for(const remove of removers.splice(0).reverse()){
      try{remove()}catch(error){failures.push(error)}
    }
    return failures;
  }
  try{
    for(const {add,remove,read} of bindings){
      const handler=(...args)=>{
        if(!active)return;
        const error=read(...args);
        if(error!==null&&active)listener(error);
      };
      // Register rollback before touching the foreign boundary: an SDK may
      // retain the callback and then throw. Stop delivery before cleanup.
      removers.push(()=>remove(handler));
      add(handler);
    }
  }catch(error){
    const failures=release();
    if(failures.length)throw new AggregateError([error,...failures],label+' error subscription failed');
    throw error;
  }
  return ()=>{
    const failures=release();
    if(failures.length)throw new AggregateError(failures,label+' error subscription cleanup failed');
  };
}

function nativeBinding(video){
  return {
    add:handler=>video.addEventListener('error',handler),
    remove:handler=>video.removeEventListener('error',handler),
    read:()=>{
      const error=video.error;
      return error?{provider:'native',code:String(error.code),message:error.message||'Video playback error',fatal:true}:null;
    }
  };
}

export function subscribeNativePlaybackErrors(video,listener){
  return observeErrors([nativeBinding(video)],listener,'Native');
}

export function subscribeHlsPlaybackErrors(video,hls,listener){
  return observeErrors([nativeBinding(video),{
    add:handler=>hls.on('hlsError',handler),
    remove:handler=>hls.off('hlsError',handler),
    read:(_event,data)=>({provider:'hls',code:String(data?.details??data?.type??'error'),
      message:String(data?.error?.message??data?.details??'HLS playback error'),fatal:typeof data?.fatal==='boolean'?data.fatal:null})
  }],listener,'HLS');
}

export function subscribeShakaPlaybackErrors(video,engine,listener){
  return observeErrors([nativeBinding(video),{
    add:handler=>engine.addEventListener('error',handler),
    remove:handler=>engine.removeEventListener('error',handler),
    read:event=>{
      const error=event?.detail;
      return {provider:'shaka',code:String(error?.code??'error'),message:String(error?.message??'Shaka playback error'),
        fatal:error?.severity===2?true:error?.severity===1?false:null};
    }
  }],listener,'Shaka');
}

export function subscribeVimeoPlaybackErrors(player,listener){
  return observeErrors([{
    add:handler=>player.on('error',handler),
    remove:handler=>player.off('error',handler),
    read:error=>({provider:'vimeo',code:String(error?.name??'error'),message:String(error?.message??'Vimeo playback error'),fatal:null})
  }],listener,'Vimeo');
}
