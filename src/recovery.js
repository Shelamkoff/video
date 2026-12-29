import {createErrorChannel} from './error-channel.js';
import {resolveContentCoordinates,projectContentState,planContentSeek} from './content-time.js';
import {normalizeVideoSource} from './source.js';
import {VideoSessionCleanupError} from './session.js';
import {PlaylistReloadConflictError} from './playlist.js';

function abortError(signal){
  return signal?.reason??Object.assign(new Error('Source recovery cancelled'),{name:'AbortError'});
}
function assertCurrent(signal){if(signal?.aborted)throw abortError(signal)}
function terminal(error,signal){return signal?.aborted||error?.name==='AbortError'}
function delay(ms,signal){
  assertCurrent(signal);
  if(ms===0)return Promise.resolve();
  return new Promise((resolve,reject)=>{
    const finish=(callback,value)=>{
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
      callback(value);
    };
    const abort=()=>finish(reject,abortError(signal));
    const timer=setTimeout(()=>finish(resolve),ms);
    signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted)abort();
  });
}

export class VideoRecoveryExhaustedError extends AggregateError {
  constructor(errors){super(errors,'Video source recovery attempts exhausted');this.name='VideoRecoveryExhaustedError'}
}
class InvalidRecoverySessionError extends TypeError {
  constructor(){super('Invalid owned recovery session');this.name='InvalidRecoverySessionError'}
}
function validateRecoverySession(session,source){
  if(!session?.player||session.player.destroyed||typeof session.destroy!=='function'||
    session.source?.kind!==source.kind||session.source?.src!==source.src)throw new InvalidRecoverySessionError();
}

/**
 * Decorate a cooperative owned-session opener. The host defines the finite
 * retry/fallback plan and eligibility; opening never starts playback.
 */
export function createRecoveringSessionOpener(openSource,{plan,shouldRetry,verify=()=>{}}={}){
  if([openSource,plan,shouldRetry,verify].some(fn=>typeof fn!=='function'))throw new TypeError('Expected source opener, plan, classifier and verifier');
  return async (input,signal)=>{
    assertCurrent(signal);
    const logical=normalizeVideoSource(input);
    const proposed=plan(logical);
    if(!Array.isArray(proposed)||!proposed.length)throw new TypeError('Recovery requires a nonempty finite attempt plan');
    const attempts=Object.freeze(Array.from(proposed,(attempt,index)=>{
      const delayMs=attempt?.delayMs??0;
      if(!Number.isFinite(delayMs)||delayMs<0||delayMs>2147483647)throw new RangeError('Invalid recovery delay');
      return Object.freeze({source:normalizeVideoSource(attempt?.source),delayMs,index});
    }));
    const failures=[];
    for(const attempt of attempts){
      assertCurrent(signal);
      await delay(attempt.delayMs,signal);
      assertCurrent(signal);
      let session;
      try{
        session=await openSource(attempt.source,signal);
        validateRecoverySession(session,attempt.source);
        const verifiedPlayer=session.player;
        assertCurrent(signal);
        await verify(session,signal);
        assertCurrent(signal);
        // Verification is application code and can outlive the candidate.
        // Never publish a destroyed or replaced controller as a verified result.
        validateRecoverySession(session,attempt.source);
        if(session.player!==verifiedPlayer)throw new InvalidRecoverySessionError();
        const resolvedSource=normalizeVideoSource(session.resolvedSource??attempt.source);
        return Object.freeze({
          source:logical,resolvedSource,player:session.player,
          destroy:()=>session.destroy()
        });
      }catch(error){
        if(typeof session?.destroy==='function'){
          try{await session.destroy()}catch(cleanup){throw new VideoSessionCleanupError([error,cleanup],'Recovery attempt cleanup failed')}
        }
        // Uncertain teardown is more important than a concurrent cancellation.
        if(error instanceof VideoSessionCleanupError)throw error;
        if(error instanceof AggregateError&&!(error instanceof VideoRecoveryExhaustedError))throw new VideoSessionCleanupError([error],'Recovery opener reported an aggregate failure');
        assertCurrent(signal);
        if(terminal(error,signal)||error instanceof InvalidRecoverySessionError)throw error;
        failures.push(error);
        if(attempt.index===attempts.length-1)break;
        const proceed=await shouldRetry(error,Object.freeze({logicalSource:logical,attempt,next:attempts[attempt.index+1],signal}));
        assertCurrent(signal);
        if(typeof proceed!=='boolean')throw new TypeError('Recovery classifier must return a boolean');
        if(!proceed)throw error;
      }
    }
    throw new VideoRecoveryExhaustedError(failures);
  };
}

