import {createErrorChannel} from '../error-channel.js';

function initial(player){
  return {
    contentRevision:player.contentRevision,sourceRevision:player.sourceRevision,
    phase:'unknown',samples:0,lastPosition:null,startupSeconds:null,transportReloads:0,
    observedPlayingSeconds:0,observedStartupBufferingSeconds:0,observedRebufferingSeconds:0,
    observedLoadingSeconds:0,rebufferingEpisodes:0,renditionSwitches:0,
    observedTotalFrames:null,observedDroppedFrames:null,
    fatalErrors:0,recoverableErrors:0,unknownErrors:0,diagnostics:null
  };
}
function phaseOf(state,progressed){
  if(state.ended===true)return 'ended';
  if(state.seeking===true)return 'seeking';
  if(state.loading===true)return 'loading';
  if(state.paused===true)return 'paused';
  if(state.paused!==false)return 'unknown';
  if(state.buffering===true)return progressed?'rebuffering':'startup-buffering';
  return 'playing';
}
function ratio(part,total){return total>0?part/total:null}
function position(value){return Number.isFinite(value)&&value>=0?value:null}

/** Local, bounded sampled QoE observations for one logical content generation. */
export function createVideoQoE(player,{
  now=()=>performance.now(),maxGapMs=2000,diagnosticIntervalMs=500,
  blocked=()=>false,onSnapshot=()=>{},onError=error=>console.error(error)
}={}){
  if(!player||typeof player.getState!=='function'||typeof player.subscribe!=='function')throw new TypeError('Expected a video player');
  if(!Number.isFinite(maxGapMs)||maxGapMs<=0)throw new RangeError('QoE maximum gap must be positive and finite');
  if(!Number.isFinite(diagnosticIntervalMs)||diagnosticIntervalMs<0)throw new RangeError('QoE diagnostic interval must be nonnegative and finite');
  if([now,blocked,onSnapshot,onError].some(fn=>typeof fn!=='function'))throw new TypeError('Expected QoE callbacks');
  let metrics=initial(player),active=false,disposed=false,gate=null,epoch=0,marking=false;
  let previous=null,progressed=false,startup=null,stateRead=null,stateDirty=false;
  let diagnosticRead=null,lastDiagnosticRequest=null,diagnosticBaseline=null,errorChannel=null,diagnosticProbe=0;
  function clock(){
    const time=now();
    if(!Number.isFinite(time))throw new TypeError('QoE clock must return finite milliseconds');
    return time;
  }
  function report(error){try{Promise.resolve(onError(error)).catch(()=>{})}catch{/* Observers cannot own playback. */}}
  function snapshot(){
    return Object.freeze({...metrics,
      rebufferRatio:ratio(metrics.observedRebufferingSeconds,metrics.observedPlayingSeconds+metrics.observedRebufferingSeconds),
      droppedFrameRatio:ratio(metrics.observedDroppedFrames,metrics.observedTotalFrames)
    });
  }
  function publish(){try{Promise.resolve(onSnapshot(snapshot())).catch(report)}catch(error){report(error)}}
  function invalidate(){
    epoch++;stateRead=null;stateDirty=false;diagnosticRead=null;lastDiagnosticRequest=null;diagnosticBaseline=null;
    previous=null;startup=null;metrics.diagnostics=null;metrics.lastPosition=null;
  }
  function sync(){
    let changed=false;
    if(metrics.contentRevision!==player.contentRevision){
      metrics=initial(player);progressed=false;invalidate();changed=true;
    }else if(metrics.sourceRevision!==player.sourceRevision){
      metrics.transportReloads+=player.sourceRevision-metrics.sourceRevision;
      metrics.sourceRevision=player.sourceRevision;
      metrics.phase='unknown';progressed=false;invalidate();changed=true;
    }
    const beforeGate=ticket();
    const nextGate=!!blocked();
    // The host may synchronously replace content, change the gate or remove
    // this plugin. The returned gate belongs only to the sampled epoch.
    if(!alive(beforeGate))return false;
    if(gate!==nextGate){
      gate=nextGate;invalidate();metrics.phase=gate?'blocked':'unknown';changed=true;
    }
    if(gate)metrics.phase='blocked';
    const committed=ticket();
    if(changed)publish();
    return alive(committed);
  }
  const alive=token=>active&&!player.destroyed&&token.epoch===epoch&&
    token.sourceRevision===player.sourceRevision&&token.contentRevision===player.contentRevision;
  const current=token=>alive(token)&&!blocked()&&alive(token);
  function ticket(){return {epoch,sourceRevision:metrics.sourceRevision,contentRevision:metrics.contentRevision}}
  function usableGap(start,end){return end>=start&&end-start<=maxGapMs}
  function observeState(state,time){
    const value=position(state.currentTime);
    const previousPhase=previous?.phase;
    const continuous=previous&&previous.time!==null&&usableGap(previous.time,time);
    const observedPhase=phaseOf(state,progressed);
    // A seek or a loading interval cannot establish forward playback progress.
    if(observedPhase==='seeking'||observedPhase==='ended'){startup=null}
    // Startup latency may span a long load, but not a discontinuous clock.
    if(startup&&(time<startup.time||previous?.time!=null&&time<previous.time))startup=null;
    if(observedPhase==='playing'&&value!==null){
      if(continuous&&previousPhase==='playing'&&previous.position!==null&&value>previous.position)progressed=true;
      if(startup){
        if(startup.position===null)startup.position=value;
        else if(value>startup.position){
          metrics.startupSeconds=(time-startup.time)/1000;startup=null;progressed=true;
        }
      }
    }
    const phase=phaseOf(state,progressed);
    if(continuous){
      const seconds=(time-previous.time)/1000;
      switch(previousPhase){
        case 'playing':metrics.observedPlayingSeconds+=seconds;break;
        case 'startup-buffering':metrics.observedStartupBufferingSeconds+=seconds;break;
        case 'rebuffering':metrics.observedRebufferingSeconds+=seconds;break;
        case 'loading':metrics.observedLoadingSeconds+=seconds;break;
      }
    }
    if(phase==='rebuffering'&&previousPhase!=='rebuffering')metrics.rebufferingEpisodes++;
    metrics.phase=phase;metrics.samples++;metrics.lastPosition=value;
    previous={phase,time,position:value};
    if(phase==='loading'||phase==='seeking'||phase==='unknown'){
      diagnosticRead=null;lastDiagnosticRequest=null;diagnosticBaseline=null;metrics.diagnostics=null;
    }
  }
  function observeDiagnostics(value,time){
    const before=diagnosticBaseline;
    if(before&&usableGap(before.time,time)){
      const old=before.value;
      if(old.renditionId!==null&&value.renditionId!==null&&old.renditionId!==value.renditionId)metrics.renditionSwitches++;
      if(old.totalVideoFrames!==null&&value.totalVideoFrames!==null&&old.droppedVideoFrames!==null&&value.droppedVideoFrames!==null){
        const frames=value.totalVideoFrames-old.totalVideoFrames,dropped=value.droppedVideoFrames-old.droppedVideoFrames;
        if(frames>=0&&dropped>=0&&dropped<=frames){
          metrics.observedTotalFrames=(metrics.observedTotalFrames??0)+frames;
          metrics.observedDroppedFrames=(metrics.observedDroppedFrames??0)+dropped;
        }
      }
    }
    diagnosticBaseline={time,value};
    metrics.diagnostics=value;
  }
  function publishDiagnosticInvalidation(){
    const changed=metrics.diagnostics!==null;
    metrics.diagnostics=null;
    if(changed)publish();
  }
  function syncDiagnosticSupport(){
    const ownership=ticket(),read=diagnosticRead,probe=++diagnosticProbe;
    const latest=()=>alive(ownership)&&diagnosticRead===read&&diagnosticProbe===probe;
    let supported;
    try{supported=player.capabilities.diagnostics}catch(error){
      if(latest()){
        diagnosticRead=null;lastDiagnosticRequest=null;diagnosticBaseline=null;
        publishDiagnosticInvalidation();report(error);
      }
      return false;
    }
    if(!latest())return false;
    if(!supported){
      diagnosticRead=null;lastDiagnosticRequest=null;diagnosticBaseline=null;
      publishDiagnosticInvalidation();
    }
    return supported;
  }
  function refreshDiagnostics(time){
    if(!syncDiagnosticSupport())return;
    if(diagnosticRead||lastDiagnosticRequest!==null&&time>=lastDiagnosticRequest&&time-lastDiagnosticRequest<diagnosticIntervalMs)return;
    const token=ticket();diagnosticRead=token;lastDiagnosticRequest=time;
    void (async()=>{
      try{
        const value=await player.getPlaybackDiagnostics();
        if(diagnosticRead!==token||!current(token)||player.sourceLoading)return;
        if(!syncDiagnosticSupport())return;
        const observedAt=clock();
        if(diagnosticRead!==token||!current(token)||player.sourceLoading)return;
        if(!syncDiagnosticSupport())return;
        observeDiagnostics(value,observedAt);publish();
      }catch(error){if(diagnosticRead===token&&alive(token)&&syncDiagnosticSupport()){diagnosticBaseline=null;publishDiagnosticInvalidation();report(error)}}
      finally{if(diagnosticRead===token)diagnosticRead=null}
    })();
  }
  function refresh(){
    if(!active)return;
    try{errorChannel?.sync()}catch(error){report(error)}
    if(!active)return;
    try{if(!sync())return}catch(error){report(error);return}
    if(!active||gate)return;
    // Capability withdrawal must retire diagnostic observations even when an
    // unrelated provider state read is still pending.
    if(diagnosticRead||lastDiagnosticRequest!==null){
      const ownership=ticket();
      syncDiagnosticSupport();
      if(!alive(ownership))return;
    }
    stateDirty=true;
    if(stateRead)return;
    const token=ticket();stateRead=token;stateDirty=false;
    void (async()=>{
      try{
        const state=await player.getState();
        if(stateRead!==token||!current(token))return;
        const time=clock();
        if(stateRead!==token||!current(token))return;
        observeState(state,time);publish();
        if(stateRead===token&&current(token)&&!player.sourceLoading&&
          metrics.phase!=='loading'&&metrics.phase!=='seeking'&&metrics.phase!=='unknown')refreshDiagnostics(time);
      }catch(error){
        if(stateRead===token&&alive(token)){
          // A failed observation breaks temporal continuity, not the last
          // observed phase. In-flight telemetry cannot bridge this gap.
          if(previous)previous.time=null;
          diagnosticRead=null;lastDiagnosticRequest=null;diagnosticBaseline=null;
          startup=null;publishDiagnosticInvalidation();
          report(error);
        }
      }
      finally{if(stateRead===token){stateRead=null;if(stateDirty&&active)refresh()}}
    })();
  }
  function playbackError(error){
    if(!active)return;
    try{if(!sync()||!active||gate)return}catch(error){report(error);return}
    if(error.fatal===true)metrics.fatalErrors++;
    else if(error.fatal===false)metrics.recoverableErrors++;
    else metrics.unknownErrors++;
    publish();
  }
  const plugin=Object.freeze({
    id:'video.qoe',
    setup({player:owner,onCleanup}){
      if(owner!==player)throw new TypeError('QoE belongs to a different player');
      if(active||disposed)throw new Error('QoE cannot be reinstalled');
      active=true;
      onCleanup(()=>{active=false;disposed=true;invalidate()});
      const channel=createErrorChannel(player,playbackError);
      onCleanup(channel.dispose);
      onCleanup(player.subscribe(refresh));
      channel.sync();
      errorChannel=channel;
      refresh();
    }
  });
  return Object.freeze({
    plugin,getMetrics:snapshot,refresh,
    markPlayRequested(){
      if(!active||marking)return false;
      // Reserve marker admission before either host callback can reenter.
      marking=true;
      try{
        if(!sync())return false;
        if(!active||gate||player.sourceLoading||progressed||startup||metrics.startupSeconds!==null)return false;
        const token=ticket(),time=clock();
        if(!current(token)||player.sourceLoading||progressed||startup||metrics.startupSeconds!==null)return false;
        // After a failed observation, the last published position is historical.
        // Establish a fresh playable baseline before measuring forward progress.
        startup={time,position:previous?.time!=null?metrics.lastPosition:null};
        return true;
      }finally{marking=false}
    },
    cancelPlayRequest(){if(!startup)return false;startup=null;return true}
  });
}
