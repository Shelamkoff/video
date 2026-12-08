import type { VideoPlugin } from '../index.js';
import type { VideoPlaylist } from '../playlist.js';
export interface AutoAdvanceOptions {
  readonly play?: boolean;
  readonly onError?: (error: unknown) => void;
}
/** Advance only after a non-ended observation for the selected item. */
export function createAutoAdvancePlugin(playlist: VideoPlaylist, options?: AutoAdvanceOptions): VideoPlugin;
