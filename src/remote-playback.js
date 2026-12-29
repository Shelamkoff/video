/**
 * A borrowed HTMLMediaElement with browser-managed remote playback.
 * Availability monitoring exists only while at least one observer is subscribed.
 */
export function createRemotePlayback(video,{onError=error=>console.error(error)}={}) {
  if(!video||typeof video.addEventListener!=='function')throw new TypeError('Expected a media element');
  if(typeof onError!=='function')throw new TypeError('Expected an error callback');
  const remote=video.remote;
  const mode=typeof remote?.prompt==='function'?'remote':typeof video.webkitShowPlaybackTargetPicker==='function'?'airplay':null;
  const listeners=new Set();
  let destroyed=false, availability=null, monitor=null,policyObserver=null,publication=0;
  const report=error=>{
    try{
      const result=onError(error);
      if(result&&typeof result.then==='function')Promise.resolve(result).catch(()=>{});
    }catch{/* Observers cannot prevent cleanup. */}
  };
  const assertActive=()=>{if(destroyed)throw new Error('Remote playback has been destroyed')};
  function disabled(){
    if(video.disableRemotePlayback===true)return true;
    // Older WebKit exposes the picker without reflecting the standard attribute.
    return mode==='airplay'&&(video.hasAttribute?.('disableremoteplayback')===true||
      video.getAttribute?.('x-webkit-airplay')?.toLowerCase()==='deny');
  }
  function snapshot(){
    const connected=mode==='airplay'?video.webkitCurrentPlaybackTargetIsWireless===true:false;
    const observed=mode==='remote'?remote.state:null;
    const state=['connecting','connected','disconnected'].includes(observed)?observed:mode==='airplay'?(connected?'connected':'disconnected'):null;
    const enabled=mode!==null&&!disabled();
    return Object.freeze({mode,supported:enabled,available:enabled?availability:null,state});
  }
  function notify(){
    if(destroyed)return;
    const ticket=++publication,state=snapshot();
    for(const listener of [...listeners]){
      if(destroyed||ticket!==publication)break;
      if(!listeners.has(listener))continue;
      try{
        const result=listener(state);
        if(result&&typeof result.then==='function')Promise.resolve(result).catch(report);
      }catch(error){report(error)}
    }
  }
  function cancelWatch(id,retiredByPolicy=false){
    if(id===undefined)return;
    // The browser clears its registered watches when the host disables
    // remote playback; an already-cleared id is expected on that path.
    const failed=error=>{if(!retiredByPolicy||error?.name!=='NotFoundError')report(error)};
    try{Promise.resolve(remote.cancelWatchAvailability(id)).catch(failed)}catch(error){failed(error)}
  }
  function stop(current=monitor,retiredByPolicy=false){
    if(!current||monitor!==current)return;
    monitor=null;publication++;
    availability=null;
    current.active=false;
    current.retiredByPolicy=retiredByPolicy;
    for(const remove of current.removers.splice(0)){
      try{remove()}catch(error){report(error)}
    }
    cancelWatch(current.id,current.retiredByPolicy);
  }
  function start(){
    if(!mode||disabled()||destroyed)return;
    const current={active:true,watching:false,id:undefined,removers:[]};
    monitor=current;
    const listen=(target,name,fn)=>{
      if(!current.active)return;
      const remove=()=>target.removeEventListener(name,fn);
      // A host may notify before it actually stores the handler, or throw after storing it.
      try{target.addEventListener(name,fn)}
      finally{
        if(current.active)current.removers.push(remove);
        else try{remove()}catch(error){report(error)}
      }
    };
    try{
      if(mode==='remote'){
        for(const name of ['connecting','connect','disconnect'])listen(remote,name,()=>{if(current.active)notify()});
        if(current.active&&typeof remote.watchAvailability==='function'&&typeof remote.cancelWatchAvailability==='function'){
          current.watching=true;
          const failed=()=>{
            current.watching=false;
            if(current.active&&availability!==null){
              availability=null;
              notify();
            }
          };
          try{
            const registration=remote.watchAvailability(value=>{
              if(!current.active||!current.watching)return;
              availability=typeof value==='boolean'?value:null;
              notify();
            });
            Promise.resolve(registration).then(id=>{
              if(current.active)current.id=id;else cancelWatch(id,current.retiredByPolicy);
            },failed);
          }catch{failed()}
        }
      }else{
        listen(video,'webkitplaybacktargetavailabilitychanged',event=>{
          if(!current.active)return;
          availability=event.availability==='available'?true:event.availability==='not-available'?false:null;
          notify();
        });
        listen(video,'webkitcurrentplaybacktargetiswirelesschanged',()=>{if(current.active)notify()});
      }
    }catch(error){stop(current);throw error}
  }
  function stopPolicyObserver(){
    const observer=policyObserver;
    policyObserver=null;
    try{observer?.disconnect()}catch(error){report(error)}
  }
  function observePolicy(){
    // Keep observing the host policy while availability monitoring is disabled.
    const Observer=video.ownerDocument?.defaultView?.MutationObserver;
    if(!mode||typeof Observer!=='function')return;
    const observer=new Observer(()=>{
      if(destroyed||policyObserver!==observer||!listeners.size)return;
      // Even if disable and re-enable were coalesced in one delivery, the
      // platform may have cleared the availability callbacks in between.
      stop(monitor,true);
      notify();
      if(destroyed||policyObserver!==observer||!listeners.size||monitor)return;
      try{start()}catch(error){report(error)}
    });
    policyObserver=observer;
    const attributeFilter=['disableremoteplayback'];
    if(mode==='airplay')attributeFilter.push('x-webkit-airplay');
    observer.observe(video,{attributes:true,attributeFilter});
  }
  return Object.freeze({
    getState(){assertActive();return snapshot()},
    subscribe(listener){
      assertActive();
      if(typeof listener!=='function')throw new TypeError('Expected a listener');
      const subscription=state=>listener(state);
      listeners.add(subscription);
      try{if(listeners.size===1){observePolicy();start()}}
      catch(error){listeners.delete(subscription);stopPolicyObserver();throw error}
      return()=>{listeners.delete(subscription);if(!listeners.size){stopPolicyObserver();stop()}};
    },
    async prompt(){
      assertActive();
      if(!snapshot().supported)throw new Error('Remote playback is unavailable');
      // Invoke before awaiting: browser route selection requires user activation.
      const target=mode==='remote'?remote:video;
      const prompt=mode==='remote'?remote.prompt:video.webkitShowPlaybackTargetPicker;
      assertActive();
      if(mode==='remote')await prompt.call(target);
      else prompt.call(target);
    },
    destroy(){
      if(destroyed)return;
      destroyed=true;
      listeners.clear();
      stopPolicyObserver();
      stop();
    }
  });
}

