import { createNativeProvider } from './native.js';
import { nativeTrackSelectionPolicy } from './native-track-ownership.js';
import { requireSourceKind, requireMediaUrl } from './source.js';
import { subscribeEvents, subscribeTogether, withMediaLifetime } from './media-events.js';
import { subscribeShakaPlaybackErrors } from './media-errors.js';

const engineEvents = ['loaded','unloading','trackschanged','adaptation','variantchanged','abrstatuschanged','textchanged','texttrackvisibility','audiotrackschanged','audiotrackchanged','buffering','manifestupdated','error'];

export function createShakaProvider(video, engine, { fullscreenTarget } = {}) {
  let generation = 0;
  let initialSeekRange = null;
  let nextId = 0;
  let audioCommand = 0;
  let textCommand = 0;
  let qualityCommand = 0;
  const { loadSource: _nativeLoad, ...native } = createNativeProvider(video, {
    fullscreenTarget,
    [nativeTrackSelectionPolicy]: { readAudioGeneration: () => audioCommand }
  });
  const ids = new Map();
  function invalidateCommands() {
    audioCommand++;
    qualityCommand++;
    textCommand++;
    ids.clear();
    initialSeekRange = null;
    return ++generation;
  }
  function observeInitialSeekRange() {
    const pending = initialSeekRange;
    if (!pending?.accepted) return;
    const ready = video.readyState;
    if (initialSeekRange === pending && (typeof ready !== 'number' || ready >= 2)) {
      initialSeekRange = null;
    }
  }
  function idFor(kind, id) {
    const key = JSON.stringify([kind, id]);
    if (!ids.has(key)) ids.set(key, kind + '-' + generation + '-' + (++nextId));
    return ids.get(key);
  }

  // Shaka represents an explicitly video-only variant with null audio
  // identity, codec and MIME type. Missing identity alone is ambiguous:
  // a muxed HLS variant can have audio without a distinct audio id.
  const videoOnly = track => track.audioId === null && track.audioCodec === null && track.audioMimeType === null;

  // A variant represents both audio and video. Limit quality choices to the
  // selected audio stream (or explicitly absent audio).
  function variants() {
    const tracks = engine.getVariantTracks();
    const active = tracks.find(track => track.active);
    if (!active) return [];
    return tracks.filter(track => track.height > 0 && (
      track.audioId != null && active.audioId != null
        ? track.audioId === active.audioId
        : track.id === active.id || videoOnly(track) && videoOnly(active)
    ));
  }
  function textTracks() {
    return engine.getTextTracks();
  }
  function setTextVisibility(command, visible) {
    // Resolving an optional SDK method can itself publish a new selection.
    const setVisible = engine.setTextTrackVisibility;
    if (command !== textCommand) return;
    if (typeof setVisible === 'function') setVisible.call(engine, visible);
    else if (!visible) {
      const select = engine.selectTextTrack;
      if (command === textCommand) select.call(engine, null);
    }
  }
  // Shaka returns fresh descriptors; audio IDs are not necessarily populated
  // for MSE. Identify a choice by its documented distinguishing attributes.
  function audioChoices() {
    const groups = new Map();
    for (const track of engine.getAudioTracks()) {
      const key = JSON.stringify([track.id ?? null, track.language, track.label,
        [...(track.roles ?? [])].sort(), track.codecs, track.channelsCount,
        track.audioSamplingRate, track.spatialAudio, track.accessibilityPurpose]);
      const old = groups.get(key);
      if (!old || track.active) groups.set(key, track);
    }
    return [...groups].map(([key, track]) => ({ id: idFor('audio', key), track }));
  }
  const controls = {
    ...native,
    getPlaybackDiagnostics(){
      const observed=native.getPlaybackDiagnostics();
      const track=engine.getVariantTracks().find(value=>value.active&&value.height>0);
      const stats=typeof engine.getStats==='function'?engine.getStats():null;
      const live=typeof engine.isLive==='function'&&engine.isLive();
      return {...observed,
        renditionId:track?idFor('quality',track.id):null,bitrateBps:track?.bandwidth,
        bandwidthEstimateBps:stats?.estimatedBandwidth,
        liveLatencySeconds:live?stats?.liveLatency:null,liveLatencyBasis:live?'capture-to-display':null,
        sdkTimeToFirstFrameSeconds:stats?.timeToFirstFrame};
    },
    getState() {
      const state = native.getState();
      const sdkLive=typeof engine.isLive==='function'?engine.isLive():null;
      return { ...state, live:sdkLive===true?true:sdkLive===false&&state.duration>0?false:state.live===true?true:null, buffering: typeof engine.isBuffering === 'function' ? engine.isBuffering() : state.buffering };
    },
    getTimeline(){
      const timeline=native.getTimeline();
      const live=typeof engine.isLive==='function'?engine.isLive():null;
      observeInitialSeekRange();
      if(live===true&&typeof engine.seekRange==='function'){
        const {start,end}=engine.seekRange();
        return {...timeline,seekable:Number.isFinite(start)&&Number.isFinite(end)&&start>=0&&end>start?[[start,end]]:[]};
      }
      // A managed Shaka VOD may expose metadata and native ranges before
      // its startup positioning has finished. Do not admit a restoration
      // against those early ranges. Once observed, initial data readiness
      // stays established even when a subsequent seek drops readyState.
      return live===false&&initialSeekRange!==null?{...timeline,seekable:[]}:timeline;
    },
    seek(seconds){
      const admission=generation;
      observeInitialSeekRange();
      if(admission===generation)native.seek(seconds);
    },
    goLive(){
      if(typeof engine.isLive==='function'&&engine.isLive()){
        if(typeof engine.goToLive==='function'){engine.goToLive();return}
        if(typeof engine.seekRange==='function'){
          const {start,end}=engine.seekRange();
          if(Number.isFinite(start)&&Number.isFinite(end)&&start>=0&&end>start){native.seek(end);return}
        }
        throw new RangeError('Shaka live seek range is unavailable');
      }
      if(typeof engine.isLive==='function')throw new RangeError('Not a live stream');
      return native.goLive();
    },
    subscribeErrors(listener){return subscribeShakaPlaybackErrors(video,engine,listener)},
    async loadSource(source) {
      const admission = generation;
      const url = requireMediaUrl(requireSourceKind(source, 'shaka'), false);
      if (admission !== generation) return;
      const request = invalidateCommands();
      const pending = {accepted:false};
      initialSeekRange = pending;
      const load = engine.load;
      if (request === generation) await load.call(engine, url);
      if (request === generation && initialSeekRange === pending) pending.accepted = true;
    },
    ...(typeof engine.getAudioTracks === 'function' && typeof engine.selectAudioTrack === 'function' ? {
      getAudioTracks() {
        return audioChoices().map(({ id, track }) => ({ id, label: track.label || track.language || 'Audio', language: track.language || '', active: track.active }));
      },
      setAudioTrack(id) {
        const admission = audioCommand;
        const selected = audioChoices().find(choice => choice.id === id);
        if (admission !== audioCommand) return;
        if (!selected) throw new RangeError('Unknown Shaka audio track');
        const command = ++audioCommand;
        const select = engine.selectAudioTrack;
        if (command === audioCommand) select.call(engine, selected.track);
      }
    } : {}),
    getQualities() {
      const automatic = engine.getConfiguration().abr.enabled;
      return [
        { id: 'auto', label: 'Auto', active: automatic },
        ...variants().map(track => ({
          id: idFor('quality', track.id),
          label: track.height + 'p' + (track.bandwidth > 0 ? ' · ' + Number((track.bandwidth / 1e6).toFixed(2)) + ' Mbps' : ''),
          active: !automatic && track.active
        }))
      ];
    },
    setQuality(id) {
      if (id === 'auto') {
        const command = ++qualityCommand;
        const configure = engine.configure;
        if (command !== qualityCommand) return;
        if (!configure.call(engine, 'abr.enabled', true)) throw new Error('Shaka rejected automatic quality configuration');
        return;
      }
      const admission = qualityCommand;
      const track = variants().find(track => idFor('quality', track.id) === id);
      // A synchronous SDK observation can admit a newer quality command
      // or source replacement before this lookup has returned.
      if (admission !== qualityCommand) return;
      if (!track) throw new RangeError('Unknown Shaka quality');
      const wasAutomatic = engine.getConfiguration().abr.enabled;
      if (qualityCommand !== admission) return;
      const command = ++qualityCommand;
      try {
        const configure = engine.configure;
        if (command !== qualityCommand) return;
        if (!configure.call(engine, 'abr.enabled', false)) throw new Error('Shaka rejected manual quality configuration');
        if (command !== qualityCommand) return;
        // ABR configuration and method resolution can synchronously publish
        // new track selections. Revalidate only after both boundaries.
        const select = engine.selectVariantTrack;
        if (command !== qualityCommand) return;
        const current = variants().find(candidate => idFor('quality', candidate.id) === id);
        if (command !== qualityCommand) return;
        if (!current) throw new RangeError('Unknown Shaka quality');
        select.call(engine, current);
      } catch (error) {
        // Only the still-owning failed selection may undo a change in ABR mode.
        if (wasAutomatic && command === qualityCommand) {
          try {
            const automatic = engine.getConfiguration().abr.enabled;
            if (command === qualityCommand && !automatic) {
              const restore = engine.configure;
              if (command === qualityCommand && !restore.call(engine, 'abr.enabled', true)) {
                throw new Error('Shaka rejected restoring automatic quality configuration');
              }
            }
          } catch (rollback) {
            throw new AggregateError([error, rollback], 'Shaka manual quality selection and ABR restoration failed');
          }
        }
        throw error;
      }
    },
    getTextTracks() {
      return textTracks().map(track => ({
        id: idFor('text', track.id),
        label: track.label ?? track.language,
        language: track.language,
        kind: track.kind === 'caption' || track.kind === 'captions' ? 'captions' : 'subtitles',
        active: track.active && (typeof engine.isTextTrackVisible !== 'function' || engine.isTextTrackVisible())
      }));
    },
    setTextTrack(id) {
      if (id === null) {
        textCommand++;
        setTextVisibility(textCommand, false);
        return;
      }
      const admission = textCommand;
      const track = textTracks().find(track => idFor('text', track.id) === id);
      if (admission !== textCommand) return;
      if (!track) throw new RangeError('Unknown Shaka text track');
      const command = ++textCommand;
      const select = engine.selectTextTrack;
      if (command !== textCommand) return;
      select.call(engine, track);
      if (command === textCommand) setTextVisibility(command, true);
    },
    subscribe(listener) {
      return subscribeTogether(listener, [
        notify => native.subscribe(notify),
        (notify, revoke) => subscribeEvents(engineEvents, (event, fn) => engine.addEventListener(event, fn), (event, fn) => engine.removeEventListener(event, fn), notify, revoke)
      ], 'Shaka subscription failed', 'Shaka subscription cleanup failed');
    }
  };
  return withMediaLifetime(controls, invalidateCommands);
}
