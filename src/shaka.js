import { createNativeProvider } from './native.js';
import { requireSourceKind, requireMediaUrl } from './source.js';
import { subscribeEvents } from './media-events.js';

const engineEvents = ['loaded','unloading','trackschanged','adaptation','variantchanged','abrstatuschanged','textchanged','texttrackvisibility','audiotrackschanged','audiotrackchanged','buffering','manifestupdated','error'];

export function createShakaProvider(video, engine, options) {
  const { loadSource: _nativeLoad, ...native } = createNativeProvider(video, options);
  let generation = 0;
  let nextId = 0;
  const ids = new Map();
  function idFor(kind, id) {
    const key = JSON.stringify([kind, id]);
    if (!ids.has(key)) ids.set(key, kind + '-' + generation + '-' + (++nextId));
    return ids.get(key);
  }

  // A variant represents both audio and video. Limit quality choices to the
  // selected audio stream so that quality switching never changes language.
  function variants() {
    const tracks = engine.getVariantTracks();
    const active = tracks.find(track => track.active);
    if (!active) return [];
    return tracks.filter(track => track.height > 0 && (
      track.audioId != null && active.audioId != null
        ? track.audioId === active.audioId
        : track.id === active.id
    ));
  }
  function textTracks() {
    return engine.getTextTracks();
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
      if(typeof engine.isLive==='function'&&engine.isLive()&&typeof engine.seekRange==='function'){
        const {start,end}=engine.seekRange();
        return {...timeline,seekable:Number.isFinite(start)&&Number.isFinite(end)&&start>=0&&end>start?[[start,end]]:[]};
      }
      return timeline;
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
    subscribeErrors(listener) {
      const removeNative = native.subscribeErrors(listener);
      const onError = event => {
        const error = event?.detail;
        listener({provider:'shaka',code:String(error?.code??'error'),message:String(error?.message??'Shaka playback error'),fatal:error?.severity===2?true:error?.severity===1?false:null});
      };
      try { engine.addEventListener('error', onError); }
      catch (error) {
        try { removeNative(); }
        catch (cleanup) { throw new AggregateError([error,cleanup], 'Shaka error subscription failed'); }
        throw error;
      }
      return () => {
        const failures = [];
        try { engine.removeEventListener('error',onError); } catch (error) { failures.push(error); }
        try { removeNative(); } catch (error) { failures.push(error); }
        if (failures.length) throw new AggregateError(failures, 'Shaka error subscription cleanup failed');
      };
    },
    async loadSource(source) {
      const url = requireMediaUrl(requireSourceKind(source, 'shaka'), false);
      generation++;
      ids.clear();
      await engine.load(url);
    },
    ...(typeof engine.getAudioTracks === 'function' && typeof engine.selectAudioTrack === 'function' ? {
      getAudioTracks() {
        return audioChoices().map(({ id, track }) => ({ id, label: track.label || track.language || 'Audio', language: track.language || '', active: track.active }));
      },
      setAudioTrack(id) {
        const selected = audioChoices().find(choice => choice.id === id);
        if (!selected) throw new RangeError('Unknown Shaka audio track');
        engine.selectAudioTrack(selected.track);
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
        if (!engine.configure('abr.enabled', true)) throw new Error('Shaka rejected automatic quality configuration');
        return;
      }
      const track = variants().find(track => idFor('quality', track.id) === id);
      if (!track) throw new RangeError('Unknown Shaka quality');
      if (!engine.configure('abr.enabled', false)) throw new Error('Shaka rejected manual quality configuration');
      engine.selectVariantTrack(track);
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
        if (typeof engine.setTextTrackVisibility === 'function') engine.setTextTrackVisibility(false);
        else engine.selectTextTrack(null);
        return;
      }
      const track = textTracks().find(track => idFor('text', track.id) === id);
      if (!track) throw new RangeError('Unknown Shaka text track');
      engine.selectTextTrack(track);
      if (typeof engine.setTextTrackVisibility === 'function') engine.setTextTrackVisibility(true);
    },
    subscribe(listener) {
      const removeNative = native.subscribe(listener);
      let removeEngine;
      try {
        removeEngine = subscribeEvents(engineEvents, (event, fn) => engine.addEventListener(event, fn), (event, fn) => engine.removeEventListener(event, fn), listener);
      } catch (error) {
        try { removeNative(); }
        catch (cleanup) { throw new AggregateError([error, cleanup], 'Shaka subscription failed'); }
        throw error;
      }
      return () => {
        const failures = [];
        for (const remove of [removeNative, removeEngine]) {
          try { remove(); } catch (error) { failures.push(error); }
        }
        if (failures.length) throw new AggregateError(failures, 'Shaka subscription cleanup failed');
      };
    }
  };
  return controls;
}
