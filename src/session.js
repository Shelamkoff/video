import {createErrorChannel} from './error-channel.js';
import {createVideoPlayer,SourceCommandInProgressError,UnsupportedOperationError} from './index.js';
import {resolveVideoSource,openVideoSource} from './browser.js';

const reads={
  getState:()=>({}),getPlaybackDiagnostics:()=>({}),
  getPlaybackRates:()=>[],getAudioTracks:()=>[],getTextTracks:()=>[],getQualities:()=>[],
  getTimeline:()=>({buffered:[],seekable:[]}),
  getDisplayState:()=>({fullscreen:null,pictureInPicture:null})
};
const optional={
  seek:'seek',goLive:'goLive',setVolume:'volume',setMuted:'mute',
  setPlaybackRate:'playbackRate',getPlaybackRates:'playbackRates',
  getAudioTracks:'audioTracks',setAudioTrack:'audioTrackSelection',
  getTextTracks:'textTracks',setTextTrack:'textTrackSelection',
  getQualities:'qualities',setQuality:'qualitySelection',getTimeline:'timeline',
  getDisplayState:'displayState',getPlaybackDiagnostics:'diagnostics',requestFullscreen:'fullscreen',exitFullscreen:'fullscreen',
  requestPictureInPicture:'pictureInPicture',exitPictureInPicture:'pictureInPicture'
};
// Accessor descriptors can outlive an instance in V8's cached object
// shapes. Keep their functions independent of any particular session.
const routeOptional=Symbol('optional session operation');
// Only the built-in browser preparer promises cold fallback for known
// fatal errors before activation. Do not change custom opener contracts.
const browserPreparedSessions=new WeakSet();
const optionalDescriptors=Object.fromEntries(Object.entries(optional).map(([name,capability])=>[
  name,{get(){return this[routeOptional](name,capability)}}
]));
function aborted(){const error=new Error('Video source session cancelled');error.name='AbortError';return error}
/** An opener could not establish that its partial resources were released. */
export class VideoSessionCleanupError extends AggregateError {
  constructor(errors,message='Video session resources could not be released'){super(errors,message);this.name='VideoSessionCleanupError'}
}
/** A prepared session became unusable before any activation side effects. */
export class PreparedVideoSourceUnavailableError extends Error {
  constructor(message='Prepared video source is unavailable',options){super(message,options);this.name='PreparedVideoSourceUnavailableError'}
}
export class NoVideoSourceError extends Error {
  constructor(){super('No video source is committed');this.name='NoVideoSourceError'}
}

