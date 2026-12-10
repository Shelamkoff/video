import {resolveContentCoordinates,projectContentState} from '../content-time.js';

/**
 * Speculative next-item preparation. The session manager owns media and
 * navigation; this optional plugin only decides when to request preparation.
 */
export function createPlaylistPreload(manager,playlist,{
  leadSeconds,shouldPrepare,blocked=()=>false,coordinates,onError=error=>console.error(error),onPrepared=()=>{}
}={}){
  const player=manager?.player;
  if(!player?.capabilities?.source||typeof manager.prepare!=='function'||typeof manager.clearPrepared!=='function'||
    !playlist||typeof playlist.getState!=='function'||typeof playlist.subscribe!=='function')throw new TypeError('Expected a session manager and playlist');
  if(!Number.isFinite(leadSeconds)||leadSeconds<=0)throw new RangeError('Preload lead time must be positive and finite');
  if([shouldPrepare,blocked,onError,onPrepared].some(fn=>typeof fn!=='function'))throw new TypeError('Expected preload callbacks');
  if(coordinates!==undefined&&typeof coordinates!=='function')throw new TypeError('Expected content coordinate resolver');
  let active=false,disposed=false,selection=null,observedRevision=player.sourceRevision;
  let attemptedRevision=null,ownedRevision=null,ownedId=null,readToken=null,dirty=false,job=null,clearing=null;
  let phase='idle',nextId=null;
  function report(error){try{Promise.resolve(onError(error)).catch(()=>{})}catch{/* Host observers do not own preparation. */}}
  function ownsSlot(){
    // During synchronous admission the reservation is provisional: a
    // reentrant refresh must not revoke it before prepare() returns its id.
    return ownedRevision!==null&&(!!job?.admission||(ownedId===undefined?manager.preparationReserved:
      ownedId!==null&&manager.preparationId===ownedId));
  }
  function forgetSlot(){
    ownedRevision=null;ownedId=null;
    if(phase==='preparing'||phase==='prepared'){phase='idle';nextId=null}
  }
  function getState(){
    const obsolete=ownedRevision!==null&&ownedId!==undefined&&!ownsSlot();
    return Object.freeze({phase:disposed?'disposed':obsolete?'idle':phase,sourceRevision:observedRevision,
      nextItemId:obsolete?null:nextId,preparedSource:manager.preparedSource});
  }
  function invalidate(){readToken=null;dirty=false}
  function sync(){
    if(observedRevision===player.sourceRevision)return;
    observedRevision=player.sourceRevision;
    invalidate();attemptedRevision=null;phase='idle';nextId=null;
  }
  function canAdmit(){
    return active&&!player.destroyed&&!player.sourceLoading&&!job&&!clearing&&
      attemptedRevision!==observedRevision&&
      selection?.currentIndex!==null&&selection?.current&&selection.pendingIndex===null&&
      selection.currentSourceRevision===player.sourceRevision&&selection.canNext;
  }
  function eligible(){return canAdmit()&&!blocked()&&canAdmit()}
  function clear(){
    if(clearing)return clearing;
    if(ownedRevision===null)return Promise.resolve();
    const expectedId=ownedId,admission=job?.admission;
    ownedRevision=null;ownedId=null;
    if(expectedId===null&&!admission)return Promise.resolve();
    // Publish the shared completion before abort dispatch can reenter cancel().
    let resolve,reject;
    const completion=new Promise((a,b)=>{resolve=a;reject=b});
    const pending=completion.finally(()=>{clearing=null;if(active)refresh()});
    clearing=pending;
    const release=expectedId=>{
      if(expectedId===null){resolve();return}
      try{Promise.resolve(manager.clearPrepared(expectedId)).then(resolve,reject)}catch(error){reject(error)}
    };
    // A structural manager may synchronously cancel or remove the plugin
    // inside prepare(). Wait for reservation identity, not for preparation.
    if(admission)void admission.then(release,reject);
    else release(expectedId);
    return pending;
  }
  function cancel(){
    sync();attemptedRevision=observedRevision;invalidate();phase='idle';nextId=null;
    return clear();
  }
  function refresh(){
    if(!active)return;
    try{
      sync();
      // A settled reservation may disappear before its preparation promise
      // delivers an ordinary failure or a no-op. Retain the current job's
      // completion ownership; a distinct replacement still revokes the slot.
      if(ownedRevision!==null&&ownedId!==undefined&&!ownsSlot()&&
        (!job||manager.preparationReserved))forgetSlot();
      // An admitted source command normally consumes or discards the slot.
      // If it failed before entering the session router, release the old slot.
      if(ownedRevision!==null&&ownedRevision!==observedRevision&&!player.sourceLoading){
        if(manager.preparationReserved){void clear().catch(report);return}
        forgetSlot();
      }
      dirty=true;
      if((readToken&&coordinates===undefined)||!eligible())return;
      const snapshot=selection,revision=observedRevision;
      const mapping=resolveContentCoordinates(player,coordinates);
      if(!canAdmit()||selection!==snapshot||revision!==observedRevision||revision!==player.sourceRevision)return;
      if(mapping===null){invalidate();return}
      // A replacement mapping must not wait for an obsolete provider read.
      if(readToken&&readToken.mapping!==mapping)invalidate();
      if(readToken)return;
      const index=(snapshot.currentIndex+1)%snapshot.items.length;
      const next=snapshot.items[index];
      if(!next)return;
      const token={revision,selection:snapshot,mapping};
      readToken=token;dirty=false;
      const same=()=>readToken===token&&selection===snapshot&&token.revision===player.sourceRevision;
      const current=()=>{
        if(!eligible()||!same())return false;
        if(coordinates===undefined)return true;
        const fresh=resolveContentCoordinates(player,coordinates);
        return fresh===mapping&&canAdmit()&&same();
      };
      void (async()=>{
        try{
          const raw=await player.getState();
          // An observation that arrived during the read supersedes this sample.
          // Re-sample through the existing coalesced refresh before authorizing work.
          if(!current()||dirty)return;
          const state=projectContentState(raw,mapping);
          if(!state||(coordinates!==undefined&&!current())||dirty)return;
          if(state.live!==false||state.paused!==false||state.ended!==false||state.loading===true||state.seeking===true||
            !Number.isFinite(state.duration)||state.duration<=0||!Number.isFinite(state.currentTime)||state.currentTime<0)return;
          const remaining=state.duration-state.currentTime;
          if(remaining<=0||remaining>leadSeconds)return;
          const context=Object.freeze({
            sourceRevision:token.revision,current:snapshot.current,next,
            duration:state.duration,position:state.currentTime,remainingSeconds:remaining
          });
          const permitted=shouldPrepare(context);
          if(typeof permitted!=='boolean')throw new TypeError('Preload policy must return a boolean');
          if(!permitted||!current()||dirty)return;
          attemptedRevision=token.revision;
          if(manager.preparationReserved){
            phase='skipped';return;
          }
          ownedRevision=token.revision;phase='preparing';nextId=next.id;
          let resolveAdmission;
          const operation={revision:token.revision,admission:new Promise(resolve=>{resolveAdmission=resolve})};
          job=operation;
          try{
            let preparing;
            try{preparing=manager.prepare(next.source)}
            finally{
              // The built-in manager reserves synchronously. A reentrant
              // cancellation may already have relinquished plugin ownership.
              let id=null;
              try{
                id=manager.preparationId;
                if(ownedRevision===operation.revision)ownedId=id;
              }finally{
                resolveAdmission(id);operation.admission=null;
              }
            }
            const prepared=await preparing;
            if(active&&job===operation&&observedRevision===operation.revision&&ownedRevision===operation.revision){
              if(prepared&&!ownsSlot()){forgetSlot();return}
              phase=prepared?'prepared':'skipped';
              if(!prepared){ownedRevision=null;ownedId=null}
              if(prepared){
                try{Promise.resolve(onPrepared(context)).catch(report)}catch(error){report(error)}
              }
            }
          }catch(error){
            if(active&&job===operation&&observedRevision===operation.revision&&ownedRevision===operation.revision){
              ownedRevision=null;ownedId=null;phase='failed';report(error);
            }else if(error?.name!=='AbortError'&&error instanceof AggregateError)report(error);
          }finally{
            if(job===operation){job=null;if(active)refresh()}
          }
        }catch(error){
          // A failed observation is owned by its selection and coordinate
          // mapping, just like a successful one. Never consume a new
          // mapping's attempt budget because an obsolete read rejected.
          if(!dirty&&canAdmit()&&same()){
            let failure=error;
            try{
              if(coordinates!==undefined&&resolveContentCoordinates(player,coordinates)!==mapping)return;
            }catch(mappingError){failure=mappingError}
            if(!dirty&&canAdmit()&&same()){
              attemptedRevision=token.revision;phase='failed';report(failure);
            }
          }
        }
        finally{if(readToken===token){readToken=null;if(dirty&&active)refresh()}}
      })();
    }catch(error){report(error)}
  }
  const plugin=Object.freeze({
    id:'video.preload',
    setup({player:owner,onCleanup}){
      if(owner!==player)throw new TypeError('Preload belongs to a different player');
      if(active||disposed)throw new Error('Preload cannot be reinstalled');
      if(manager.preparationReserved)throw new Error('Preload requires an empty preparation slot');
      selection=playlist.getState();active=true;
      onCleanup(()=>{active=false;disposed=true;invalidate();void clear().catch(report)});
      onCleanup(playlist.subscribe(value=>{
        if(selection.revision!==value.revision||selection.currentIndex!==value.currentIndex||
          selection.pendingIndex!==value.pendingIndex||selection.currentSourceRevision!==value.currentSourceRevision)invalidate();
        selection=value;refresh();
      }));
      onCleanup(player.subscribe(refresh));
      refresh();
    }
  });
  return Object.freeze({plugin,getState,refresh,cancel});
}
