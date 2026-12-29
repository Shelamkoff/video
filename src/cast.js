import {requireSourceKind} from './source.js';

function finite(value,min=0,max=Infinity){
  return Number.isFinite(value)&&value>=min&&value<=max?value:null;
}

const mimeTypes=Object.freeze({
  mp4:'video/mp4',m4v:'video/mp4',webm:'video/webm',ogv:'video/ogg',
  m3u8:'application/vnd.apple.mpegurl',mpd:'application/dash+xml'
});

function inferType(url){
  const extension=/\.([^.\/]+)$/.exec(new URL(url).pathname)?.[1]?.toLowerCase();
  return Object.hasOwn(mimeTypes,extension)?mimeTypes[extension]:null;
}

function sourceUrl(source){
  const value=requireSourceKind(source,'cast');
  const url=new URL(value);
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new TypeError('Cast requires an absolute HTTP(S) media URL without credentials');
  // Preserve the caller's signed URL verbatim after validation.
  return value;
}

/**
 * A borrowed, active Google CastSession. The application owns the sender
 * framework, receiver selection, consent, session switching and termination.
 */
export function createCastProvider(session,mediaApi,{contentType=inferType,pollInterval=250}={}){
  if(typeof contentType!=='function')throw new TypeError('Expected a media content type resolver');
  if(!Number.isFinite(pollInterval)||pollInterval<100||pollInterval>60000)throw new RangeError('pollInterval must be 100–60000 ms');
  for(const name of ['getMediaSession','getVolume','isMute','loadMedia','setVolume','setMute'])if(typeof session?.[name]!=='function')throw new TypeError('Cast session must implement '+name+'()');
  for(const name of ['MediaInfo','LoadRequest','PlayRequest','PauseRequest','SeekRequest'])if(typeof mediaApi?.[name]!=='function')throw new TypeError('Cast media SDK must expose '+name);
  let destroyed=false,pendingLoads=0,polling,previous,observationRevision=0;
  const listeners=new Set();
  function assertActive(){
    if(destroyed)throw new Error('Cast provider has been destroyed');
  }
  function isConnected(){
    const state=session.getSessionState?.();
    return state===undefined||state==='SESSION_STARTED'||state==='SESSION_RESUMED';
  }
  function requireConnected(message='No active Cast session'){
    assertActive();
    const connected=isConnected();
    // SDK discovery can synchronously dispose the provider.
    assertActive();
    if(!connected)throw new Error(message);
  }
  function currentMedia(){
    requireConnected('No active Cast media session');
    const media=session.getMediaSession();
    assertActive();
    if(!media)throw new Error('No active Cast media session');
    return media;
  }
  async function receiverCommand(name,value){
    assertActive();
    const method=session[name];
    requireConnected();
    await Reflect.apply(method,session,[value]);
  }
  function getState(){
    assertActive();
    const connected=isConnected();
    const media=connected?session.getMediaSession():null;
    const status=media?.playerState;
    const knownStatus=status==='PLAYING'||status==='BUFFERING'||status==='PAUSED'||status==='IDLE';
    const idleReason=media?.idleReason;
    const ended=!knownStatus?null:status!=='IDLE'?false:idleReason==='FINISHED'?true:
      ['CANCELLED','INTERRUPTED','ERROR'].includes(idleReason)?false:null;
    const info=media?.media,streamType=info?.streamType;
    const duration=streamType==='LIVE'?Infinity:finite(info?.duration);
    const muted=connected?session.isMute():null;
    return {
      currentTime:media?finite(media.getEstimatedTime()):null,duration,
      live:streamType==='LIVE'?true:streamType==='BUFFERED'?false:null,
      paused:status==='PLAYING'||status==='BUFFERING'?false:status==='PAUSED'||status==='IDLE'?true:null,
      ended,seeking:null,
      volume:connected?finite(session.getVolume(),0,1):null,
      muted:typeof muted==='boolean'?muted:null,
      playbackRate:finite(media?.playbackRate,Number.MIN_VALUE),
      buffering:knownStatus?status==='BUFFERING':null,loading:pendingLoads>0
    };
  }
  function command(name,requestType,seconds){
    return new Promise((resolve,reject)=>{
      const revision=observationRevision;
      const media=currentMedia();
      const id=media.mediaSessionId;
      // SDK constructors and request setters can replace the target too.
      const Request=mediaApi[requestType];
      assertActive();
      const request=new Request();
      assertActive();
      if(name==='seek'){
        request.currentTime=seconds;
        assertActive();
      }
      const method=media[name];
      requireConnected('No active Cast media session');
      // A receiver can stay connected while its media is withdrawn or replaced.
      // Always recheck presence; compare Cast ids only when the original id
      // is known, since two wrappers can represent the same media session.
      const latestMedia=session.getMediaSession();
      assertActive();
      const hasId=Number.isSafeInteger(id);
      const latest=hasId?latestMedia?.mediaSessionId:undefined;
      requireConnected('No active Cast media session');
      if(!latestMedia)throw new Error('No active Cast media session');
      if(hasId){
        if(latest!==id)throw new Error('Cast media session changed');
      }
      if(revision!==observationRevision)throw new Error('Cast media session changed');
      // The receiver acknowledges explicit commands. Never infer success from
      // optimistic local mutations or toggle a potentially stale paused state.
      Reflect.apply(method,media,[request,()=>resolve(),reject]);
    });
  }
  const ownsObservation=(owner,revision)=>polling===owner&&revision===observationRevision;
  function poll(owner){
    if(destroyed||polling!==owner)return;
    const revision=observationRevision;
    let state;
    try{state=getState()}catch{
      if(ownsObservation(owner,revision))previous=undefined;
      return;
    }
    // SDK callbacks can replace a polling lifetime or admit a source load.
    // Never transfer the old observation into the replacement's cache.
    if(!ownsObservation(owner,revision))return;
    const changed=!previous||Object.keys(state).some(key=>!Object.is(state[key],previous[key]));
    previous=state;
    if(changed)for(const listener of [...listeners]){
      if(!ownsObservation(owner,revision))break;
      if(listeners.has(listener))listener();
    }
  }
  function stop(){
    const owner=polling;
    polling=undefined;previous=undefined;
    if(owner)clearInterval(owner.timer);
  }
  return {
    getState,
    subscribe(listener){
      assertActive();
      const subscription=()=>listener();
      listeners.add(subscription);
      if(!polling){
        const owner={timer:undefined};
        polling=owner;
        try{owner.timer=setInterval(()=>poll(owner),pollInterval)}
        catch(error){polling=undefined;listeners.delete(subscription);throw error}
      }
      return()=>{listeners.delete(subscription);if(!listeners.size)stop()};
    },
    async loadSource(source){
      requireConnected();
      const url=sourceUrl(source);
      const mime=contentType(url);
      if(typeof mime!=='string'||!mime.trim()||/[\r\n]/.test(mime))throw new TypeError('Cast requires a known media content type');
      const request=new mediaApi.LoadRequest(new mediaApi.MediaInfo(url,mime));
      request.autoplay=false;
      // The application MIME resolver and SDK request constructors run
      // before admission. Do not send a load if they disposed this provider
      // or the receiver disconnected in the meantime.
      assertActive();
      const method=session.loadMedia;
      requireConnected();
      pendingLoads++;
      observationRevision++;previous=undefined;
      try{await Reflect.apply(method,session,[request])}
      finally{
        // Direct provider loads can overlap. An individual acknowledgement
        // does not complete another outstanding receiver request.
        if(--pendingLoads===0)previous=undefined;
      }
    },
    play(){return command('play','PlayRequest')},
    pause(){return command('pause','PauseRequest')},
    seek(seconds){return command('seek','SeekRequest',seconds)},
    setVolume(value){return receiverCommand('setVolume',value)},
    setMuted(value){return receiverCommand('setMute',value)},
    destroy(){if(destroyed)return;destroyed=true;listeners.clear();stop()}
  };
}