// Distinguish readiness-owned cleanup failures from obsolete SDK reads.
class VideoReadinessCleanupError extends AggregateError {}

/** Wait for positive duration or confirmed live metadata; not decoder readiness. */
export function waitForVideoReady(player,{timeoutMs,signal,position,coordinates}={}){
  if(coordinates!==undefined&&typeof coordinates!=='function')return Promise.reject(new TypeError('Expected content coordinate resolver'));
  if(!player||typeof player.getState!=='function'||typeof player.subscribe!=='function')return Promise.reject(new TypeError('Expected a video player'));
  if(!Number.isFinite(timeoutMs)||timeoutMs<=0||timeoutMs>2147483647)return Promise.reject(new RangeError('Invalid readiness timeout'));
  if(position!==undefined&&(!Number.isFinite(position)||position<0))return Promise.reject(new RangeError('Invalid readiness position'));
  if(signal?.aborted)return Promise.reject(abortError(signal));
  if(player.destroyed)return Promise.reject(new Error('Video player has been destroyed'));
  const revision=player.sourceRevision;
  return new Promise((resolve,reject)=>{
    let settled=false,readToken=null,dirty=false,registering=true,pending=null,sampling=false;
    const removers=[];
    const timer=setTimeout(()=>finish(new Error('Video metadata readiness timeout')),timeoutMs);
    function finish(error,state){
      if(settled)return;
      if(registering){pending??={error,state};return}
      settled=true;readToken=null;clearTimeout(timer);
      const failures=[];
      for(const remove of removers.splice(0).reverse()){
        try{remove()}catch(cleanup){failures.push(cleanup)}
      }
      if(failures.length)reject(new VideoReadinessCleanupError(error===undefined?failures:[error,...failures],'Video readiness cleanup failed'));
      else if(error!==undefined)reject(error);
      else resolve(state);
    }
    function checkCurrent(){
      if(signal?.aborted){finish(abortError(signal));return false}
      if(player.destroyed||player.sourceRevision!==revision){finish(new Error('Video source changed while waiting for metadata'));return false}
      return !settled&&!pending;
    }
    const errorChannel=createErrorChannel(player,error=>{
      if(error.fatal===true&&checkCurrent())finish(new Error(error.message,{cause:error}));
    });
    function syncErrorChannel(){
      // A late subscription may report a fatal error before its unsubscriber
      // is returned. Defer terminal settlement just as during initial setup.
      registering=true;
      try{errorChannel.sync()}
      catch(error){pending??={error:error??new Error('Video readiness subscription failed')}}
      finally{registering=false}
      if(pending)finish(pending.error,pending.state);
    }
    function refresh(){
      if(!checkCurrent())return;
      dirty=true;
      if(registering)return;
      syncErrorChannel();
      if(!checkCurrent()||sampling||readToken&&coordinates===undefined)return;
      let mapping;
      sampling=true;
      try{mapping=resolveContentCoordinates(player,coordinates)}
      catch(error){finish(error??new Error('Video readiness mapping failed'));return}
      finally{sampling=false}
      if(!checkCurrent())return;
      // A replacement mapping has its own observation lifetime. A stalled
      // read for an obsolete mapping must not hold the readiness reservation.
      if(readToken&&readToken.mapping!==mapping)readToken=null;
      if(mapping===null){dirty=false;return}
      if(readToken)return;
      const token={mapping};readToken=token;dirty=false;
      const valid=()=>readToken===token&&checkCurrent();
      const validMapping=()=>valid()&&resolveContentCoordinates(player,coordinates)===mapping&&valid();
      void (async()=>{
        try{
          const raw=await player.getState();
          if(!validMapping())return;
          const state=projectContentState(raw,mapping);
          if(!state||!validMapping()||player.sourceLoading||state.loading===true||!(state.live===true||Number.isFinite(state.duration)&&state.duration>0))return;
          if(position!==undefined){
            if(state.live===true||!Number.isFinite(state.duration)||position>=state.duration){finish(new RangeError('Saved position is outside the recovered VOD'));return}
            if(!player.capabilities.seek||!player.capabilities.timeline){finish(new Error('Recovered source does not expose a seekable timeline'));return}
            const timeline=await player.getTimeline();
            if(!validMapping())return;
            if(mapping!==undefined){
              // Check the fresh content observation and its mapped raw range.
              const freshRaw=await player.getState();
              if(!validMapping())return;
              const fresh=projectContentState(freshRaw,mapping);
              if(!fresh||!validMapping()||fresh.live!==false||fresh.loading===true||fresh.seeking===true||fresh.ended===true||!Number.isFinite(fresh.duration)||position>=fresh.duration)return;
              const target=mapping.resolveSeek(position,freshRaw);
              if(!validMapping()||!Number.isFinite(target)||target<0||!Number.isFinite(freshRaw.duration)||target>=freshRaw.duration||
                !timeline.seekable.some(([start,end])=>target>=start&&target<end))return;
              finish(undefined,fresh);return;
            }
            if(!timeline.seekable.some(([start,end])=>position>=start&&position<end))return;
            // A delayed native/SDK range read may outlive the VOD metadata.
            // Do not publish readiness using the earlier duration or state.
            const fresh=await player.getState();
            if(!validMapping()||!fresh||player.sourceLoading||fresh.loading===true||!(fresh.live===true||Number.isFinite(fresh.duration)&&fresh.duration>0))return;
            if(fresh.live===true||!Number.isFinite(fresh.duration)||position>=fresh.duration){finish(new RangeError('Saved position is outside the recovered VOD'));return}
            finish(undefined,fresh);return;
          }
          finish(undefined,state);
        }catch(error){
          if(valid()){
            // A read rejection from replaced metadata cannot fail the current wait.
            try{if(validMapping())finish(error??new Error('Video readiness observation failed'))}
            catch(mappingError){if(valid())finish(mappingError??new Error('Video readiness mapping failed'))}
          }
        }
        finally{if(readToken===token){readToken=null;if(!settled&&dirty)refresh()}}
      })();
    }
    const abort=()=>finish(abortError(signal));
    try{
      if(signal){
        removers.push(()=>signal.removeEventListener('abort',abort));
        signal.addEventListener('abort',abort,{once:true});
      }
      removers.push(player.subscribe(refresh));
      removers.push(errorChannel.dispose);
      errorChannel.sync();
    }catch(error){pending??={error:error??new Error('Video readiness subscription failed')}}
    registering=false;
    if(pending)finish(pending.error,pending.state);
    else refresh();
  });
}


