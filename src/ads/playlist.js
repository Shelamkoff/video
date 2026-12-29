/**
 * Use as the ad controller's onContentEnded callback instead of a separate
 * auto-advance observer. The caller routes playback through the ad controller.
 */
export function createAdPlaylistCompletion(player,playlist,play,{beforeNext}={}){
  if(!player||typeof player.getState!=='function'||typeof player.subscribe!=='function'||!playlist||typeof playlist.getState!=='function'||typeof playlist.next!=='function'||typeof play!=='function'||(beforeNext!==undefined&&typeof beforeNext!=='function'))throw new TypeError('Expected a player, playlist and coordinated play command');
  return async ({sourceRevision,signal})=>{
    if(signal.aborted||player.destroyed||player.sourceLoading||player.sourceRevision!==sourceRevision)return;
    const before=playlist.getState();
    if(before.currentIndex===null||before.pendingIndex!==null||!before.canNext||before.currentSourceRevision!==sourceRevision)return;
    const index=(before.currentIndex+1)%before.items.length;
    const next=before.items[index],expected=next.id;
    const valid=()=>{
      if(signal.aborted||player.destroyed||player.sourceLoading||player.sourceRevision!==sourceRevision)return false;
      const current=playlist.getState();
      return current.revision===before.revision&&current.current?.id===before.current?.id&&
        current.currentSourceRevision===sourceRevision&&current.pendingIndex===null;
    };
    if(beforeNext){
      const proceed=await beforeNext(Object.freeze({sourceRevision,signal,current:before.current,next}));
      if(typeof proceed!=='boolean')throw new TypeError('Next-item decision must be boolean');
      if(!proceed||!valid())return;
    }
    // Even the no-countdown path must not navigate after a replay or seek.
    // A same-source notification can supersede an asynchronous ended sample.
    // Observe only while checking it, then release before our own navigation.
    let dirty=false,state,cancel;
    const cancelled=new Promise(resolve=>{cancel=()=>resolve(null)});
    const unsubscribe=player.subscribe(()=>{
      dirty=true;
      if(player.destroyed||player.sourceLoading||player.sourceRevision!==sourceRevision)cancel();
    });
    try{
      signal.addEventListener('abort',cancel,{once:true});
      do{
        if(!valid())return;
        dirty=false;
        state=await Promise.race([player.getState(),cancelled]);
        if(state===null||!valid())return;
      }while(dirty);
    }finally{
      signal.removeEventListener('abort',cancel);
      cancel();
      unsubscribe();
    }
    if(!valid()||state.ended!==true||state.loading===true||state.live===true||state.seeking===true)return;
    const accepted=await playlist.next({expectedRevision:before.revision,expectedSourceRevision:sourceRevision,play:false,signal});
    // A source change performed by this command invalidates the old end signal.
    // Revalidate the accepted selection instead of relying on that signal.
    if(player.destroyed||player.sourceLoading||player.sourceRevision!==sourceRevision+1)return;
    const current=playlist.getState();
    if(accepted.revision!==before.revision+1||current.revision!==accepted.revision||
      accepted.current?.id!==expected||current.current?.id!==expected||current.pendingIndex!==null||
      current.currentSourceRevision!==player.sourceRevision)return;
    await play();
  };
}
