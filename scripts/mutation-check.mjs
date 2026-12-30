import {cpSync,copyFileSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// A deterministic set of deliberately selected contract violations. This is
// not an exhaustive source-wide mutation score.
const mutants=[
  ["media adapter rejects commands after teardown","src/media-events.js","    if(destroyed)throw new Error(\"Media provider has been destroyed\");","","test/streaming-subscription-ownership.test.js"],
  ["media adapter silences every subscription before removal","src/media-events.js","if(!destroyed)listener(...args)","listener(...args)","test/streaming-subscription-ownership.test.js"],
  ["media registration releases a subscription closed before registration returns","src/media-events.js","    if(destroyed)unsubscribe();","","test/streaming-subscription-ownership.test.js"],
  ["media adapter finishes cleanup after one removal fails","src/media-events.js","      for(const remove of removers){\n        try{remove()}catch(error){failures.push(error)}","      for(const remove of removers){\n        remove();","test/streaming-subscription-ownership.test.js"],
  ["native teardown stops pending track selection","src/native.js","withMediaLifetime(controls,()=>{generation++})","withMediaLifetime(controls,()=>{})","test/native-track-admission.test.js"],
  ["HLS source changes invalidate native audio lookup","src/hls.js","readAudioGeneration:()=>audioCommand,","","test/native-track-admission.test.js"],
  ["Shaka source changes invalidate native audio lookup","src/shaka.js","readAudioGeneration: () => audioCommand","","test/native-track-admission.test.js"],
  ["HLS teardown stops pending track and quality changes","src/hls.js","withMediaLifetime(controls,invalidateCommands)","withMediaLifetime(controls,()=>{})","test/hls.test.js"],
  ["Shaka teardown stops pending track and quality changes","src/shaka.js","withMediaLifetime(controls, invalidateCommands)","withMediaLifetime(controls, () => {})","test/shaka.test.js"],
  ["Shaka rechecks the selection after visibility method lookup","src/shaka.js","    const setVisible = engine.setTextTrackVisibility;\n    if (command !== textCommand) return;","    const setVisible = engine.setTextTrackVisibility;","test/shaka.test.js"],
  ["Shaka fallback subtitle disable checks method ownership","src/shaka.js","if (command === textCommand) select.call(engine, null);","select.call(engine, null);","test/shaka.test.js"],
  ["Shaka audio dispatch checks method ownership","src/shaka.js","if (command === audioCommand) select.call(engine, selected.track);","select.call(engine, selected.track);","test/shaka.test.js"],
  ["Shaka subtitle dispatch checks method ownership","src/shaka.js","      const select = engine.selectTextTrack;\n      if (command !== textCommand) return;","      const select = engine.selectTextTrack;","test/shaka.test.js"],
  ["Shaka automatic quality checks configuration method ownership","src/shaka.js","        const configure = engine.configure;\n        if (command !== qualityCommand) return;\n        if (!configure.call(engine, 'abr.enabled', true))","        const configure = engine.configure;\n        if (!configure.call(engine, 'abr.enabled', true))","test/shaka.test.js"],
  ["Shaka manual quality checks configuration method ownership","src/shaka.js","        const configure = engine.configure;\n        if (command !== qualityCommand) return;\n        if (!configure.call(engine, 'abr.enabled', false))","        const configure = engine.configure;\n        if (!configure.call(engine, 'abr.enabled', false))","test/shaka.test.js"],
  ["Shaka manual quality checks selection method ownership","src/shaka.js","        const select = engine.selectVariantTrack;\n        if (command !== qualityCommand) return;","        const select = engine.selectVariantTrack;","test/shaka.test.js"],
  ["Shaka revalidates the audio stream after resolving the selection method","src/shaka.js","        const select = engine.selectVariantTrack;\n        if (command !== qualityCommand) return;\n        const current = variants().find(candidate => idFor('quality', candidate.id) === id);","        const current = variants().find(candidate => idFor('quality', candidate.id) === id);\n        const select = engine.selectVariantTrack;\n        if (command !== qualityCommand) return;","test/shaka.test.js"],
  ["Shaka silent quality alternatives remain selectable","src/shaka.js","track.id === active.id || videoOnly(track) && videoOnly(active)","track.id === active.id","test/shaka.test.js"],
  ["Shaka silent quality requires both variants to be audio-free","src/shaka.js","track.id === active.id || videoOnly(track) && videoOnly(active)","track.id === active.id || videoOnly(track) || videoOnly(active)","test/shaka.test.js"],
  ["Shaka silent quality requires explicit null audio identity","src/shaka.js","track.audioId === null && track.audioCodec === null && track.audioMimeType === null","track.audioCodec === null && track.audioMimeType === null","test/shaka.test.js"],
  ["Shaka silent quality requires explicit null audio codec","src/shaka.js","track.audioId === null && track.audioCodec === null && track.audioMimeType === null","track.audioId === null && track.audioMimeType === null","test/shaka.test.js"],
  ["Shaka silent quality requires explicit null audio MIME type","src/shaka.js","track.audioId === null && track.audioCodec === null && track.audioMimeType === null","track.audioId === null && track.audioCodec === null","test/shaka.test.js"],
  ["Shaka silent quality must not infer missing audio metadata","src/shaka.js","track.audioId === null && track.audioCodec === null && track.audioMimeType === null","track.audioId == null && track.audioCodec == null && track.audioMimeType == null","test/shaka.test.js"],
  ["Shaka ABR restoration checks method ownership","src/shaka.js","if (command === qualityCommand && !restore.call(engine, 'abr.enabled', true))","if (!restore.call(engine, 'abr.enabled', true))","test/shaka.test.js"],
  ["native rechecks the source after validating its descriptor","src/native.js","        if(admission!==generation)return;","","test/source.test.js"],
  ["native rechecks ownership before detaching a media stream","src/native.js","video.srcObject!=null&&load===generation","video.srcObject!=null","test/source.test.js"],
  ["native rechecks ownership after detaching a media stream","src/native.js","        if(load!==generation)return;","","test/source.test.js"],
  ["HLS rechecks the source after validating its descriptor","src/hls.js","        if(admission!==loadGeneration)return;","","test/source.test.js"],
  ["HLS checks load ownership after resolving the SDK method","src/hls.js","if(load===loadGeneration)dispatch.call(hls,src);","dispatch.call(hls,src);","test/source.test.js"],
  ["Shaka rechecks the source after validating its descriptor","src/shaka.js","      if (admission !== generation) return;","","test/source.test.js"],
  ["Shaka checks load ownership after resolving the SDK method","src/shaka.js","if (request === generation) await load.call(engine, url);","await load.call(engine, url);","test/source.test.js"],
  ["Shaka managed VOD waits for initial seek range","src/shaka.js","return live===false&&initialSeekRange!==null?{...timeline,seekable:[]}:timeline;","return timeline;","test/streaming-timeline-readiness.test.js"],
  ["Shaka pending load cannot qualify from retiring media","src/shaka.js","if (!pending?.accepted) return;","if (!pending) return;","test/streaming-timeline-readiness.test.js"],
  ["Shaka established seek retains initial range admission","src/shaka.js","      observeInitialSeekRange();\n      if(admission===generation)native.seek(seconds);","      if(admission===generation)native.seek(seconds);","test/streaming-timeline-readiness.test.js"],
  ["Shaka readiness belongs to accepted SDK generation","src/shaka.js","if (request === generation && initialSeekRange === pending) pending.accepted = true;","if (initialSeekRange) initialSeekRange.accepted = true;","test/streaming-timeline-readiness.test.js"],
  ["AirPlay can reappear when initially disabled","src/remote-playback.js","if(initial.mode===null)return;","if(!initial.supported&&initial.mode!=='remote')return;","test/remote-playback.test.js"],
  ["AirPlay respects the standard attribute without a reflected property","src/remote-playback.js","video.hasAttribute?.('disableremoteplayback')===true||","","test/remote-playback.test.js"],
  ["AirPlay monitors host policy","src/remote-playback.js","if(!mode||typeof Observer!=='function')return;","if(mode!=='remote'||typeof Observer!=='function')return;","test/remote-playback.test.js"],
  ["Cast checks the receiver media session id","src/cast.js","if(latest!==id)throw new Error('Cast media session changed');","","test/cast-command-admission.test.js"],
  ["Cast checks media presence without a known receiver media id","src/cast.js","if(!latestMedia)throw new Error('No active Cast media session');","","test/cast-command-admission.test.js"],
  ["Cast rejects a command superseded by a direct load","src/cast.js","if(revision!==observationRevision)throw new Error('Cast media session changed');","","test/cast-command-admission.test.js"],
  ["Cast checks lifetime before constructing a request","src/cast.js","      assertActive();\n      const request=new Request();","      const request=new Request();","test/cast-command-admission.test.js"],
  ["Cast checks lifetime after request construction","src/cast.js","      const request=new Request();\n      assertActive();","      const request=new Request();","test/cast-command-admission.test.js"],
  ["Cast preserves a dispatched rejection after teardown","src/cast.js","[request,()=>resolve(),reject]","[request,()=>resolve(),error=>destroyed?resolve():reject(error)]","test/cast-command-admission.test.js"],
  ["YouTube preserves initial playback error fields","src/embeds.js","Object.assign(new Error(error.message),error)","new Error(error.message)","test/embeds.test.js"],
  ["YouTube preserves unavailable volume","src/youtube.js","Number.isFinite(volume)&&volume>=0&&volume<=100?volume/100:null","volume/100","test/youtube-source-observation.test.js"],
  ["YouTube mobile URL cue confirmation","src/source.js","'m.youtube.com',","","test/youtube-source-observation.test.js"],
  ["a pending clear hides the old position","src/position-storage.js","pending.get(key)?.clear?null:storage.getItem(key)","storage.getItem(key)","test/resume.test.js"],
  ["a clear during storage wins over the outer write","src/position-storage.js","current.clear=true;","","test/resume.test.js"],
  ["history rechecks raw restore ownership after reading storage","src/history.js","if(!record||record.completed||!valid())return null;","if(!record||record.completed||binding.mapping!==undefined&&!valid())return null;","test/history.test.js"],
  ["history suppresses cancelled write notifications","src/history.js","if(!saved)return null;","","test/history.test.js"],
  ["history rechecks observation ownership after host gate","src/history.js","if(!available()||blocked()||!available())return null;","if(!available()||blocked())return null;","test/history-ownership.test.js"],
  ["history rechecks a completed record retrieved during a clear","src/history.js","if(ticket<=lastWrite)return null;","","test/history.test.js"],
  ["native chapter records rollback before registration","src/chapters.js","    removers.push(()=>target.removeEventListener(name,handler,capture));\n    target.addEventListener(name,handler,capture);","    target.addEventListener(name,handler,capture);\n    removers.push(()=>target.removeEventListener(name,handler,capture));","test/native-chapter-cleanup.test.js"],
  ["native chapter mode leases wait for the last owner","src/chapters.js","if(lease&&--lease.owners===0&&chapterModeLeases.get(track)===lease)","if(lease&&--lease.owners>=0&&chapterModeLeases.get(track)===lease)","test/native-chapters.test.js"],
  ["native chapter mode restoration rejects retired leases","src/chapters.js","if(lease&&--lease.owners===0&&chapterModeLeases.get(track)===lease)","if(lease&&--lease.owners===0)","test/native-chapters.test.js"],
  ["native chapter restores owned mode despite failed unsubscription","src/chapters.js","try{track.removeEventListener('cuechange',refresh)}catch(error){failures.push(error)}","track.removeEventListener('cuechange',refresh);","test/native-chapter-cleanup.test.js"],
  ["native chapter preserves both cleanup failures","src/chapters.js","    if(failures.length)throw new AggregateError(failures,'Native chapter track cleanup failed');","    if(failures.length)throw failures[0];","test/native-chapter-cleanup.test.js"],
  ["native chapters report asynchronous listener rejections","src/chapters.js","      if(result&&typeof result.then==='function')Promise.resolve(result).catch(report);","","test/native-chapter-observer-errors.test.js"],
  ["native chapters isolate asynchronous error reporters","src/chapters.js","      if(result&&typeof result.then==='function')Promise.resolve(result).catch(()=>{});","","test/native-chapter-observer-errors.test.js"],
  ["native chapters isolate listeners without native track support","src/chapters.js","    notify(createVideoChapters());","    listener(createVideoChapters());","test/native-chapter-observer-errors.test.js"],
  ["recovery classifies late ordinary rejections after cancellation","src/recovery.js","    if(signal?.aborted&&!(error instanceof AggregateError))return result('cancelled');","","test/recovery-command-cancellation.test.js"],
  ["recovery preserves aggregate cleanup failures after cancellation","src/recovery.js","    if(signal?.aborted&&!(error instanceof AggregateError))return result('cancelled');","    if(signal?.aborted)return result('cancelled');","test/recovery-command-cancellation.test.js"],
  ["recovery does not hide current provider failures","src/recovery.js","    if(signal?.aborted&&!(error instanceof AggregateError))return result('cancelled');","    if(!(error instanceof AggregateError))return result('cancelled');","test/recovery-command-cancellation.test.js"],
  ["disposed recovery reports owned cleanup failures","src/recovery.js","        if(job===operation){\n          if(active&&player.contentRevision===saved.contentRevision)lastOutcome='failed';","        if(active&&job===operation){\n          if(active&&player.contentRevision===saved.contentRevision)lastOutcome='failed';","test/recovery-disposal-errors.test.js"],
  ["disposed recovery does not publish late failure status","src/recovery.js","if(active&&player.contentRevision===saved.contentRevision)lastOutcome='failed';","if(player.contentRevision===saved.contentRevision)lastOutcome='failed';","test/recovery-disposal-errors.test.js"],
  ["disposed recovery suppresses unclassified late provider errors","src/recovery.js","if((active&&!controller.signal.aborted)||error instanceof VideoSessionCleanupError||error instanceof VideoReadinessCleanupError)report(error);","report(error);","test/recovery-command-cancellation.test.js"],
  ["disposed recovery reports session cleanup failures","src/recovery.js","||error instanceof VideoSessionCleanupError||error instanceof VideoReadinessCleanupError)report(error);","||error instanceof VideoReadinessCleanupError)report(error);","test/recovery-disposal-errors.test.js"],
  ["readiness marks owned cleanup failures","src/recovery.js","reject(new VideoReadinessCleanupError(","reject(new AggregateError(","test/recovery-cleanup-cancellation.test.js"],
  ["explicit recovery preserves cleanup failures on cancellation","src/recovery.js","      if(error instanceof VideoReadinessCleanupError)throw error;\n","","test/recovery-cleanup-cancellation.test.js"],
  ["automatic recovery reports readiness cleanup failures on cancellation","src/recovery.js","||error instanceof VideoReadinessCleanupError)report(error);",")report(error);","test/recovery-cleanup-cancellation.test.js"],
  ["checkpoint capture discards obsolete observation errors","src/recovery.js","    if(!valid())return null;\n    throw error;","    throw error;","test/recovery-checkpoint-errors.test.js"],
  ["checkpoint capture preserves current observation errors","src/recovery.js","    if(!valid())return null;\n    throw error;","    return null;","test/recovery-checkpoint-errors.test.js"],
  ["raw readiness refreshes state after timeline","src/recovery.js","            // A delayed native/SDK range read may outlive the VOD metadata.\n            // Do not publish readiness using the earlier duration or state.\n            const fresh=await player.getState();\n            if(!validMapping()||!fresh||player.sourceLoading||fresh.loading===true||!(fresh.live===true||Number.isFinite(fresh.duration)&&fresh.duration>0))return;\n            if(fresh.live===true||!Number.isFinite(fresh.duration)||position>=fresh.duration){finish(new RangeError('Saved position is outside the recovered VOD'));return}\n            finish(undefined,fresh);return;","","test/recovery-timeline-readiness.test.js"],
  ["raw readiness revalidates the saved position after timeline","src/recovery.js","            if(fresh.live===true||!Number.isFinite(fresh.duration)||position>=fresh.duration){finish(new RangeError('Saved position is outside the recovered VOD'));return}","","test/recovery-timeline-readiness.test.js"],
  ["raw readiness does not accept loading metadata after timeline","src/recovery.js","if(!validMapping()||!fresh||player.sourceLoading||fresh.loading===true||!(fresh.live===true||Number.isFinite(fresh.duration)&&fresh.duration>0))return;","if(!validMapping()||!fresh)return;","test/recovery-timeline-readiness.test.js"],
  ["raw readiness rechecks source ownership after timeline and fresh state","src/recovery.js","if(!validMapping()||!fresh||player.sourceLoading||fresh.loading===true||!(fresh.live===true||Number.isFinite(fresh.duration)&&fresh.duration>0))return;","if(!fresh||player.sourceLoading||fresh.loading===true||!(fresh.live===true||Number.isFinite(fresh.duration)&&fresh.duration>0))return;","test/recovery-timeline-readiness.test.js"],
  ["linear media events ignore released clip observations","src/ads/linear.js","      const observe=handler=>()=>{\n        if(settled)return;","      const observe=handler=>()=>{","test/linear-event-ownership.test.js"],
  ["linear media event observation failures settle the active break","src/ads/linear.js","        try{handler()}catch(error){finish('error',error)}","        handler()","test/linear-event-ownership.test.js"],
  ["linear media errors use one consistent observation","src/ads/linear.js","          const error=video.error;\n          if(error)finish('error',new Error(error.message||'Advertisement playback failed'));","          if(video.error)finish('error',new Error(video.error.message||'Advertisement playback failed'));","test/linear-event-ownership.test.js"],
  ["native timeline avoids pre-metadata range reads","src/native.js","if(transitioning()||video.readyState===0)return {buffered:[],seekable:[]};","if(transitioning())return {buffered:[],seekable:[]};","test/native-timeline-readiness.test.js"],
  ["native timeline resumes at HAVE_METADATA","src/native.js","if(transitioning()||video.readyState===0)return {buffered:[],seekable:[]};","if(transitioning()||video.readyState<2)return {buffered:[],seekable:[]};","test/native-timeline-readiness.test.js"],
  ["native timeline preserves managed transition suppression","src/native.js","if(transitioning()||video.readyState===0)return {buffered:[],seekable:[]};","if(video.readyState===0)return {buffered:[],seekable:[]};","test/native-timeline-readiness.test.js"],
  ["DAI does not notify a disposed session after issuing a seek","src/ads/dai-seek.js","    finally{writing=false;if(!closed)notify()}","    finally{writing=false;notify()}","test/dai-seek-disposal-notification.test.js"],
  ["DAI ignores failures from superseded continuation planning","src/ads/dai-seek.js","        // A superseded plan is not a failure of the still-pending seek.\n        if(!current())return;\n        throw error;","        throw error;","test/dai-seek-continuation-ownership.test.js"],
  ["DAI reports current continuation planning failures","src/ads/dai-seek.js","        // A superseded plan is not a failure of the still-pending seek.\n        if(!current())return;\n        throw error;","        return;","test/dai-seek-continuation-ownership.test.js"],
  ["DAI ignores failures from obsolete SDK cue probes","src/ads/dai-seek.js","      if(!current())return null;\n      throw error;","      throw error;","test/dai-seek-query-ownership.test.js"],
  ["DAI preserves failures from current SDK cue probes","src/ads/dai-seek.js","      if(!current())return null;\n      throw error;","      return null;","test/dai-seek-query-ownership.test.js"],
  ["DAI does not inspect stale target cue responses","src/ads/dai-seek.js","    const observed=previousCuePoint(target);\n    if(!current())throw new DaiSeekUnavailableError('DAI seek decision is no longer current');","    const observed=previousCuePoint(target);","test/dai-seek-query-ownership.test.js"],
  ["DAI avoids SDK probes after cancellation","src/ads/dai-seek.js","      for(const probe of probes){\n        if(!current())return null;","      for(const probe of probes){","test/dai-seek-query-ownership.test.js"],
  ["DAI does not inspect stale cue probe responses","src/ads/dai-seek.js","        const observed=previousCuePoint(probe);\n        if(!current())return null;","        const observed=previousCuePoint(probe);","test/dai-seek-query-ownership.test.js"],
  ["DAI readiness uses a consistent duration observation","src/ads/dai-seek.js","time(duration)&&duration>0;","time(duration)&&getDuration()>0;","test/dai-seek-state-observation.test.js"],
  ["DAI readiness cannot outlive its cue observation","src/ads/dai-seek.js","return !closed&&points===announced&&time(duration)&&duration>0;","return time(duration)&&duration>0;","test/dai-seek-state-observation.test.js"],
  ["DAI reconfirms VOD before committing a seek","src/ads/dai-seek.js","||!isVod()||closed||","||closed||","test/dai-seek-readiness.test.js"],
  ["DAI reconfirms media usability before committing a seek","src/ads/dai-seek.js","||!isUsable()||!isVod()||closed||","||!isVod()||closed||","test/dai-seek-readiness.test.js"],
  ["VMAP refuses overwriting an existing inline response","src/ads/vmap.js","    if(request.adsResponse)throw new TypeError('IMA request already contains an inline response');\n","","test/vmap-request-ownership.test.js"],
  ["VMAP refuses overwriting an existing ad tag","src/ads/vmap.js","    if(request.adTagUrl)throw new TypeError('IMA request already contains an ad tag URL');\n","","test/vmap-request-ownership.test.js"],
  ["linear ads defer terminal cleanup until play returns","src/ads/linear.js","Promise.resolve(writeMedia(()=>video.play()))","Promise.resolve(video.play())","test/linear-play-ownership.test.js"],
  ["linear ads reserve before checking borrowed media","src/ads/linear.js","      const session={context,task:null};\n      active=session;reservedElements.add(video);\n      try{\n        // Reserve before consulting the borrowed media boundary, which may reenter.\n        if(video.srcObject!=null||video.loop===true||video.hasAttribute?.('src')||video.querySelector?.('source'))throw new Error('Expected an empty, non-looping advertisement element');","      if(video.srcObject!=null||video.loop===true||video.hasAttribute?.('src')||video.querySelector?.('source'))throw new Error('Expected an empty, non-looping advertisement element');\n      const session={context,task:null};\n      active=session;reservedElements.add(video);\n      try{","test/linear-admission-ownership.test.js"],
  ["linear ads check cancellation before resolving after media inspection","src/ads/linear.js","        aborted(context.signal);\n        const resolved=await resolveAds(context);","        const resolved=await resolveAds(context);","test/linear-admission-ownership.test.js"],
  ["linear ads check cancellation before inspecting a resolver clip","src/ads/linear.js","      aborted(signal);\n      const source=clip?.src;","      const source=clip?.src;","test/linear-normalization-ownership.test.js"],
  ["linear ads stop inspecting after cancelled source observation","src/ads/linear.js","      const source=clip?.src;\n      aborted(signal);","      const source=clip?.src;","test/linear-normalization-ownership.test.js"],
  ["linear ads stop iterating after cancelled skip delay observation","src/ads/linear.js","      const skippableAfter=clip.skippableAfter??null;\n      aborted(signal);","      const skippableAfter=clip.skippableAfter??null;","test/linear-normalization-ownership.test.js"],
  ["linear ads preserve cancellation over obsolete accessor failures","src/ads/linear.js","    aborted(signal);\n    throw error;","    throw error;","test/linear-normalization-ownership.test.js"],
  ["linear ads defer cleanup until source assignment finishes","src/ads/linear.js","        if(writingMedia){pendingSettlement={outcome,error};return}\n","","test/linear-source-ownership.test.js"],
  ["linear skip compares the validated position to the threshold","src/ads/linear.js","position<task.clip.skippableAfter","video.currentTime<task.clip.skippableAfter","test/linear-skip-ownership.test.js"],
  ["linear skip rechecks clip ownership after media observation","src/ads/linear.js","      if(active?.task!==task||context.signal.aborted)return false;","","test/linear-skip-ownership.test.js"],
  ["remote route picker isolates rejected error callbacks","src/remote-playback.js","              if(result&&typeof result.then==='function')Promise.resolve(result).catch(()=>{});","","test/remote-route-picker-errors.test.js"],
  ["IMA rechecks terminal ownership after SDK context lookup","src/ads/ima.js","event.getUserRequestContext()!==key||settled||manager||acquiringManager","event.getUserRequestContext()!==key||manager||acquiringManager","test/ima-admission-ownership.test.js"],
  ["auto-advance isolates rejected error callbacks","src/plugins/auto-advance.js","            if (result && typeof result.then === 'function') Promise.resolve(result).catch(() => {});","","test/auto-advance-observer-errors.test.js"],
  ["playlist forwards rejected subscriber promises","src/playlist.js","        if (result && typeof result.then === 'function') Promise.resolve(result).catch(report);","","test/playlist-observer-errors.test.js"],
  ["playlist isolates rejected listener error callbacks","src/playlist.js","      if (result && typeof result.then === 'function') Promise.resolve(result).catch(() => {});","","test/playlist-observer-errors.test.js"],
  ["analytics invalidates timing baseline after failed observation","src/plugins/analytics.js","            if(previous)previous.time=null;","","test/analytics.test.js"],
  ["analytics excludes invalidated observation time","src/plugins/analytics.js","    if(previous&&previous.time!==null){\n      const elapsed=time-previous.time;","    if(previous){\n      const elapsed=time-previous.time;","test/analytics.test.js"],
  ["analytics preserves last phase across a failed observation","src/plugins/analytics.js","            if(previous)previous.time=null;","            previous=null;","test/analytics.test.js"],
  ["analytics forwards rejected async snapshot promises","src/plugins/analytics.js","      if(result&&typeof result.then==='function')Promise.resolve(result).catch(report);","","test/analytics-observer-errors.test.js"],
  ["analytics isolates rejected async error callbacks","src/plugins/analytics.js","      if(result&&typeof result.then==='function')Promise.resolve(result).catch(()=>{});","","test/analytics-observer-errors.test.js"],
  ["remote playback forwards rejected async subscriber promises","src/remote-playback.js","        if(result&&typeof result.then==='function')Promise.resolve(result).catch(report);","","test/remote-playback-observer-errors.test.js"],
  ["remote playback isolates rejected async error callbacks","src/remote-playback.js","      const result=onError(error);\n      if(result&&typeof result.then==='function')Promise.resolve(result).catch(()=>{});","      const result=onError(error);","test/remote-playback-observer-errors.test.js"],
  ["Cast rechecks active lifetime after connection observation","src/cast.js","    const connected=isConnected();\n    // SDK discovery can synchronously dispose the provider.\n    assertActive();","    const connected=isConnected();","test/cast-command-admission.test.js"],
  ["Cast rechecks active lifetime after media discovery","src/cast.js","    const media=session.getMediaSession();\n    assertActive();","    const media=session.getMediaSession();","test/cast-command-admission.test.js"],
  ["Cast rechecks receiver admission after playback method lookup","src/cast.js","      const method=media[name];\n      requireConnected('No active Cast media session');","      const method=media[name];","test/cast-command-admission.test.js"],
  ["Cast rechecks receiver admission after receiver method lookup","src/cast.js","    const method=session[name];\n    requireConnected();","    const method=session[name];","test/cast-command-admission.test.js"],
  ["Cast counts each admitted receiver load","src/cast.js","      pendingLoads++;","      pendingLoads=1;","test/cast-load-ownership.test.js"],
  ["Cast reports loading while any receiver request remains","src/cast.js","loading:pendingLoads>0","loading:pendingLoads===1","test/cast-load-ownership.test.js"],
  ["Cast settles only the completed receiver load","src/cast.js","if(--pendingLoads===0)previous=undefined;","pendingLoads=0;previous=undefined;","test/cast-load-ownership.test.js"],
  ["Cast intermediate settlements preserve unchanged observation cache","src/cast.js","if(--pendingLoads===0)previous=undefined;","--pendingLoads;previous=undefined;","test/cast-load-ownership.test.js"],
  ["Cast final load settlement releases pending ownership","src/cast.js","if(--pendingLoads===0)previous=undefined;","if(pendingLoads===0)previous=undefined;","test/cast-load-ownership.test.js"],
  ["Cast retired timers cannot poll receiver","src/cast.js","    if(destroyed||polling!==owner)return;","    if(destroyed)return;","test/cast-polling-ownership.test.js"],
  ["Cast ignores obsolete successful polling observations","src/cast.js","    if(!ownsObservation(owner,revision))return;","","test/cast-polling-ownership.test.js"],
  ["Cast ignores obsolete polling failures","src/cast.js","      if(ownsObservation(owner,revision))previous=undefined;","      previous=undefined;","test/cast-polling-ownership.test.js"],
  ["Cast source admission invalidates pending polling observations","src/cast.js","      observationRevision++;previous=undefined;","      previous=undefined;","test/cast-polling-ownership.test.js"],
  ["Cast stops obsolete polling delivery between subscribers","src/cast.js","      if(!ownsObservation(owner,revision))break;","","test/cast-polling-ownership.test.js"],
  ["Cast releases failed timer registration ownership","src/cast.js","        catch(error){polling=undefined;listeners.delete(subscription);throw error}","        catch(error){listeners.delete(subscription);throw error}","test/cast-polling-ownership.test.js"],
  ["Cast live status uses the sampled stream type","src/cast.js","live:streamType==='LIVE'?true:streamType==='BUFFERED'?false:null,","live:info?.streamType==='LIVE'?true:info?.streamType==='BUFFERED'?false:null,","test/cast-observation-snapshots.test.js"],
  ["Cast duration uses the sampled media descriptor","src/cast.js","finite(info?.duration)","finite(media?.media?.duration)","test/cast-observation-snapshots.test.js"],
  ["Vimeo counts each admitted SDK load","src/vimeo.js","        pendingLoads++;","        pendingLoads=1;","test/vimeo-load-ownership.test.js"],
  ["Vimeo preserves loading while any SDK load remains","src/vimeo.js","loading:pendingLoads>0?true:null","loading:pendingLoads===1?true:null","test/vimeo-load-ownership.test.js"],
  ["Vimeo releases only the completed SDK load","src/vimeo.js","        finally{pendingLoads--}","        finally{pendingLoads=0}","test/vimeo-load-ownership.test.js"],
  ["Vimeo releases final load ownership","src/vimeo.js","        finally{pendingLoads--}","        finally{}","test/vimeo-load-ownership.test.js"],
  ["Vimeo track commands use invocation identity","src/vimeo.js","const command=++sequence,generation=readGeneration();","const command=sequence+1,generation=readGeneration();","test/vimeo-track-admission.test.js"],
  ["Vimeo stale track commands respect newer accepted choices","src/vimeo.js","command>accepted&&generation===readGeneration()","generation===readGeneration()","test/vimeo-track-admission.test.js"],
  ["Vimeo track commands respect source generation","src/vimeo.js","command>accepted&&generation===readGeneration()","command>accepted","test/vimeo-track-admission.test.js"],
  ["Vimeo source admission advances generation","src/vimeo.js","        generation++;\n        setBuffering(null);","        setBuffering(null);","test/vimeo-track-admission.test.js"],
  ["Vimeo disables subtitles with a new command identity","src/vimeo.js","    accepted=command;","    if(!disabling)accepted=command;","test/vimeo-track-admission.test.js"],
  ["Vimeo stale lookup failures do not reach consumers","src/vimeo.js","catch(error){if(current())throw error;return}","catch(error){throw error}","test/vimeo-track-admission.test.js"],
  ["Vimeo accepted track choices advance invocation ownership","src/vimeo.js","    accepted=command;","    if(disabling)accepted=command;","test/vimeo-track-admission.test.js"],
  ["Vimeo rechecks track selection after SDK method lookup","src/vimeo.js","    if(!current())return;\n    accepted=command;","    accepted=command;","test/vimeo-track-admission.test.js"],
  ["Vimeo cancels pending track discovery on close","src/vimeo.js","destroyed=true;generation++;","destroyed=true;","test/vimeo-track-admission.test.js"],
  ["Vimeo revokes buffering delivery before failed subscription rollback","src/vimeo.js","        phase=\"closed\";\n      });","        phase=\"active\";\n      });","test/vimeo-subscription-ownership.test.js"],
  ["Vimeo keeps provisional buffering private until registration succeeds","src/vimeo.js","if(phase===\"registering\")provisional={value,revision:bufferRevision};","if(phase===\"registering\")setBuffering(value);","test/vimeo-subscription-ownership.test.js"],
  ["Vimeo preserves surviving observers when another subscription fails","src/vimeo.js","        phase=\"closed\";\n      });","        phase=\"closed\";setBuffering(null);\n      });","test/vimeo-subscription-ownership.test.js"],
  ["Vimeo rejects an obsolete replay during subscription","src/vimeo.js","provisional?.revision===bufferRevision","provisional!==undefined","test/vimeo-subscription-ownership.test.js"],
  ["Vimeo removes observers closed during registration","src/vimeo.js","if(destroyed)unsubscribe();","","test/vimeo-subscription-ownership.test.js"],
  ["Vimeo revokes error delivery before SDK cleanup","src/vimeo.js","if(!destroyed)listener(error)","listener(error)","test/vimeo-subscription-ownership.test.js"],
  ["Vimeo keeps releasing observers after a cleanup failure","src/vimeo.js","try{remove()}catch(error){failures.push(error)}","remove()","test/vimeo-subscription-ownership.test.js"],
  ["streaming subscription revokes delivery before removing either event boundary","src/media-events.js","    active=false;\n    const failures=[];\n    for(const remove of removers.splice(0))","    const failures=[];\n    for(const remove of removers.splice(0))","test/streaming-subscription-ownership.test.js"],
  ["streaming subscription revokes delivery before inner registration rollback","src/media-events.js","  catch(error){\n    revoke();\n    try{unsubscribe()}","  catch(error){\n    try{unsubscribe()}","test/streaming-subscription-ownership.test.js"],
  ["HLS source changes supersede audio commands","src/hls.js","    audioCommand++;\n    qualityCommand++;","    qualityCommand++;","test/hls.test.js"],
  ["HLS source changes supersede quality commands","src/hls.js","    qualityCommand++;\n    subtitleCommand++;","    subtitleCommand++;","test/hls.test.js"],
  ["HLS rechecks audio lookup ownership","src/hls.js","        if(admission!==audioCommand)return;","","test/hls.test.js"],
  ["HLS valid audio selection advances ownership","src/hls.js","        audioCommand++;\n        hls.audioTrack=index;","        hls.audioTrack=index;","test/hls.test.js"],
  ["HLS rechecks subtitle collection ownership","src/hls.js","        if(admission!==subtitleCommand)return;\n        if(!external.length){","        if(!external.length){","test/hls.test.js"],
  ["HLS rechecks subtitle descriptor ownership","src/hls.js","        if(admission!==subtitleCommand)return;\n        if(id!==null&&index<0)","        if(id!==null&&index<0)","test/hls.test.js"],
  ["HLS rechecks visibility ownership after getter","src/hls.js","          if(command===subtitleCommand)hls.subtitleDisplay=index>=0;","          hls.subtitleDisplay=index>=0;","test/hls.test.js"],
  ["HLS automatic quality supersedes prior lookup","src/hls.js","if(id===\"auto\"){qualityCommand++;hls.nextLevel=-1;return}","if(id===\"auto\"){hls.nextLevel=-1;return}","test/hls.test.js"],
  ["HLS rechecks quality lookup ownership","src/hls.js","      if(admission!==qualityCommand)return;","","test/hls.test.js"],
  ["HLS valid quality selection advances ownership","src/hls.js","      qualityCommand++;\n      hls.nextLevel=index;","      hls.nextLevel=index;","test/hls.test.js"],
  ["HLS diagnostics use the validated level snapshot","src/hls.js","hls.levels?.[currentLevel]","hls.levels?.[hls.currentLevel]","test/hls-observation-snapshots.test.js"],
  ["HLS quality choices share the selected level","src/hls.js","return {id:getId(level),label:resolution+bitrate,active:selected===index};","return {id:getId(level),label:resolution+bitrate,active:hls.manualLevel===index};","test/hls-observation-snapshots.test.js"],
  ["HLS quality labels use sampled dimensions and bitrate","src/hls.js","const height=level.height,bandwidth=level.bitrate;\n          const resolution=height>0?`${height}p`:(level.name||`Level ${index+1}`);","const height=level.height,bandwidth=level.bitrate;\n          const resolution=height>0?`${level.height}p`:(level.name||`Level ${index+1}`);","test/hls-observation-snapshots.test.js"],
  ["HLS audio choices share the selected index","src/hls.js","label:track.name||language||\"Audio\",language,active:selected===index","label:track.name||language||\"Audio\",language,active:hls.audioTrack===index","test/hls-observation-snapshots.test.js"],
  ["HLS text choices share the selected index","src/hls.js","active:selected===index&&visible","active:hls.subtitleTrack===index&&visible","test/hls-observation-snapshots.test.js"],
  ["HLS text kind uses the validated characteristics","src/hls.js","typeof characteristics===\"string\"&&characteristics.includes","typeof characteristics===\"string\"&&track.characteristics.includes","test/hls-observation-snapshots.test.js"],
  ["HLS state returns the validated live observation","src/hls.js","live:typeof live===\"boolean\"?live:state.live===true?true:null","live:typeof live===\"boolean\"?hls.latestLevelDetails.live:state.live===true?true:null","test/hls-observation-snapshots.test.js"],
  ["HLS go-live admission uses the observed manifest classification","src/hls.js","if(live===false)throw new RangeError(\"Not a live stream\");","if(hls.latestLevelDetails?.live===false)throw new RangeError(\"Not a live stream\");","test/hls-observation-snapshots.test.js"],
  ["playlist unconditional play retains committed source ownership","src/playlist.js","if (job.play && !player.sourceLoading && currentSourceRevision === player.sourceRevision)","if (job.play && (job.guardSourceRevision === undefined ||\n        (!player.sourceLoading && currentSourceRevision === player.sourceRevision)))","test/playlist-play-ownership.test.js"],
  ["preload retains current completion after terminal reservation release","src/plugins/preload.js","      // A settled reservation may disappear before its preparation promise\n      // delivers an ordinary failure or a no-op. Retain the current job's\n      // completion ownership; a distinct replacement still revokes the slot.\n      if(ownedRevision!==null&&ownedId!==undefined&&!ownsSlot()&&\n        (!job||manager.preparationReserved))forgetSlot();","      if(ownedRevision!==null&&ownedId!==undefined&&!ownsSlot())forgetSlot();","test/preload-completion-ownership.test.js"],
  ["preload discards superseded playback observations","src/plugins/preload.js","          // An observation that arrived during the read supersedes this sample.\n          // Re-sample through the existing coalesced refresh before authorizing work.\n          if(!current()||dirty)return;\n          const state=projectContentState(raw,mapping);","          if(!current())return;\n          const state=projectContentState(raw,mapping);","test/preload.test.js"],
  ["preload rechecks fresh observations after host policy","src/plugins/preload.js","          if(!permitted||!current()||dirty)return;","          if(!permitted||!current())return;","test/preload.test.js"],
  ["preload rechecks fresh observations after projection","src/plugins/preload.js","          if(!state||(coordinates!==undefined&&!current())||dirty)return;","          if(!state||(coordinates!==undefined&&!current()))return;","test/preload.test.js"],
  ["preload ignores superseded observation failures","src/plugins/preload.js","            if(!dirty&&canAdmit()&&same()){\n              attemptedRevision=token.revision;phase='failed';report(failure);","            if(canAdmit()&&same()){\n              attemptedRevision=token.revision;phase='failed';report(failure);","test/preload.test.js"],
  ["preload retains provisional ownership through synchronous refresh","src/plugins/preload.js","    // During synchronous admission the reservation is provisional: a\n    // reentrant refresh must not revoke it before prepare() returns its id.\n    return ownedRevision!==null&&(!!job?.admission||(ownedId===undefined?manager.preparationReserved:\n      ownedId!==null&&manager.preparationId===ownedId));","    return ownedRevision!==null&&(ownedId===undefined?manager.preparationReserved:\n      ownedId!==null&&manager.preparationId===ownedId);","test/preload-admission-cancellation.test.js"],
  ["preload defers reentrant cancellation until reservation admission","src/plugins/preload.js","const expectedId=ownedId,admission=job?.admission;","const expectedId=ownedId,admission=null;","test/preload-admission-cancellation.test.js"],
  ["preload rejects obsolete mapping failures before consuming the current attempt","src/plugins/preload.js","              if(coordinates!==undefined&&resolveContentCoordinates(player,coordinates)!==mapping)return;","              if(false)return;","test/preload-observation-errors.test.js"],
  ["native position preserves its finite sample","src/native.js","currentTime:Number.isFinite(currentTime)?currentTime:null,","currentTime:Number.isFinite(currentTime)?video.currentTime:null,","test/native-state-snapshots.test.js"],
  ["native duration preserves its validated sample","src/native.js","duration:Number.isNaN(duration)?null:duration,","duration:Number.isNaN(duration)?null:video.duration,","test/native-state-snapshots.test.js"],
  ["native live classification uses the observed duration","src/native.js","live:duration===Infinity?true:Number.isFinite(duration)&&duration>0?false:null,","live:video.duration===Infinity?true:Number.isFinite(video.duration)&&video.duration>0?false:null,","test/native-state-snapshots.test.js"],
  ["native buffering uses observed paused and ended flags","src/native.js","buffering:typeof readyState===\"number\"?!paused&&!ended&&readyState<3:null,","buffering:typeof readyState===\"number\"?!video.paused&&!video.ended&&readyState<3:null,","test/native-state-snapshots.test.js"],
  ["native buffering uses observed readiness","src/native.js","!paused&&!ended&&readyState<3:null,","!paused&&!ended&&video.readyState<3:null,","test/native-state-snapshots.test.js"],
  ["native loading uses observed network state and readiness","src/native.js","loading:typeof networkState===\"number\"?networkState===2&&readyState===0:null","loading:typeof networkState===\"number\"?video.networkState===2&&video.readyState===0:null","test/native-state-snapshots.test.js"],
  ["session discards destroyed prepared controller before activation","src/session.js","            if(entry.session.player.destroyed)throw new PreparedVideoSourceUnavailableError('Prepared player has been destroyed');\n","","test/session-destroyed-preparation.test.js"],
  ["session observes fatal prepared errors before activation","src/session.js","          if(!entry.session.player.destroyed)observeCandidateErrors(entry);\n          try{","          try{","test/prepared-activation-errors.test.js"],
  ["session retains one prepared error observer through adoption","src/session.js","        if(errorOwner!==candidate){","        if(true){","test/prepared-activation-errors.test.js"],
  ["session discards failed speculative error before cold fallback","src/session.js","const failed=entry;entry=null;registrationFailure=null;","const failed=entry;entry=null;","test/prepared-activation-errors.test.js"],
  ["preparation admission rechecks source ownership after descriptor resolution","src/session.js","    const source=resolveVideoSource(input,{baseURL});\n    requirePreparationAdmission();","    const source=resolveVideoSource(input,{baseURL});","test/preparation-admission-ownership.test.js"],
  ["error delivery rechecks subscription ownership after normalization","src/index.js","          args=[normalize(args[0])];\n          if(!active||destroyed)return;","          args=[normalize(args[0])];","test/error-subscription-ownership.test.js"],
  ["source descriptor destruction blocks capability discovery","src/index.js","      const request=normalizeVideoSource(source);\n      assertActive();","      const request=normalizeVideoSource(source);","test/command-admission-ownership.test.js"],
  ["dynamic source capability discovery rechecks destruction","src/index.js","      // Descriptor and dynamic capability access may reenter the controller.\n      assertActive();","      // Descriptor and dynamic capability access may reenter the controller.","test/command-admission-ownership.test.js"],
  ["dynamic source capability discovery rechecks load reservation","src/index.js","      assertActive();\n      if(loadingSource)throw new SourceLoadInProgressError();\n      if(!supported)","      assertActive();\n      if(!supported)","test/command-admission-ownership.test.js"],
  ["ordinary command resolves the provider method once","src/index.js","    return await Reflect.apply(method,provider,args);","    return await provider[name](...args);","test/command-admission-ownership.test.js"],
  ["source command resolves the provider method once","src/index.js","    try{return await Reflect.apply(method,provider,args)}","    try{return await invoke(name,...args)}","test/command-admission-ownership.test.js"],
  ["ordinary command rechecks destruction after method resolution","src/index.js","    const method=provider[name];\n    assertActive();\n    if(typeof method!==\"function\")throw new UnsupportedOperationError(name);\n    return await Reflect.apply","    const method=provider[name];\n    if(typeof method!==\"function\")throw new UnsupportedOperationError(name);\n    return await Reflect.apply","test/command-admission-ownership.test.js"],
  ["source command rechecks destruction after method resolution","src/index.js","    const method=provider[name];\n    assertActive();\n    if(typeof method!==\"function\")throw new UnsupportedOperationError(name);\n    if(loadingSource)","    const method=provider[name];\n    if(typeof method!==\"function\")throw new UnsupportedOperationError(name);\n    if(loadingSource)","test/command-admission-ownership.test.js"],
  ["track language uses its validated snapshot","src/index.js","choice.language=language;","choice.language=value.language;","test/provider-observation-snapshots.test.js"],
  ["text track kind uses its validated snapshot","src/index.js","choice.kind=trackKind;","choice.kind=value.kind;","test/provider-observation-snapshots.test.js"],
  ["live inference uses normalized duration","src/index.js","live:observedBoolean(state.live)??(duration===Infinity?true:null)","live:observedBoolean(state.live)??(state.duration===Infinity?true:null)","test/provider-observation-snapshots.test.js"],
  ["error code uses a single observed value","src/index.js","code:nonempty(code,Number.isFinite(code)?String(code):\"error\"),","code:nonempty(error?.code,Number.isFinite(error?.code)?String(error.code):\"error\"),","test/provider-observation-snapshots.test.js"],
  ["diagnostic rendition uses validated identity","src/diagnostics.js","renditionId:typeof renditionId==='string'&&renditionId.trim()?renditionId:null,","renditionId:typeof value.renditionId==='string'&&value.renditionId.trim()?value.renditionId:null,","test/provider-observation-snapshots.test.js"],
  ["diagnostic latency basis uses validated value","src/diagnostics.js","const basis=['live-edge','capture-to-display'].includes(latencyBasis)?latencyBasis:null;","const basis=['live-edge','capture-to-display'].includes(latencyBasis)?value.liveLatencyBasis:null;","test/provider-observation-snapshots.test.js"],
  [
    "source load lock",
    "src/index.js",
    "      if(loadingSource)throw new SourceLoadInProgressError();\n      const supported=getCapabilities().source;",
    "      if(loadingSource)return;\n      const supported=getCapabilities().source;",
    "test/source.test.js"
  ],
  [
    "source descriptor ownership",
    "src/source.js",
    "return Object.freeze({kind,src:src.trim()});",
    "return {kind,src:src.trim()};",
    "test/source.test.js"
  ],
  [
    "boolean state normalization",
    "src/index.js",
    "function observedBoolean(value){return typeof value===\"boolean\"?value:null}",
    "function observedBoolean(value){return value}",
    "test/state.test.js"
  ],
  [
    "live duration preservation",
    "src/index.js",
    "const duration=observedNumber(state.duration,0,Infinity,true);",
    "const duration=observedNumber(state.duration,0);",
    "test/state.test.js"
  ],
  [
    "playlist conditional navigation",
    "src/playlist.js",
    "if (job.expectedRevision !== undefined && job.expectedRevision !== revision) {",
    "if (false && job.expectedRevision !== undefined && job.expectedRevision !== revision) {",
    "test/playlist.test.js"
  ],
  ["auto-advance confirms an end after same-source replay","src/plugins/auto-advance.js","          if (dirty) return;","","test/auto-advance.test.js"],
  ["auto-advance waits for a settled end observation","src/plugins/auto-advance.js","if (state.ended !== true || state.seeking === true || !armed) return;","if (state.ended !== true || !armed) return;","test/auto-advance.test.js"],
  ["IMA defers terminal cleanup until manager acquisition returns","src/ads/ima.js","if(acquiringManager){pendingSettlement={outcome,error};return}","if(false){pendingSettlement={outcome,error};return}","test/ima-ads.test.js"],
  ["IMA prevents duplicate acquisition during synchronous manager opening","src/ads/ima.js","if(event.getUserRequestContext()!==key||settled||manager||acquiringManager)return;","if(event.getUserRequestContext()!==key||settled||manager)return;","test/ima-ads.test.js"],
  ["IMA does not continue after cancellation in cue point inspection","src/ads/ima.js","              const points=manager.getCuePoints();\n              if(settled)return;","              const points=manager.getCuePoints();","test/ima-ads.test.js"],
  ["IMA initializes with the validated slot snapshot","src/ads/ima.js","manager.init(width,height);","manager.init(size.width,size.height);","test/ima-size-ownership.test.js"],
  ["IMA stops reading slot dimensions after cancellation","src/ads/ima.js","const width=size?.width;\n              if(settled)return;","const width=size?.width;","test/ima-size-ownership.test.js"],
  ["IMA does not inspect slot dimensions after cancellation","src/ads/ima.js","              const size=getSize();\n              if(settled)return;","              const size=getSize();","test/ima-ads.test.js"],
  ["IMA stops adding event handlers after terminal settlement","src/ads/ima.js","          function listen(target,name,handler){\n            if(settled)return;","          function listen(target,name,handler){","test/ima-ads.test.js"],
  ["auto-advance source ownership","src/plugins/auto-advance.js","selection.currentIndex !== null && selection.pendingIndex === null &&\n          selection.currentSourceRevision === player.sourceRevision","selection.currentIndex !== null && selection.pendingIndex === null","test/auto-advance.test.js"],
  ["playlist conditional media revision","src/playlist.js","      if (!conditionalSourceMatches(job)) {\n        if (job.reload) throw new PlaylistReloadConflictError();","      if (false && !conditionalSourceMatches(job)) {\n        if (job.reload) throw new PlaylistReloadConflictError();","test/playlist.test.js"],
  ["playlist reentrant pending source guard","src/playlist.js","        if (!conditionalSourceMatches(job)) {\n          if (job.reload)","        if (false && !conditionalSourceMatches(job)) {\n          if (job.reload)","test/auto-advance.test.js"],
  ["playlist conditional play ownership","src/playlist.js","if (job.play && !player.sourceLoading && currentSourceRevision === player.sourceRevision)","if (job.play)","test/auto-advance.test.js"],
  ["ad completion conditional source ownership","src/ads/playlist.js","expectedRevision:before.revision,expectedSourceRevision:sourceRevision,play:false","expectedRevision:before.revision,play:false","test/ad-playlist.test.js"],
  ["playlist checks queued cancellation","src/playlist.js","      if(job.signal?.aborted){\n        if(job.reload) throw new PlaylistReloadConflictError();","      if(false){\n        if(job.reload) throw new PlaylistReloadConflictError();","test/playlist.test.js"],
  ["playlist checks cancellation after pending publication","src/playlist.js","        if(job.signal?.aborted){\n          if(job.reload) throw new PlaylistReloadConflictError();","        if(false){\n          if(job.reload) throw new PlaylistReloadConflictError();","test/playlist.test.js"],
  ["playlist suppresses follow-up play after cancellation","src/playlist.js","      if(job.signal?.aborted)return snapshot();","      if(false)return snapshot();","test/playlist.test.js"],
  ["auto-advance cancels queued navigation on removal","src/plugins/auto-advance.js","dirty = false; lifetime.abort();","dirty = false;","test/auto-advance.test.js"],
  ["ad completion forwards cancellation to playlist","src/ads/playlist.js","play:false,signal});","play:false});","test/ad-playlist.test.js"],
  ["recovery forwards cancellation to queued reload","src/recovery.js","expectedSourceRevision:sourceRevision,play:false,signal,canLoad:()=>!blocked()})","expectedSourceRevision:sourceRevision,play:false,canLoad:()=>!blocked()})","test/recovery.test.js"],
  ["playlist honors final source admission policy","src/playlist.js","if(!permitted){\n            if(job.reload) throw new PlaylistReloadConflictError();","if(false){\n            if(job.reload) throw new PlaylistReloadConflictError();","test/playlist.test.js"],
  ["recovery forwards current host ownership to reload admission","src/recovery.js",",canLoad:()=>!blocked()","","test/recovery.test.js"],
  [
    "playlist repeat boundary",
    "src/playlist.js",
    "return repeat && items.length > 1 ?",
    "return false && items.length > 1 ?",
    "test/playlist.test.js"
  ],
  [
    "resume source isolation",
    "src/resume.js",
    "const current = () => !player.destroyed && player.sourceRevision === revision;",
    "const current = () => !player.destroyed;",
    "test/resume.test.js"
  ],
  [
    "resume seekable range validation",
    "src/resume.js",
    "time>=start&&time<end",
    "true",
    "test/resume.test.js"
  ],
  ["resume rejects obsolete VOD metadata after timeline read","src/resume.js","      if (!restorable() || !validDuration(fresh) || !validPosition(time,fresh.duration)) return null;","      if (!restorable() || !validPosition(time,fresh.duration)) return null;","test/resume-timeline.test.js"],
  ["resume revalidates the saved position after timeline read","src/resume.js","      if (!restorable() || !validDuration(fresh) || !validPosition(time,fresh.duration)) return null;","      if (!restorable() || !validDuration(fresh)) return null;","test/resume-timeline.test.js"],
  ["media session retries failed metadata publication","src/media-session.js","      if(lastMetadata===value&&contentRevision===expectedContent)lastMetadata=unset;","","test/media-session.test.js"],
  ["media session retries pending metadata on refresh","src/media-session.js","    if(!current())return;\n    publishMetadata();\n    if(!current())return;\n    if(gate||player.sourceLoading){clearObservation();return}","    if(!current())return;\n    if(gate||player.sourceLoading){clearObservation();return}","test/media-session.test.js"],
  ["media session retains a newer successful metadata publication","src/media-session.js","      if(lastMetadata===value&&contentRevision===expectedContent)lastMetadata=unset;","      lastMetadata=unset;","test/media-session.test.js"],
  ["media session retries failed playback state publication","src/media-session.js","      if(lastPlayback===value)lastPlayback=unset;","","test/media-session.test.js"],
  ["MediaSession retries failed position writes on subsequent observations","src/media-session.js","        if(lastPosition===signature)lastPosition=unset;","","test/media-session.test.js"],
  ["dynamic error registration cannot silently publish a broken session","src/session.js","if(registrationError!==null)throw registrationError;","if(registrationError)throw registrationError;","test/session-dynamic-errors.test.js"],
  ["DAI checks every seekable range before seeking","src/ads/dai.js","time>=ranges.start(i)&&time<=ranges.end(i)","time<=ranges.end(i)","test/dai.test.js"],
  ["chapter command reserves before host gate","src/chapters.js","if(busy||!alive()||!chapters.items.some","if(busy||!current()||!chapters.items.some","test/content-time.test.js"],
  ["segment command reserves before host gate","src/segments.js","if(busy||!alive())return false;","if(busy||!current())return false;","test/content-time.test.js"],
  ["chapter rechecks liveness after coordinate resolver","src/chapters.js","const valid=()=>current()&&resolveContentCoordinates(player,coordinates)===mapping&&alive();","const valid=()=>current()&&resolveContentCoordinates(player,coordinates)===mapping;","test/content-time.test.js"],
  ["segment rechecks liveness after coordinate resolver","src/segments.js","const valid=()=>current()&&resolveContentCoordinates(player,coordinates)===mapping&&alive();","const valid=()=>current()&&resolveContentCoordinates(player,coordinates)===mapping;","test/content-time.test.js"],
  ["chapter index accepts its own open terminal interval","src/chapters.js","end !== Infinity && ","","test/chapters.test.js"],
  ["chapter intervals may meet at an exclusive end","src/chapters.js","chapter.end > next","chapter.end >= next","test/chapters.test.js"],
  ["disposing during cue registration cannot change track mode","src/chapters.js","if(active&&next.mode==='disabled')","if(next.mode==='disabled')","test/native-chapters.test.js"],
  [
    "chapter exclusive end",
    "src/chapters.js",
    "seconds < chapter.end",
    "seconds <= chapter.end",
    "test/chapters.test.js"
  ],
  [
    "thumbnail contiguous intervals",
    "src/thumbnails.js",
    "cues[i-1].end>cues[i].start",
    "cues[i-1].end>=cues[i].start",
    "test/thumbnails.test.js"
  ],
  [
    "thumbnail URL protocol",
    "src/thumbnails.js",
    "if (!['http:','https:'].includes(url.protocol)||url.username||url.password)",
    "if (url.username||url.password)",
    "test/thumbnails.test.js"
  ],
  [
    "automatic navigation revision guards",
    "src/plugins/auto-advance.js",
    "await playlist.next({ play, expectedRevision: selection.revision, expectedSourceRevision: observedSource, signal: lifetime.signal });",
    "await playlist.next({ play, signal: lifetime.signal });",
    "test/auto-advance.test.js"
  ],
  ["remote partial registration rollback","src/remote-playback.js","      try{target.addEventListener(name,fn)}\n      finally{\n        if(current.active)current.removers.push(remove);\n        else try{remove()}catch(error){report(error)}\n      }","      target.addEventListener(name,fn);\n      current.removers.push(remove);","test/remote-playback.test.js"],
  ["remote registration completed after destruction is released","src/remote-playback.js","        else try{remove()}catch(error){report(error)}","","test/remote-playback.test.js"],
  ["failed remote watch disables obsolete availability callbacks","src/remote-playback.js","if(!current.active||!current.watching)return;","if(!current.active)return;","test/remote-playback.test.js"],
  ["failed remote watch resets availability","src/remote-playback.js","              availability=null;\n              notify();","              notify();","test/remote-playback.test.js"],
  ["remote route publication excludes obsolete nested snapshots","src/remote-playback.js","if(destroyed||ticket!==publication)break;","if(destroyed)break;","test/remote-playback.test.js"],
  ["remote registration stops after synchronous destruction","src/remote-playback.js","      if(!current.active)return;\n      const remove=","      const remove=","test/remote-playback.test.js"],
  ["remote watch is not started after destruction","src/remote-playback.js","if(current.active&&typeof remote.watchAvailability==='function'","if(typeof remote.watchAvailability==='function'","test/remote-playback.test.js"],
  [
    "late remote watch cancellation",
    "src/remote-playback.js",
    "if(current.active)current.id=id;else cancelWatch(id,current.retiredByPolicy);",
    "if(current.active)current.id=id;",
    "test/remote-playback.test.js"
  ],
  ["Cast rechecks lifetime after request construction","src/cast.js","      assertActive();\n      const method=session.loadMedia;\n      requireConnected();\n      pendingLoads++;","      const method=session.loadMedia;\n      const connected=isConnected();\n      if(!connected)throw new Error('No active Cast session');\n      pendingLoads++;","test/cast.test.js"],
  ["Cast rechecks receiver connection at load admission","src/cast.js","      const method=session.loadMedia;\n      requireConnected();\n      pendingLoads++;","      const method=session.loadMedia;\n      assertActive();\n      pendingLoads++;","test/cast.test.js"],
  [
    "Cast autoplay default",
    "src/cast.js",
    "request.autoplay=false;",
    "request.autoplay=true;",
    "test/cast.test.js"
  ],
  [
    "factory own-property lookup",
    "src/browser.js",
    "Object.hasOwn(factories,source.kind) ? factories[source.kind] : undefined",
    "factories[source.kind]",
    "test/browser-source.test.js"
  ],
  [
    "media element session reservation",
    "src/browser.js",
    "if(reservedVideos.has(video))throw new VideoSourceInUseError();",
    "if(false&&reservedVideos.has(video))throw new VideoSourceInUseError();",
    "test/browser-source.test.js"
  ],
  [
    "plugin setup receiver",
    "src/index.js",
    "const result=setup.call(plugin,Object.freeze({",
    "const result=setup(Object.freeze({",
    "test/plugins.test.js"
  ],
  [
    "failed provider subscription deactivation",
    "src/index.js",
    "      active=false;\n      throw error;",
    "      throw error;",
    "test/plugins.test.js"
  ],
  [
    "provider subscription contract",
    "src/index.js",
    "if(typeof remove!==\"function\"){",
    "if(false){",
    "test/plugins.test.js"
  ],
  [
    "notification argument isolation",
    "src/index.js",
    "return subscribeOwned(notify=>provider.subscribe(notify),()=>listener(),stateListeners);",
    "return subscribeOwned(notify=>provider.subscribe(notify),listener,stateListeners);",
    "test/plugins.test.js"
  ],
  ["error observation rolls back attempted SDK registration","src/media-errors.js","      removers.push(()=>remove(handler));\n      add(handler);","      add(handler);\n      removers.push(()=>remove(handler));","test/playback-status.test.js"],
  ["error observation disables retained callbacks on teardown","src/media-errors.js","    active=false;\n    const failures=[];","    const failures=[];","test/playback-status.test.js"],
  ["error observation suppresses delivery during cleanup","src/media-errors.js","if(error!==null&&active)listener(error);","if(error!==null)listener(error);","test/playback-status.test.js"],
  [
    "partial media listener rollback",
    "src/media-events.js",
    "installed.push(event);add(event,handler)",
    "add(event,handler);installed.push(event)",
    "test/media-events.test.js"
  ],
  [
    "removed media listener isolation",
    "src/media-events.js",
    "const handler=()=>{if(active)listener()};",
    "const handler=()=>listener();",
    "test/media-events.test.js"
  ],
  ["analytics checks source ownership after clock","src/plugins/analytics.js","if(current())observe(state,time);","observe(state,time);","test/analytics.test.js"],
  ["QoE rejects startup clock rollback between observations","src/plugins/qoe.js","    if(startup&&(time<startup.time||previous?.time!=null&&time<previous.time))startup=null;","    if(startup&&time<startup.time)startup=null;","test/qoe.test.js"],
  ["QoE rejects startup clock rollback before the play marker","src/plugins/qoe.js","    if(startup&&(time<startup.time||previous?.time!=null&&time<previous.time))startup=null;","    if(startup&&previous?.time!=null&&time<previous.time)startup=null;","test/qoe.test.js"],
  ["QoE rebases startup position after failed observation","src/plugins/qoe.js","        startup={time,position:previous?.time!=null?metrics.lastPosition:null};","        startup={time,position:metrics.lastPosition};","test/qoe.test.js"],
  ["QoE preserves observed phase across failed state reads","src/plugins/qoe.js","          if(previous)previous.time=null;","          previous=null;","test/qoe.test.js"],
  ["QoE excludes invalidated state timing baseline","src/plugins/qoe.js","    const continuous=previous&&previous.time!==null&&usableGap(previous.time,time);","    const continuous=previous&&usableGap(previous.time,time);","test/qoe.test.js"],
  ["QoE detaches pending diagnostics on failed state reads","src/plugins/qoe.js","          diagnosticRead=null;lastDiagnosticRequest=null;diagnosticBaseline=null;","          lastDiagnosticRequest=null;diagnosticBaseline=null;","test/qoe.test.js"],
  ["QoE resets diagnostic throttle after failed state observation","src/plugins/qoe.js","          diagnosticRead=null;lastDiagnosticRequest=null;diagnosticBaseline=null;","          diagnosticRead=null;diagnosticBaseline=null;","test/qoe.test.js"],
  ["QoE clears stale telemetry after failed state observation","src/plugins/qoe.js","          startup=null;publishDiagnosticInvalidation();","          startup=null;","test/qoe.test.js"],
  ["QoE discards diagnostic counter baseline across a failed state observation","src/plugins/qoe.js","          diagnosticRead=null;lastDiagnosticRequest=null;diagnosticBaseline=null;","          diagnosticRead=null;lastDiagnosticRequest=null;","test/qoe.test.js"],
  ["QoE rechecks gate ownership after callback","src/plugins/qoe.js","    if(!alive(beforeGate))return false;","","test/qoe.test.js"],
  ["QoE rechecks synchronization ownership after publishing","src/plugins/qoe.js","    return alive(committed);","    return true;","test/qoe.test.js"],
  ["QoE skips playback errors when synchronization is invalidated","src/plugins/qoe.js","if(!sync()||!active||gate)return","sync();if(!active||gate)return","test/qoe.test.js"],
  ["QoE rechecks state observation after clock","src/plugins/qoe.js","        const time=clock();\n        if(stateRead!==token||!current(token))return;","        const time=clock();","test/qoe.test.js"],
  ["QoE rechecks diagnostic observation after clock","src/plugins/qoe.js","        const observedAt=clock();\n        if(diagnosticRead!==token||!current(token)||player.sourceLoading)return;","        const observedAt=clock();","test/qoe.test.js"],
  ["QoE rechecks startup marker after clock","src/plugins/qoe.js","        if(!current(token)||player.sourceLoading||progressed||startup||metrics.startupSeconds!==null)return false;","        if(false)return false;","test/qoe.test.js"],
  ["QoE reserves startup marker before callbacks","src/plugins/qoe.js","if(!active||marking)return false;","if(!active)return false;","test/qoe.test.js"],
  ["preferences reserve before storage and host callbacks","src/preferences.js","    applying=true;\n    try{\n      const version=generation,preferences=get();\n      const current=()=>bound()&&generation===version;\n      const applied=[],skipped=[];\n      const skip=(field,reason)=>skipped.push(Object.freeze({field,reason}));\n      const result=()=>Object.freeze({applied:Object.freeze(applied),skipped:Object.freeze(skipped),cancelled:!current()});\n      if(!current())return result();","    try{\n      const version=generation,preferences=get();\n      const current=()=>bound()&&generation===version;\n      const applied=[],skipped=[];\n      const skip=(field,reason)=>skipped.push(Object.freeze({field,reason}));\n      const result=()=>Object.freeze({applied:Object.freeze(applied),skipped:Object.freeze(skipped),cancelled:!current()});\n      if(!current())return result();\n      applying=true;","test/preferences.test.js"],
  ["preferences bind storage generation before reading","src/preferences.js","const version=generation,preferences=get();","const preferences=get(),version=generation;","test/preferences.test.js"],
  ["preferences skip a setter withdrawn by the final host gate","src/preferences.js","if(!current())break;\n        const supported=method&&preferenceMethod(field,player.capabilities,preference);","const supported=method&&preferenceMethod(field,player.capabilities,preference);\n        if(!current())break;","test/preferences.test.js"],
  ["preferences recheck ownership after final capability discovery","src/preferences.js","if(!alive()||generation!==version)break;","","test/preferences.test.js"],
  ["preferences recheck source boundary after host gate","src/preferences.js","allowed:()=>alive()&&!blocked()&&alive()","allowed:()=>alive()&&!blocked()","test/preferences.test.js"],
  [
    "analytics long-gap exclusion",
    "src/plugins/analytics.js",
    "elapsed>=0&&elapsed<=maxGapMs",
    "elapsed>=0",
    "test/analytics.test.js"
  ],
  [
    "native chapter mode restoration",
    "src/chapters.js",
    "if(restore&&track.mode==='hidden')track.mode='disabled'",
    "if(false&&restore&&track.mode==='hidden')track.mode='disabled'",
    "test/native-chapters.test.js"
  ],
  ["native track commands superseded by admitted source change","src/native.js","        const load=++generation;","        const load=generation;","test/native-track-admission.test.js"],
  ["native text selection checks initial command ownership","src/native.js","      if(admission!==selection||generation!==readGeneration())return;\n      if(id!==null&&!selected)","      if(generation!==readGeneration())return;\n      if(id!==null&&!selected)","test/native-track-admission.test.js"],
  ["native audio selection checks initial command ownership","src/native.js","      if(admission!==selection||generation!==readGeneration())return;\n      if (!selected)","      if(generation!==readGeneration())return;\n      if (!selected)","test/native-track-admission.test.js"],
  ["native text selection checks initial source ownership","src/native.js","      if(admission!==selection||generation!==readGeneration())return;\n      if(id!==null&&!selected)","      if(admission!==selection)return;\n      if(id!==null&&!selected)","test/native-track-admission.test.js"],
  ["native audio selection checks initial source ownership","src/native.js","      if(admission!==selection||generation!==readGeneration())return;\n      if (!selected)","      if(admission!==selection)return;\n      if (!selected)","test/native-track-admission.test.js"],
  ["native text selection stops after source replacement","src/native.js","        if(generation!==readGeneration())return;\n        if(command!==selection)return;\n        track.mode=","        if(command!==selection)return;\n        track.mode=","test/native-track-admission.test.js"],
  ["native audio selection stops after source replacement","src/native.js","        if(generation!==readGeneration())return;\n        if(command!==selection)return;\n        track.enabled=","        if(command!==selection)return;\n        track.enabled=","test/native-track-admission.test.js"],
  ["native nested text selection supersedes remaining writes","src/native.js","        if(command!==selection)return;\n        track.mode=","        track.mode=","test/tracks.test.js"],
  ["native nested audio selection supersedes remaining writes","src/native.js","        if(command!==selection)return;\n        track.enabled=","        track.enabled=","test/audio-tracks.test.js"],
  ["native cleanup retains the original track event targets","src/native.js","      const trackEvents=[\"change\",\"addtrack\",\"removetrack\"];\n      // Cleanup must use the same event targets as registration.\n      const textTracks=video.textTracks,audioTracks=video.audioTracks;\n      if(textTracks)events.push(...trackEvents);\n      if(audioTracks)events.push(...trackEvents.map(event=>\"audio:\"+event));\n      const target=event=>event===\"fullscreenchange\"?document:event.startsWith(\"audio:\")?audioTracks:trackEvents.includes(event)?textTracks:video;","      const trackEvents=[\"change\",\"addtrack\",\"removetrack\"];\n      if(video.textTracks)events.push(...trackEvents);\n      if(video.audioTracks)events.push(...trackEvents.map(event=>\"audio:\"+event));\n      const target=event=>event===\"fullscreenchange\"?document:event.startsWith(\"audio:\")?video.audioTracks:trackEvents.includes(event)?video.textTracks:video;","test/audio-tracks.test.js"],
  ["native picture-in-picture observes the video tree","src/native.js","pictureInPicture:document&&\"pictureInPictureElement\" in document?pictureInPictureElement()===video:null","pictureInPicture:document&&\"pictureInPictureElement\" in document?document.pictureInPictureElement===video:null","test/media-features.test.js"],
  ["native picture-in-picture entry respects current ownership","src/native.js","if(pictureInPictureElement()!==video)await video.requestPictureInPicture()","if(document.pictureInPictureElement!==video)await video.requestPictureInPicture()","test/media-features.test.js"],
  ["native picture-in-picture exit respects current ownership","src/native.js","if(pictureInPictureElement()===video)await document.exitPictureInPicture()","if(document.pictureInPictureElement===video)await document.exitPictureInPicture()","test/media-features.test.js"],
  ["native picture-in-picture retains structural document fallback","src/native.js","return root&&\"pictureInPictureElement\" in root?root.pictureInPictureElement:document?.pictureInPictureElement;","return root?.pictureInPictureElement;","test/media-features.test.js"],
  [
    "native fullscreen permission",
    "src/native.js",
    "document.fullscreenEnabled!==false&&",
    "true&&",
    "test/media-features.test.js"
  ],
  [
    "Vimeo playback rate event",
    "src/vimeo.js",
    "\"volumechange\",\"playbackratechange\"",
    "\"volumechange\",\"ratechange\"",
    "test/providers.test.js"
  ],
  [
    "Vimeo buffering observation",
    "src/vimeo.js",
    "if(event===\"bufferstart\")observe(true);",
    "if(event===\"bufferstart\")observe(false);",
    "test/providers.test.js"
  ],
  [
    "Vimeo audio role identity",
    "src/vimeo.js",
    "for(const {language,kind,label,enabled} of await invoke(\"getAudioTracks\")){",
    "for(const {language,kind:ignoredKind,label,enabled} of await invoke(\"getAudioTracks\")){\n        const kind='main';",
    "test/providers.test.js"
  ],
  [
    "Vimeo pending loading",
    "src/vimeo.js",
    "loading:pendingLoads>0?true:null",
    "loading:null",
    "test/providers.test.js"
  ],
  ["HLS stale subtitle commands cannot override newer visibility","src/hls.js","if(command===subtitleCommand&&typeof hls.subtitleDisplay===\"boolean\")","if(typeof hls.subtitleDisplay===\"boolean\")","test/hls.test.js"],
  ["HLS source changes invalidate pending subtitle visibility","src/hls.js","    subtitleCommand++;\n    return ++loadGeneration;","    return ++loadGeneration;","test/hls.test.js"],
  [
    "HLS live playlist classification",
    "src/hls.js",
    "live:typeof live===\"boolean\"?live:state.live===true?true:null",
    "live:state.live",
    "test/live.test.js"
  ],
  [
    "HLS live sync target",
    "src/hls.js",
    "native.seek(target);",
    "native.seek(0);",
    "test/live.test.js"
  ],
  ["Shaka source changes supersede pending audio commands","src/shaka.js","    audioCommand++;\n    qualityCommand++;","    qualityCommand++;","test/shaka.test.js"],
  ["Shaka rechecks audio ownership after initial lookup","src/shaka.js","        if (admission !== audioCommand) return;","","test/shaka.test.js"],
  ["Shaka valid audio selection advances command identity","src/shaka.js","const command = ++audioCommand;","const command = audioCommand;","test/shaka.test.js"],
  ["Shaka rechecks text ownership after initial lookup","src/shaka.js","      if (admission !== textCommand) return;","","test/shaka.test.js"],
  ["Shaka source changes supersede pending quality commands","src/shaka.js","    qualityCommand++;\n    textCommand++;","    textCommand++;","test/shaka.test.js"],
  ["Shaka checks quality ownership after initial variant lookup","src/shaka.js","      if (admission !== qualityCommand) return;","","test/shaka.test.js"],
  ["Shaka stale text commands cannot override visibility","src/shaka.js","if (command === textCommand) setTextVisibility(command, true);","setTextVisibility(textCommand, true);","test/shaka.test.js"],
  ["Shaka source changes invalidate pending text visibility","src/shaka.js","    textCommand++;\n    ids.clear();","    ids.clear();","test/shaka.test.js"],
  ["Shaka explicit text disable invalidates pending visibility","src/shaka.js","      if (id === null) {\n        textCommand++;","      if (id === null) {","test/shaka.test.js"],
  ["Shaka automatic quality supersedes an earlier manual command","src/shaka.js","      if (id === 'auto') {\n        const command = ++qualityCommand;","      if (id === 'auto') {\n        const command = qualityCommand;","test/shaka.test.js"],
  ["Shaka latest manual quality wins after nested configuration","src/shaka.js","      if (qualityCommand !== admission) return;\n      const command = ++qualityCommand;","      if (qualityCommand !== admission) return;\n      const command = qualityCommand;","test/shaka.test.js"],
  ["Shaka rechecks quality ownership after reading current variants","src/shaka.js","        if (command !== qualityCommand) return;\n        if (!current) throw new RangeError('Unknown Shaka quality');","      if (!current) throw new RangeError('Unknown Shaka quality');","test/shaka.test.js"],
  ["Shaka revalidates manual variant after ABR configuration","src/shaka.js","const current = variants().find(candidate => idFor('quality', candidate.id) === id);","const current = track;","test/shaka.test.js"],
  [
    "Shaka authoritative live seek range",
    "src/shaka.js",
    "return {...timeline,seekable:Number.isFinite(start)&&Number.isFinite(end)&&start>=0&&end>start?[[start,end]]:[]};",
    "return timeline;",
    "test/live.test.js"
  ],
  [
    "native live range end",
    "src/native.js",
    "video.currentTime=end;",
    "video.currentTime=start;",
    "test/live.test.js"
  ],
  [
    "live resume exclusion",
    "src/resume.js",
    "state.live !== true && state.loading !== true && Number.isFinite(state.duration)",
    "state.loading !== true && Number.isFinite(state.duration)",
    "test/resume.test.js"
  ],
  ["YouTube confirmation belongs to the initiating cue","src/youtube.js","    if(revision!==observationRevision)return true;","","test/youtube-source-observation.test.js"],
  ["YouTube successful state read respects source revision","src/youtube.js","return revision===observationRevision?snapshot:unavailableState();","return snapshot;","test/youtube-source-observation.test.js"],
  ["YouTube obsolete state read failures are ignored","src/youtube.js","      if(revision===observationRevision)throw error;\n      return unavailableState();","      throw error;","test/youtube-source-observation.test.js"],
  ["YouTube successful rate read respects source revision","src/youtube.js","return revision===observationRevision?rates:[];","return rates;","test/youtube-source-observation.test.js"],
  ["YouTube obsolete rate read failures are ignored","src/youtube.js","      if(revision===observationRevision)throw error;\n      return [];","      throw error;","test/youtube-source-observation.test.js"],
  ["YouTube accepted nested cue supersedes older identity assignment","src/youtube.js","        if(revision!==observationRevision)return;\n        requestedId=nextId;","        requestedId=nextId;","test/youtube-source-observation.test.js"],
  ["YouTube retired timers cannot poll SDK","src/youtube.js","    if(polling!==owner)return;","","test/youtube-polling-ownership.test.js"],
  ["YouTube ignores obsolete successful polling observations","src/youtube.js","    if(!ownsObservation(owner,revision))return;","","test/youtube-polling-ownership.test.js"],
  ["YouTube ignores obsolete polling failures","src/youtube.js","      if(ownsObservation(owner,revision))previous=undefined;","      previous=undefined;","test/youtube-polling-ownership.test.js"],
  ["YouTube cue admission invalidates pending observations","src/youtube.js","        observationRevision++;","","test/youtube-polling-ownership.test.js"],
  ["YouTube stops obsolete polling delivery between subscribers","src/youtube.js","      if(!ownsObservation(owner,revision))break;","","test/youtube-polling-ownership.test.js"],
  [
    "YouTube unknown state handling",
    "src/youtube.js",
    "ended:knownState?state===0:null",
    "ended:state===0",
    "test/live.test.js"
  ],
  [
    "native duplicate media load",
    "src/native.js",
    "        video.src=src;",
    "        video.src=src;\n        video.load();",
    "test/source.test.js"
  ],
  [
    "plugin descriptor reentrancy guard",
    "src/index.js",
    "      installingPlugin=true;\n      let id,setup;",
    "      let id,setup;",
    "test/plugins.test.js"
  ],
  [
    "synchronous plugin cleanup contract",
    "src/index.js",
    "ensureSyncCleanup(cleanup(),\"Plugin cleanup\")",
    "cleanup()",
    "test/plugins.test.js"
  ],
  [
    "native source transition isolation",
    "src/native.js",
    "    if(video.currentSrc===requestedSrc&&video.readyState>=1)",
    "    if(video.readyState>=1)",
    "test/providers.test.js"
  ],
  [
    "auto-advance pending read detachment",
    "src/plugins/auto-advance.js",
    "      function invalidateObservation() {\n        readToken = null;\n        armed = false;",
    "      function invalidateObservation() {\n        armed = false;",
    "test/auto-advance.test.js"
  ],
  [
    "auto-advance loading guard",
    "src/plugins/auto-advance.js",
    "if (state.loading === true || state.live === true)",
    "if (state.live === true)",
    "test/auto-advance.test.js"
  ],
  [
    "auto-advance paused and seeking guard",
    "src/plugins/auto-advance.js",
    "state.ended === false && state.paused !== true && state.seeking !== true",
    "state.ended === false",
    "test/auto-advance.test.js"
  ],
  [
    "timeline range merging",
    "src/index.js",
    "if(previous&&range[0]<=previous[1])",
    "if(false&&previous&&range[0]<=previous[1])",
    "test/media-features.test.js"
  ],
  [
    "timeline finite boundaries",
    "src/index.js",
    "!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<start",
    "start<0||end<start",
    "test/media-features.test.js"
  ],
  [
    "display boolean normalization",
    "src/index.js",
    "fullscreen:observedBoolean(state.fullscreen),pictureInPicture:observedBoolean(state.pictureInPicture)",
    "fullscreen:state.fullscreen,pictureInPicture:state.pictureInPicture",
    "test/media-features.test.js"
  ],
  [
    "provider error severity normalization",
    "src/index.js",
    "fatal:observedBoolean(error?.fatal)",
    "fatal:error?.fatal??null",
    "test/playback-status.test.js"
  ],
  [
    "analytics old-source read detachment",
    "src/plugins/analytics.js",
    "          observedRevision=player.sourceRevision;\n          readToken=null;",
    "          observedRevision=player.sourceRevision;",
    "test/analytics.test.js"
  ],
  [
    "resume destroyed player guard",
    "src/resume.js",
    "const current = () => !player.destroyed && player.sourceRevision === revision;",
    "const current = () => player.sourceRevision === revision;",
    "test/resume.test.js"
  ],
  [
    "resume older write ordering",
    "src/resume.js",
    "sequence<=lastWrite || !validDuration(state)",
    "!validDuration(state)",
    "test/resume.test.js"
  ],
  [
    "resume clear invalidation",
    "src/resume.js",
    "lastWrite=++observationSequence;\n    restoreSequence++;",
    "restoreSequence++;",
    "test/resume.test.js"
  ],
  [
    "resume newer restore guard",
    "src/resume.js",
    "ticket===restoreSequence&&write===lastWrite",
    "write===lastWrite",
    "test/resume.test.js"
  ],
  ["resume preserves newer playback observations","src/resume.js","if(sequence<=lastObservation)return;","","test/resume.test.js"],
  ["resume respects clears inside storage callbacks","src/resume.js","if(sequence<=lastWrite)return null;","","test/resume.test.js"],
  ["resume explicit writes remember their coordinates","src/resume.js","baselineMapping=mapping;\n    lastWriteWasClear=complete;","lastWriteWasClear=complete;","test/content-time.test.js"],
  ["resume autosave detaches obsolete coordinate observations","src/resume.js","if(readToken&&readToken.mapping!==mapping)readToken=null;","","test/content-time.test.js"],
  ["resume autosave suppresses obsolete read failures","src/resume.js","if(alive()){\n              try{if(valid())report(error)}catch(mappingError){if(alive())report(mappingError)}\n            }","report(error);","test/content-time.test.js"],
  ["resume autosave resets throttling on mapping replacement","src/resume.js","previousTime=null;previousPaused=null;previousEnded=false;\n  }","previousPaused=null;previousEnded=false;\n  }","test/content-time.test.js"],
  [
    "resume loading exclusion",
    "src/resume.js",
    "state.live !== true && state.loading !== true && Number.isFinite(state.duration)",
    "state.live !== true && Number.isFinite(state.duration)",
    "test/resume.test.js"
  ],
  [
    "source begin invalidation",
    "src/index.js",
    "        invalidateState();\n        await invoke(\"loadSource\",request);",
    "        await invoke(\"loadSource\",request);",
    "test/source.test.js"
  ],
  [
    "source settlement invalidation",
    "src/index.js",
    "        loadingSource=false;\n        invalidateState();",
    "        loadingSource=false;",
    "test/source.test.js"
  ],
  ["source reads do not inspect obsolete provider results","src/index.js","      // Do not inspect results from a replaced source or destroyed player.\n      if(!current())return unavailable();","      // Do not inspect results from a replaced source or destroyed player.","test/source-observation-ownership.test.js"],
  ["source normalization cannot publish after invalidation","src/index.js","      return current()?result:unavailable();","      return result;","test/source-observation-ownership.test.js"],
  ["obsolete provider read failures cannot escape current source","src/index.js","    }catch(error){\n      if(!current())return unavailable();\n      throw error;","    }catch(error){\n      throw error;","test/source-observation-ownership.test.js"],
  [
    "source pending observation isolation",
    "src/index.js",
    "    if(!current())return unavailable();\n    try{\n      const value=await method.call(provider);",
    "    try{\n      const value=await method.call(provider);",
    "test/source.test.js"
  ],
  [
    "provider observer failure isolation",
    "src/index.js",
    "      }catch(error){reportListenerError(error)}",
    "      }catch(error){throw error}",
    "test/plugins.test.js"
  ],
  [
    "choice duplicate identity rejection",
    "src/index.js",
    "if(ids.has(id))throw new TypeError(\"Duplicate \"+kind+\" choice id\");",
    "if(false)throw new TypeError(\"Duplicate \"+kind+\" choice id\");",
    "test/choices.test.js"
  ],
  [
    "choice active type validation",
    "src/index.js",
    "typeof label!==\"string\"||typeof active!==\"boolean\"",
    "typeof label!==\"string\"",
    "test/choices.test.js"
  ],
  [
    "choice text kind validation",
    "src/index.js",
    "if(trackKind!==\"subtitles\"&&trackKind!==\"captions\")",
    "if(false)",
    "test/choices.test.js"
  ],
  [
    "rate normalization",
    "src/index.js",
    "return Object.freeze([...rates].sort((a,b)=>a-b));",
    "return Object.freeze([...rates]);",
    "test/choices.test.js"
  ],
  [
    "rate validity",
    "src/index.js",
    "if(!Number.isFinite(value)||value<=0)throw new RangeError(\"Invalid playback rate observation\");",
    "if(false)throw new RangeError(\"Invalid playback rate observation\");",
    "test/choices.test.js"
  ],
  [
    "nonblank identifier validation",
    "src/index.js",
    "typeof value===\"string\"&&value.trim().length>0",
    "typeof value===\"string\"&&value.length>0",
    "test/choices.test.js"
  ],
  [
    "source command load barrier",
    "src/index.js",
    "    if(loadingSource)throw new SourceLoadInProgressError();\n    sourceCommands.set",
    "    sourceCommands.set",
    "test/source-conflicts.test.js"
  ],
  [
    "in-flight command source-switch barrier",
    "src/index.js",
    "if(sourceCommands.size)throw new SourceCommandInProgressError([...sourceCommands.keys()]);",
    "if(false)throw new SourceCommandInProgressError([...sourceCommands.keys()]);",
    "test/source-conflicts.test.js"
  ],
  [
    "concurrent source command accounting",
    "src/index.js",
    "if(remaining)sourceCommands.set(name,remaining);",
    "if(false)sourceCommands.set(name,remaining);",
    "test/source-conflicts.test.js"
  ],
  [
    "playlist pre-admission rejection preserves selection",
    "src/playlist.js",
    "if (player.sourceRevision !== previousSourceRevision) { currentIndex = null; currentSourceRevision = null; }",
    "{ currentIndex = null; currentSourceRevision = null; }",
    "test/playlist.test.js"
  ],
  [
    "factory initial source adoption",
    "src/browser.js",
    "if(owned.initialSourceAccepted!==true)await player.loadSource(source);",
    "await player.loadSource(source);",
    "test/browser-source.test.js"
  ],
  [
    "factory adoption flag validation",
    "src/browser.js",
    "if(owned.initialSourceAccepted!==undefined&&typeof owned.initialSourceAccepted!=='boolean')",
    "if(false)",
    "test/browser-source.test.js"
  ],
  ["embed mount rollback removes partially attached wrapper","src/embeds.js","try{wrapper.remove()}catch(cleanup){throw new AggregateError([error,cleanup],'Embed mount initialization failed')}","if(false)wrapper.remove();","test/embeds.test.js"],
  ["YouTube observes cancellation after mounting","src/embeds.js","    try{\n      checkAbort(signal);\n      const origin=","    try{\n      const origin=","test/embeds.test.js"],
  ["Vimeo observes cancellation after mounting","src/embeds.js","    try{\n      checkAbort(signal);\n      engine=new Player(target,{...options","    try{\n      engine=new Player(target,{...options","test/embeds.test.js"],
  ["embed disposal shares terminal result","src/embeds.js","if(closing)return closing;","if(closing)return Promise.resolve();","test/embeds.test.js"],
  [
    "YouTube readiness error race",
    "src/embeds.js",
    "if(initialError)throw initialError;",
    "if(false)throw initialError;",
    "test/embeds.test.js"
  ],
  [
    "session synchronous destruction",
    "src/browser.js",
    "        try{player.destroy()}catch(error){\n          if(!player.destroyed){\n            // The core can refuse destruction during plugin setup. Do not\n            // detach the engine underneath a still-active controller.\n            closing=undefined;\n            reject(error);\n            return attempt;\n          }\n          failures.push(error);\n        }\n        void (async()=>{",
    "        void (async()=>{\n          await Promise.resolve();\n          try{player.destroy()}catch(error){failures.push(error)}",
    "test/browser-source.test.js"
  ],
  [
    "session teardown refused by active controller",
    "src/browser.js",
    "          if(!player.destroyed){",
    "          if(false){",
    "test/browser-source.test.js"
  ],
  [
    "YouTube managed cue identity guard",
    "src/youtube.js",
    "requestedId=nextId;",
    "requestedId=null;",
    "test/providers.test.js"
  ],
  [
    "YouTube stale rate observations",
    "src/youtube.js",
    "    if(transitioning())return [];\n    try{",
    "    try{",
    "test/providers.test.js"
  ],
  [
    "Shaka attach abort boundary",
    "src/browser.js",
    "await abortableOpeningStep(()=>engine.attach(video),signal);",
    "await engine.attach(video);",
    "test/browser-source.test.js"
  ],
  [
    "Shaka initial load abort boundary",
    "src/browser.js",
    "await abortableOpeningStep(()=>provider.loadSource(source),signal);",
    "await provider.loadSource(source);",
    "test/browser-source.test.js"
  ],
  [
    "Shaka opening-only signal",
    "src/browser.js",
    "if(!initial)return await provider.loadSource(source);",
    "if(false)return await provider.loadSource(source);",
    "test/browser-source.test.js"
  ],
  [
    "history committed source identity",
    "src/history.js",
    "||selection.currentSourceRevision!==player.sourceRevision",
    "",
    "test/history.test.js"
  ],
  [
    "history completed status retention",
    "src/history.js",
    "if(old?.completed)return old;",
    "if(false)return old;",
    "test/history.test.js"
  ],
  [
    "history seekable position validation",
    "src/content-time.js",
    "target>=start&&(target<end||allowEnd&&target===end&&target===raw.duration)",
    "true",
    "test/history.test.js"
  ],
  [
    "history late playback restoration guard",
    "src/history.js",
    "&&fresh.paused===true",
    "",
    "test/history.test.js"
  ],
  [
    "history clear invalidates pending writes and restores",
    "src/history.js",
    "lastWrite=++sequence;restoreSequence++;",
    "",
    "test/history.test.js"
  ],
  [
    "segment exclusive end",
    "src/segments.js",
    "seconds<segment.end",
    "seconds<=segment.end",
    "test/segments.test.js"
  ],
  [
    "segment contiguous boundaries",
    "src/segments.js",
    "items[i-1].end>items[i].start",
    "items[i-1].end>=items[i].start",
    "test/segments.test.js"
  ],
  [
    "segment source revision isolation",
    "src/segments.js",
    "&&player.sourceRevision===revision",
    "",
    "test/segments.test.js"
  ],
  [
    "segment fresh candidate after timeline read",
    "src/segments.js",
    "fresh=>candidate(fresh)?.id===segment.id",
    "()=>true",
    "test/segments.test.js"
  ],
  [
    "segment exact seek range validation",
    "src/content-time.js",
    "target>=start&&(target<end||allowEnd&&target===end&&target===raw.duration)",
    "true",
    "test/segments.test.js"
  ],
  ["raw segment requalifies newly admitted timeline","src/content-time.js","if(timeline!==null)break;","break;","test/segments.test.js"],
  ["raw segment withdrawal requires confirmed VOD","src/content-time.js","if(observedTimeline&&state.live!==false)return null;","","test/segments.test.js"],
  ["raw segment ignores retired timeline error","src/content-time.js","if(player.capabilities.timeline)throw error;","throw error;","test/segments.test.js"],
  ["ad provider rejection revokes context before error observers","src/ads.js","        // The rejected attempt no longer owns playback or skip authority.\n        // Revoke its context before invoking reentrant diagnostic observers.\n        op.attempt=null;\n        failed=true;report(error,op,provider);event('provider-error',op,provider);","        failed=true;report(error,op,provider);event('provider-error',op,provider);\n        op.attempt=null;","test/ad-attempt-ownership.test.js"],
  ["advertising stops source observations after reentrant teardown","src/ads.js","    syncRevision();\n    // Revision publication can synchronously remove the plugin or destroy playback.\n    if(!installed||disposed||player.destroyed)return;\n    dirty=true;","    syncRevision();\n    dirty=true;","test/ad-observation-ownership.test.js"],
  ["explicit advertising operation detaches stale observations","src/ads.js","if(mode!=='auto'){readToken=null;dirty=true}","if(mode!=='auto'){dirty=true}","test/ads.test.js"],
  ["advertising snapshot publication is monotonic under reentrancy","src/ads.js","if(ticket!==publication)break;","if(false)break;","test/ads.test.js"],
  ["ads stale playing observation cannot resolve schedule", "src/ads.js", "        armed=true;\n        if(dirty)return;\n        const due=", "        armed=true;\n        const due=", "test/ad-observation-freshness.test.js"],
  ["ads stale ended observation cannot resolve schedule", "src/ads.js", "          if(!armed||state.seeking===true)return;\n          if(dirty)return;", "          if(!armed||state.seeking===true)return;", "test/ad-observation-freshness.test.js"],
  ["ads recheck mid-roll admission after schedule resolution", "src/ads.js", "        if(!valid()||operation)return;\n        if(dirty)return;\n        if(due)await operate([due],'auto',state);", "        if(!valid()||operation)return;\n        if(due)await operate([due],'auto',state);", "test/ad-observation-freshness.test.js"],
  ["ads recheck post-roll admission after schedule resolution", "src/ads.js", "          if(!valid()||operation)return;\n          if(dirty)return;\n          armed=false;", "          if(!valid()||operation)return;\n          armed=false;", "test/ad-observation-freshness.test.js"],
  ["ads retain playback arming from a superseded playing observation", "src/ads.js", "        armed=true;\n        if(dirty)return;\n        const due=", "        if(dirty)return;\n        armed=true;\n        const due=", "test/ad-observation-freshness.test.js"],
  ["ads retain ended arming until fresh schedule admission", "src/ads.js", "          const due=currentSchedule().post.filter(value=>!attempted.has(value.id));\n          if(!valid()||operation)return;\n          if(dirty)return;\n          armed=false;", "          armed=false;\n          const due=currentSchedule().post.filter(value=>!attempted.has(value.id));\n          if(!valid()||operation)return;\n          if(dirty)return;", "test/ad-observation-freshness.test.js"],
  ["ads reject seeking end observations","src/ads.js","if(!armed||state.seeking===true)return;","if(!armed)return;","test/ads.test.js"],
  ["ads reread superseded postroll completion sample", "src/ads.js", "              }while(dirty);", "              }while(false);", "test/ad-completion-freshness.test.js"],
  ["ads do not discard completion for notifications before postroll cleanup", "src/ads.js", "                dirty=false;\n                fresh=await player.getState();", "                if(dirty)return;\n                fresh=await player.getState();", "test/ad-completion-freshness.test.js"],
  ["ads resume ordinary scheduling after postroll playback resumes", "src/ads.js", "fresh.loading!==true&&fresh.live!==true)dirty=true;", "fresh.loading!==true&&fresh.live!==true){}", "test/ad-completion-freshness.test.js"],
  ["ads completion rejects loading after postroll", "src/ads.js", "if(fresh.ended!==true||fresh.loading===true||", "if(fresh.ended!==true||", "test/ad-completion-freshness.test.js"],
  ["ads completion rejects live after postroll", "src/ads.js", "                fresh.live===true||fresh.seeking===true){", "                fresh.seeking===true){", "test/ad-completion-freshness.test.js"],
  ["ads completion rejects seeking after postroll", "src/ads.js", "                fresh.live===true||fresh.seeking===true){", "                fresh.live===true){", "test/ad-completion-freshness.test.js"],
  ["ads revalidate completion after postroll cleanup","src/ads.js","if(fresh.ended!==true||fresh.loading===true||","if(fresh.loading===true||","test/ads.test.js"],
  ["ads preserve cancelled provider aggregate failure diagnostics","src/ads.js","if(error instanceof AggregateError)report(error,op,provider);","if(false)report(error,op,provider);","test/ads.test.js"],
  ["ads capture observer error context before dispatch","src/ads.js","Promise.resolve(fn(value)).catch(error=>reportContext(error,context))","Promise.resolve(fn(value)).catch(error=>report(error,op,provider))","test/ads.test.js"],
  ["manual ad cancels pending next-episode decision","src/ads.js","else previousCompletion.abort(cancellation('Manual advertising break requested'));","else {}","test/ad-playlist.test.js"],
  ["advertising publishes reservation before aborting previous completion","src/ads.js","operation=op;\n    // Publish the reservation before aborting the previous decision: abort\n    // listeners are application code and can synchronously reenter commands.\n    if(mode!=='auto'&&completion){\n      const previousCompletion=completion;completion=null;armed=false;\n      if(mode==='play')previousCompletion.abort(cancellation('Content replayed'));\n      else previousCompletion.abort(cancellation('Manual advertising break requested'));\n    }\n    notify();return op;","// Publish the reservation before aborting the previous decision: abort\n    // listeners are application code and can synchronously reenter commands.\n    if(mode!=='auto'&&completion){\n      const previousCompletion=completion;completion=null;armed=false;\n      if(mode==='play')previousCompletion.abort(cancellation('Content replayed'));\n      else previousCompletion.abort(cancellation('Manual advertising break requested'));\n    }\n    operation=op;notify();return op;","test/ad-playlist.test.js"],
  [
    "ads started waterfall boundary",
    "src/ads.js",
    "if(attempt.started){result='failed';break}",
    "if(false){result='failed';break}",
    "test/ads.test.js"
  ],
  [
    "ads source cancellation",
    "src/ads.js",
    "operation?.controller.abort(cancellation('Content source changed'));",
    "",
    "test/ads.test.js"
  ],
  [
    "IMA correlation of manager response",
    "src/ads/ima.js",
    "if(event.getUserRequestContext()!==key||settled||manager||acquiringManager)return;",
    "if(settled||manager||acquiringManager)return;",
    "test/ima-ads.test.js"
  ],
  ["linear ads discard cancelled resolver data before inspection","src/ads/linear.js","        aborted(context.signal);\n        const list=clips(resolved,context.signal);","        const list=clips(resolved,context.signal);","test/linear-resolution-ownership.test.js"],
  ["linear ad end requires current resource identity","src/ads/linear.js","task.requested&&video.currentSrc===video.src&&video.readyState>=1&&video.ended===true","task.requested&&video.readyState>=1&&video.ended===true","test/linear-ads.test.js"],
  ["linear ad end requires replacement metadata","src/ads/linear.js","task.requested&&video.currentSrc===video.src&&video.readyState>=1&&video.ended===true","task.requested&&video.currentSrc===video.src&&video.ended===true","test/linear-ads.test.js"],
  ["linear ad outcome observes cancellation after terminal cleanup","src/ads/linear.js","        aborted(context.signal);\n        return skipped?'skipped':'completed';","        return skipped?'skipped':'completed';","test/linear-ads.test.js"],
  ["IMA outcome observes cancellation after terminal cleanup","src/ads/ima.js","        if(signal.aborted)throw abortReason(signal);\n        return outcome;","        return outcome;","test/ima-ads.test.js"],
  [
    "linear ad media ownership",
    "src/ads/linear.js",
    "if(active||reservedElements.has(video))",
    "if(active)",
    "test/linear-ads.test.js"
  ],
  ["countdown ignores obsolete clock observations","src/countdown.js","      if(active!==decision)return;\n      if(decision.signal.aborted){finish(decision,false);return}\n      if(!Number.isFinite(time)","      if(decision.signal.aborted){finish(decision,false);return}\n      if(!Number.isFinite(time)","test/countdown.test.js"],
  ["countdown reserves before clock initialization","src/countdown.js","        active=decision;\n        try{\n          signal.addEventListener('abort',decision.abort,{once:true});\n          if(signal.aborted){finish(decision,false);return}\n          const started=now();","        try{\n          signal.addEventListener('abort',decision.abort,{once:true});\n          if(signal.aborted){finish(decision,false);return}\n          const started=now();\n          active=decision;","test/countdown.test.js"],
  [
    "countdown explicit cancellation result",
    "src/countdown.js",
    "cancel(){return active?finish(active,false):false}",
    "cancel(){return active?finish(active,true):false}",
    "test/countdown.test.js"
  ],
  [
    "countdown reentrant observation isolation",
    "src/countdown.js",
    "      if(state!==snapshot)break;",
    "",
    "test/countdown.test.js"
  ],
  [
    "ad completion gate cancellation",
    "src/ads/playlist.js",
    "if(!proceed||!valid())return;",
    "if(!valid())return;",
    "test/ad-playlist.test.js"
  ],
  [
    "ad completion fresh ended observation",
    "src/ads/playlist.js",
    "||state.ended!==true||state.loading===true",
    "||state.loading===true",
    "test/ad-playlist.test.js"
  ],
  [
    "ad replay cancels previous end decision",
    "src/ads.js",
    "if(mode==='play')previousCompletion.abort(cancellation('Content replayed'));",
    "if(mode==='play'){}",
    "test/ad-playlist.test.js"
  ],
  [
    "preferences source identity",
    "src/preferences.js",
    "&&player.sourceRevision===revision",
    "",
    "test/preferences.test.js"
  ],
  [
    "preferences latest capture per field",
    "src/preferences.js",
    "Object.entries(patch).filter(([field])=>tickets.get(field)===ticket)",
    "Object.entries(patch)",
    "test/preferences.test.js"
  ],
  [
    "preferences application edit invalidation",
    "src/preferences.js",
    "bound()&&generation===version",
    "bound()",
    "test/preferences.test.js"
  ],
  [
    "preferences semantic track label matching",
    "src/preferences.js",
    "&&(!preference.label||choice.label===preference.label)",
    "",
    "test/preferences.test.js"
  ],
  [
    "preferences unavailable manual quality",
    "src/preferences.js",
    "choice.id!=='auto'&&choice.label===preference.label);\n  return matching.length===1?matching[0].id:undefined;",
    "choice.id!=='auto'&&choice.label===preference.label);\n  return matching.length>0?matching[0].id:undefined;",
    "test/preferences.test.js"
  ],
  [
    "preferences explicit captions off",
    "src/preferences.js",
    "value=preference===false?null:resolveTrack",
    "value=preference===false?'':resolveTrack",
    "test/preferences.test.js"
  ],
  [
    "preferences advertised rate validation",
    "src/preferences.js",
    "if(c.playbackRates&&!(await player.getPlaybackRates()).includes(preference))value=undefined;",
    "if(false)value=undefined;",
    "test/preferences.test.js"
  ],
  [
    "recovery preserves logical content revision",
    "src/index.js",
    "if(!reload)contentRevision++;",
    "contentRevision++;",
    "test/recovery.test.js"
  ],
  [
    "recovery retains consumed advertising",
    "src/ads.js",
    "if(contentRevision!==player.contentRevision){contentRevision=player.contentRevision;attempted.clear()}",
    "contentRevision=player.contentRevision;attempted.clear()",
    "test/recovery.test.js"
  ],
  [
    "recovery blocks stale playlist reload",
    "src/playlist.js",
    "if(job.reload)throw new PlaylistReloadConflictError();",
    "if(false)throw new PlaylistReloadConflictError();",
    "test/recovery.test.js"
  ],
  [
    "recovery respects classifier refusal",
    "src/recovery.js",
    "if(!proceed)throw error;",
    "if(false)throw error;",
    "test/recovery.test.js"
  ],
  [
    "recovery does not proceed after owned cleanup failure",
    "src/recovery.js",
    "catch(cleanup){throw new VideoSessionCleanupError([error,cleanup],'Recovery attempt cleanup failed')}",
    "catch(cleanup){}",
    "test/recovery.test.js"
  ],
  [
    "recovery validates checkpoint seekability",
    "src/recovery.js",
    "if(!timeline.seekable.some(([start,end])=>position>=start&&position<end))return;",
    "if(false)return;",
    "test/recovery.test.js"
  ],
  ["recovery rejects mixed coordinate spaces","src/recovery.js","if(mapped!==(coordinates!==undefined)||mapped&&checkpoint.position===null)","if(false)","test/recovery.test.js"],
  ["recovery captures projected content time","src/recovery.js","  const state=projectContentState(raw,mapping);\n  if(!state||!valid()","  const state=raw;\n  if(!state||!valid()","test/recovery.test.js"],
  ["checkpoint rechecks player after coordinate resolution","src/recovery.js","  if(mapping===null||!current())return null;","  if(mapping===null)return null;","test/recovery-ownership.test.js"],
  ["checkpoint discards obsolete state before projection","src/recovery.js","  if(mapping!==undefined&&!valid())return null;","","test/recovery-ownership.test.js"],
  ["readiness rechecks fresh projection before seek authorization","src/recovery.js","if(!fresh||!validMapping()||fresh.live!==false||fresh.loading===true||fresh.seeking===true||fresh.ended===true||!Number.isFinite(fresh.duration)||position>=fresh.duration)return;","if(!fresh||fresh.live!==false||fresh.loading===true||fresh.seeking===true||fresh.ended===true||!Number.isFinite(fresh.duration)||position>=fresh.duration)return;","test/recovery-ownership.test.js"],
  ["recovery waits for mapped raw seekable range","src/recovery.js","!timeline.seekable.some(([start,end])=>target>=start&&target<end))return;","false)return;","test/recovery.test.js"],
  ["mapped recovery cannot restore raw checkpoint time","src/recovery.js","await planContentSeek(player,mapping,position,valid,","await planContentSeek(player,undefined,position,valid,","test/recovery.test.js"],
  ["explicit recovery reserves before consulting host policy","src/recovery.js","if(!alive(sourceRevision))return result('cancelled');\n  if(recoveringPlayers.has(player))","if(!current(sourceRevision))return result('cancelled');\n  if(recoveringPlayers.has(player))","test/recovery.test.js"],
  ["automatic recovery binds the classified checkpoint and mapping","src/recovery.js","const sameCheckpoint=()=>same()&&checkpoint===saved&&checkpointMapping===savedMapping;\n    const valid=()=>sameCheckpoint()&&!blocked()&&sameCheckpoint()&&\n      (coordinates===undefined||resolveContentCoordinates(player,coordinates)===savedMapping)&&sameCheckpoint();","const sameCheckpoint=()=>same();\n    const valid=()=>sameCheckpoint()&&!blocked()&&sameCheckpoint()&&\n      (coordinates===undefined||resolveContentCoordinates(player,coordinates)===checkpointMapping)&&sameCheckpoint();","test/recovery.test.js"],
  ["recovery checks admission after host gate","src/recovery.js","if(blocked()||!valid())return;","if(blocked())return;","test/automatic-recovery-ownership.test.js"],
  ["recovery rechecks ownership after post-read gate","src/recovery.js","if(!valid()||blocked()||!valid())return;","if(!valid()||blocked())return;","test/automatic-recovery-ownership.test.js"],
  ["recovery rechecks ownership after mapping resolution","src/recovery.js","const observedMapping=resolveContentCoordinates(player,coordinates);\n        if(!valid())return;","const observedMapping=resolveContentCoordinates(player,coordinates);","test/automatic-recovery-ownership.test.js"],
  ["recovery suppresses obsolete mapped read errors","src/recovery.js","if(valid()&&(coordinates===undefined||resolveContentCoordinates(player,coordinates)===mapping&&valid()))report(error);","if(valid())report(error);","test/automatic-recovery-ownership.test.js"],
  ["automatic recovery retains original mapping until reload admission","src/recovery.js","blocked:admissionBlocked,resume,coordinates","blocked,resume,coordinates","test/recovery.test.js"],
  ["recovering opener revalidates session after verification","src/recovery.js","        validateRecoverySession(session,attempt.source);\n        if(session.player!==verifiedPlayer)","        if(session.player!==verifiedPlayer)","test/recovery.test.js"],
  ["recovering opener retains verified controller identity","src/recovery.js","if(session.player!==verifiedPlayer)throw new InvalidRecoverySessionError();","if(false)throw new InvalidRecoverySessionError();","test/recovery.test.js"],
  ["mapped automatic recovery excludes ad observations","src/recovery.js","if(!state||state.ended===true||state.seeking===true){checkpoint=null;return}","if(!state)return;\n        if(state.ended===true||state.seeking===true){checkpoint=null;return}","test/recovery.test.js"],
  ["mapped readiness detaches obsolete reads","src/recovery.js","if(readToken&&readToken.mapping!==mapping)readToken=null;\n      if(mapping===null){dirty=false;return}","if(false&&readToken&&readToken.mapping!==mapping)readToken=null;\n      if(mapping===null){dirty=false;return}","test/recovery.test.js"],
  ["mapped readiness ignores obsolete read errors","src/recovery.js","if(valid()){\n            // A read rejection from replaced metadata cannot fail the current wait.\n            try{if(validMapping())finish(error??new Error('Video readiness observation failed'))}","if(true){\n            // A read rejection from replaced metadata cannot fail the current wait.\n            try{finish(error??new Error('Video readiness observation failed'))}","test/recovery.test.js"],
  [
    "automatic recovery per-content budget",
    "src/recovery.js",
    "attempts>=maxRecoveries||",
    "",
    "test/recovery.test.js"
  ],
  [
    "automatic recovery classifier reentrance",
    "src/recovery.js",
    "if(job||classifying||attempts>=maxRecoveries",
    "if(job||attempts>=maxRecoveries",
    "test/recovery.test.js"
  ],
  [
    "automatic recovery cancellation gate",
    "src/recovery.js",
    "job.controller.abort();return true;",
    "return true;",
    "test/recovery.test.js"
  ],
  ["media session rejects obsolete constructed metadata","src/media-session.js","if(current()&&metadata===value&&lastMetadata===value&&\n        contentRevision===expectedContent&&player.contentRevision===expectedContent)session.metadata=prepared;","session.metadata=prepared;","test/media-session.test.js"],
  ["media session rolls back partially registered system actions","src/media-session.js","try{session.setActionHandler(name,null);cleanupActions.delete(name)}","try{cleanupActions.delete(name)}","test/media-session.test.js"],
  ["media session disables rejected system callbacks","src/media-session.js","          enabled=false;\n          if(error?.name","          if(error?.name","test/media-session.test.js"],
  ["media session retains failed rollback ownership","src/media-session.js","for(const name of cleanupActions)cleanup","for(const name of registered)cleanup","test/media-session.test.js"],
  ["media session rechecks action lifetime after host gate","src/media-session.js","const valid=()=>alive()&&(ad||!blocked())&&alive()&&(ad||token.epoch===gateEpoch);","const valid=()=>alive()&&(ad||!blocked())&&(ad||token.epoch===gateEpoch);","test/media-session.test.js"],
  ["media session rechecks observation lifetime after host gate","src/media-session.js","const valid=()=>alive()&&!blocked()&&alive();","const valid=()=>alive()&&!blocked();","test/media-session.test.js"],
  ["media session discards retired seekable ranges","src/media-session.js","}else ranges=null;","}","test/media-session.test.js"],
  ["media session ignores only retired timeline errors","src/media-session.js","if(player.capabilities.timeline)throw error;","throw error;","test/media-session.test.js"],
  [
    "media session logical metadata identity",
    "src/media-session.js",
    "if(contentRevision!==player.contentRevision){",
    "if(revision===player.sourceRevision){",
    "test/media-session.test.js"
  ],
  [
    "media session gate-aware ad skip isolation",
    "src/media-session.js",
    "(ad||!blocked())",
    "(!blocked())",
    "test/media-session.test.js"
  ],
  [
    "media session invalidates reads at gate changes",
    "src/media-session.js",
    "&&(ad||token.epoch===gateEpoch);",
    ";",
    "test/media-session.test.js"
  ],
  [
    "media session live position exclusion",
    "src/media-session.js",
    "if(!positiveVod(state)||state.loading===true||",
    "if(state.loading===true||",
    "test/media-session.test.js"
  ],
  [
    "media session seekable gaps are not seekable",
    "src/media-session.js",
    "if(!ranges.some(([start,end])=>target>=start&&target<=end))return;",
    "if(false)return;",
    "test/media-session.test.js"
  ],
  [
    "media session VOD duration bounds",
    "src/media-session.js",
    "Math.min(end,state.duration)",
    "end",
    "test/media-session.test.js"
  ],
  [
    "media session single owner",
    "src/media-session.js",
    "if(supported&&owners.has(session))",
    "if(false)",
    "test/media-session.test.js"
  ],
  [
    "media session stale host action cancellation",
    "src/media-session.js",
    "for(const token of previous)token?.controller.abort();\n      clearObservation();",
    "clearObservation();",
    "test/media-session.test.js"
  ],
  [
    "QoE bounded time gap",
    "src/plugins/qoe.js",
    "return end>=start&&end-start<=maxGapMs",
    "return end>=start",
    "test/qoe.test.js"
  ],
  [
    "QoE distinguish startup buffering",
    "src/plugins/qoe.js",
    "return progressed?'rebuffering':'startup-buffering'",
    "return 'rebuffering'",
    "test/qoe.test.js"
  ],
  [
    "QoE actual first forward progress",
    "src/plugins/qoe.js",
    "else if(value>startup.position){",
    "else if(value>=startup.position){",
    "test/qoe.test.js"
  ],
  [
    "QoE counter delta excludes resets",
    "src/plugins/qoe.js",
    "if(frames>=0&&dropped>=0&&dropped<=frames){",
    "if(dropped<=frames){",
    "test/qoe.test.js"
  ],
  [
    "QoE impossible dropped delta",
    "src/plugins/qoe.js",
    "if(frames>=0&&dropped>=0&&dropped<=frames){",
    "if(frames>=0&&dropped>=0){",
    "test/qoe.test.js"
  ],
  [
    "QoE frame totals accumulate deltas",
    "src/plugins/qoe.js",
    "(metrics.observedTotalFrames??0)+frames",
    "(metrics.observedTotalFrames??0)+value.totalVideoFrames",
    "test/qoe.test.js"
  ],
  [
    "QoE logical content resets",
    "src/plugins/qoe.js",
    "metrics=initial(player);progressed=false;invalidate();changed=true;",
    "metrics.contentRevision=player.contentRevision;progressed=false;invalidate();changed=true;",
    "test/qoe.test.js"
  ],
  [
    "QoE preserve blocked phase across source",
    "src/plugins/qoe.js",
    "if(gate)metrics.phase='blocked';",
    "",
    "test/qoe.test.js"
  ],
  [
    "QoE diagnostic sampling throttle",
    "src/plugins/qoe.js",
    "time-lastDiagnosticRequest<diagnosticIntervalMs",
    "false",
    "test/qoe.test.js"
  ],
  [
    "QoE count observed rendition changes",
    "src/plugins/qoe.js",
    "old.renditionId!==value.renditionId)metrics.renditionSwitches++",
    "old.renditionId===value.renditionId)metrics.renditionSwitches++",
    "test/qoe.test.js"
  ],
  [
    "diagnostics reject impossible paired frame counts",
    "src/diagnostics.js",
    "&&dropped<=total",
    "",
    "test/diagnostics.test.js"
  ],
  [
    "HLS diagnostics use playback level",
    "src/hls.js",
    "hls.levels?.[currentLevel]",
    "hls.levels?.[hls.manualLevel]",
    "test/diagnostics.test.js"
  ],
  ["browser surface preserves refused controller close","src/session.js","            if(!session.player.destroyed){\n              closing=undefined;","            if(false){\n              closing=undefined;","test/session.test.js"],
  ["browser preparation rejects destroyed controller","src/session.js","if(session?.player.destroyed)throw new PreparedVideoSourceUnavailableError('Prepared player has been destroyed');","if(false)throw new PreparedVideoSourceUnavailableError('Prepared player has been destroyed');","test/session.test.js"],
  ["session observes fatal errors during state registration","src/session.js","        observeCandidateErrors(entry);\n        registerCandidateState(entry);\n        observeCandidateErrors(entry);\n        requireCandidate();","        registerCandidateState(entry);\n        observeCandidateErrors(entry);\n        requireCandidate();","test/session-state-registration-errors.test.js"],
  ["session rejects fatal registration errors","src/session.js","throw new Error(registrationFailure.message,{cause:registrationFailure});","if(false)throw new Error(registrationFailure.message,{cause:registrationFailure});","test/session.test.js"],
  ["session does not reject nonfatal registration errors","src/session.js","else if(valid()&&error.fatal===true)registrationFailure??=error;","else if(valid())registrationFailure??=error;","test/session.test.js"],
  ["session rejects controllers destroyed during registration","src/session.js","if(session.player.destroyed)throw new TypeError('Owned video source session was destroyed during registration');","if(false)throw new TypeError('Owned video source session was destroyed during registration');","test/session.test.js"],
  ["session conditionally clears exact preparation identity","src/session.js","if(expectedId!==undefined&&preparation?.id!==expectedId)return Promise.resolve();","if(false)return Promise.resolve();","test/session.test.js"],
  ["preload passes its owned reservation to conditional cleanup","src/plugins/preload.js","manager.clearPrepared(expectedId)","manager.clearPrepared()","test/preload.test.js"],
  ["preload does not present obsolete preparation as active","src/plugins/preload.js","const obsolete=ownedRevision!==null&&ownedId!==undefined&&!ownsSlot();","const obsolete=false;","test/preload.test.js"],
  [
    "session streaming preparation is opt-in",
    "src/session.js",
    "if(prepared&&!kinds.has(source.kind))",
    "if(false)",
    "test/session.test.js"
  ],
  [
    "session preparation verifies before acceptance",
    "src/session.js",
    "if(verifyPrepared)await verifyPrepared(session,signal);",
    "",
    "test/session.test.js"
  ],
  [
    "session fatal prepared failure is terminal for the candidate",
    "src/session.js",
    "if(error.fatal===true&&!preparedFailure)preparedFailure=error;",
    "if(false)preparedFailure=error;",
    "test/session.test.js"
  ],
  [
    "session speculative observer removed during activation",
    "src/session.js",
    "          detachPreparedErrors();\n          activated=true;",
    "          activated=true;",
    "test/session.test.js"
  ],
  [
    "session no cold fallback for ordinary activation errors",
    "src/session.js",
    "if(!(error instanceof PreparedVideoSourceUnavailableError))throw error;",
    "if(false)throw error;",
    "test/session.test.js"
  ],
  ["preload uses projected content time","src/plugins/preload.js","const state=projectContentState(raw,mapping);","const state=raw;","test/preload.test.js"],
  ["preload detaches obsolete mapping reads","src/plugins/preload.js","if(readToken&&readToken.mapping!==mapping)invalidate();","if(false&&readToken&&readToken.mapping!==mapping)invalidate();","test/preload.test.js"],
  ["preload rechecks authoritative mapping after policy","src/plugins/preload.js","return fresh===mapping&&canAdmit()&&same();","return canAdmit()&&same();","test/preload.test.js"],
  [
    "preload configured lead time",
    "src/plugins/preload.js",
    "remaining<=0||remaining>leadSeconds",
    "remaining<=0",
    "test/preload.test.js"
  ],
  [
    "preload requires confirmed VOD",
    "src/plugins/preload.js",
    "state.live!==false||state.paused!==false",
    "state.live===true||state.paused!==false",
    "test/preload.test.js"
  ],
  [
    "preload respects host eligibility decision",
    "src/plugins/preload.js",
    "if(!permitted||!current()||dirty)return;",
    "if(!current()||dirty)return;",
    "test/preload.test.js"
  ],
  [
    "preload requires matching committed source",
    "src/plugins/preload.js",
    "selection.currentSourceRevision===player.sourceRevision&&selection.canNext",
    "selection.canNext",
    "test/preload.test.js"
  ],
  [
    "preload release abandoned source reservation",
    "src/plugins/preload.js",
    "if(ownedRevision!==null&&ownedRevision!==observedRevision&&!player.sourceLoading){",
    "if(false){",
    "test/preload.test.js"
  ],
  ["VMAP preserves clock ties for aligned percentages","src/ads/vmap.js","if(Number.isSafeInteger(product)&&product%100===0){","if(false){","test/vmap.test.js"],
  ["VMAP retains exact opportunity timing when expanding repeats","src/ads/vmap.js","return {time:result,clockMillis:exactMillis(result)};","return {time:result,clockMillis:null};","test/vmap.test.js"],
  ["VMAP does not round off-clock host coordinates","src/ads/vmap.js","Number.isSafeInteger(value)&&value/1000===seconds?value:null","Number.isSafeInteger(value)?value:null","test/vmap.test.js"],
  ["VMAP percentage repeats respect the exact remaining duration","src/ads/vmap.js","        if(limit!==null&&BigInt(n)>limit)break;\n","","test/vmap.test.js"],
  ["VMAP percentage repeat terminal bound is strict","src/ads/vmap.js","(numerator-1n)/(denominator*BigInt(repeatMillis))","numerator/(denominator*BigInt(repeatMillis))","test/vmap.test.js"],
  ["VMAP repeats use exact clock milliseconds before conversion","src/ads/vmap.js","const next=Number.isSafeInteger(combined)?combined/1000:time+n*repeatAfter;","const next=time+n*repeatAfter;","test/vmap.test.js"],
  ["VMAP rejects repeated offsets that coincide with the previous occurrence","src/ads/vmap.js","if(next<=previous)fail('Unrepresentable repeated VMAP offset');","if(next<=time)fail('Unrepresentable repeated VMAP offset');","test/vmap.test.js"],
  ["VMAP stops after cancelled plan resolution","src/ads/vmap.js","    const plan=getPlan(context);\n    if(context.signal.aborted)throw context.signal.reason;","    const plan=getPlan(context);","test/vmap.test.js"],
  ["VMAP stops after cancelled break resolution","src/ads/vmap.js","    if(context.signal.aborted)throw context.signal.reason;\n    if(!entry||entry.position!==context.break.position)","    if(!entry||entry.position!==context.break.position)","test/vmap.test.js"],
  ["VMAP rejects a request prepared after cancellation","src/ads/vmap.js","    const request=await createRequest(context,entry);\n    if(context.signal.aborted)throw context.signal.reason;","    const request=await createRequest(context,entry);","test/vmap.test.js"],
  [
    "VMAP requires namespace",
    "src/ads/vmap.js",
    "node.namespaceURI===namespace&&node.localName===name",
    "node.localName===name",
    "test/vmap.test.js"
  ],
  [
    "VMAP bounded repeated schedule",
    "src/ads/vmap.js",
    "if(descriptors.length>=maxBreaks)",
    "if(false)",
    "test/vmap.test.js"
  ],
  [
    "VMAP distinct repeat identity",
    "src/ads/vmap.js",
    "JSON.stringify(['vmap',entry.index,occurrence])",
    "JSON.stringify(['vmap',entry.index])",
    "test/vmap.test.js"
  ],
  [
    "VMAP unsupported source flags",
    "src/ads/vmap.js",
    "source.allowMultipleAds===false||source.followRedirects===false",
    "false",
    "test/vmap.test.js"
  ],
  [
    "VMAP preserves tracking policy",
    "src/ads/vmap.js",
    "plan.extensions.length||entry.extensions.length||entry.tracking.length",
    "false",
    "test/vmap.test.js"
  ],
  ["SSAI checks observation ownership after timeline projection","src/ads/ssai.js","        if(token!==read||!current())return;\n        publish(projected);","        publish(projected);","test/ssai.test.js"],
  ["stitched coordinates recheck source after projection","src/ads/ssai.js","return current()?projected:null;","return projected;","test/content-time.test.js"],
  ["stitched coordinates recheck source before host seek decision","src/ads/ssai.js","    if(!current())return null;\n    // Without a host policy","    // Without a host policy","test/content-time.test.js"],
  [
    "SSAI reject overlapping intervals",
    "src/ads/ssai.js",
    "if(entry.start<streamCursor)",
    "if(false)",
    "test/ssai.test.js"
  ],
  [
    "SSAI half-open ad end",
    "src/ads/ssai.js",
    "previous&&time<previous.end",
    "previous&&time<=previous.end",
    "test/ssai.test.js"
  ],
  [
    "SSAI conservative boundary mapping",
    "src/ads/ssai.js",
    "if(next?.contentTime===time)return next.start;",
    "if(next?.contentTime===time)return next.end;",
    "test/ssai.test.js"
  ],
  [
    "SSAI mismatched duration remains unknown",
    "src/ads/ssai.js",
    "||value.duration!==timeline.streamDuration",
    "",
    "test/ssai.test.js"
  ],
  [
    "SSAI only confirmed content passes host gate",
    "src/ads/ssai.js",
    "current()&&state.phase==='content'",
    "current()&&state.phase!=='ad'",
    "test/ssai.test.js"
  ],
  [
    "DAI shared SDK UI ownership",
    "src/ads/dai.js",
    "if(occupied||reservedUi.has(adUiElement))",
    "if(occupied)",
    "test/dai.test.js"
  ],
  [
    "DAI manifest load is one-shot",
    "src/ads/dai.js",
    "if(requested||settled)return;",
    "if(settled)return;",
    "test/dai.test.js"
  ],
  [
    "DAI abort prevents stream request",
    "src/ads/dai.js",
    "checkAbort(signal);if(!settled)manager.requestStream(request)",
    "manager.requestStream(request)",
    "test/dai.test.js"
  ],
  [
    "DAI repeat ad periods remain gated",
    "src/ads/dai.js",
    "phase=adBreak||adPeriod?'ad':'stream'",
    "phase=adBreak?'ad':'stream'",
    "test/dai.test.js"
  ],
  [
    "DAI ad period setting ownership",
    "src/ads/dai.js",
    "if(adBreak||adPeriod)throw new ImaDaiStreamError('DAI ad period owns playback settings')",
    "if(false)throw new ImaDaiStreamError('DAI ad period owns playback settings')",
    "test/dai.test.js"
  ],
  [
    "DAI metadata timestamp validation",
    "src/ads/dai.js",
    "&&Number.isFinite(sample.pts)",
    "",
    "test/dai.test.js"
  ],
  [
    "DAI raw metadata forwarded to SDK",
    "src/ads/dai.js",
    "manager.processMetadata('ID3',sample.data,sample.pts);",
    "void sample;",
    "test/dai.test.js"
  ],
  ["DAI refuses fatal session observer failures","src/ads/dai.js","      call(onSession,handle,source);\n      requireAcceptance();","      call(onSession,handle,source);","test/dai.test.js"],
  ["DAI refuses fatal initial state observer failures","src/ads/dai.js","      publish();\n      requireAcceptance();\n      return {provider,initialSourceAccepted:true,dispose};","      publish();\n      return {provider,initialSourceAccepted:true,dispose};","test/dai.test.js"],
  ["DAI does not inspect an invalidated stream event","src/ads/dai.js","          const data=event.getStreamData();\n          if(closed||failed||settled||signal?.aborted)return;","          const data=event.getStreamData();","test/dai.test.js"],
  ["DAI rechecks stream ownership after reading metadata","src/ads/dai.js","          if(closed||failed||settled||signal?.aborted)return;\n          requested=true;","          requested=true;","test/dai.test.js"],
  ["DAI refuses obsolete progress data before reading its fields","src/ads/dai.js","          const data=event.getStreamData()?.adProgressData;\n          if(!current())return;","          const data=event.getStreamData()?.adProgressData;","test/dai.test.js"],
  ["DAI preserves terminal state after reading progress values","src/ads/dai.js","          const currentTime=finite(data?.currentTime),duration=finite(data?.duration);\n          if(!current())return;","          const currentTime=finite(data?.currentTime),duration=finite(data?.duration);","test/dai.test.js"],
  ["DAI rejects an obsolete skippability observation","src/ads/dai.js","        const available=typeof manager.getAdSkippableState==='function'&&manager.getAdSkippableState()===true;\n        if(!current())return;","        const available=typeof manager.getAdSkippableState==='function'&&manager.getAdSkippableState()===true;","test/dai.test.js"],
  ["DAI shares terminal disposal including reentrant callers","src/ads/dai.js","if(disposal)return disposal;","if(disposal)return Promise.resolve();","test/dai.test.js"],
  ["DAI factory disposes owned transport subscriptions","src/ads/dai.js","        for(const remove of [...stateRemovers])cleanup(remove);\n","","test/dai.test.js"],
  ["DAI independent direct state subscription identity","src/ads/dai.js","const notify=()=>{if(active&&!closed)listener()};","const notify=listener;","test/dai.test.js"],
  ["DAI independent direct error subscription identity","src/ads/dai.js","const notify=error=>listener(error);","const notify=listener;","test/dai.test.js"],
  ["DAI refuses stale direct pause commands","src/ads/dai.js","pause(){requireOpen();return controls.pause()}","pause(){return controls.pause()}","test/dai.test.js"],
  ["DAI refuses stale direct volume commands","src/ads/dai.js","setVolume(value){requireOpen();return controls.setVolume(value)}","setVolume(value){return controls.setVolume(value)}","test/dai.test.js"],
  ["DAI refuses stale direct mute commands","src/ads/dai.js","setMuted(value){requireOpen();return controls.setMuted(value)}","setMuted(value){return controls.setMuted(value)}","test/dai.test.js"],
  [
    "DAI cleanup resets SDK polling",
    "src/ads/dai.js",
    "if(manager)cleanup(()=>manager.reset());",
    "",
    "test/dai.test.js"
  ],
  ["DAI validates the actual immutable cue snapshot","src/ads/dai-seek.js","  if(!value)throw new TypeError('Invalid DAI cue point');\n  const {start,end,played}=value;\n  if(!time(start)||!time(end)||end<=start||typeof played!=='boolean')throw new TypeError('Invalid DAI cue point');\n  return Object.freeze({start,end,played});","  if(!value||!time(value.start)||!time(value.end)||value.end<=value.start||typeof value.played!=='boolean')throw new TypeError('Invalid DAI cue point');\n  return Object.freeze({start:value.start,end:value.end,played:value.played});","test/dai-seek.test.js"],
  ["DAI obsolete cue normalization cannot overwrite new metadata","src/ads/dai-seek.js","      if(!current())return;\n      for(let i=1;i<sorted.length;i++)","      for(let i=1;i<sorted.length;i++)","test/dai-seek.test.js"],
  ["DAI obsolete cue normalization failures cannot clear new metadata","src/ads/dai-seek.js","    }catch(error){\n      if(!current())return;\n      points=null;pending=null;report(error);","    }catch(error){\n      points=null;pending=null;report(error);","test/dai-seek.test.js"],
  ["DAI does not republish a replaced cue update","src/ads/dai-seek.js","    if(current())notify();","    notify();","test/dai-seek.test.js"],
  ["DAI revalidates the final destination against current duration","src/ads/dai-seek.js","||destination>duration||(operation?.target??destination)>duration","||(operation?.target??0)>duration","test/dai-seek.test.js"],
  ["DAI revalidates the original deferred target against current duration","src/ads/dai-seek.js","||(operation?.target??destination)>duration","","test/dai-seek.test.js"],
  ["DAI reserves seek planning before SDK callbacks","src/ads/dai-seek.js","if(writing||planning||pending)throw new DaiSeekUnavailableError('A DAI seek is already pending');","if(writing||pending)throw new DaiSeekUnavailableError('A DAI seek is already pending');","test/dai-seek.test.js"],
  ["DAI commits only against the planned cue list","src/ads/dai-seek.js","if(isAd()||isSeeking()||!isUsable()||!isVod()||closed||points!==announced||pending!==expected)","if(isAd()||isSeeking()||!isUsable()||!isVod()||closed||pending!==expected)","test/dai-seek-query-ownership.test.js"],
  ["DAI continuation cannot restore a cancelled operation","src/ads/dai-seek.js","if(isAd()||isSeeking()||!isUsable()||!isVod()||closed||points!==announced||pending!==expected)","if(isAd()||isSeeking()||!isUsable()||!isVod()||closed||points!==announced)","test/dai-seek-query-ownership.test.js"],
  [
    "DAI snapback earliest unplayed cue",
    "src/ads/dai-seek.js",
    "if(!value.played)return {target,point:value,breakActive:false,started:false,ended:false};",
    "if(false)return {target,point:value,breakActive:false,started:false,ended:false};",
    "test/dai-seek.test.js"
  ],
  [
    "DAI snapback requires matching start",
    "src/ads/dai-seek.js",
    "if(pending?.started)pending.ended=true;",
    "if(pending)pending.ended=true;",
    "test/dai-seek.test.js"
  ],
  [
    "DAI snapback requires fresh SDK completion",
    "src/ads/dai-seek.js",
    "if(!fresh(operation.point,current)?.played)return;",
    "if(false)return;",
    "test/dai-seek.test.js"
  ],
  [
    "DAI snapback preserves ad ownership",
    "src/ads/dai-seek.js",
    "!operation.ended||isAd()||isSeeking()",
    "!operation.ended||isSeeking()",
    "test/dai-seek.test.js"
  ],
  [
    "DAI seek requires confirmed VOD",
    "src/ads/dai-seek.js",
    "||!isUsable()||!isVod())return false;",
    "||!isUsable())return false;",
    "test/dai-seek.test.js"
  ],
  [
    "DAI seek respects actual media ranges",
    "src/ads/dai-seek.js",
    "!ready()||!isSeekable(destination)",
    "!ready()",
    "test/dai-seek.test.js"
  ],
  [
    "DAI snapback does not rewind after ad",
    "src/ads/dai-seek.js",
    "if(operation.target<=position){pending=null;notify();return}",
    "if(false){pending=null;notify();return}",
    "test/dai-seek.test.js"
  ],
  [
    "DAI DASH scheme-specific metadata",
    "src/ads/dai.js",
    "detail?.schemeIdUri!=='urn:google:dai:2018'",
    "false",
    "test/dai.test.js"
  ],
  [
    "DAI DASH raw metadata forwarding",
    "src/ads/dai.js",
    "manager.processMetadata('urn:google:dai:2018',mediaId,detail.startTime);",
    "void mediaId;",
    "test/dai.test.js"
  ],
  [
    "DAI explicit mode requires confirmed matching stream",
    "src/ads/dai.js",
    "if(streamMode!=='auto'&&observedMode!==streamMode){",
    "if(false){",
    "test/dai.test.js"
  ],
  [
    "DAI DASH awaits engine cleanup",
    "src/ads/dai.js",
    "await engine.destroy()",
    "engine.destroy()",
    "test/dai.test.js"
  ],
  [
    "DAI explicit HLS mode waits for media playlist",
    "src/ads/dai.js",
    "if(observedMode==='unknown'&&(dash||streamMode!=='auto'))return;",
    "if(false)return;",
    "test/dai.test.js"
  ],
  [
    "DAI live mode cannot enable VOD seek",
    "src/ads/dai.js",
    "if(streamMode==='live'&&enableVodSeeking)",
    "if(false)",
    "test/dai.test.js"
  ],
  [
    "DAI stream classification is stable",
    "src/ads/dai.js",
    "if(observedMode!=='unknown'||!requested)return false;",
    "if(!requested)return false;",
    "test/dai.test.js"
  ],
  [
    "DAI fatal transport errors terminate sessions",
    "src/ads/dai.js",
    "if(error.fatal===true){",
    "if(error.fatal===true&&!opened){",
    "test/dai.test.js"
  ],
  [
    "DAI retains provider error identity",
    "src/ads/dai.js",
    "const value=transportError??Object.freeze",
    "const value=Object.freeze",
    "test/dai.test.js"
  ],
  [
    "stitched content excludes ad periods",
    "src/ads/ssai.js",
    "if(value.phase!=='content')return null;",
    "if(false)return null;",
    "test/content-time.test.js"
  ],
  [
    "stitched content denies forward ad bypass by default",
    "src/ads/ssai.js",
    "if(authorizeSeek===undefined)return crossed.length?null:target;",
    "if(authorizeSeek===undefined)return target;",
    "test/content-time.test.js"
  ],
  [
    "stitched history equal save supersedes older observation",
    "src/history.js",
    "{lastWrite=ticket;return old}",
    "{return old}",
    "test/content-time.test.js"
  ],
  [
    "content coordinate mapping must match media revision",
    "src/content-time.js",
    "value.sourceRevision===revision&&player.sourceRevision===revision?value:null",
    "value",
    "test/content-time.test.js"
  ],
  ["DAI checks content ownership and duration before the second conversion","src/ads/dai.js","    const duration=session.toContentTime(raw.duration);\n    if(finite(duration)===null||duration<=0||duration>raw.duration||usable(raw)!==points)return null;\n    const position=session.toContentTime(raw.currentTime);\n    if(finite(position)===null||position>duration||position>raw.currentTime||","    const duration=session.toContentTime(raw.duration),position=session.toContentTime(raw.currentTime);\n    if(finite(duration)===null||duration<=0||duration>raw.duration||\n      finite(position)===null||position>duration||position>raw.currentTime||","test/dai.test.js"],
  ["DAI content mapping excludes pending snapback","src/ads/dai.js","!observed?.ready||observed.pending||!observed.cuePoints","!observed?.ready||!observed.cuePoints","test/dai.test.js"],
  ["DAI content mapping excludes observed cue periods","src/ads/dai.js","insideCue(observed.cuePoints,raw.currentTime)||insideCue(observed.cuePoints,position)","false","test/dai.test.js"],
  ["DAI content mapping excludes stale media duration","src/ads/dai.js","video.seeking===true||video.duration!==raw.duration||raw.ended===true","video.seeking===true||raw.ended===true","test/dai.test.js"],
  ["DAI mapping respects SDK ad ownership","src/ads/dai.js","phase!=='stream'||adBreak||adPeriod||\n          video.seeking","false||\n          video.seeking","test/dai.test.js"],
  ["content seek respects terminal boundary without timeline","src/content-time.js","||(!allowEnd&&target===raw.duration)","","test/content-time.test.js"],
  [
    "mapped seek validates raw seekable range",
    "src/content-time.js",
    "if(timeline&&!timeline.seekable.some",
    "if(false&&timeline&&!timeline.seekable.some",
    "test/content-time.test.js"
  ]
];
const root=fileURLToPath(new URL('../',import.meta.url));
const work=mkdtempSync(join(tmpdir(),'video-mutations-'));
function execute(args){
  const result=spawnSync(process.execPath,args,{cwd:work,encoding:'utf8',timeout:20000,maxBuffer:4*1024*1024});
  if(result.error||result.signal)throw new Error('Mutation runner failed: '+(result.error??result.signal));
  return {status:result.status,output:result.stdout+'\n'+result.stderr};
}
try{
  cpSync(join(root,'src'),join(work,'src'),{recursive:true});
  cpSync(join(root,'test'),join(work,'test'),{recursive:true});
  copyFileSync(join(root,'package.json'),join(work,'package.json'));
  const tests=[...new Set(mutants.map(mutant=>mutant[4]))];
  const baseline=execute(['--test','--test-reporter=tap',...tests]);
  if(baseline.status!==0)throw new Error('Unmutated baseline failed:\n'+baseline.output);
  let killed=0;
  const survivors=[];
  for(const [name,file,needle,replacement,test] of mutants){
    const path=join(work,file),original=readFileSync(path,'utf8');
    if(original.split(needle).length!==2)throw new Error('Nonunique mutation anchor: '+name);
    try{
      writeFileSync(path,original.replace(needle,replacement));
      const syntax=execute(['--check',file]);
      if(syntax.status!==0)throw new Error('Invalid mutant: '+name+'\n'+syntax.output);
      const result=execute(['--test','--test-reporter=tap',test]);
      if(result.status===0){survivors.push(name);console.log('SURVIVED '+name);continue}
      // A test body must actually fail. Missing modules, runner errors and
      // process timeouts are infrastructure failures, not killed mutants.
      if(result.status!==1||!/^not ok \d+ - /m.test(result.output)||! /failureType: 'testCodeFailure'/.test(result.output)||/ERR_MODULE_NOT_FOUND|SyntaxError/.test(result.output))throw new Error('Invalid mutation execution: '+name+'\n'+result.output);
      killed++;console.log('KILLED '+name);
    }finally{writeFileSync(path,original)}
  }
  console.log('Targeted mutation score: '+killed+'/'+mutants.length);
  if(survivors.length){console.error('Survivors: '+survivors.join(', '));process.exitCode=1}
}finally{rmSync(work,{recursive:true,force:true})}