const recoveringPlayers=new WeakSet();

/** Capture playback intent and position for precisely one media generation. */
export async function capturePlaybackCheckpoint(player,{coordinates}={}){
  if(coordinates!==undefined&&typeof coordinates!=='function')throw new TypeError('Expected content coordinate resolver');
  if(player.destroyed||player.sourceLoading)return null;
  const sourceRevision=player.sourceRevision,contentRevision=player.contentRevision;
  const current=()=>!player.destroyed&&!player.sourceLoading&&player.sourceRevision===sourceRevision&&player.contentRevision===contentRevision;
  const mapping=resolveContentCoordinates(player,coordinates);
  if(mapping===null||!current())return null;
  const valid=()=>current()&&resolveContentCoordinates(player,coordinates)===mapping&&current();
  let raw;
  try{raw=await player.getState()}
  catch(error){
    // A failed observation can belong to a superseded media or mapping.
    if(!valid())return null;
    throw error;
  }
  if(mapping!==undefined&&!valid())return null;
  const state=projectContentState(raw,mapping);
  if(!state||!valid()||state.loading===true||state.seeking===true||state.ended===true)return null;
  return checkpointOf(state,sourceRevision,contentRevision,mapping!==undefined);
}
function checkpointOf(state,sourceRevision,contentRevision,mapped=false){
  const position=(mapped?state.live===false:state.live!==true)&&Number.isFinite(state.duration)&&state.duration>0&&Number.isFinite(state.currentTime)&&state.currentTime>=0&&state.currentTime<state.duration?state.currentTime:null;
  if(mapped&&position===null)return null;
  return Object.freeze({sourceRevision,contentRevision,position,resume:state.paused===false&&state.ended===false,
    ...(mapped?{coordinateSpace:'content'}:{})});
}