/** Own replaceable sessions while preserving one public controller and its plugins. */
export function createVideoSessionManager({openSource,prepareSource,onError=error=>console.error(error),baseURL}={}){
  if(typeof openSource!=='function'||typeof onError!=='function'||(prepareSource!==undefined&&typeof prepareSource!=='function'))throw new TypeError('Expected a source opener and error callback');
  const listeners=new Set(),errorListeners=new Set(),commands=new Map();
  let active=null,opening=null,preparation=null,closed=false,poisoned=null,closing=null,destroying=false,controllerFailure=null;
  let player;
  function report(error){try{Promise.resolve(onError(error)).catch(()=>{})}catch{/* Error observers do not own resources. */}}
  function emit(set,value){
    for(const listener of [...set]){
      if(closed)break;
      if(set.has(listener)){try{Promise.resolve(listener(value)).catch(report)}catch(error){report(error)}}
    }
  }
  function subscribe(set,listener){
    set.add(listener);return()=>set.delete(listener);
  }
  async function dispose(entry){
    const failures=[];
    for(const off of entry.removers.splice(0).reverse()){
      try{off()}catch(error){failures.push(error)}
    }
    try{await entry.session.destroy()}catch(error){failures.push(error)}
    if(failures.length)throw new AggregateError(failures,'Video session disposal failed');
  }
  function sameSource(a,b){return a?.kind===b.kind&&a?.src===b.src}
  function validateSession(entry,source,prepared=false){
    const session=entry?.session;
    if(!session?.player||session.player===player||session.player.destroyed||
      !sameSource(session.source,source)||
      typeof session.player.subscribe!=='function'||typeof session.player.getState!=='function'||
      (prepared&&typeof session.activate!=='function'))throw new TypeError('Invalid owned video source session');
  }
  function requirePreparationAdmission(){
    if(closed)throw aborted();
    if(poisoned)throw new Error('Video session manager requires replacement after failed disposal',{cause:poisoned});
    if(!prepareSource)throw new UnsupportedOperationError('prepare');
    if(opening||player.sourceLoading)throw new Error('Cannot prepare during source switching');
  }
  async function prepare(input){
    requirePreparationAdmission();
    const source=resolveVideoSource(input,{baseURL});
    requirePreparationAdmission();
    if(active&&sameSource(active.session.source,source))return false;
    if(preparation)throw new Error('A source preparation is already reserved');
    const controller=new AbortController();
    const slot={id:Symbol('video preparation'),source,controller,promise:null,entry:null,cleanup:null,cleanupError:null};
    preparation=slot;
    const valid=()=>!closed&&preparation===slot&&!controller.signal.aborted;
    slot.promise=Promise.resolve().then(async()=>{
      let entry;
      try{
        if(!valid())throw aborted();
        const session=await prepareSource(source,controller.signal);
        if(session&&typeof session.destroy==='function')entry={session,removers:[]};
        validateSession(entry,source,true);
        if(!valid())throw aborted();
        slot.entry=entry;
        return true;
      }catch(error){
        if(error instanceof VideoSessionCleanupError){slot.cleanupError=error;poisoned=error}
        if(entry){
          try{await dispose(entry)}catch(cleanup){
            slot.cleanupError=cleanup;poisoned=cleanup;
            throw new AggregateError([error,cleanup],'Video preparation and cleanup failed');
          }
        }
        throw error;
      }
    }).catch(error=>{
      if(preparation===slot&&!slot.cleanup)preparation=null;
      throw error;
    });
    return slot.promise;
  }
  function discard(slot){
    if(slot.cleanup)return slot.cleanup;
    // Keep ownership reserved until the opener and terminal disposal settle.
    slot.cleanup=Promise.resolve().then(async()=>{
      try{await slot.promise}catch(error){if(slot.cleanupError)throw slot.cleanupError}
      const entry=slot.entry;slot.entry=null;
      if(entry){
        try{await dispose(entry)}catch(error){poisoned=error;throw error}
      }
    }).finally(()=>{if(preparation===slot)preparation=null});
    slot.controller.abort(aborted());
    return slot.cleanup;
  }
  async function takePrepared(source,valid){
    const slot=preparation;
    if(!slot)return null;
    if(!sameSource(slot.source,source)||slot.cleanup){
      await discard(slot);return null;
    }
    try{await slot.promise}catch(error){
      if(slot.cleanupError)throw slot.cleanupError;
      if(slot.cleanup)await slot.cleanup;
      // The failed speculative opening already released its own resources.
      if(valid()&&!slot.controller.signal.aborted)report(error);
      return null;
    }
    if(slot.cleanup){await slot.cleanup;return null}
    if(!valid())throw aborted();
    if(preparation!==slot||!slot.entry)return null;
    const entry=slot.entry;slot.entry=null;preparation=null;
    return entry;
  }
  async function load(source){
    if(closed)throw aborted();
    if(poisoned)throw new Error('Video session manager requires replacement after failed disposal',{cause:poisoned});
    if(commands.size)throw new SourceCommandInProgressError([...commands.keys()]);
    const controller=new AbortController();
    const op={controller,promise:null};
    opening=op;
    const valid=()=>!closed&&opening===op&&!controller.signal.aborted;
    // Defer external callbacks until the opening promise has been published.
    op.promise=Promise.resolve().then(async()=>{
      if(!valid())throw aborted();
      const previous=active;active=null;
      if(previous){
        try{await dispose(previous)}catch(error){poisoned=error;throw error}
      }
      if(!valid())throw aborted();
      let entry,registrationFailure=null,registrationError=null,errorOwner=null,errorChannel=null;
      function requireCandidate(beforeActivation=false){
        if(!valid())throw aborted();
        if(registrationError!==null)throw registrationError;
        if(registrationFailure){
          if(beforeActivation&&browserPreparedSessions.has(entry.session)){
            throw new PreparedVideoSourceUnavailableError('Prepared source reported a fatal playback error',{cause:registrationFailure});
          }
          throw new Error(registrationFailure.message,{cause:registrationFailure});
        }
      }
      function observeCandidateErrors(candidate){
        if(errorOwner!==candidate){
          const {session}=candidate;
          const channel=createErrorChannel(session.player,error=>{
            if(entry!==candidate)return;
            if(active===candidate&&!closed)emit(errorListeners,error);
            // Keep the candidate's fatal observations through activation and
            // registration, without forwarding them as active-source events.
            else if(valid()&&error.fatal===true)registrationFailure??=error;
          });
          errorOwner=candidate;errorChannel=channel;
          candidate.removers.push(channel.dispose);
        }
        errorChannel.sync();
      }
      function registerCandidateState(candidate){
        candidate.removers.push(candidate.session.player.subscribe(()=>{
          if(entry!==candidate||closed)return;
          try{observeCandidateErrors(candidate)}
          catch(error){
            if(active===candidate)report(error);
            else if(valid())registrationError??=error??new Error('Video error channel registration failed');
          }
          if(active===candidate&&!closed)emit(listeners);
        }));
      }
      try{
        entry=await takePrepared(source,valid);
        if(poisoned)throw new Error('Video session manager requires replacement after failed disposal',{cause:poisoned});
        if(entry){
          if(!valid())throw aborted();
          // Observe the prepared candidate before its speculative observer
          // is detached by activation; keep this subscription after adoption.
          if(!entry.session.player.destroyed)observeCandidateErrors(entry);
          try{
            // The browser-owned handoff still precedes activation. Known
            // fatal errors at this boundary can take the existing fallback.
            requireCandidate(true);
            if(entry.session.player.destroyed)throw new PreparedVideoSourceUnavailableError('Prepared player has been destroyed');
            await entry.session.activate();
          }
          catch(error){
            if(!(error instanceof PreparedVideoSourceUnavailableError))throw error;
            // A failed speculative session is disposable. Only this explicit
            // pre-activation failure permits a cold open of the same source.
            const failed=entry;entry=null;registrationFailure=null;registrationError=null;
            try{await dispose(failed)}catch(cleanup){
              poisoned=cleanup;
              throw new VideoSessionCleanupError([error,cleanup],'Prepared video cleanup failed');
            }
            if(!valid())throw aborted();
            report(error);
          }
        }
        if(!entry){
          if(!valid())throw aborted();
          if(poisoned)throw new Error('Video session manager requires replacement after failed disposal',{cause:poisoned});
          const session=await openSource(source,controller.signal);
          if(session&&typeof session.destroy==='function')entry={session,removers:[]};
        }
        validateSession(entry,source);
        if(!valid())throw aborted();
        const {session}=entry;
        // A provider can report a fatal error synchronously while its state
        // subscription is being installed. Observe errors before that boundary.
        observeCandidateErrors(entry);
        registerCandidateState(entry);
        observeCandidateErrors(entry);
        requireCandidate();
        if(session.player.destroyed)throw new TypeError('Owned video source session was destroyed during registration');
        active=entry;
      }catch(error){
        if(error instanceof VideoSessionCleanupError)poisoned=error;
        if(entry){
          try{await dispose(entry)}catch(cleanup){poisoned=cleanup;throw new AggregateError([error,cleanup],'Video session opening and cleanup failed')}
        }
        throw error;
      }
    });
    try{await op.promise}finally{if(opening===op)opening=null}
  }
  async function read(name){
    const entry=active,revision=player.sourceRevision;
    const current=()=>!closed&&active===entry&&player.sourceRevision===revision;
    if(!entry)return reads[name]();
    try{
      const value=await entry.session.player[name]();
      return current()?value:reads[name]();
    }catch(error){
      if(!current())return reads[name]();
      throw error;
    }
  }
  async function command(name,...args){
    if(closed)throw aborted();
    if(opening||player.sourceLoading)throw new Error('Video source session is switching');
    const entry=active;
    if(!entry)throw new NoVideoSourceError();
    if(optional[name]&&!entry.session.player.capabilities[optional[name]])throw new UnsupportedOperationError(name);
    commands.set(name,(commands.get(name)??0)+1);
    try{return await entry.session.player[name](...args)}
    finally{
      const count=commands.get(name)-1;
      if(count)commands.set(name,count);else commands.delete(name);
    }
  }
  function shutdown(){
    if(closing)return closing;
    closed=true;
    const pending=opening?.promise,controller=opening?.controller,slot=preparation;
    const previous=active;active=null;
    listeners.clear();errorListeners.clear();
    // Publish the close promise before abort dispatch can reenter destroy().
    closing=Promise.resolve().then(async()=>{
      const failures=[];
      if(pending){
        try{await pending}catch(error){if(poisoned)failures.push(poisoned)}
      }
      if(previous){
        try{await dispose(previous)}catch(error){failures.push(error)}
      }
      if(slot){
        try{await discard(slot)}catch(error){if(!failures.includes(error))failures.push(error)}
      }
      if(controllerFailure)failures.unshift(controllerFailure);
      if(failures.length)throw new AggregateError(failures,'Video session manager cleanup failed');
    });
    closing.catch(report);
    controller?.abort(aborted());
    if(slot)discard(slot).catch(()=>{});
    return closing;
  }
  const methods=Object.fromEntries(Object.keys(optional).map(name=>[
    name,Object.hasOwn(reads,name)?()=>read(name):(...args)=>command(name,...args)
  ]));
  const provider={
    [routeOptional](name,capability){
      return !closed&&!player?.sourceLoading&&active?.session.player.capabilities[capability]?methods[name]:undefined;
    },
    loadSource:load,getState:()=>read('getState'),
    subscribe:listener=>subscribe(listeners,listener),
    subscribeErrors:listener=>subscribe(errorListeners,listener),
    play:()=>command('play'),pause:()=>command('pause'),
    destroy(){shutdown()}
  };
  Object.defineProperties(provider,optionalDescriptors);
  player=createVideoPlayer(provider,{dynamicCapabilities:true,onListenerError:report});
  return Object.freeze({
    player,
    get source(){return player.sourceLoading?null:active?.session.source??null},
    get resolvedSource(){return player.sourceLoading?null:active?.session.resolvedSource??active?.session.source??null},
    get preparedSource(){return preparation?.entry&&!preparation.cleanup?preparation.source:null},
    get preparationReserved(){return preparation!==null},
    get preparationId(){return preparation?.id??null},
    prepare,
    clearPrepared(expectedId){
      if(expectedId!==undefined&&typeof expectedId!=='symbol')return Promise.reject(new TypeError('Expected a preparation identifier'));
      if(expectedId!==undefined&&preparation?.id!==expectedId)return Promise.resolve();
      return preparation?discard(preparation):Promise.resolve();
    },
    async open(input){return player.loadSource(resolveVideoSource(input,{baseURL}))},
    destroy(){
      if(closing)return closing;
      // Plugin cleanup can reenter destruction. Do not start a second
      // teardown, but expose the same eventual manager close.
      if(destroying||player.destroyed)return shutdown();
      destroying=true;
      try{player.destroy()}catch(error){
        if(!player.destroyed)return Promise.reject(error);
        controllerFailure=error;
      }finally{destroying=false}
      return shutdown();
    }
  });
}

