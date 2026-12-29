import { normalizeVideoSource } from './source.js';
import { selectPlaylistRange } from './playlist-internal.js';

export class PlaylistDestroyedError extends Error {
  constructor() {
    super('Video playlist has been destroyed');
    this.name = 'PlaylistDestroyedError';
  }
}

export class PlaylistReloadConflictError extends Error {
  constructor(){super('Playlist source changed before reload');this.name='PlaylistReloadConflictError'}
}

function normalizeItems(items) {
  if (!Array.isArray(items)) throw new TypeError('Playlist items must be an array');
  const ids = new Set();
  return Object.freeze(Array.from(items, item => {
    const id = item?.id;
    if (typeof id !== 'string' || !id.trim() || ids.has(id)) {
      throw new TypeError('Playlist item ids must be unique nonempty strings');
    }
    ids.add(id);
    const { title } = item;
    if (title !== undefined && typeof title !== 'string') throw new TypeError('Item title must be a string');
    return Object.freeze({ id, title: title ?? '', source: normalizeVideoSource(item.source) });
  }));
}

export function createVideoPlaylist(player, input, { initialIndex = null, repeat = false, onListenerError = error => console.error(error) } = {}) {
  if (!player?.capabilities?.source) throw new TypeError('Playlist requires a source-capable player');
  const items = normalizeItems(input);
  const isIndex = index => Number.isInteger(index) && index >= 0 && index < items.length;
  if (initialIndex !== null && !isIndex(initialIndex)) throw new RangeError('Invalid initial playlist index');
  if (typeof repeat !== 'boolean') throw new TypeError('Repeat must be boolean');
  if (typeof onListenerError !== 'function') throw new TypeError('onListenerError must be a function');

  let currentIndex = initialIndex;
  let currentSourceRevision = initialIndex === null ? null : player.sourceRevision;
  let revision = 0;
  let pendingIndex = null;
  let destroyed = false;
  let activeJob = null;
  const queue = [];
  const listeners = new Set();

  function target(direction) {
    if (!items.length) return null;
    if (currentIndex === null) return direction === 1 ? 0 : items.length - 1;
    const candidate = currentIndex + direction;
    if (isIndex(candidate)) return candidate;
    return repeat && items.length > 1 ? (candidate + items.length) % items.length : null;
  }

  function snapshot() {
    return Object.freeze({
      items,
      currentIndex,
      currentSourceRevision,
      pendingIndex,
      revision,
      current: currentIndex === null ? null : items[currentIndex],
      canNext: target(1) !== null,
      canPrevious: target(-1) !== null,
      repeat
    });
  }

  function report(error) {
    try {
      const result = onListenerError(error);
      if (result && typeof result.then === 'function') Promise.resolve(result).catch(() => {});
    } catch { /* Observers cannot invalidate a source transaction. */ }
  }

  function notify() {
    if (destroyed || !listeners.size) return;
    const state = snapshot();
    for (const listener of [...listeners]) {
      if (destroyed) break;
      if (!listeners.has(listener)) continue;
      try {
        const result = listener(state);
        if (result && typeof result.then === 'function') Promise.resolve(result).catch(report);
      } catch (error) { report(error); }
    }
  }

  function snapshotAfterPendingCancellation(){
    pendingIndex=null;
    notify();
    return snapshot();
  }

  function conditionalSourceMatches(job) {
    return job.guardSourceRevision === undefined || (!player.destroyed && !player.sourceLoading &&
      currentSourceRevision === job.guardSourceRevision && player.sourceRevision === job.guardSourceRevision);
  }

  function resolveIndex(job) {
    if (job.reload) return currentIndex;
    if (job.range) {
      const { first, last } = job.range;
      return currentIndex !== null && currentIndex >= first && currentIndex <= last ? currentIndex : first;
    }
    return job.index ?? target(job.direction);
  }

  async function process(job) {
    try {
      // Cancellation while waiting in the navigation queue is not an
      // admitted source operation. Do not disturb the current selection.
      if(job.signal?.aborted){
        if(job.reload) throw new PlaylistReloadConflictError();
        return snapshot();
      }
      if (!conditionalSourceMatches(job)) {
        if (job.reload) throw new PlaylistReloadConflictError();
        return snapshot();
      }
      if (job.expectedRevision !== undefined && job.expectedRevision !== revision) {
        if(job.reload)throw new PlaylistReloadConflictError();
        return snapshot();
      }
      if(job.reload && (player.sourceRevision!==job.expectedSourceRevision || currentSourceRevision!==job.expectedSourceRevision))throw new PlaylistReloadConflictError();
      const index = resolveIndex(job);
      if (index === null) return snapshot();
      if (index !== currentIndex || job.reload) {
        revision++;
        pendingIndex = index;
        notify();
        if (destroyed) throw new PlaylistDestroyedError();
        // Evaluate the host's source-admission policy after the pending
        // notification: ownership can change while queued or in an observer.
        // Recheck the existing cancellation/identity guards after host code.
        if(job.canLoad!==undefined&&!job.signal?.aborted&&conditionalSourceMatches(job)){
          if (destroyed) throw new PlaylistDestroyedError();
          const permitted=job.canLoad();
          if(destroyed)throw new PlaylistDestroyedError();
          if(typeof permitted!=='boolean')throw new TypeError('Source admission policy must return a boolean');
          if(!permitted){
            if(job.reload) throw new PlaylistReloadConflictError();
            return snapshotAfterPendingCancellation();
          }
        }
        if(job.signal?.aborted){
          if(job.reload) throw new PlaylistReloadConflictError();
          return snapshotAfterPendingCancellation();
        }
        // A pending-selection observer can synchronously initiate an external load.
        if (!conditionalSourceMatches(job)) {
          if (job.reload) throw new PlaylistReloadConflictError();
          pendingIndex = null;
          notify();
          return snapshot();
        }
        if(job.reload&&player.sourceRevision!==job.expectedSourceRevision)throw new PlaylistReloadConflictError();
        const previousSourceRevision = player.sourceRevision;
        // Reading the signal or source identity can synchronously dispose the playlist.
        if (destroyed) throw new PlaylistDestroyedError();
        try { if(job.reload)await player.reloadSource();else await player.loadSource(items[index].source); }
        catch (error) {
          if (!destroyed) {
            // A provider rejection after admission can leave its media uncertain.
            // A command barrier rejection does not change the existing source.
            if (player.sourceRevision !== previousSourceRevision) { currentIndex = null; currentSourceRevision = null; }
            pendingIndex = null;
            notify();
          }
          throw error;
        }
        if (destroyed) throw new PlaylistDestroyedError();
        currentIndex = index;
        currentSourceRevision = previousSourceRevision + 1;
        pendingIndex = null;
        notify();
      }
      if (destroyed) throw new PlaylistDestroyedError();
      // An accepted load cannot be rolled back, but its follow-up play can
      // still be suppressed by cancellation.
      if(job.signal?.aborted)return snapshot();
      // Playback belongs to the accepted selection, even for an
      // unconditional manual navigation request. A commit observer may
      // already have replaced the source before this follow-up command.
      if (job.play && !player.sourceLoading && currentSourceRevision === player.sourceRevision) {
        if (destroyed) throw new PlaylistDestroyedError();
        await player.play();
      }
      if (destroyed) throw new PlaylistDestroyedError();
      return snapshot();
    } finally {
      if (!destroyed && pendingIndex !== null) {
        pendingIndex = null;
        notify();
      }
    }
  }

  function pump() {
    if (destroyed || activeJob || !queue.length) return;
    const job = queue.shift();
    activeJob = job;
    // process starts immediately, preserving activation where the provider allows it.
    process(job).then(job.resolve, job.reject).finally(() => {
      activeJob = null;
      pump();
    });
  }

  function enqueue(index, direction, options = {}, reload = false, range = null) {
    if (destroyed) return Promise.reject(new PlaylistDestroyedError());
    const { play = false, expectedRevision = reload ? revision : undefined, expectedSourceRevision, signal, canLoad } = options;
    if(reload&&(currentIndex===null||pendingIndex!==null||currentSourceRevision!==player.sourceRevision))return Promise.reject(new Error('No current committed playlist source to reload'));
    if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) return Promise.reject(new TypeError('Expected revision must be a nonnegative safe integer'));
    if (expectedSourceRevision !== undefined && (!Number.isSafeInteger(expectedSourceRevision) || expectedSourceRevision < 0)) return Promise.reject(new TypeError('Expected source revision must be a nonnegative safe integer'));
    if (typeof play !== 'boolean') return Promise.reject(new TypeError('Play must be boolean'));
    if(signal!==undefined&&(!signal||typeof signal.aborted!=='boolean'||typeof signal.addEventListener!=='function'||typeof signal.removeEventListener!=='function'))return Promise.reject(new TypeError('Expected an AbortSignal'));
    if(canLoad!==undefined&&typeof canLoad!=='function')return Promise.reject(new TypeError('Expected a source admission policy'));
    if(signal?.aborted)return reload?Promise.reject(new PlaylistReloadConflictError()):Promise.resolve(snapshot());
    // Option and AbortSignal accessors can dispose the queue during admission.
    if (destroyed) return Promise.reject(new PlaylistDestroyedError());
    if (queue.length >= 32) return Promise.reject(new RangeError('Playlist navigation queue is full'));
    return new Promise((resolve, reject) => {
      queue.push({ index, direction, range, play, expectedRevision, reload, expectedSourceRevision:reload?currentSourceRevision:undefined, guardSourceRevision:expectedSourceRevision, signal, canLoad, resolve, reject });
      pump();
    });
  }

  return Object.freeze({
    getState() {
      if (destroyed) throw new PlaylistDestroyedError();
      return snapshot();
    },
    subscribe(listener) {
      if (destroyed) throw new PlaylistDestroyedError();
      if (typeof listener !== 'function') throw new TypeError('Listener must be a function');
      const subscription = state => listener(state);
      listeners.add(subscription);
      return () => { listeners.delete(subscription); };
    },
    async select(index, options) {
      if (destroyed) throw new PlaylistDestroyedError();
      if (!isIndex(index)) throw new RangeError('Invalid playlist index');
      return enqueue(index, 0, options);
    },
    async [selectPlaylistRange](first,last,options) {
      if (destroyed) throw new PlaylistDestroyedError();
      if (!isIndex(first) || !isIndex(last) || first > last) throw new RangeError('Invalid playlist range');
      return enqueue(null, 0, options, false, {first,last});
    },
    async reload(options) { return enqueue(null, 0, options, true); },
    async next(options) { return enqueue(null, 1, options); },
    async previous(options) { return enqueue(null, -1, options); },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      listeners.clear();
      activeJob?.reject(new PlaylistDestroyedError());
      for (const job of queue.splice(0)) job.reject(new PlaylistDestroyedError());
      // An accepted provider load cannot be rolled back by destroying its caller.
    }
  });
}
