const owners=new WeakSet();
const unset=Symbol('unset');

function normalizeMetadata(input){
  if(input===null)return null;
  if(!input||typeof input!=='object'||Array.isArray(input))throw new TypeError('Expected media metadata or null');
  const {title='',artist='',album='',artwork=[]}=input;
  if([title,artist,album].some(value=>typeof value!=='string')||!Array.isArray(artwork))throw new TypeError('Invalid media metadata');
  const images=artwork.map(image=>{
    if(!image||typeof image.src!=='string'||!image.src.trim()||
      (image.sizes!==undefined&&typeof image.sizes!=='string')||
      (image.type!==undefined&&typeof image.type!=='string'))throw new TypeError('Invalid media artwork');
    return Object.freeze({src:image.src,...(image.sizes===undefined?{}:{sizes:image.sizes}),...(image.type===undefined?{}:{type:image.type})});
  });
  return Object.freeze({title,artist,album,artwork:Object.freeze(images)});
}
function validNumber(value){return Number.isFinite(value)&&value>=0}
function positiveVod(state){return state.live===false&&Number.isFinite(state.duration)&&state.duration>0}
function positionOf(state){
  if(!positiveVod(state)||state.loading===true||
    !validNumber(state.currentTime)||state.currentTime>state.duration||!Number.isFinite(state.playbackRate)||state.playbackRate<=0)return null;
  return {duration:state.duration,position:state.currentTime,playbackRate:state.playbackRate};
}

