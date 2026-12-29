import {createErrorChannel} from '../error-channel.js';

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
  const report=error=>{
    try{
      const result=onError(error);
      if(result&&typeof result.then==='function')Promise.resolve(result).catch(()=>{});
    }catch{/* Observer errors do not own playback. */}
  };
  const publish=()=>{
    try{
      const result=onSnapshot(snapshot());
      if(result&&typeof result.then==='function')Promise.resolve(result).catch(report);
    }catch(error){report(error)}
  };
  function observe(state,time){
    if(!Number.isFinite(time))throw new TypeError('Analytics clock must return finite milliseconds');
    const phase=phaseOf(state);
    if(previous&&previous.time!==null){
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
      let active=true,readToken=null,dirty=false;
      let observedRevision=player.sourceRevision;
      resetIfChanged();
      previous=null;
      onCleanup(()=>{active=false;readToken=null;dirty=false;previous=null});
      function playbackError(error){
        if(!active)return;
        resetIfChanged();
        if(error.fatal===true)metrics.fatalErrors++;
        else if(error.fatal===false)metrics.recoverableErrors++;
        else metrics.unknownErrors++;
        publish();
      }
      const errorChannel=createErrorChannel(player,playbackError);
      let monitorReady=false;
      onCleanup(errorChannel.dispose);
      async function refresh(){
        if(!active)return;
        if(monitorReady)try{errorChannel.sync()}catch(error){report(error)}
        if(!active)return;
        if(observedRevision!==player.sourceRevision){
          observedRevision=player.sourceRevision;
          readToken=null;
          resetIfChanged();
        }
        dirty=true;
        if(readToken)return;
        const token={};
        const revision=observedRevision;
        readToken=token;
        dirty=false;
        const current=()=>active&&readToken===token&&revision===player.sourceRevision;
        try{
          const state=await player.getState();
          if(!current())return;
          const time=now();
          // Host clocks can synchronously switch sources or remove the plugin.
          if(current())observe(state,time);
        }catch(error){
          if(current()){
            // A failed observation breaks temporal continuity, not the last
            // confirmed phase. Do not invent elapsed time or a new episode.
            if(previous)previous.time=null;
            report(error);
          }
        }
        finally{
          if(readToken===token){
            readToken=null;
            if(active&&(dirty||revision!==player.sourceRevision))void refresh();
          }
        }
      }
      onCleanup(player.subscribe(()=>{void refresh()}));
      errorChannel.sync();
      monitorReady=true;
      void refresh();
    }
  });
  return Object.freeze({getMetrics:snapshot,plugin});
}