/**
 * Explicit same-content recovery. The application supplies the ad-aware
 * playback command and excludes ad/countdown ownership via blocked().
 */
export async function recoverVideoPlayback(player,{
  checkpoint,playlist,timeoutMs,signal,blocked=()=>false,resume=()=>player.play(),coordinates
}={}){
  if(!player||typeof player.reloadSource!=='function'||typeof blocked!=='function'||typeof resume!=='function')throw new TypeError('Expected a reload-capable player and recovery callbacks');
  if(!Number.isFinite(timeoutMs)||timeoutMs<=0||timeoutMs>2147483647)throw new RangeError('Invalid recovery readiness timeout');
  if(!checkpoint||!Number.isSafeInteger(checkpoint.sourceRevision)||checkpoint.sourceRevision<0||
    !Number.isSafeInteger(checkpoint.contentRevision)||checkpoint.contentRevision<0||
    typeof checkpoint.resume!=='boolean'||(checkpoint.position!==null&&(!Number.isFinite(checkpoint.position)||checkpoint.position<0))||
    checkpoint.coordinateSpace!==undefined&&checkpoint.coordinateSpace!=='content')throw new TypeError('Invalid playback checkpoint');
  if(coordinates!==undefined&&typeof coordinates!=='function')throw new TypeError('Expected content coordinate resolver');
  const mapped=checkpoint.coordinateSpace==='content';
  if(mapped!==(coordinates!==undefined)||mapped&&checkpoint.position===null)throw new TypeError('Checkpoint and recovery coordinate spaces must match');
  if(playlist&&(typeof playlist.reload!=='function'||typeof playlist.getState!=='function'))throw new TypeError('Expected a reload-capable playlist');
  const {sourceRevision,contentRevision,position,resume:shouldResume}=checkpoint;
  let restored=null,resumed=false;
  const result=status=>Object.freeze({status,restoredPosition:restored,resumed});
  const alive=revision=>!player.destroyed&&!signal?.aborted&&!player.sourceLoading&&player.sourceRevision===revision&&player.contentRevision===contentRevision;
  const current=revision=>alive(revision)&&!blocked()&&alive(revision);
  if(!alive(sourceRevision))return result('cancelled');
  if(recoveringPlayers.has(player))throw new Error('Playback recovery is already in progress');
  recoveringPlayers.add(player);
  let expected=sourceRevision;
  try{
    // Reserve before consulting application code: blocked() may synchronously
    // invoke another recovery, dispose the player or replace the source.
    if(!current(sourceRevision))return result('cancelled');
    if(playlist){
      const selection=playlist.getState();
      if(!selection.current||selection.pendingIndex!==null||selection.currentSourceRevision!==sourceRevision)return result('cancelled');
      let accepted;
      try{accepted=await playlist.reload({expectedRevision:selection.revision,expectedSourceRevision:sourceRevision,play:false,signal,canLoad:()=>!blocked()})}
      catch(error){if(error instanceof PlaylistReloadConflictError)return result('cancelled');throw error}
      expected=sourceRevision+1;
      const fresh=playlist.getState();
      if(accepted.current?.id!==selection.current.id||accepted.revision!==selection.revision+1||
        fresh.revision!==accepted.revision||fresh.currentSourceRevision!==expected||fresh.pendingIndex!==null)return result('cancelled');
    }else{
      await player.reloadSource();
      expected=sourceRevision+1;
    }
    if(!current(expected))return result('cancelled');
    const seek=position!==null&&position>0;
    try{
      await waitForVideoReady(player,{timeoutMs,signal,coordinates,...(seek?{position}:{})});
    }catch(error){
      if(error instanceof VideoReadinessCleanupError)throw error;
      if(!current(expected))return result('cancelled');
      throw error;
    }
    if(!current(expected))return result('cancelled');
    if(seek&&mapped){
      const mapping=resolveContentCoordinates(player,coordinates);
      const valid=()=>current(expected)&&resolveContentCoordinates(player,coordinates)===mapping&&current(expected);
      if(mapping===null||!valid()){
        if(!current(expected))return result('cancelled');
        throw new Error('Recovered content coordinates are unavailable');
      }
      const target=await planContentSeek(player,mapping,position,valid,
        state=>state.live===false&&state.loading!==true&&state.seeking!==true&&state.ended!==true&&
          Number.isFinite(state.duration)&&position<state.duration,false,true);
      if(target===null){
        if(!current(expected))return result('cancelled');
        throw new RangeError('Recovered content position is no longer seekable');
      }
      restored=position;
    }else if(seek){
      // A newer range observation may invalidate readiness before admission.
      const timeline=await player.getTimeline();
      if(!current(expected))return result('cancelled');
      if(!timeline.seekable.some(([start,end])=>position>=start&&position<end))throw new RangeError('Recovered position is no longer seekable');
      const fresh=await player.getState();
      if(!current(expected))return result('cancelled');
      if(fresh.live===true||fresh.loading===true||fresh.seeking===true||fresh.ended===true||!Number.isFinite(fresh.duration)||position>=fresh.duration)throw new RangeError('Recovered VOD is no longer ready for seeking');
      await player.seek(position);
      restored=position;
    }
    if(!current(expected))return result('cancelled');
    if(shouldResume){
      await resume();
      resumed=true;
    }
    return result(current(expected)?'recovered':'cancelled');
  }catch(error){
    // Accepted commands may reject after cancellation. Do not turn an
    // obsolete ordinary rejection into a failed recovery; cleanup and
    // other aggregate failures remain observable.
    if(signal?.aborted&&!(error instanceof AggregateError))return result('cancelled');
    throw error;
  }finally{recoveringPlayers.delete(player)}
}