/** Exclusive, optional bridge from the browser's system controls to one player. */
export function createVideoMediaSession(player,{
  session=globalThis.navigator?.mediaSession,
  createMetadata=typeof globalThis.MediaMetadata==='function'?value=>new globalThis.MediaMetadata(value):null,
  seekOffset=10,blocked=()=>false,onPlay=()=>player.play(),onPause=()=>player.pause(),
  onNext,onPrevious,onStop,onSkipAd,onError=error=>console.error(error)
}={}){
  if(!player||typeof player.getState!=='function'||typeof player.subscribe!=='function')throw new TypeError('Expected a video player');
  if(session!=null&&(typeof session!=='object'||typeof session.setActionHandler!=='function'))throw new TypeError('Invalid MediaSession');
  if(createMetadata!==null&&typeof createMetadata!=='function')throw new TypeError('Expected a media metadata factory');
  if(!Number.isFinite(seekOffset)||seekOffset<=0)throw new RangeError('Media session seek offset must be positive and finite');
  if([blocked,onPlay,onPause,onError].some(fn=>typeof fn!=='function')||
    [onNext,onPrevious,onStop,onSkipAd].some(fn=>fn!==undefined&&typeof fn!=='function'))throw new TypeError('Invalid media session callbacks');

  const supported=session!=null;
  let active=false,disposed=false,revision=player.sourceRevision,contentRevision=player.contentRevision;
  let metadata=null,lastMetadata=unset,lastPlayback=unset,lastPosition=unset,readToken=null,dirty=false;
  let contentAction=null,adAction=null,gate=null,gateEpoch=0;
  let positionSupported=supported&&typeof session.setPositionState==='function';
  const registered=new Set(),cleanupActions=new Set();
  function report(error){try{Promise.resolve(onError(error)).catch(()=>{})}catch{/* Platform observers do not own playback. */}}
  const current=()=>active&&!player.destroyed;
  function publishMetadata(){
    if(!active||!('metadata' in session)||lastMetadata===metadata)return;
    const value=metadata,expectedContent=contentRevision;
    lastMetadata=value;
    try{
      const prepared=value===null||!createMetadata?null:
        createMetadata({...value,artwork:value.artwork.map(image=>({...image}))});
      // Metadata factories are host code. A nested update, logical source
      // switch or teardown must not be overwritten by this older result.
      if(current()&&metadata===value&&lastMetadata===value&&
        contentRevision===expectedContent&&player.contentRevision===expectedContent)session.metadata=prepared;
    }catch(error){
      // Keep the reservation while reporting; an error observer may refresh
      // or publish replacement metadata synchronously.
      report(error);
      if(lastMetadata===value&&contentRevision===expectedContent)lastMetadata=unset;
    }
  }
  function publishPlayback(value){
    if(!active||!('playbackState' in session)||lastPlayback===value)return;
    lastPlayback=value;
    try{session.playbackState=value}
    catch(error){
      report(error);
      if(lastPlayback===value)lastPlayback=unset;
    }
  }
  function publishPosition(value){
    if(!active||!positionSupported)return;
    const signature=value===null?null:JSON.stringify(value);
    if(signature===lastPosition)return;
    lastPosition=signature;
    try{if(value===null)session.setPositionState();else session.setPositionState(value)}
    catch(error){
      if(error?.name==='NotSupportedError')positionSupported=false;
      else{
        // A failed write is not a published observation. Retry on a later
        // refresh without invalidating a different reentrant publication.
        if(lastPosition===signature)lastPosition=unset;
        report(error);
      }
    }
  }
  function clearObservation(){publishPlayback('none');publishPosition(null)}
  function invalidateRead(){readToken=null;dirty=false}
  function sync(){
    if(revision!==player.sourceRevision){
      revision=player.sourceRevision;
      invalidateRead();
      const previous=[contentAction,adAction];contentAction=null;adAction=null;
      for(const token of previous)token?.controller.abort();
      clearObservation();
    }
    if(contentRevision!==player.contentRevision){
      contentRevision=player.contentRevision;metadata=null;
      publishMetadata();
    }
    const blockedNow=!!blocked();
    if(gate!==blockedNow){
      gate=blockedNow;gateEpoch++;
      invalidateRead();
      if(gate)clearObservation();
    }
  }
  function refresh(){
    if(!current())return;
    try{sync()}catch(error){report(error);return}
    if(!current())return;
    publishMetadata();
    if(!current())return;
    if(gate||player.sourceLoading){clearObservation();return}
    dirty=true;
    if(readToken)return;
    const token={revision,epoch:gateEpoch};readToken=token;dirty=false;
    const alive=()=>current()&&readToken===token&&player.sourceRevision===token.revision&&gateEpoch===token.epoch&&!player.sourceLoading;
    const valid=()=>alive()&&!blocked()&&alive();
    void (async()=>{
      try{
        const state=await player.getState();
        if(!valid())return;
        if(state.loading===true){clearObservation();return}
        publishPlayback(state.ended===true||state.paused===true?'paused':state.paused===false?'playing':'none');
        if(valid())publishPosition(positionOf(state));
      }catch(error){if(current()&&readToken===token)report(error)}
      finally{if(readToken===token){readToken=null;if(dirty&&current())refresh()}}
    })();
  }
  function execute(name,details){
    if(!current())return;
    const ad=name==='skipad';
    try{sync()}catch(error){report(error);return}
    if(!current()||player.sourceLoading||(!ad&&gate)||(ad?adAction:contentAction))return;
    const token={revision,epoch:gateEpoch,controller:new AbortController()};
    if(ad)adAction=token;else contentAction=token;
    const alive=()=>current()&&(ad?adAction:contentAction)===token&&
      token.revision===player.sourceRevision&&!player.sourceLoading&&!token.controller.signal.aborted;
    // The host gate may synchronously invalidate this action. Check its
    // ownership and epoch again after the callback, not just before it.
    const valid=()=>alive()&&(ad||!blocked())&&alive()&&(ad||token.epoch===gateEpoch);
    const context=Object.freeze({sourceRevision:revision,contentRevision,signal:token.controller.signal});
    void (async()=>{
      try{
        if(!valid())return;
        switch(name){
          case 'play':await onPlay(context);break;
          case 'pause':await onPause(context);break;
          case 'nexttrack':await onNext(context);break;
          case 'previoustrack':await onPrevious(context);break;
          case 'stop':await onStop(context);break;
          case 'skipad':await onSkipAd(context);break;
          default:{
            if(!player.capabilities.seek)return;
            // System seeking is a confirmed, bounded VOD operation. Do not
            // infer it from a finite duration reported by an unknown stream.
            const seekTo=name==='seekto';
            const requested=seekTo?details?.seekTime:details?.seekOffset;
            if(seekTo&&!validNumber(requested))return;
            const canSeek=state=>valid()&&player.capabilities.seek&&positiveVod(state)&&state.loading!==true&&state.seeking!==true;
            if(!valid())return;
            let state=await player.getState();
            if(!canSeek(state))return;
            let ranges=null;
            if(player.capabilities.timeline){
              try{ranges=(await player.getTimeline()).seekable}
              catch(error){
                if(!valid())return;
                // A removed timeline capability no longer owns this read.
                if(player.capabilities.timeline)throw error;
              }
              if(!valid())return;
              // A deferred range observation can outlive the VOD status.
              state=await player.getState();
              if(!canSeek(state))return;
            }
            if(!valid())return;
            // Host policy and deferred reads can change provider capabilities.
            // Never clamp against a retired range, or seek with an unread
            // newly available timeline. Confirm ownership after discovery.
            const capabilities=player.capabilities;
            if(!alive()||token.epoch!==gateEpoch||!capabilities.seek)return;
            if(capabilities.timeline){
              if(!ranges?.length)return;
            }else ranges=null;
            let target;
            if(seekTo)target=requested;
            else{
              if(!validNumber(state.currentTime))return;
              const offset=Number.isFinite(requested)&&requested>0?requested:seekOffset;
              target=state.currentTime+(name==='seekbackward'?-offset:offset);
            }
            if(!Number.isFinite(target))return;
            if(ranges){
              ranges=ranges.map(([start,end])=>[start,Math.min(end,state.duration)]).filter(([start,end])=>end>=start);
              if(!ranges.length)return;
              target=Math.max(ranges[0][0],Math.min(ranges.at(-1)[1],target));
              if(!ranges.some(([start,end])=>target>=start&&target<=end))return;
            }else{
              target=Math.max(0,Math.min(state.duration,target));
            }
            await player.seek(target);
          }
        }
      }catch(error){if(current()&&!token.controller.signal.aborted&&token.revision===player.sourceRevision)report(error)}
      finally{
        if(ad){if(adAction===token)adAction=null}
        else if(contentAction===token)contentAction=null;
        refresh();
      }
    })();
  }
  const actions=['play','pause','seekbackward','seekforward','seekto',
    ...(onNext?['nexttrack']:[]),...(onPrevious?['previoustrack']:[]),...(onStop?['stop']:[]),...(onSkipAd?['skipad']:[])];
  const plugin=Object.freeze({
    id:'video.media-session',
    setup({player:owner,onCleanup}){
      if(owner!==player)throw new TypeError('Media session belongs to a different player');
      if(active||disposed)throw new Error('Media session cannot be reinstalled');
      if(supported&&owners.has(session))throw new Error('MediaSession already has an owner');
      active=true;
      onCleanup(()=>{
        active=false;disposed=true;invalidateRead();
        const previous=[contentAction,adAction];contentAction=null;adAction=null;
        for(const token of previous)token?.controller.abort();
        if(!supported)return;
        const failures=[];
        const cleanup=fn=>{try{fn()}catch(error){failures.push(error)}};
        for(const name of cleanupActions)cleanup(()=>session.setActionHandler(name,null));
        registered.clear();cleanupActions.clear();
        if('metadata' in session)cleanup(()=>{session.metadata=null});
        if('playbackState' in session)cleanup(()=>{session.playbackState='none'});
        if(positionSupported)cleanup(()=>session.setPositionState());
        owners.delete(session);
        if(failures.length)throw new AggregateError(failures,'Media session cleanup failed');
      });
      if(!supported)return;
      owners.add(session);
      for(const name of actions){
        // A platform implementation can retain the handler before rejecting
        // registration. Disable that callback and retain rollback ownership.
        let enabled=true;
        cleanupActions.add(name);
        try{
          session.setActionHandler(name,details=>{if(enabled)execute(name,details)});
          registered.add(name);
        }catch(error){
          enabled=false;
          if(error?.name==='NotSupportedError'){
            cleanupActions.delete(name);
          }else{
            try{session.setActionHandler(name,null);cleanupActions.delete(name)}
            catch(cleanup){report(new AggregateError([error,cleanup],'Media session action registration rollback failed'));continue}
            report(error);
          }
        }
      }
      onCleanup(player.subscribe(refresh));
      sync();publishMetadata();refresh();
    }
  });
  return Object.freeze({
    supported,plugin,
    getRegisteredActions:()=>Object.freeze([...registered]),
    setMetadata(input){
      if(disposed)throw new Error('Media session has been disposed');
      const value=normalizeMetadata(input);
      if(active&&supported)sync();
      else contentRevision=player.contentRevision;
      metadata=value;
      if(supported)publishMetadata();
    },
    refresh(){if(supported)refresh()}
  });
}
