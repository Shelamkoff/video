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
  let destroyed=false, availability=null, monitor=null,publication=0;
  const report=error=>{
    try{
      const result=onError(error);
      if(result&&typeof result.then==='function')Promise.resolve(result).catch(()=>{});
    }catch{/* Observers cannot prevent cleanup. */}
  };
  const assertActive=()=>{if(destroyed)throw new Error('Remote playback has been destroyed')};
  function snapshot(){
    const connected=mode==='airplay'?video.webkitCurrentPlaybackTargetIsWireless===true:false;
    const state=mode==='remote'&&['connecting','connected','disconnected'].includes(remote.state)?remote.state:mode==='airplay'?(connected?'connected':'disconnected'):null;
    const enabled=mode!==null&&video.disableRemotePlayback!==true;
    return Object.freeze({mode,supported:enabled,available:enabled?availability:null,state});
  }
  function notify(){
    if(destroyed)return;
    const state=snapshot(),ticket=++publication;
    for(const listener of [...listeners]){
      if(destroyed||ticket!==publication)break;
      if(!listeners.has(listener))continue;
      try{
        const result=listener(state);
        if(result&&typeof result.then==='function')Promise.resolve(result).catch(report);
      }catch(error){report(error)}
    }
  }
  function cancelWatch(id){
    if(id===undefined)return;
    try{Promise.resolve(remote.cancelWatchAvailability(id)).catch(report)}catch(error){report(error)}
  }
  function stop(current=monitor){
    if(!current||monitor!==current)return;
    monitor=null;publication++;
    availability=null;
    current.active=false;
    for(const remove of current.removers.splice(0)){
      try{remove()}catch(error){report(error)}
    }
    cancelWatch(current.id);
  }
  function start(){
    if(!mode||video.disableRemotePlayback===true)return;
    const current={active:true,watching:false,id:undefined,removers:[]};
    monitor=current;
    const listen=(target,name,fn)=>{
      if(!current.active)return;
      current.removers.push(()=>target.removeEventListener(name,fn));
      target.addEventListener(name,fn);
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
              if(current.active)current.id=id;else cancelWatch(id);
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
  return Object.freeze({
    getState(){assertActive();return snapshot()},
    subscribe(listener){
      assertActive();
      if(typeof listener!=='function')throw new TypeError('Expected a listener');
      const subscription=state=>listener(state);
      listeners.add(subscription);
      try{if(listeners.size===1)start()}
      catch(error){listeners.delete(subscription);throw error}
      return()=>{listeners.delete(subscription);if(!listeners.size)stop()};
    },
    async prompt(){
      assertActive();
      if(!snapshot().supported)throw new Error('Remote playback is unavailable');
      // Invoke before awaiting: browser route selection requires user activation.
      if(mode==='remote')await remote.prompt();
      else video.webkitShowPlaybackTargetPicker();
    },
    destroy(){
      if(destroyed)return;
      destroyed=true;
      listeners.clear();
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
      if(!remote.getState().supported)return;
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
