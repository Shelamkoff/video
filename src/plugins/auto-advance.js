/**
 * Advance on an observed playback-end transition, never on a stale read from
 * a previous selection. The playlist and the player must have the same owner.
 */
export function createAutoAdvancePlugin(playlist, { play = true, onError = error => console.error(error) } = {}) {
  if (typeof play !== 'boolean') throw new TypeError('Play must be boolean');
  if (typeof onError !== 'function') throw new TypeError('onError must be a function');
  return {
    id: 'video.auto-advance',
    setup({ player, onCleanup }) {
      let active = true;
      let revision = 0;
      let running = false;
      let dirty = false;
      let armed = false;
      let advancing = false;
      let selection = playlist.getState();
      const report = error => {
        if (active) {
          try { onError(error); } catch { /* Error observers do not own playback. */ }
        }
      };
      onCleanup(() => { active = false; revision++; dirty = false; });

      function eligible() {
        return active && selection.currentIndex !== null && selection.pendingIndex === null;
      }

      async function refresh() {
        if (!active) return;
        dirty = true;
        if (running) return;
        running = true;
        try {
          while (active && dirty) {
            dirty = false;
            if (!eligible() || advancing) continue;
            const observedRevision = revision;
            let state;
            try { state = await player.getState(); }
            catch (error) {
              if (observedRevision === revision) report(error);
              continue;
            }
            if (!eligible() || observedRevision !== revision || advancing) continue;
            if (state.ended === false) {
              armed = true;
              continue;
            }
            if (state.ended !== true || !armed) continue;
            armed = false;
            if (!selection.canNext) continue;
            advancing = true;
            try { await playlist.next({ play, expectedRevision: selection.revision }); }
            catch (error) { report(error); }
            finally {
              advancing = false;
              if (active) dirty = true;
            }
          }
        } catch (error) {
          report(error);
        } finally {
          running = false;
        }
      }

      onCleanup(playlist.subscribe(state => {
        if (state.currentIndex !== selection.currentIndex || state.pendingIndex !== selection.pendingIndex) {
          revision++;
          armed = false;
        }
        selection = state;
        void refresh();
      }));
      onCleanup(player.subscribe(() => { void refresh(); }));
      void refresh();
    }
  };
}
