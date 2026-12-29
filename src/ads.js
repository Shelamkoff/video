import {SourceLoadInProgressError} from './index.js';

export class AdBreakInProgressError extends Error {
  constructor(){super('An advertising operation is already in progress');this.name='AdBreakInProgressError'}
}
function id(value,name){
  if(typeof value!=='string'||!value.trim())throw new TypeError(name+' must be a nonempty string');
  return value;
}
function unique(values,normalize){
  if(!Array.isArray(values))throw new TypeError('Expected an array');
  const ids=new Set();
  return Object.freeze(Array.from(values,value=>{
    const result=normalize(value);
    if(ids.has(result.id))throw new TypeError('Duplicate id: '+result.id);
    ids.add(result.id);return result;
  }));
}
function scheduleBreaks(schedule){
  return unique(schedule,value=>{
    const position=value?.position;
    if(position!=='pre'&&position!=='post'&&(!Number.isFinite(position)||position<=0))throw new RangeError('Invalid ad break position');
    return Object.freeze({id:id(value.id,'Break id'),position});
  });
}
function registerProviders(providers){
  return unique(providers,provider=>{
    const name=id(provider?.id,'Provider id');
    if(typeof provider.playBreak!=='function'||(provider.skip!==undefined&&typeof provider.skip!=='function'))throw new TypeError('Invalid ad provider');
    return Object.freeze({id:name,playBreak:provider.playBreak.bind(provider),skip:provider.skip?.bind(provider)});
  });
}
function cancellation(message){const error=new Error(message);error.name='AbortError';return error}

/**
 * Coordinates trusted client-side ad providers without coupling the content
 * controller to a specific SDK. Providers own per-break playback and cleanup.
 */
