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
  if(!valid())return null;
  const timeline=player.capabilities.timeline?await player.getTimeline():null;
  if(!valid())return null;
  const raw=await player.getState();
  if(!valid())return null;
  const state=projectContentState(raw,coordinates);
  if(!state||!accept(state))return null;
  // Projection can synchronously revoke ownership before seek authorization.
  if(coordinates!==undefined&&!valid())return null;
  const target=coordinates===undefined?seconds:coordinates?.resolveSeek(seconds,raw)??null;
  if(!valid()||target===null)return null;
  if(!Number.isFinite(target)||target<0||!Number.isFinite(raw.duration)||target>raw.duration||(!allowEnd&&target===raw.duration))return null;
  if(timeline&&!timeline.seekable.some(([start,end])=>target>=start&&(target<end||allowEnd&&target===end&&target===raw.duration)))return null;
  if(execute){await player.seek(target);if(!valid())return null}
  return target;
}
