/**
 * Use as the ad controller's onContentEnded callback instead of a separate
 * auto-advance observer. The caller routes playback through the ad controller.
 */
export function createAdPlaylistCompletion(player,playlist,play){
  if(!player||typeof player.getState!=='function'||!playlist||typeof playlist.getState!=='function'||typeof playlist.next!=='function'||typeof play!=='function')throw new TypeError('Expected a player, playlist and coordinated play command');
  return async ({sourceRevision,signal})=>{
    if(signal.aborted||player.destroyed||player.sourceLoading||player.sourceRevision!==sourceRevision)return;
    const before=playlist.getState();
    if(before.currentIndex===null||before.pendingIndex!==null||!before.canNext)return;
    const index=(before.currentIndex+1)%before.items.length;
    const expected=before.items[index].id;
    const accepted=await playlist.next({expectedRevision:before.revision,play:false});
    // A source change performed by this command invalidates the old end signal.
    // Revalidate the accepted selection instead of relying on that signal.
    if(player.destroyed||player.sourceLoading||player.sourceRevision!==sourceRevision+1)return;
    const current=playlist.getState();
    if(accepted.revision!==before.revision+1||current.revision!==accepted.revision||
      accepted.current?.id!==expected||current.current?.id!==expected||current.pendingIndex!==null)return;
    await play();
  };
}
