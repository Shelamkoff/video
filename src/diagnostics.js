const positive=value=>Number.isFinite(value)&&value>0?value:null;
const nonnegative=value=>Number.isFinite(value)&&value>=0?value:null;
const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;

/** Normalize optional telemetry without inventing measurements. */
export function normalizePlaybackDiagnostics(value){
  if(!value||typeof value!=='object'||Array.isArray(value))throw new TypeError('Expected playback diagnostics');
  const total=count(value.totalVideoFrames),dropped=count(value.droppedVideoFrames);
  const framesValid=total!==null&&dropped!==null&&dropped<=total;
  const latency=nonnegative(value.liveLatencySeconds);
  const latencyBasis=latency!==null?value.liveLatencyBasis:null;
  const basis=['live-edge','capture-to-display'].includes(latencyBasis)?latencyBasis:null;
  const renditionId=value.renditionId;
  return Object.freeze({
    width:positive(value.width),height:positive(value.height),
    renditionId:typeof renditionId==='string'&&renditionId.trim()?renditionId:null,
    bitrateBps:positive(value.bitrateBps),bandwidthEstimateBps:positive(value.bandwidthEstimateBps),
    totalVideoFrames:framesValid?total:null,droppedVideoFrames:framesValid?dropped:null,
    liveLatencySeconds:basis===null?null:latency,liveLatencyBasis:basis,
    sdkTimeToFirstFrameSeconds:nonnegative(value.sdkTimeToFirstFrameSeconds)
  });
}

export function nativePlaybackDiagnostics(video){
  if(typeof video.readyState==='number'&&video.readyState<1)return {};
  const frames=typeof video.getVideoPlaybackQuality==='function'?video.getVideoPlaybackQuality():null;
  return {width:video.videoWidth,height:video.videoHeight,
    totalVideoFrames:frames?.totalVideoFrames,droppedVideoFrames:frames?.droppedVideoFrames};
}