/**
 * Automatic recovery is opt-in. The host supplies the error classifier and
 * the maximum number of recovery admissions per logical content generation.
 */
export function createPlaybackRecovery(player,{
  playlist,timeoutMs,maxRecoveries,shouldRecover,blocked=()=>false,coordinates,
  resume=()=>player.play(),onError=error=>console.error(error),onResult=()=>{}
}={}){
  if(!player?.capabilities?.errors||typeof player.reloadSource!=='function')throw new TypeError('Automatic recovery requires a reload-capable player with playback errors');
  if(!Number.isSafeInteger(maxRecoveries)||maxRecoveries<1)throw new RangeError('maxRecoveries must be a positive safe integer');
  if(!Number.isFinite(timeoutMs)||timeoutMs<=0||timeoutMs>2147483647)throw new RangeError('Invalid recovery readiness timeout');
  if([shouldRecover,blocked,resume,onError,onResult].some(fn=>typeof fn!=='function'))throw new TypeError('Expected recovery callbacks');
  if(coordinates!==undefined&&typeof coordinates!=='function')throw new TypeError('Expected content coordinate resolver');
  if(playlist&&(typeof playlist.reload!=='function'||typeof playlist.getState!=='function'))throw new TypeError('Expected a reload-capable playlist');
  let active=false,disposed=false,sourceRevision=player.sourceRevision,contentRevision=player.contentRevision;
  let attempts=0,job=null,checkpoint=null,checkpointMapping,readToken=null,dirty=false,lastOutcome=null,classifying=false,publication=0;
  const listeners=new Set();
  function report(error){try{Promise.resolve(onError(error)).catch(()=>{})}catch{/* Host observers do not own recovery. */}}
  function call(fn,value){try{Promise.resolve(fn(value)).catch(report)}catch(error){report(error)}}
  const snapshot=()=>Object.freeze({sourceRevision,contentRevision,attempts,maxRecoveries,
    busy:!!job,phase:disposed?'disposed':job?'recovering':'idle',lastOutcome});
  function notify(){
    const value=snapshot(),ticket=++publication;
    for(const listener of [...listeners]){
      if(ticket!==publication)break;
      if(listeners.has(listener))call(listener,value);
    }
  }
  function sync(){
    if(sourceRevision===player.sourceRevision&&contentRevision===player.contentRevision)return;
    const changedContent=contentRevision!==player.contentRevision;
    sourceRevision=player.sourceRevision;contentRevision=player.contentRevision;
    checkpoint=null;checkpointMapping=undefined;readToken=null;dirty=false;
    if(changedContent){attempts=0;lastOutcome=null}
    if(job&&(changedContent||sourceRevision>job.checkpoint.sourceRevision+1))job.controller.abort();
    notify();
  }
  function observe(){
    if(!active)return;
    sync();
    if(job||player.sourceLoading)return;
    dirty=true;
    let mapping;
    try{
      mapping=resolveContentCoordinates(player,coordinates);
      if(coordinates!==undefined){
        if(checkpointMapping!==mapping){checkpoint=null;checkpointMapping=mapping}
        if(readToken&&readToken.mapping!==mapping)readToken=null;
        if(mapping===null||blocked()){checkpoint=null;readToken=null;dirty=false;return}
      }
    }catch(error){checkpoint=null;readToken=null;report(error);return}
    if(readToken||!active||job||player.sourceLoading||player.sourceRevision!==sourceRevision)return;
    const token={revision:sourceRevision,mapping};readToken=token;dirty=false;
    const valid=()=>active&&readToken===token&&!job&&!player.sourceLoading&&player.sourceRevision===token.revision;
    void (async()=>{
      try{
        if(blocked()||!valid())return;
        let raw;
        try{raw=await player.getState()}
        catch(error){
          // A rejected read can belong to a replaced mapping even without a new event.
          if(valid()&&(coordinates===undefined||resolveContentCoordinates(player,coordinates)===mapping&&valid()))report(error);
          return;
        }
        if(!valid()||blocked()||!valid())return;
        const observedMapping=resolveContentCoordinates(player,coordinates);
        if(!valid())return;
        if(observedMapping!==mapping){checkpoint=null;return}
        const state=projectContentState(raw,mapping);
        if(!valid()||resolveContentCoordinates(player,coordinates)!==mapping||!valid())return;
        if(!state||state.ended===true||state.seeking===true){checkpoint=null;return}
        // Retain the last usable raw snapshot during buffering/unknown metadata.
        // Mapped observations must never silently revert to raw media time.
        if(state.loading===true||state.ended!==false||state.paused===null)return;
        const candidate=checkpointOf(state,token.revision,contentRevision,mapping!==undefined);
        if(candidate&&(candidate.position!==null||state.live===true)){checkpoint=candidate;checkpointMapping=mapping}
        else if(mapping!==undefined)checkpoint=null;
      }catch(error){if(valid())report(error)}
      finally{if(readToken===token){readToken=null;if(dirty&&!job&&active)observe()}}
    })();
  }
  function failed(error){
    if(!active)return;
    sync();
    if(job||classifying||attempts>=maxRecoveries||!checkpoint||player.sourceLoading)return;
    const saved=checkpoint,savedMapping=checkpointMapping;
    const same=()=>active&&!job&&!player.destroyed&&!player.sourceLoading&&
      saved.sourceRevision===player.sourceRevision&&saved.contentRevision===player.contentRevision;
    const sameCheckpoint=()=>same()&&checkpoint===saved&&checkpointMapping===savedMapping;
    const valid=()=>sameCheckpoint()&&!blocked()&&sameCheckpoint()&&
      (coordinates===undefined||resolveContentCoordinates(player,coordinates)===savedMapping)&&sameCheckpoint();
    classifying=true;
    try{
      if(!valid())return;
      // A replacement mapping or invalidated checkpoint cannot authorize
      // recovery of the earlier observation, even within the same revision.
      const permitted=shouldRecover(error,saved);
      if(typeof permitted!=='boolean')throw new TypeError('Recovery classifier must return a boolean');
      if(!permitted||!valid())return;
    }catch(error){report(error);return}
    finally{classifying=false}
    const controller=new AbortController(),operation={checkpoint:saved,controller};
    job=operation;attempts++;lastOutcome=null;checkpoint=null;readToken=null;dirty=false;
    notify();
    void (async()=>{
      try{
        // Keep the original mapping authoritative until the reload is
        // admitted. A replacement after admission belongs to the new stream.
        const admissionBlocked=()=>blocked()||(coordinates!==undefined&&
          player.sourceRevision===saved.sourceRevision&&resolveContentCoordinates(player,coordinates)!==savedMapping);
        const result=await recoverVideoPlayback(player,{
          checkpoint:saved,playlist,timeoutMs,signal:controller.signal,blocked:admissionBlocked,resume,coordinates
        });
        if(active&&job===operation&&player.contentRevision===saved.contentRevision){
          lastOutcome=result.status;call(onResult,result);
        }
      }catch(error){
        if(job===operation){
          if(active&&player.contentRevision===saved.contentRevision)lastOutcome='failed';
          // Owned cleanup failures remain reportable after disposal; ordinary results do not.
          if((active&&!controller.signal.aborted)||error instanceof VideoSessionCleanupError||error instanceof VideoReadinessCleanupError)report(error);
        }
      }finally{
        if(job===operation){
          job=null;
          if(active){sync();notify();observe()}
        }
      }
    })();
  }
  const plugin=Object.freeze({
    id:'video.recovery',
    setup({player:owner,onCleanup}){
      if(owner!==player)throw new TypeError('Recovery belongs to a different player');
      if(active||disposed)throw new Error('Recovery cannot be reinstalled');
      active=true;
      onCleanup(()=>{
        active=false;disposed=true;readToken=null;checkpoint=null;dirty=false;
        job?.controller.abort();notify();listeners.clear();
      });
      onCleanup(player.subscribe(observe));
      onCleanup(player.subscribeErrors(failed));
      sync();observe();
    }
  });
  return Object.freeze({
    plugin,getState:snapshot,
    subscribe(listener){
      if(disposed)throw new Error('Recovery has been disposed');
      if(typeof listener!=='function')throw new TypeError('Expected a recovery listener');
      const subscription=state=>listener(state);
      listeners.add(subscription);return()=>listeners.delete(subscription);
    },
    cancel(){
      if(!job||job.controller.signal.aborted)return false;
      job.controller.abort();return true;
    }
  });
}
