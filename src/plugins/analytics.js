function phaseOf(state) {
  if(state.ended===true)return 'ended';
  if(state.seeking===true)return 'seeking';
  if(state.loading===true)return 'loading';
  if(state.buffering===true)return 'buffering';
  if(state.paused===false)return 'playing';
  if(state.paused===true)return 'paused';
  return 'unknown';
}

function initial(revision) {
  return {sourceRevision:revision,samples:0,phase:'unknown',lastPosition:null,
    observedPlayingSeconds:0,observedBufferingSeconds:0,observedLoadingSeconds:0,
    playingTransitions:0,bufferingEpisodes:0,seekingEpisodes:0,endedTransitions:0,
    fatalErrors:0,recoverableErrors:0,unknownErrors:0};
}

/**
 * Local observation metrics. Time is attributed to the preceding observed
 * phase, with long or backward clock gaps deliberately excluded.
 */
export function createVideoAnalytics(player,{now=()=>performance.now(),maxGapMs=2000,onSnapshot=()=>{},onError=error=>console.error(error)}={}) {
  if(!player||typeof player.getState!=='function')throw new TypeError('Expected a video player');
  if(!Number.isFinite(maxGapMs)||maxGapMs<=0)throw new RangeError('maxGapMs must be positive and finite');
  for(const fn of [now,onSnapshot,onError])if(typeof fn!=='function')throw new TypeError('Analytics callbacks must be functions');
  let metrics=initial(player.sourceRevision);
  let previous=null;
  function resetIfChanged(){
    if(metrics.sourceRevision!==player.sourceRevision){
      metrics=initial(player.sourceRevision);
      previous=null;
    }
  }
  function snapshot(){resetIfChanged();return Object.freeze({...metrics})}
  const report=error=>{try{onError(error)}catch{/* Observer errors do not own playback. */}};
  const publish=()=>{try{onSnapshot(snapshot())}catch(error){report(error)}};
  function observe(state,time){
    if(!Number.isFinite(time))throw new TypeError('Analytics clock must return finite milliseconds');
    const phase=phaseOf(state);
    if(previous){
      const elapsed=time-previous.time;
      if(elapsed>=0&&elapsed<=maxGapMs){
        const seconds=elapsed/1000;
        if(previous.phase==='playing')metrics.observedPlayingSeconds+=seconds;
        if(previous.phase==='buffering')metrics.observedBufferingSeconds+=seconds;
        if(previous.phase==='loading')metrics.observedLoadingSeconds+=seconds;
      }
    }
    if(!previous||previous.phase!==phase){
      if(phase==='playing')metrics.playingTransitions++;
      if(phase==='buffering')metrics.bufferingEpisodes++;
      if(phase==='seeking')metrics.seekingEpisodes++;
      if(phase==='ended')metrics.endedTransitions++;
    }
    previous={phase,time};
    metrics.samples++;
    metrics.phase=phase;
    metrics.lastPosition=Number.isFinite(state.currentTime)?state.currentTime:null;
    publish();
  }
  const plugin=Object.freeze({
    id:'video.analytics',
    setup({player:owner,onCleanup}){
      if(owner!==player)throw new TypeError('Analytics belongs to a different player');
      let active=true,running=false,dirty=false;
      resetIfChanged();
      previous=null;
      onCleanup(()=>{active=false;dirty=false;previous=null});
      async function refresh(){
        if(!active)return;
        dirty=true;
        if(running)return;
        running=true;
        try{
          while(active&&dirty){
            dirty=false;
            resetIfChanged();
            const revision=player.sourceRevision;
            try{
              const state=await player.getState();
              if(!active)break;
              if(revision!==player.sourceRevision){resetIfChanged();dirty=true;continue}
              observe(state,now());
            }catch(error){if(active&&revision===player.sourceRevision)report(error)}
          }
        }finally{running=false;if(active&&dirty)void refresh()}
      }
      onCleanup(player.subscribe(()=>{void refresh()}));
      if(player.capabilities.errors)onCleanup(player.subscribeErrors(error=>{
        if(!active)return;
        resetIfChanged();
        if(error.fatal===true)metrics.fatalErrors++;
        else if(error.fatal===false)metrics.recoverableErrors++;
        else metrics.unknownErrors++;
        publish();
      }));
      void refresh();
    }
  });
  return Object.freeze({getMetrics:snapshot,plugin});
}
