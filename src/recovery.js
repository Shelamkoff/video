import {normalizeVideoSource} from './source.js';
import {VideoSessionCleanupError} from './session.js';

function abortError(signal){
  return signal?.reason??Object.assign(new Error('Source recovery cancelled'),{name:'AbortError'});
}
function assertCurrent(signal){if(signal?.aborted)throw abortError(signal)}
function terminal(error,signal){
  return signal?.aborted||error?.name==='AbortError'||error instanceof AggregateError;
}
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
        if(!session?.player||session.player.destroyed||typeof session.destroy!=='function'||
          session.source?.kind!==attempt.source.kind||session.source?.src!==attempt.source.src)throw new InvalidRecoverySessionError();
        assertCurrent(signal);
        await verify(session,signal);
        assertCurrent(signal);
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
        if(error instanceof AggregateError)throw new VideoSessionCleanupError([error],'Recovery opener reported an aggregate failure');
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

/** Wait for positive duration or confirmed live metadata; not decoder readiness. */
export function waitForVideoReady(player,{timeoutMs,signal}={}){
  if(!player||typeof player.getState!=='function'||typeof player.subscribe!=='function')return Promise.reject(new TypeError('Expected a video player'));
  if(!Number.isFinite(timeoutMs)||timeoutMs<=0||timeoutMs>2147483647)return Promise.reject(new RangeError('Invalid readiness timeout'));
  if(signal?.aborted)return Promise.reject(abortError(signal));
  if(player.destroyed)return Promise.reject(new Error('Video player has been destroyed'));
  const revision=player.sourceRevision;
  return new Promise((resolve,reject)=>{
    let settled=false,running=false,dirty=false,registering=true,pending=null;
    const removers=[];
    const timer=setTimeout(()=>finish(new Error('Video metadata readiness timeout')),timeoutMs);
    function finish(error,state){
      if(settled)return;
      if(registering){pending??={error,state};return}
      settled=true;clearTimeout(timer);
      const failures=[];
      for(const remove of removers.splice(0).reverse()){
        try{remove()}catch(cleanup){failures.push(cleanup)}
      }
      if(failures.length)reject(new AggregateError(error===undefined?failures:[error,...failures],'Video readiness cleanup failed'));
      else if(error!==undefined)reject(error);
      else resolve(state);
    }
    function checkCurrent(){
      if(signal?.aborted){finish(abortError(signal));return false}
      if(player.destroyed||player.sourceRevision!==revision){finish(new Error('Video source changed while waiting for metadata'));return false}
      return !settled&&!pending;
    }
    function refresh(){
      if(!checkCurrent())return;
      dirty=true;
      if(registering||running)return;
      running=true;dirty=false;
      void (async()=>{
        try{
          const state=await player.getState();
          if(!checkCurrent())return;
          if(!player.sourceLoading&&state.loading!==true&&(state.live===true||Number.isFinite(state.duration)&&state.duration>0))finish(undefined,state);
        }catch(error){finish(error??new Error('Video readiness observation failed'))}
        finally{running=false;if(!settled&&dirty)refresh()}
      })();
    }
    const abort=()=>finish(abortError(signal));
    try{
      if(signal){
        removers.push(()=>signal.removeEventListener('abort',abort));
        signal.addEventListener('abort',abort,{once:true});
      }
      removers.push(player.subscribe(refresh));
      if(player.capabilities?.errors)removers.push(player.subscribeErrors(error=>{
        if(error.fatal===true)finish(new Error(error.message,{cause:error}));
      }));
    }catch(error){pending??={error:error??new Error('Video readiness subscription failed')}}
    registering=false;
    if(pending)finish(pending.error,pending.state);
    else refresh();
  });
}
