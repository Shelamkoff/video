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
  let observationSequence=0,lastWrite=0,restoreSequence=0,lastWriteWasClear=false;
  const validDuration = state => !!state && state.live !== true && state.loading !== true && Number.isFinite(state.duration) && state.duration > 0;
  const validPosition = (seconds,duration) => Number.isFinite(seconds) && seconds >= minPosition && seconds > 0 && seconds < duration && duration-seconds > endThreshold;

  const completed = state => state.ended === true || (Number.isFinite(state.currentTime) && state.duration-state.currentTime <= endThreshold);

  const capture=()=>resolveContentCoordinates(player,coordinates);
  const validMapping=mapping=>current()&&capture()===mapping&&current();

  function persist(state, sequence,mapping,valid=()=>validMapping(mapping)) {
    if (!valid() || sequence<=lastWrite || !validDuration(state)) return null;
    if (completed(state)) {
      storage.removeItem(storageKey);
      lastWrite=sequence;lastWriteWasClear=true;
      return null;
    }
    const time=state.currentTime;
    if (!validPosition(time,state.duration)) return null;
    storage.setItem(storageKey, String(time));
    lastWrite=sequence;lastWriteWasClear=false;
    return time;
  }

  async function save() {
    if (!current()) return null;
    const mapping=capture();if(mapping===null||!current())return null;
    const sequence=++observationSequence,raw=await player.getState();
    if(mapping!==undefined&&(!validMapping(mapping)||sequence<=lastWrite))return null;
    const state=projectContentState(raw,mapping);
    return persist(state,sequence,mapping);
  }

  async function restore() {
    if (!current()) return null;
    const mapping=capture();if(mapping===null||!current())return null;
    const ticket=++restoreSequence,write=lastWrite;
    const restorable=()=>validMapping(mapping)&&ticket===restoreSequence&&write===lastWrite;
    const raw=storage.getItem(storageKey);
    if (typeof raw !== 'string' || !/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw)) return null;
    const time=Number(raw);
    if(mapping!==undefined&&!restorable())return null;
    const observed=await player.getState();
    if(mapping!==undefined&&!restorable())return null;
    const state=projectContentState(observed,mapping);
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
      const fresh=await player.getState();
      if (!restorable() || !validDuration(fresh) || !validPosition(time,fresh.duration)) return null;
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
      let active=true,readToken=null,dirty=false,sampling=false,observedMapping;
      let previousTime=null, previousPaused=null, previousEnded=false;
      const report=error=>{
        if(active&&current()){
          try{Promise.resolve(onError(error)).catch(()=>{})}catch{/* Error observers must not break playback. */}
        }
      };
      function sampleMapping(){
        sampling=true;
        try{return capture()}finally{sampling=false}
      }
      function refresh(){
        if(!active||!current()){readToken=null;return}
        dirty=true;
        if(sampling||readToken&&coordinates===undefined)return;
        let mapping;
        try{mapping=sampleMapping()}catch(error){report(error);return}
        if(!active||!current())return;
        if(observedMapping!==mapping){
          readToken=null;observedMapping=mapping;
          // Previous positions are relative to the old mapping; compare
          // throttling thresholds only within one authoritative instance.
          previousTime=null;previousPaused=null;previousEnded=false;
        }
        if(mapping===null){dirty=false;return}
        if(readToken)return;
        const token={mapping};readToken=token;dirty=false;
        const alive=()=>active&&readToken===token&&current();
        const valid=()=>alive()&&sampleMapping()===mapping&&alive();
        const sequence=++observationSequence;
        void (async()=>{
          try{
            const raw=await player.getState();
            if(!valid())return;
            const state=projectContentState(raw,mapping);
            if(!valid()||!validDuration(state))return;
            const ended=state.ended===true;
            const paused=state.paused===true;
            const time=state.currentTime;
            // A small seek can switch between clearing and saving a position.
            const complete=completed(state);
            const shouldSave=complete!==lastWriteWasClear || ended&&!previousEnded || paused&&previousPaused===false ||
              Number.isFinite(time)&&(previousTime===null||Math.abs(time-previousTime)>=intervalSeconds);
            previousPaused=paused;previousEnded=ended;
            if(shouldSave){
              persist(state,sequence,mapping,valid);
              if(alive()&&sequence===lastWrite)previousTime=Number.isFinite(time)?time:null;
            }
          }catch(error){
            if(alive()){
              try{if(valid())report(error)}catch(mappingError){if(alive())report(mappingError)}
            }
          }finally{
            if(readToken===token){readToken=null;if(active&&current()&&dirty)refresh()}
          }
        })();
      }
      onCleanup(()=>{active=false;readToken=null;dirty=false});
      onCleanup(player.subscribe(refresh));
    }
  });
  return Object.freeze({save,restore,clear(){
    // Invalidate outstanding storage observations before invoking storage.
    lastWrite=++observationSequence;
    restoreSequence++;
    storage.removeItem(storageKey);
  },plugin});
}
