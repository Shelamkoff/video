import {resolveContentCoordinates,projectContentState,planContentSeek} from './content-time.js';

/**
 * A resume session owns one logical media key and one player source revision.
 * Create a new session after changing sources. Storage is synchronous (e.g.
 * localStorage); no storage access is performed until an explicit operation.
 */
export function createVideoResume(player, {
  key, storage, minPosition = 5, endThreshold = 10, intervalSeconds = 5,
  onError = error => console.error(error),coordinates
}) {
  if (!player?.capabilities?.seek) throw new TypeError('Resume requires a seek-capable player');
  if (typeof key !== 'string' || !key.trim()) throw new TypeError('Resume key must be nonempty');
  for (const name of ['getItem','setItem','removeItem']) {
    if (typeof storage?.[name] !== 'function') throw new TypeError('Resume storage must implement '+name+'()');
  }
  for (const [name,value] of Object.entries({minPosition,endThreshold,intervalSeconds})) {
    if (!Number.isFinite(value) || value < 0 || (name === 'intervalSeconds' && value === 0)) throw new RangeError('Invalid '+name);
  }
  if (typeof onError !== 'function') throw new TypeError('onError must be a function');
  if(coordinates!==undefined&&typeof coordinates!=='function')throw new TypeError('Expected content coordinate resolver');
  const revision = player.sourceRevision;
  const storageKey = 'video.resume.v1:' + key;
  const current = () => !player.destroyed && player.sourceRevision === revision;
  let observationSequence=0,lastWrite=0,restoreSequence=0;
  const validDuration = state => !!state && state.live !== true && state.loading !== true && Number.isFinite(state.duration) && state.duration > 0;
  const validPosition = (seconds,duration) => Number.isFinite(seconds) && seconds >= minPosition && seconds > 0 && seconds < duration && duration-seconds > endThreshold;

  const capture=()=>resolveContentCoordinates(player,coordinates);
  const validMapping=mapping=>current()&&capture()===mapping;

  function persist(state, sequence,mapping) {
    if (!validMapping(mapping) || sequence<=lastWrite || !validDuration(state)) return null;
    if (state.ended === true || (Number.isFinite(state.currentTime) && state.duration-state.currentTime <= endThreshold)) {
      storage.removeItem(storageKey);
      lastWrite=sequence;
      return null;
    }
    const time=state.currentTime;
    if (!validPosition(time,state.duration)) return null;
    storage.setItem(storageKey, String(time));
    lastWrite=sequence;
    return time;
  }

  async function save() {
    if (!current()) return null;
    const mapping=capture();if(mapping===null)return null;
    const sequence=++observationSequence;
    const state=projectContentState(await player.getState(),mapping);
    return persist(state,sequence,mapping);
  }

  async function restore() {
    if (!current()) return null;
    const mapping=capture();if(mapping===null)return null;
    const ticket=++restoreSequence,write=lastWrite;
    const restorable=()=>validMapping(mapping)&&ticket===restoreSequence&&write===lastWrite;
    const raw=storage.getItem(storageKey);
    if (typeof raw !== 'string' || !/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw)) return null;
    const time=Number(raw);
    const state=projectContentState(await player.getState(),mapping);
    if (!restorable() || !validDuration(state) || !validPosition(time,state.duration)) return null;
    if(mapping!==undefined){
      if(state.paused!==true||state.ended===true)return null;
      const target=await planContentSeek(player,mapping,time,restorable,
        fresh=>validDuration(fresh)&&fresh.paused===true&&fresh.ended!==true&&validPosition(time,fresh.duration),false,true);
      return target!==null&&restorable()?time:null;
    }
    if (player.capabilities.timeline) {
      const timeline=await player.getTimeline();
      if (!restorable() || !timeline.seekable.some(([start,end])=>time>=start&&time<end)) return null;
    }
    if (!restorable()) return null;
    await player.seek(time);
    return restorable()?time:null;
  }

  const plugin=Object.freeze({
    id:'video.resume-position',
    setup({player: owner,onCleanup}){
      if (owner!==player) throw new TypeError('Resume plugin belongs to a different player');
      if (!current()) throw new Error('Resume session source has changed');
      let active=true, running=false, dirty=false;
      let previousTime=null, previousPaused=null, previousEnded=false;
      const report=error=>{
        if(active&&current()){
          try{onError(error)}catch{/* Error observers must not break playback. */}
        }
      };
      async function refresh(){
        if(!active||!current())return;
        dirty=true;
        if(running)return;
        running=true;
        try{
          while(active&&current()&&dirty){
            dirty=false;
            const mapping=capture();if(mapping===null)continue;
            const sequence=++observationSequence;
            const state=projectContentState(await player.getState(),mapping);
            if(!active||!current())break;
            if(!validMapping(mapping)||!validDuration(state))continue;
            const ended=state.ended===true;
            const paused=state.paused===true;
            const time=state.currentTime;
            const shouldSave=ended&&!previousEnded || paused&&previousPaused===false ||
              Number.isFinite(time)&&(previousTime===null||Math.abs(time-previousTime)>=intervalSeconds);
            previousPaused=paused;previousEnded=ended;
            if(shouldSave){
              persist(state,sequence,mapping);
              if(Number.isFinite(time))previousTime=time;
            }
          }
        }catch(error){report(error)}
        finally{running=false;if(active&&current()&&dirty)void refresh()}
      }
      onCleanup(player.subscribe(()=>{void refresh()}));
      onCleanup(()=>{active=false;dirty=false});
    }
  });
  return Object.freeze({save,restore,clear(){
    // Invalidate outstanding storage observations before invoking storage.
    lastWrite=++observationSequence;
    restoreSequence++;
    storage.removeItem(storageKey);
  },plugin});
}
