import { createNativeProvider } from './native.js';
import { requireSourceKind, requireMediaUrl } from './source.js';
import { subscribeEvents } from './media-events.js';

const engineEvents = ['loaded','unloading','trackschanged','adaptation','variantchanged','abrstatuschanged','textchanged','texttrackvisibility','buffering','manifestupdated','error'];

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
  const controls = {
    ...native,
    async loadSource(source) {
      const url = requireMediaUrl(requireSourceKind(source, 'shaka'), false);
      generation++;
      ids.clear();
      await engine.load(url);
    },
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