/** Create a fresh owned browser surface per source, without obscuring embed controls. */
export function createBrowserSessionOpener(container,{
  createFactories=()=>({}),configureVideo=()=>{},fullscreenTarget,
  prepareKinds=['native'],verifyPrepared
}={}){
  if(!container?.ownerDocument||typeof container.append!=='function')throw new TypeError('Expected a browser session container');
  if(typeof createFactories!=='function'||typeof configureVideo!=='function'||(verifyPrepared!==undefined&&typeof verifyPrepared!=='function'))throw new TypeError('Expected browser session callbacks');
  if(!Array.isArray(prepareKinds))throw new TypeError('Expected preparation source kinds');
  const kinds=new Set(Array.from(prepareKinds));
  for(const kind of kinds)if(!['native','hls','shaka'].includes(kind))throw new TypeError('Unsupported browser preparation kind: '+kind);
  async function open(source,signal,prepared=false){
    if(prepared&&!kinds.has(source.kind))throw new UnsupportedOperationError('prepare '+source.kind);
    if(signal?.aborted)throw signal.reason??aborted();
    const document=container.ownerDocument,surface=document.createElement('div');
    surface.className='vp-session-surface';
    if(prepared){surface.hidden=true;surface.inert=true}
    const video=source.kind==='youtube'||source.kind==='vimeo'?undefined:document.createElement('video');
    let session,closing,removePreparedErrors=null,preparedFailure=null;
    function detachPreparedErrors(){
      const remove=removePreparedErrors;removePreparedErrors=null;
      remove?.();
    }
    function checkPrepared(){
      if(session?.player.destroyed)throw new PreparedVideoSourceUnavailableError('Prepared player has been destroyed');
      if(preparedFailure)throw new PreparedVideoSourceUnavailableError('Prepared source reported a fatal playback error',{cause:preparedFailure});
      if(video?.error)throw new PreparedVideoSourceUnavailableError('Prepared media element reported an error',{cause:video.error});
      if(video?.paused===false)throw new PreparedVideoSourceUnavailableError('Prepared media unexpectedly started playing');
    }
    async function release(disposal=session?.destroy()){
      // A refused controller close is not permission to detach its surface.
      if(session&&!session.player.destroyed){
        await disposal;
        throw new Error('Browser session controller is still active');
      }
      const failures=[];
      try{detachPreparedErrors()}catch(error){failures.push(error)}
      if(video){try{video.pause()}catch(error){failures.push(error)}}
      try{await disposal}catch(error){failures.push(error)}
      if(video){
        for(const clear of [()=>{video.srcObject=null},()=>video.removeAttribute('src'),()=>video.load()]){
          try{clear()}catch(error){failures.push(error)}
        }
      }
      try{surface.remove()}catch(error){failures.push(error)}
      if(failures.length)throw new AggregateError(failures,'Browser session surface cleanup failed');
    }
    try{
      if(video){
        video.controls=true;video.playsInline=true;video.preload='metadata';
        configureVideo(video,source);
        video.autoplay=false;
        if(prepared)video.preload='auto';
        surface.append(video);
      }
      container.append(surface);
      const factories=createFactories(Object.freeze({source,surface,video,prepared}));
      session=await openVideoSource(source,{
        ...(video===undefined?{}:{video}),fullscreenTarget:fullscreenTarget??surface,factories,signal
      });
      if(prepared){
        if(session.player.capabilities.errors)removePreparedErrors=session.player.subscribeErrors(error=>{
          if(error.fatal===true&&!preparedFailure)preparedFailure=error;
        });
        checkPrepared();
        if(verifyPrepared)await verifyPrepared(session,signal);
        if(signal?.aborted)throw signal.reason??aborted();
        checkPrepared();
      }
      let activated=!prepared;
      const result=Object.freeze({
        player:session.player,source:session.source,surface,video,
        activate(){
          if(closing)throw new Error('Browser session is closing');
          if(activated)return;
          checkPrepared();
          detachPreparedErrors();
          activated=true;surface.hidden=false;surface.inert=false;
        },
        destroy(){
          if(!closing){
            let resolve,reject;
            const attempt=new Promise((a,b)=>{resolve=a;reject=b});
            closing=attempt;
            // Publish the wrapper close before the inner player can reenter
            // via plugin cleanup, but only touch DOM after accepted destruction.
            const disposal=session.destroy();
            if(!session.player.destroyed){
              closing=undefined;
              void disposal.then(resolve,reject);
              return attempt;
            }
            void release(disposal).then(resolve,reject);
          }
          return closing;
        }
      });
      if(prepared)browserPreparedSessions.add(result);
      return result;
    }catch(error){
      try{await release()}catch(cleanup){throw new VideoSessionCleanupError([error,cleanup],'Browser session initialization failed')}
      // openVideoSource and owned SDK factories use AggregateError to expose
      // initialization plus cleanup failure. Treat this conservatively.
      if(error instanceof AggregateError)throw new VideoSessionCleanupError([error],'Browser SDK initialization or cleanup failed');
      throw error;
    }
  }
  const opener=(source,signal)=>open(source,signal);
  Object.defineProperty(opener,'prepare',{value:(source,signal)=>open(source,signal,true)});
  return Object.freeze(opener);
}
