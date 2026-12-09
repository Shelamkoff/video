// Internal playback error boundary, shared by ordinary and DAI providers.
// Error observation must not depend on transport readiness or track discovery.
export function subscribeNativePlaybackErrors(video,listener){
  const onError=()=>{
    if(video.error)listener({provider:"native",code:String(video.error.code),message:video.error.message||"Video playback error",fatal:true});
  };
  video.addEventListener("error",onError);
  return()=>video.removeEventListener("error",onError);
}

export function subscribeHlsPlaybackErrors(video,hls,listener){
  const removeNative=subscribeNativePlaybackErrors(video,listener);
  const onError=(_event,data)=>listener({provider:"hls",code:String(data?.details??data?.type??"error"),message:String(data?.error?.message??data?.details??"HLS playback error"),fatal:typeof data?.fatal==="boolean"?data.fatal:null});
  try{hls.on("hlsError",onError)}
  catch(error){
    try{removeNative()}catch(cleanup){throw new AggregateError([error,cleanup],"HLS error subscription failed")}
    throw error;
  }
  return()=>{
    const failures=[];
    try{hls.off("hlsError",onError)}catch(error){failures.push(error)}
    try{removeNative()}catch(error){failures.push(error)}
    if(failures.length)throw new AggregateError(failures,"HLS error subscription cleanup failed");
  };
}

export function subscribeShakaPlaybackErrors(video,engine,listener){
  const removeNative = subscribeNativePlaybackErrors(video,listener);
  const onError = event => {
    const error = event?.detail;
    listener({provider:'shaka',code:String(error?.code??'error'),message:String(error?.message??'Shaka playback error'),fatal:error?.severity===2?true:error?.severity===1?false:null});
  };
  try { engine.addEventListener('error', onError); }
  catch (error) {
    try { removeNative(); }
    catch (cleanup) { throw new AggregateError([error,cleanup], 'Shaka error subscription failed'); }
    throw error;
  }
  return () => {
    const failures = [];
    try { engine.removeEventListener('error',onError); } catch (error) { failures.push(error); }
    try { removeNative(); } catch (error) { failures.push(error); }
    if (failures.length) throw new AggregateError(failures, 'Shaka error subscription cleanup failed');
  };
}
