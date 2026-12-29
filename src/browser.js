import { normalizeVideoSource, requireMediaUrl, sessionSource } from './source.js';
import { createVideoPlayer } from './index.js';
import { createNativeProvider } from './native.js';
import { createHlsProvider } from './hls.js';
import { createShakaProvider } from './shaka.js';

const reservedVideos = new WeakSet();

export class VideoSourceInUseError extends Error {
  constructor(){super('A video source session already owns this media element');this.name='VideoSourceInUseError'}
}

const youtubeHosts = new Set(['youtube.com','www.youtube.com','m.youtube.com','music.youtube.com','youtube-nocookie.com','www.youtube-nocookie.com','youtu.be']);
const vimeoHosts = new Set(['vimeo.com','www.vimeo.com','player.vimeo.com']);

/** Determine a source without fetching it, following redirects or loading an SDK. */
export function resolveVideoSource(input, { baseURL } = {}) {
  if (typeof input !== 'string') return normalizeVideoSource(input);
  const { src } = normalizeVideoSource({kind:'native',src:input});
  requireMediaUrl(src,true);
  const url = new URL(src,baseURL ?? 'https://media.invalid/');
  requireMediaUrl(url.href,true);
  const host = url.hostname;
  const path = url.pathname;
  if (url.protocol !== 'blob:' && youtubeHosts.has(host)) {
    if (url.port) throw new TypeError('Unsupported YouTube URL port');
    let id;
    if (host === 'youtu.be') id = /^\/([^/]+)\/?$/.exec(path)?.[1];
    else if (path === '/watch') id = url.searchParams.get('v');
    else id = /^\/(?:embed|shorts|live)\/([^/]+)\/?$/.exec(path)?.[1];
    if (!/^[A-Za-z0-9_-]{11}$/.test(id ?? '')) throw new TypeError('URL does not identify a YouTube video');
    return Object.freeze({kind:'youtube',src:id});
  }
  if (url.protocol !== 'blob:' && vimeoHosts.has(host)) {
    if (url.protocol !== 'https:' || url.port) throw new TypeError('Expected a Vimeo HTTPS URL');
    const match = host === 'player.vimeo.com'
      ? /^\/video\/(\d+)\/?$/.exec(path)
      : /^\/(\d+)(?:\/([A-Za-z0-9]+))?\/?$/.exec(path);
    if (!match || !/^[1-9]\d*$/.test(match[1])) throw new TypeError('URL does not identify a Vimeo video');
    return Object.freeze({kind:'vimeo',src:url.href});
  }
  // An opaque blob has no useful extension.
  const kind = url.protocol === 'blob:' ? 'native' : /\.m3u8$/i.test(path) ? 'hls' : /\.mpd$/i.test(path) ? 'shaka' : 'native';
  return Object.freeze({kind,src:baseURL === undefined ? src : url.href});
}

function nativeHlsProvider(video,fullscreenTarget) {
  const native=createNativeProvider(video,{fullscreenTarget});
  return {...native,loadSource(source) {
    if(source.kind!=='hls')throw new TypeError('Expected HLS source');
    return native.loadSource({kind:'native',src:source.src});
  }};
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw signal.reason ?? new Error('Source opening aborted');
}

/**
 * Open one source with one provider. Factories are trusted application code.
 * The returned session owns its controller and the factory's disposal callback.
 */
