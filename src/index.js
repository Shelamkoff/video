import { normalizeVideoSource, sessionSource } from './source.js';
import { normalizePlaybackDiagnostics } from './diagnostics.js';

export class UnsupportedOperationError extends Error {
  constructor(operation){super(`Provider does not support ${operation}()`);this.name="UnsupportedOperationError";this.operation=operation;}
}

export class SourceLoadInProgressError extends Error {
  constructor(){super("A source load is already in progress");this.name="SourceLoadInProgressError";}
}

/** A load cannot cross a still-unsettled source-scoped mutation. */
export class SourceCommandInProgressError extends Error {
  constructor(operations){
    super("Source commands are still in progress: "+operations.join(", "));
    this.name="SourceCommandInProgressError";
    this.operations=Object.freeze([...operations]);
  }
}

function observedNumber(value,min,max=Infinity,allowInfinity=false){
  return (Number.isFinite(value)||allowInfinity&&value===Infinity)&&value>=min&&value<=max?value:null;
}
function observedBoolean(value){return typeof value==="boolean"?value:null}

function normalizePlaybackError(error){
  const code=error?.code;
  const nonempty=(value,fallback)=>typeof value==="string"&&value.trim()?value:fallback;
  return Object.freeze({
    provider:nonempty(error?.provider,"unknown"),
    code:nonempty(code,Number.isFinite(code)?String(code):"error"),
    message:nonempty(typeof error==="string"?error:error?.message,"Video playback error"),
    fatal:observedBoolean(error?.fatal)
  });
}

function isIdentifier(value){return typeof value==="string"&&value.trim().length>0}

function normalizeRates(values){
  if(!Array.isArray(values))throw new TypeError("Playback rates must be an array");
  const rates=new Set();
  for(const value of values){
    if(!Number.isFinite(value)||value<=0)throw new RangeError("Invalid playback rate observation");
    rates.add(value);
  }
  return Object.freeze([...rates].sort((a,b)=>a-b));
}

function normalizeChoices(values,kind){
  if(!Array.isArray(values))throw new TypeError(kind+" choices must be an array");
  const ids=new Set();
  const result=[];
  for(const value of values){
    if(!value||typeof value!=="object")throw new TypeError("Invalid "+kind+" choice");
    const {id,label,active}=value;
    if(!isIdentifier(id)||typeof label!=="string"||typeof active!=="boolean")throw new TypeError("Invalid "+kind+" choice fields");
    if(ids.has(id))throw new TypeError("Duplicate "+kind+" choice id");
    ids.add(id);
    const choice={id,label,active};
    if(kind!=="quality"){
      const language=value.language;
      if(typeof language!=="string")throw new TypeError("Invalid "+kind+" language");
      choice.language=language;
    }
    if(kind==="text"){
      const trackKind=value.kind;
      if(trackKind!=="subtitles"&&trackKind!=="captions")throw new TypeError("Invalid text track kind");
      choice.kind=trackKind;
    }
    result.push(Object.freeze(choice));
  }
  return Object.freeze(result);
}

function normalizeRanges(ranges){
  if(!Array.isArray(ranges))throw new TypeError("Timeline ranges must be arrays");
  const ordered=[];
  for(const range of ranges){
    if(!Array.isArray(range)||range.length!==2)throw new TypeError("Expected a time range pair");
    const [start,end]=range;
    if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<start)throw new RangeError("Invalid timeline range");
    if(start!==end)ordered.push([start,end]);
  }
  ordered.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  const normalized=[];
  for(const range of ordered){
    const previous=normalized.at(-1);
    if(previous&&range[0]<=previous[1])previous[1]=Math.max(previous[1],range[1]);
    else normalized.push(range);
  }
  return Object.freeze(normalized.map(range=>Object.freeze(range)));
}

function normalizeState(state){
  if(!state||typeof state!=="object")throw new TypeError("Provider must return a video state object");
  const currentTime=observedNumber(state.currentTime,0);
  const duration=observedNumber(state.duration,0,Infinity,true);
  return Object.freeze({
    currentTime,duration,
    paused:observedBoolean(state.paused),
    ended:observedBoolean(state.ended),
    seeking:observedBoolean(state.seeking),
    volume:observedNumber(state.volume,0,1),
    muted:observedBoolean(state.muted),
    playbackRate:observedNumber(state.playbackRate,Number.MIN_VALUE),
    buffering:observedBoolean(state.buffering),
    loading:observedBoolean(state.loading),
    live:observedBoolean(state.live)??(duration===Infinity?true:null)
  });
}

