/**
 * Advance on a confirmed end transition. Reads from obsolete playlist
 * revisions are detached without waiting for the provider to settle.
 */
export function createAutoAdvancePlugin(playlist, { play = true, onError = error => console.error(error) } = {}) {
  if (typeof play !== 'boolean') throw new TypeError('Play must be boolean');
  if (typeof onError !== 'function') throw new TypeError('onError must be a function');
  return {
    id: 'video.auto-advance',
    setup({ player, onCleanup }) {
      let active = true;
      const lifetime = new AbortController();
      let readToken = null;
      let dirty = false;
      let armed = false;
      let advancing = false;
      let selection = playlist.getState();
      let sourceRevision = player.sourceRevision;
      const report = error => {
        if (active) {
          try {
            const result = onError(error);
            if (result && typeof result.then === 'function') Promise.resolve(result).catch(() => {});
          } catch { /* Error observers do not own playback. */ }
        }
      };
      onCleanup(() => { active = false; readToken = null; dirty = false; lifetime.abort(); });

      function eligible() {
        return active && !player.destroyed && !player.sourceLoading &&
          selection.currentIndex !== null && selection.pendingIndex === null &&
          selection.currentSourceRevision === player.sourceRevision;
      }

      function invalidateObservation() {
        readToken = null;
        armed = false;
      }

      async function refresh() {
        if (!active) return;
        if (sourceRevision !== player.sourceRevision) {
          sourceRevision = player.sourceRevision;
          invalidateObservation();
        }
        dirty = true;
        if (readToken || advancing || !eligible()) return;
        const token = {};
        const observedRevision = selection.revision;
        const observedSource = sourceRevision;
        readToken = token;
        dirty = false;
        const current = () => eligible() && readToken === token &&
          observedRevision === selection.revision && observedSource === player.sourceRevision;
        try {
          const state = await player.getState();
          if (!current()) return;
          // Loading and live streams are not eligible for end-triggered navigation.
          if (state.loading === true || state.live === true) {
            armed = false;
            return;
          }
          // Known paused observations must not arm a newly selected item.
          // Minimal custom providers may leave paused unknown.
          if (state.ended === false && state.paused !== true && state.seeking !== true) {
            armed = true;
            return;
          }
          if (state.ended !== true || state.seeking === true || !armed) return;
          // A newer notification may be a replay or seek on the same item.
          // Keep the transition armed until a current end sample confirms it.
          if (dirty) return;
          armed = false;
          if (!selection.canNext) return;
          advancing = true;
          try { await playlist.next({ play, expectedRevision: selection.revision, expectedSourceRevision: observedSource, signal: lifetime.signal }); }
          catch (error) { report(error); }
          finally {
            advancing = false;
            if (active) dirty = true;
          }
        } catch (error) {
          if (current()) report(error);
        } finally {
          if (readToken === token) readToken = null;
          if (eligible() && dirty && !readToken && !advancing) void refresh();
        }
      }

      onCleanup(playlist.subscribe(state => {
        if (state.revision !== selection.revision || state.currentIndex !== selection.currentIndex || state.pendingIndex !== selection.pendingIndex) {
          invalidateObservation();
        }
        selection = state;
        void refresh();
      }));
      onCleanup(player.subscribe(() => { void refresh(); }));
      void refresh();
    }
  };
}