export async function openVideoSource(input, { video, fullscreenTarget, baseURL, factories = {}, signal } = {}) {
  throwIfAborted(signal);
  const source = resolveVideoSource(input,{baseURL});
  const factory = Object.hasOwn(factories,source.kind) ? factories[source.kind] : undefined;
  let owned;
  let player;
  if(video!==undefined){
    if(!video||typeof video!=='object')throw new TypeError('Expected a media element');
    if(reservedVideos.has(video))throw new VideoSourceInUseError();
    reservedVideos.add(video);
  }
  const release=()=>{if(video!==undefined)reservedVideos.delete(video)};
  try {
    if (factory !== undefined) {
      if (typeof factory !== 'function') throw new TypeError('Invalid source factory');
      owned = await factory(Object.freeze({source,video,fullscreenTarget,signal}));
    } else if (source.kind === 'native' || source.kind === 'hls' && video?.canPlayType?.('application/vnd.apple.mpegurl')) {
      if (!video) throw new TypeError('Native playback requires a video element');
      owned = {provider:source.kind==='hls'?nativeHlsProvider(video,fullscreenTarget):createNativeProvider(video,{fullscreenTarget})};
    } else {
      throw new Error('No source factory registered for '+source.kind);
    }
    if (!owned || typeof owned !== 'object' || (owned.dispose !== undefined && typeof owned.dispose !== 'function')) {
      throw new TypeError('Invalid source factory result');
    }
    // The controller is private until opening succeeds. A normal first load
    // replaces this descriptor; an adopted source keeps it at revision zero.
    player = createVideoPlayer(owned.provider,{[sessionSource]:source});
    if(owned.initialSourceAccepted!==undefined&&typeof owned.initialSourceAccepted!=='boolean')throw new TypeError('Invalid initialSourceAccepted flag');
    throwIfAborted(signal);
    // Some SDK constructors have already accepted this exact initial source.
    // Adopt it instead of cueing or loading the same media a second time.
    if(owned.initialSourceAccepted!==true)await player.loadSource(source);
    throwIfAborted(signal);
  } catch (error) {
    const failures = [error];
    try { player?.destroy(); } catch (cleanup) { failures.push(cleanup); }
    try { if (typeof owned?.dispose === 'function') await owned.dispose(); } catch (cleanup) { failures.push(cleanup); }
    finally { release(); }
    if (failures.length > 1) throw new AggregateError(failures,'Video source initialization and cleanup failed');
    throw error;
  }
  let closing;
  const session = {
    player,source,
    destroy() {
      if (!closing) {
        // Publish the closing promise before synchronously destroying the
        // controller. Reentrant cleanup sees the same promise; callers
        // cannot issue another command in the intervening microtask.
        let resolve,reject;
        const attempt=new Promise((a,b)=>{resolve=a;reject=b});
        closing=attempt;
        const failures=[];
        try{player.destroy()}catch(error){
          if(!player.destroyed){
            // The core can refuse destruction during plugin setup. Do not
            // detach the engine underneath a still-active controller.
            closing=undefined;
            reject(error);
            return attempt;
          }
          failures.push(error);
        }
        void (async()=>{
          try{await owned.dispose?.()}catch(error){failures.push(error)}
          finally{release()}
          if(failures.length)reject(new AggregateError(failures,'Video source cleanup failed'));
          else resolve();
        })();
      }
      return closing;
    }
  };
  return Object.freeze(session);
}

/** Instantiate an explicitly supplied HLS.js constructor only when requested. */
export function createHlsSourceFactory(Hls, config) {
  return ({video,fullscreenTarget,signal}) => {
    throwIfAborted(signal);
    if (!video) throw new TypeError('HLS requires a video element');
    if (!Hls.isSupported()) {
      if (video.canPlayType('application/vnd.apple.mpegurl')) {
        return {provider:nativeHlsProvider(video,fullscreenTarget)};
      }
      throw new Error('HLS is not supported');
    }
    const engine = new Hls(config);
    try {
      engine.attachMedia(video);
      return {provider:createHlsProvider(video,engine,{fullscreenTarget}),dispose:()=>engine.destroy()};
    } catch (error) {
      try { engine.destroy(); } catch (cleanup) { throw new AggregateError([error,cleanup],'HLS initialization failed'); }
      throw error;
    }
  };
}

/**
 * Only use for an owned SDK whose terminal disposal interrupts its work.
 * The caller still awaits disposal before releasing the element reservation.
 */
async function abortableOpeningStep(action,signal) {
  throwIfAborted(signal);
  if(!signal)return await action();
  let abort;
  const cancelled=new Promise((_,reject)=>{
    abort=()=>reject(signal.reason??new Error('Source opening aborted'));
  });
  signal.addEventListener('abort',abort,{once:true});
  // Observe both outcomes even if the cancellation wins. A late rejected SDK
  // promise must not become an unhandled rejection.
  try{
    const operation=Promise.resolve().then(()=>{throwIfAborted(signal);return action()});
    if(signal.aborted)abort();
    return await Promise.race([operation,cancelled]);
  }finally{signal.removeEventListener('abort',abort)}
}

/** Instantiate a supplied Shaka constructor; configure DRM before loading. */
export function createShakaSourceFactory(Player, configure) {
  return async ({video,fullscreenTarget,signal}) => {
    throwIfAborted(signal);
    if (!video) throw new TypeError('Shaka requires a video element');
    const engine=new Player();
    let disposing;
    const dispose=()=>disposing??=(Promise.resolve().then(()=>engine.destroy()));
    try {
      await abortableOpeningStep(()=>engine.attach(video),signal);
      throwIfAborted(signal);
      if (configure) await configure(engine);
      throwIfAborted(signal);
      const provider=createShakaProvider(video,engine,{fullscreenTarget});
      let initial=true;
      return {
        provider:{
          ...provider,
          async loadSource(source){
            if(!initial)return await provider.loadSource(source);
            initial=false;
            await abortableOpeningStep(()=>provider.loadSource(source),signal);
            throwIfAborted(signal);
          }
        },
        dispose
      };
    } catch(error) {
      try { await dispose(); } catch(cleanup) { throw new AggregateError([error,cleanup],'Shaka initialization failed'); }
      throw error;
    }
  };
}
