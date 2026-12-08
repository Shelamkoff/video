/**
 * A resume session owns one logical media key and one player source revision.
 * Create a new session after changing sources. Storage is synchronous (e.g.
 * localStorage); no storage access is performed until an explicit operation.
 */
export function createVideoResume(player, {
  key, storage, minPosition = 5, endThreshold = 10, intervalSeconds = 5,
  onError = error => console.error(error)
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
  const revision = player.sourceRevision;
  const storageKey = 'video.resume.v1:' + key;
  const current = () => !player.destroyed && player.sourceRevision === revision;
  let observationSequence=0,lastWrite=0,restoreSequence=0;
  const validDuration = state => state.live !== true && state.loading !== true && Number.isFinite(state.duration) && state.duration > 0;
  const validPosition = (seconds,duration) => Number.isFinite(seconds) && seconds >= minPosition && seconds > 0 && seconds < duration && duration-seconds > endThreshold;

  function persist(state, sequence) {
    if (!current() || sequence<=lastWrite || !validDuration(state)) return null;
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
    const sequence=++observationSequence;
    const state=await player.getState();
    return persist(state,sequence);
  }

  async function restore() {
    if (!current()) return null;
    const ticket=++restoreSequence,write=lastWrite;
    const restorable=()=>current()&&ticket===restoreSequence&&write===lastWrite;
    const raw=storage.getItem(storageKey);
    if (typeof raw !== 'string' || !/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw)) return null;
    const time=Number(raw);
    const state=await player.getState();
    if (!restorable() || !validDuration(state) || !validPosition(time,state.duration)) return null;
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
            const sequence=++observationSequence;
            const state=await player.getState();
            if(!active||!current())break;
            if(!validDuration(state))continue;
            const ended=state.ended===true;
            const paused=state.paused===true;
            const time=state.currentTime;
            const shouldSave=ended&&!previousEnded || paused&&previousPaused===false ||
              Number.isFinite(time)&&(previousTime===null||Math.abs(time-previousTime)>=intervalSeconds);
            previousPaused=paused;previousEnded=ended;
            if(shouldSave){
              persist(state,sequence);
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