/** Mount an optional route picker button in a borrowed view slot. */
export function createRemotePlaybackPlugin(video,slot,options) {
  return Object.freeze({
    id:'video.remote-playback',
    setup({onCleanup}){
      let active=true;
      const remote=createRemotePlayback(video,options);
      onCleanup(()=>remote.destroy());
      const initial=remote.getState();
      if(initial.mode===null)return;
      const button=slot.ownerDocument.createElement('button');
      button.type='button';
      button.className='vp-button';
      button.innerHTML='<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9V4h18v13h-5M3 13a8 8 0 0 1 8 8M3 17a4 4 0 0 1 4 4M3 21h.01"/></svg>';
      function update(state){
        button.hidden=!state.supported||state.available===false&&state.state==='disconnected';
        button.disabled=state.state==='connecting';
        button.setAttribute('aria-pressed',String(state.state==='connected'));
        const label=state.mode==='airplay'?'AirPlay':'Remote playback';
        button.setAttribute('aria-label',label);
        button.title=label;
      }
      const click=()=>{
        if(!active)return;
        // Swallow cancellation; report other failures to the application.
        remote.prompt().catch(error=>{
          if(active&&error?.name!=='NotAllowedError'&&error?.name!=='AbortError'){
            try{
              const result=(options?.onError??console.error)(error);
              if(result&&typeof result.then==='function')Promise.resolve(result).catch(()=>{});
            }catch{/* UI callbacks do not own playback. */}
          }
        });
      };
      button.addEventListener('click',click);
      onCleanup(()=>{button.removeEventListener('click',click);button.remove()});
      slot.append(button);
      update(remote.getState());
      onCleanup(remote.subscribe(update));
      onCleanup(()=>{active=false});
    }
  });
}