function normalizeTimeline(timeline){
  if(!timeline||typeof timeline!=="object")throw new TypeError("Provider must return a timeline object");
  return Object.freeze({buffered:normalizeRanges(timeline.buffered),seekable:normalizeRanges(timeline.seekable)});
}

function observeListener(result,onRejected){
  if(result===null||(typeof result!=="object"&&typeof result!=="function"))return;
  // Observe the native promise even if it belongs to another window or
  // shadows then. Only custom thenables need promise resolution.
  try{
    Promise.prototype.then.call(result,()=>{},onRejected);
  }catch{
    void Promise.resolve(result).then(()=>{},onRejected);
  }
}

function ensureSyncCleanup(result, name){
  if(result&&typeof result.then==="function"){
    // Consume a foreign rejection before reporting the unsupported contract.
    Promise.resolve(result).catch(()=>{});
    throw new TypeError(name+" must be synchronous");
  }
}

export function createVideoPlayer(provider, {onListenerError=error=>console.error(error),dynamicCapabilities=false,[sessionSource]:openingSource=null} = {}) {
  if(typeof onListenerError!=="function")throw new TypeError("Listener error callback must be a function");
  if(typeof dynamicCapabilities!=="boolean")throw new TypeError("dynamicCapabilities must be boolean");
  let destroyed=false;
  let loadingSource=false;
  let sourceRevision=0,contentRevision=0,acceptedSource=openingSource;
  const subscriptions=new Set();
  const stateListeners=new Set();
  const sourceCommands=new Map();
  const plugins=new Map();
  let installingPlugin=false;
  for(const name of ["getState","subscribe","play","pause"]){
    if(typeof provider?.[name]!=="function")throw new TypeError(`Provider must implement ${name}()`);
  }
  const detectCapabilities=()=>Object.freeze({
    source:typeof provider.loadSource==="function",
    errors:typeof provider.subscribeErrors==="function",
    seek:typeof provider.seek==="function",
    goLive:typeof provider.goLive==="function",
    volume:typeof provider.setVolume==="function",
    mute:typeof provider.setMuted==="function",
    playbackRate:typeof provider.setPlaybackRate==="function",
    playbackRates:typeof provider.getPlaybackRates==="function",
    audioTracks:typeof provider.getAudioTracks==="function",
    audioTrackSelection:typeof provider.setAudioTrack==="function",
    textTracks:typeof provider.getTextTracks==="function",
    textTrackSelection:typeof provider.setTextTrack==="function",
    qualities:typeof provider.getQualities==="function",
    qualitySelection:typeof provider.setQuality==="function",
    timeline:typeof provider.getTimeline==="function",
    diagnostics:typeof provider.getPlaybackDiagnostics==="function",
    displayState:typeof provider.getDisplayState==="function",
    fullscreen:typeof provider.requestFullscreen==="function"&&typeof provider.exitFullscreen==="function",
    pictureInPicture:typeof provider.requestPictureInPicture==="function"&&typeof provider.exitPictureInPicture==="function"
  });
  const capabilities=detectCapabilities();
  const getCapabilities=()=>dynamicCapabilities?detectCapabilities():capabilities;
  const assertActive=()=>{if(destroyed)throw new Error("Video player has been destroyed")};
  const invoke=async(name,...args)=>{
    assertActive();
    const method=provider[name];
    assertActive();
    if(typeof method!=="function")throw new UnsupportedOperationError(name);
    return await Reflect.apply(method,provider,args);
  };
  const invokeSourceCommand=async(name,...args)=>{
    assertActive();
    const method=provider[name];
    assertActive();
    if(typeof method!=="function")throw new UnsupportedOperationError(name);
    if(loadingSource)throw new SourceLoadInProgressError();
    sourceCommands.set(name,(sourceCommands.get(name)??0)+1);
    try{return await Reflect.apply(method,provider,args)}
    finally{
      const remaining=sourceCommands.get(name)-1;
      if(remaining)sourceCommands.set(name,remaining);
      else sourceCommands.delete(name);
    }
  };
  const requireNumber=(value,min,max,name)=>{
    if(!Number.isFinite(value)||value<min||value>max)throw new RangeError(`${name} is outside the supported numeric range`);
  };
  // A subscriber is an observer, not part of a provider command transaction.
  const reportListenerError=error=>{
    try{
      observeListener(onListenerError(error),()=>{});
    }catch{/* An error observer cannot own playback. */}
  };
  const invalidateState=()=>{
    for(const notify of [...stateListeners])if(stateListeners.has(notify))notify();
  };
  const readSource=async(name,fallback,normalize)=>{
    assertActive();
    const revision=sourceRevision;
    const method=provider[name];
    if(typeof method!=="function")throw new UnsupportedOperationError(name);
    const current=()=>!destroyed&&!loadingSource&&revision===sourceRevision;
    const unavailable=()=>normalize(fallback());
    if(!current())return unavailable();
    try{
      const value=await method.call(provider);
      // Do not inspect results from a replaced source or destroyed player.
      if(!current())return unavailable();
      const result=normalize(value);
      return current()?result:unavailable();
    }catch(error){
      if(!current())return unavailable();
      throw error;
    }
  };
  const subscribeOwned=(register,listener,localListeners=null,normalize=null)=>{
    assertActive();
    if(typeof listener!=="function")throw new TypeError("Listener must be a function");
    let active=true;
    let remove;
    const notify=(...args)=>{
      if(!active||destroyed)return;
      try{
        if(normalize){
          args=[normalize(args[0])];
          if(!active||destroyed)return;
        }
        observeListener(listener(...args),reportListenerError);
      }catch(error){reportListenerError(error)}
    };
    try{
      remove=register(notify);
      if(typeof remove!=="function"){
        if(remove&&typeof remove.then==="function")Promise.resolve(remove).catch(()=>{});
        throw new TypeError("Provider subscription must return an unsubscribe function");
      }
    }catch(error){
      // A broken provider may retain the callback even if registration fails.
      active=false;
      throw error;
    }
    const unsubscribe=()=>{
      if(!active)return;
      active=false;subscriptions.delete(unsubscribe);localListeners?.delete(notify);ensureSyncCleanup(remove(),"Provider unsubscribe");
    };
    if(destroyed){unsubscribe();return unsubscribe}
    subscriptions.add(unsubscribe);
    localListeners?.add(notify);
    return unsubscribe;
  };
  // A transport reload invalidates media observations but not logical content.
  async function loadAcceptedSource(source,reload){
      assertActive();
      const request=normalizeVideoSource(source);
      assertActive();
      if(loadingSource)throw new SourceLoadInProgressError();
      const supported=getCapabilities().source;
      // Descriptor and dynamic capability access may reenter the controller.
      assertActive();
      if(loadingSource)throw new SourceLoadInProgressError();
      if(!supported)throw new UnsupportedOperationError("loadSource");
      if(sourceCommands.size)throw new SourceCommandInProgressError([...sourceCommands.keys()]);
      loadingSource=true;
      sourceRevision++;
      if(!reload)contentRevision++;
      acceptedSource=null;
      try{
        invalidateState();
        await invoke("loadSource",request);
        if(!destroyed)acceptedSource=request;
      }finally{
        loadingSource=false;
        invalidateState();
      }
  }
  const player={
    get capabilities(){return getCapabilities()},
    get sourceRevision(){return sourceRevision},
    get contentRevision(){return contentRevision},
    get sourceLoading(){return loadingSource&&!destroyed},
    get destroyed(){return destroyed},
    getState(){
      return readSource("getState",()=>loadingSource&&!destroyed?{loading:true}:{},normalizeState);
    },
    getPlaybackRates(){
      return readSource("getPlaybackRates",()=>[],normalizeRates);
    },
    getAudioTracks(){
      return readSource("getAudioTracks",()=>[],value=>normalizeChoices(value,"audio"));
    },
    async setAudioTrack(id){
      assertActive();
      if(!isIdentifier(id))throw new TypeError("Audio track id must be a nonblank string");
      await invokeSourceCommand("setAudioTrack",id);
    },
    getTextTracks(){
      return readSource("getTextTracks",()=>[],value=>normalizeChoices(value,"text"));
    },
    async setTextTrack(id){
      assertActive();
      if(id!==null&&!isIdentifier(id))throw new TypeError("Text track id must be a nonblank string or null");
      await invokeSourceCommand("setTextTrack",id);
    },
    getQualities(){
      return readSource("getQualities",()=>[],value=>normalizeChoices(value,"quality"));
    },
    async setQuality(id){
      assertActive();
      if(!isIdentifier(id))throw new TypeError("Quality id must be a nonblank string");
      await invokeSourceCommand("setQuality",id);
    },
    getTimeline(){
      return readSource("getTimeline",()=>({buffered:[],seekable:[]}),normalizeTimeline);
    },
    getPlaybackDiagnostics(){
      return readSource("getPlaybackDiagnostics",()=>({}),normalizePlaybackDiagnostics);
    },
    async getDisplayState(){
      const state=await invoke("getDisplayState");
      if(!state||typeof state!=="object")throw new TypeError("Provider must return a display state object");
      return Object.freeze({fullscreen:observedBoolean(state.fullscreen),pictureInPicture:observedBoolean(state.pictureInPicture)});
    },
    requestFullscreen:()=>invoke("requestFullscreen"),
    exitFullscreen:()=>invoke("exitFullscreen"),
    requestPictureInPicture:()=>invoke("requestPictureInPicture"),
    exitPictureInPicture:()=>invoke("exitPictureInPicture"),
    subscribe(listener){
      if(typeof listener!=="function")throw new TypeError("Listener must be a function");
      return subscribeOwned(notify=>provider.subscribe(notify),()=>listener(),stateListeners);
    },
    subscribeErrors(listener){
      assertActive();
      if(typeof provider.subscribeErrors!=="function")throw new UnsupportedOperationError("subscribeErrors");
      if(typeof listener!=="function")throw new TypeError("Listener must be a function");
      return subscribeOwned(notify=>provider.subscribeErrors(notify),listener,null,normalizePlaybackError);
    },
    use(plugin){
      assertActive();
      if(installingPlugin)throw new Error("Cannot install another plugin during plugin setup");
      // Property getters are application code too. Acquire the installation
      // guard before reading the descriptor, not just before calling setup.
      installingPlugin=true;
      let id,setup;
      try{
        ({id,setup}=plugin??{});
        if(typeof id!=="string"||!id.trim()||typeof setup!=="function")throw new TypeError("Plugin requires a nonempty id and setup()");
        if(plugins.has(id))throw new Error(`Plugin "${id}" is already installed`);
      }catch(error){installingPlugin=false;throw error}
      const cleanups=[];
      let active=true;
      let accepting=true;
      const dispose=()=>{
        if(!active)return;
        active=false;
        plugins.delete(id);
        const failures=[];
        for(const cleanup of cleanups.splice(0).reverse()){
          try{ensureSyncCleanup(cleanup(),"Plugin cleanup")}catch(error){failures.push(error)}
        }
        if(failures.length)throw new AggregateError(failures,`Plugin "${id}" cleanup failed`);
      };
      try{
        const result=setup.call(plugin,Object.freeze({
          player,
          onCleanup(cleanup){
            if(!accepting)throw new Error("Cleanup must be registered during setup");
            if(typeof cleanup!=="function")throw new TypeError("Cleanup must be a function");
            cleanups.push(cleanup);
          }
        }));
        if(result!==undefined){
          if(result&&typeof result.then==="function")Promise.resolve(result).catch(()=>{});
          throw new TypeError("Plugin setup must be synchronous and return undefined");
        }
        plugins.set(id,dispose);
        return dispose;
      }catch(error){
        accepting=false;
        try{dispose()}catch(cleanup){throw new AggregateError([error,cleanup],`Plugin "${id}" setup and rollback failed`)}
        throw error;
      }finally{
        accepting=false;
        installingPlugin=false;
      }
    },
    loadSource:source=>loadAcceptedSource(source,false),
    async reloadSource(){
      assertActive();
      if(loadingSource)throw new SourceLoadInProgressError();
      if(!acceptedSource)throw new Error('No accepted source to reload');
      return loadAcceptedSource(acceptedSource,true);
    },
    goLive:()=>invokeSourceCommand("goLive"),
    play:()=>invokeSourceCommand("play"),
    pause:()=>invoke("pause"),
    async seek(seconds){assertActive();requireNumber(seconds,0,Infinity,"Time");await invokeSourceCommand("seek",seconds)},
    async setVolume(volume){assertActive();requireNumber(volume,0,1,"Volume");await invoke("setVolume",volume)},
    async setMuted(muted){assertActive();if(typeof muted!=="boolean")throw new TypeError("Muted must be boolean");await invoke("setMuted",muted)},
    async setPlaybackRate(rate){assertActive();requireNumber(rate,Number.MIN_VALUE,Infinity,"Playback rate");await invokeSourceCommand("setPlaybackRate",rate)},
    destroy(){
      if(destroyed)return;
      if(installingPlugin)throw new Error("Cannot destroy player during plugin setup");
      destroyed=true;
      const failures=[];
      for(const remove of [...plugins.values()].reverse()){try{remove()}catch(error){failures.push(error)}}
      for(const remove of subscriptions){try{remove()}catch(error){failures.push(error)}}
      try{ensureSyncCleanup(provider.destroy?.(),"Provider destroy")}catch(error){failures.push(error)}
      if(failures.length)throw new AggregateError(failures,"Video player cleanup failed");
    }
  };
  return Object.freeze(player);
}