export function createAdController(player,{providers,schedule=[],onError=error=>console.error(error),onEvent=()=>{},onContentEnded}={}){
  if(!player||typeof player.getState!=='function'||typeof player.play!=='function'||typeof player.pause!=='function')throw new TypeError('Expected a video player');
  if(typeof onError!=='function'||typeof onEvent!=='function'||(onContentEnded!==undefined&&typeof onContentEnded!=='function'))throw new TypeError('Expected advertising callbacks');
  const registered=registerProviders(providers);
  function compileSchedule(input){
    const breaks=scheduleBreaks(input);
    return {
      byId:new Map(breaks.map(value=>[value.id,value])),
      mid:breaks.filter(value=>typeof value.position==='number').sort((a,b)=>a.position-b.position),
      pre:breaks.filter(value=>value.position==='pre'),post:breaks.filter(value=>value.position==='post')
    };
  }
  const resolveSchedule=typeof schedule==='function'?schedule:null;
  const fixedSchedule=resolveSchedule?null:compileSchedule(schedule);
  let cachedSchedule=null,resolvingSchedule=false;
  const attempted=new Set(),listeners=new Set();
  let publication=0;
  let revision=player.sourceRevision,contentRevision=player.contentRevision,installed=false,disposed=false,operation=null,armed=false,readToken=null,dirty=false,completion=null;
  function currentSchedule(){
    if(fixedSchedule)return fixedSchedule;
    if(cachedSchedule?.contentRevision===contentRevision)return cachedSchedule.value;
    if(resolvingSchedule)throw new Error('Advertising schedule is already being resolved');
    resolvingSchedule=true;
    const source=player.sourceRevision,logical=player.contentRevision;
    try{
      const value=compileSchedule(resolveSchedule(Object.freeze({sourceRevision:source,contentRevision:logical})));
      if(!installed||disposed||player.destroyed||player.sourceLoading||player.sourceRevision!==source||
        player.contentRevision!==logical||operation)throw cancellation('Advertising schedule changed during resolution');
      cachedSchedule={contentRevision:logical,value};
      return value;
    }finally{resolvingSchedule=false}
  }
  function snapshot(){
    const visible=operation?.revision===revision&&!operation.controller.signal.aborted?operation:null;
    return Object.freeze({sourceRevision:revision,installed,busy:installed&&operation!==null,phase:disposed?'disposed':visible?(visible.attempt?.started?'playing':'preparing'):operation?'cancelling':'idle',
      break:visible?.break??null,providerId:visible?.attempt?.provider.id??null,
      skipAvailable:!!(visible?.attempt?.started&&visible.attempt.provider.skip),
      attemptedBreakIds:Object.freeze([...attempted])});
  }
  function failureContext(op,provider){
    return Object.freeze({sourceRevision:op?.revision??revision,break:op?.break??null,providerId:provider?.id??null});
  }
  function reportContext(error,context){
    try{Promise.resolve(onError(error,context)).catch(()=>{})}catch{/* Observer failures cannot own playback. */}
  }
  function report(error,op,provider){reportContext(error,failureContext(op,provider))}
  function callback(fn,value,op,provider){
    // Capture before dispatch: an asynchronous observer can fail after the
    // mutable operation has advanced to another break or source.
    const context=failureContext(op,provider);
    try{Promise.resolve(fn(value)).catch(error=>reportContext(error,context))}
    catch(error){reportContext(error,context)}
  }
  function notify(){
    if(!listeners.size)return;
    const state=snapshot(),ticket=++publication;
    const op=operation,provider=op?.attempt?.provider;
    for(const listener of [...listeners]){
      // A host observer can synchronously initiate source replacement or
      // removal. Do not send an older snapshot after a nested publication.
      if(ticket!==publication)break;
      if(listeners.has(listener))callback(listener,state,op,provider);
    }
  }
  function event(type,op,provider=null,result=null){
    callback(onEvent,Object.freeze({type,sourceRevision:op.revision,break:op.break,providerId:provider?.id??null,result}),op,provider);
  }
  function syncRevision(){
    if(revision===player.sourceRevision)return;
    revision=player.sourceRevision;
    if(contentRevision!==player.contentRevision){contentRevision=player.contentRevision;attempted.clear()}
    if(cachedSchedule&&cachedSchedule.contentRevision!==contentRevision)cachedSchedule=null;
    armed=false;readToken=null;dirty=false;
    operation?.controller.abort(cancellation('Content source changed'));
    const previousCompletion=completion;completion=null;
    previousCompletion?.abort(cancellation('Content source changed'));
    notify();
  }
  function current(op){return installed&&!disposed&&!player.destroyed&&operation===op&&op.revision===player.sourceRevision&&!op.controller.signal.aborted}
  function requireIdle(){
    if(!installed||disposed||player.destroyed)throw new Error('Advertising controller is not installed');
    syncRevision();
    if(!installed||disposed||player.destroyed)throw new Error('Advertising controller is not installed');
    if(operation)throw new AdBreakInProgressError();
    if(player.sourceLoading)throw new SourceLoadInProgressError();
  }
  function begin(mode){
    requireIdle();
    // An explicit operation supersedes any observation taken before it.
    // Automatic operations retain their observation to finish the post-roll
    // and completion transaction. A new read follows explicit settlement.
    if(mode!=='auto'){readToken=null;dirty=true}
    const op={revision,contentRevision,controller:new AbortController(),break:null,attempt:null};
    operation=op;
    // Publish the reservation before aborting the previous decision: abort
    // listeners are application code and can synchronously reenter commands.
    if(mode!=='auto'&&completion){
      const previousCompletion=completion;completion=null;armed=false;
      if(mode==='play')previousCompletion.abort(cancellation('Content replayed'));
      else previousCompletion.abort(cancellation('Manual advertising break requested'));
    }
    notify();return op;
  }
  async function execute(op,adBreak){
    if(!current(op))return 'cancelled';
    op.break=adBreak;attempted.add(adBreak.id);
    event('break-start',op);notify();
    let result='no-fill',failed=false;
    for(const provider of registered){
      if(!current(op)){result='cancelled';break}
      const attempt={provider,started:false,skipping:false,context:null};
      op.attempt=attempt;
      const isCurrent=()=>current(op)&&op.attempt===attempt;
      const context=Object.freeze({break:adBreak,sourceRevision:op.revision,contentRevision:op.contentRevision,signal:op.controller.signal,
        markStarted(){
          if(!isCurrent())return false;
          if(!attempt.started){attempt.started=true;event('provider-started',op,provider);notify()}
          return isCurrent();
        }});
      attempt.context=context;notify();
      if(!isCurrent()){result='cancelled';break}
      let outcome;
      try{outcome=await provider.playBreak(context)}
      catch(error){
        if(!isCurrent()){
          // Ordinary aborts are expected. Aggregate failures can include
          // resource cleanup errors from a cancelled provider: retain the
          // original break diagnostics without restarting obsolete playback.
          if(error instanceof AggregateError)report(error,op,provider);
          result='cancelled';break;
        }
        // The rejected attempt no longer owns playback or skip authority.
        // Revoke its context before invoking reentrant diagnostic observers.
        op.attempt=null;
        failed=true;report(error,op,provider);event('provider-error',op,provider);
        if(attempt.started){result='failed';break}
        continue;
      }
      if(!isCurrent()){result='cancelled';break}
      op.attempt=null;
      if(outcome==='no-fill'&&!attempt.started)continue;
      if((outcome==='completed'||outcome==='skipped')&&attempt.started){result=outcome;break}
      report(new TypeError('Invalid ad provider outcome'),op,provider);
      event('provider-error',op,provider);result='failed';break;
    }
    if(!current(op))result='cancelled';
    else if(result==='no-fill'&&failed)result='failed';
    // Every published break-start has a terminal observation after provider
    // settlement, even if its source or controller no longer owns playback.
    op.attempt=null;event('break-end',op,null,result);op.break=null;
    if(result!=='cancelled')notify();
    return result;
  }
  async function operate(selected,mode,observed){
    const op=begin(mode);
    let result='no-fill',resume=false;
    try{
      if(!current(op))return 'cancelled';
      if(selected.length){
        const state=observed??await player.getState();
        if(!current(op))return 'cancelled';
        resume=mode!=='play'&&selected[0].position!=='post'&&state.paused===false&&state.ended!==true;
        if(state.paused!==true&&state.ended!==true)await player.pause();
        if(!current(op))return 'cancelled';
        for(const adBreak of selected){
          if(!current(op))return 'cancelled';
          if(!attempted.has(adBreak.id))result=await execute(op,adBreak);
        }
      }
      if(!current(op))return 'cancelled';
      if(mode==='play'||resume)await player.play();
      return current(op)?result:'cancelled';
    }finally{
      if(operation===op){
        operation=null;
        if(installed){notify();if(dirty&&!readToken)observe()}
      }
    }
  }
  function observe(){
    if(!installed||disposed)return;
    syncRevision();
    // Revision publication can synchronously remove the plugin or destroy playback.
    if(!installed||disposed||player.destroyed)return;
    dirty=true;
    if(operation)return;
    if(readToken)return;
    const token={revision};readToken=token;dirty=false;
    const valid=()=>installed&&!disposed&&readToken===token&&token.revision===player.sourceRevision;
    void (async()=>{
      try{
        const state=await player.getState();
        if(!valid()||operation)return;
        if(state.loading===true||state.live===true){armed=false;return}
        if(state.ended===true){
          if(!armed||state.seeking===true)return;
          if(dirty)return;
          const due=currentSchedule().post.filter(value=>!attempted.has(value.id));
          if(!valid()||operation)return;
          if(dirty)return;
          armed=false;
          if(due.length){
            const result=await operate(due,'auto',state);
            if(result==='cancelled')return;
          }
          if(valid()&&!operation&&onContentEnded&&!completion){
            // Post-rolls can take arbitrarily long. The original observation
            // is not evidence that the same content is still at its end.
            if(due.length){
              let fresh;
              do{
                // Notifications from the settled operation predate this
                // sample. Only a newer notification supersedes this read.
                dirty=false;
                fresh=await player.getState();
                if(!valid()||operation||completion)return;
              }while(dirty);
              if(fresh.ended!==true||fresh.loading===true||
                fresh.live===true||fresh.seeking===true){
                // Resume ordinary automatic observation if content resumed
                // while the post-roll was settling (arming and mid-rolls).
                if(fresh.ended===false&&fresh.paused===false&&fresh.seeking!==true&&
                  fresh.loading!==true&&fresh.live!==true)dirty=true;
                return;
              }
            }
            const controller=new AbortController();completion=controller;
            try{await onContentEnded(Object.freeze({sourceRevision:token.revision,signal:controller.signal}))}
            catch(error){
              // The handler may legitimately advance the source revision before
              // its load/play promise rejects. Keep that diagnostic tied to the
              // completed revision, without acting on the new media.
              if(installed&&!disposed&&!player.destroyed&&error!==controller.signal.reason&&!(controller.signal.aborted&&error?.name==='AbortError'))report(error,{revision:token.revision,break:null});
            }
            finally{if(completion===controller)completion=null}
          }
          return;
        }
        if(state.ended!==false||state.paused!==false||state.seeking===true)return;
        // A superseded playing sample can establish that playback occurred,
        // but cannot authorize a break after a newer same-source notification.
        armed=true;
        if(dirty)return;
        const due=Number.isFinite(state.currentTime)?currentSchedule().mid.find(value=>value.position<=state.currentTime&&!attempted.has(value.id)):null;
        if(!valid()||operation)return;
        if(dirty)return;
        if(due)await operate([due],'auto',state);
      }catch(error){if(valid())report(error,operation)}
      finally{
        if(readToken===token){readToken=null;if(dirty&&!operation&&installed)observe()}
      }
    })();
  }
  const plugin=Object.freeze({
    id:'video.ads',
    setup({player:owner,onCleanup}){
      if(owner!==player)throw new TypeError('Advertising controller belongs to a different player');
      if(installed||disposed)throw new Error('Advertising controller cannot be reinstalled');
      installed=true;
      onCleanup(()=>{
        installed=false;disposed=true;armed=false;readToken=null;dirty=false;
        operation?.controller.abort(cancellation('Advertising controller removed'));
        const previousCompletion=completion;completion=null;
        previousCompletion?.abort(cancellation('Advertising controller removed'));
        notify();listeners.clear();
      });
      onCleanup(player.subscribe(observe));
      syncRevision();notify();observe();
    }
  });
  return Object.freeze({
    plugin,getState:snapshot,
    subscribe(listener){
      if(disposed)throw new Error('Advertising controller has been disposed');
      if(typeof listener!=='function')throw new TypeError('Expected an advertising listener');
      const subscription=state=>listener(state);
      listeners.add(subscription);return()=>listeners.delete(subscription);
    },
    async play(){
      requireIdle();
      const selected=currentSchedule().pre.filter(value=>!attempted.has(value.id));
      const result=await operate(selected,'play');
      if(result==='cancelled')throw cancellation('Content playback cancelled');
    },
    async runBreak(breakId){
      requireIdle();
      const adBreak=currentSchedule().byId.get(breakId);
      if(!adBreak)throw new RangeError('Unknown ad break');
      if(attempted.has(breakId))return 'already-attempted';
      return operate([adBreak],'manual');
    },
    async skip(){
      const op=operation,attempt=op?.attempt;
      if(!op||!current(op)||!attempt?.started||!attempt.provider.skip||attempt.skipping)return false;
      attempt.skipping=true;
      try{
        const result=await attempt.provider.skip(attempt.context);
        if(typeof result!=='boolean')throw new TypeError('Ad skip must return a boolean');
        return op.revision===player.sourceRevision&&!op.controller.signal.aborted?result:false;
      }finally{attempt.skipping=false}
    }
  });
}
