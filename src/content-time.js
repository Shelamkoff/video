// Shared optional coordinate boundary for content-aware commands.
// Undefined means ordinary media; null means explicitly unavailable metadata.
export function resolveContentCoordinates(player,resolve){
  if(resolve===undefined)return undefined;
  const revision=player.sourceRevision,value=resolve(revision);
  if(value===null)return null;
  if(!value||value.player!==player||typeof value.project!=='function'||typeof value.resolveSeek!=='function')throw new TypeError('Invalid content coordinate mapping');
  return value.sourceRevision===revision&&player.sourceRevision===revision?value:null;
}

export function projectContentState(raw,coordinates){
  return coordinates===undefined?raw:coordinates===null?null:coordinates.project(raw);
}

/** Resolve an authorized content seek against a fresh raw observation. */
export async function planContentSeek(player,coordinates,seconds,valid,accept,allowEnd=false,execute=false){
  const revision=player.sourceRevision;
  let timeline=null,raw,observedTimeline=false;
  // A routed provider may gain or lose an optional timeline in the same
  // source revision. Requalify a newly available range once, with a new raw
  // observation; do not loop or replay content seek authorization.
  for(let attempt=0;attempt<2;attempt++){
    if(!valid())return null;
    const supportsTimeline=player.capabilities.timeline;
    if(!valid())return null;
    timeline=null;
    if(supportsTimeline){
      observedTimeline=true;
      try{timeline=await player.getTimeline()}
      catch(error){
        if(!valid())return null;
        if(player.capabilities.timeline)throw error;
      }
      if(!valid())return null;
      if(!player.capabilities.timeline)timeline=null;
      if(!valid())return null;
    }
    raw=await player.getState();
    if(!valid())return null;
    const hasTimeline=player.capabilities.timeline;
    if(!valid())return null;
    if(!hasTimeline){timeline=null;break}
    observedTimeline=true;
    if(timeline!==null)break;
    if(attempt===1)return null;
  }
  const state=projectContentState(raw,coordinates);
  if(!state||!accept(state))return null;
  // Projection can synchronously revoke ownership before seek authorization.
  if(coordinates!==undefined&&!valid())return null;
  const target=coordinates===undefined?seconds:coordinates?.resolveSeek(seconds,raw)??null;
  const sameSource=()=>player.sourceRevision===revision&&!player.destroyed&&!player.sourceLoading;
  if(target===null||!sameSource())return null;
  if(!Number.isFinite(target)||target<0||!Number.isFinite(raw.duration)||target>raw.duration||(!allowEnd&&target===raw.duration))return null;
  // Projection, acceptance and authorization can themselves invoke host
  // code. Confirm the plan once, checking both capability and source
  // identity across that final synchronous ownership decision.
  const hasTimeline=player.capabilities.timeline;
  if(!valid()||hasTimeline!==player.capabilities.timeline||!sameSource())return null;
  if(hasTimeline&&!timeline)return null;
  if(!hasTimeline){
    if(observedTimeline&&state.live!==false)return null; // Only confirmed VOD may fall back after withdrawal.
    timeline=null;
  }
  if(timeline&&!timeline.seekable.some(([start,end])=>target>=start&&(target<end||allowEnd&&target===end&&target===raw.duration)))return null;
  if(execute){await player.seek(target);if(!valid())return null}
  return target;
}
