/**
 * A cancellable decision gate for next-item navigation. No media ownership.
 * The application supplies the completion context and owns this gate.
 */
export function createNextItemCountdown({
  delayMs=5000,now=()=>performance.now(),onError=error=>console.error(error)
}={}){
  if(!Number.isFinite(delayMs)||delayMs<0||delayMs>2147483647)throw new RangeError('Countdown delay must be between 0 and 2147483647 milliseconds');
  if(typeof now!=='function'||typeof onError!=='function')throw new TypeError('Expected countdown callbacks');
  const listeners=new Set();
  let active=null,disposed=false;
  let state=Object.freeze({phase:'idle',sourceRevision:null,next:null,remainingSeconds:0});
  function report(error){try{Promise.resolve(onError(error)).catch(()=>{})}catch{/* Observers do not own the countdown. */}}
  function publish(value){
    state=Object.freeze(value);
    const snapshot=state;
    for(const listener of [...listeners]){
      if(state!==snapshot)break;
      if(!listeners.has(listener))continue;
      try{Promise.resolve(listener(snapshot)).catch(report)}catch(error){report(error)}
    }
  }
  function idle(){return {phase:disposed?'disposed':'idle',sourceRevision:null,next:null,remainingSeconds:0}}
  function finish(decision,result,failed=false){
    if(active!==decision)return false;
    active=null;
    clearTimeout(decision.timer);
    decision.signal.removeEventListener('abort',decision.abort);
    if(failed)decision.reject(result);else decision.resolve(result);
    publish(idle());
    return true;
  }
  function tick(decision){
    if(active!==decision)return;
    try{
      if(decision.signal.aborted){finish(decision,false);return}
      const time=now();
      // The supplied clock may synchronously settle or replace this decision.
      if(active!==decision)return;
      if(decision.signal.aborted){finish(decision,false);return}
      if(!Number.isFinite(time)||time<decision.previous)throw new RangeError('Countdown clock must be finite and monotonic');
      decision.previous=time;
      const remaining=decision.deadline-time;
      if(remaining<=0){finish(decision,true);return}
      const seconds=Math.ceil(remaining/1000);
      decision.timer=setTimeout(()=>tick(decision),Math.max(1,remaining-(seconds-1)*1000));
      if(state.phase!=='waiting'||state.remainingSeconds!==seconds)publish({
        phase:'waiting',sourceRevision:decision.sourceRevision,next:decision.next,remainingSeconds:seconds
      });
    }catch(error){finish(decision,error,true)}
  }
  return Object.freeze({
    getState:()=>state,
    subscribe(listener){
      if(disposed)throw new Error('Countdown has been disposed');
      if(typeof listener!=='function')throw new TypeError('Expected a countdown listener');
      const subscription=value=>listener(value);
      listeners.add(subscription);return()=>listeners.delete(subscription);
    },
    async wait({sourceRevision,signal,next}){
      if(disposed)throw new Error('Countdown has been disposed');
      if(active)throw new Error('A countdown is already pending');
      const id=next?.id,title=next?.title;
      if(!Number.isSafeInteger(sourceRevision)||sourceRevision<0||
        !signal||typeof signal.addEventListener!=='function'||typeof signal.removeEventListener!=='function'||
        typeof id!=='string'||!id.trim()||typeof title!=='string')throw new TypeError('Invalid next-item countdown context');
      const aborted=signal.aborted;
      // Reading application-supplied context can dispose the gate or start another wait.
      if(disposed)throw new Error('Countdown has been disposed');
      if(active)throw new Error('A countdown is already pending');
      if(aborted)return false;
      if(delayMs===0)return true;
      return new Promise((resolve,reject)=>{
        const decision={signal,sourceRevision,next:Object.freeze({id,title}),deadline:null,previous:null,
          timer:undefined,resolve,reject,abort:null};
        decision.abort=()=>finish(decision,false);
        // Reserve before calling the host clock so reentrant wait/cancel and
        // destroy see the same decision. Do not initialize a settled one.
        active=decision;
        try{
          signal.addEventListener('abort',decision.abort,{once:true});
          if(signal.aborted){finish(decision,false);return}
          const started=now();
          if(active!==decision)return;
          if(signal.aborted){finish(decision,false);return}
          const deadline=started+delayMs;
          if(!Number.isFinite(started)||!Number.isFinite(deadline))throw new RangeError('Countdown clock must be finite');
          decision.previous=started;decision.deadline=deadline;
          tick(decision);
        }catch(error){finish(decision,error,true)}
      });
    },
    cancel(){return active?finish(active,false):false},
    advance(){
      if(!active)return false;
      if(active.signal.aborted){finish(active,false);return false}
      return finish(active,true);
    },
    destroy(){
      if(disposed)return;
      disposed=true;
      if(active)finish(active,false);
      else publish(idle());
      listeners.clear();
    }
  });
}
