import type { VideoPlayer, VideoSource } from './index.js';

export interface VideoPlaylistItem {
  readonly id: string;
  readonly title?: string;
  readonly source: VideoSource;
}
export interface VideoPlaylistState {
  readonly items: readonly Readonly<{ id: string; title: string; source: VideoSource }>[];
  readonly currentIndex: number | null;
  /** Source revision associated with the accepted selection, not media readiness. */
  readonly currentSourceRevision: number | null;
  readonly pendingIndex: number | null;
  /** Incremented whenever a different source begins loading. */
  readonly revision: number;
  readonly current: Readonly<{ id: string; title: string; source: VideoSource }> | null;
  readonly canNext: boolean;
  readonly canPrevious: boolean;
  readonly repeat: boolean;
}
export interface VideoPlaylistOptions {
  /** Adopt an already-loaded item without issuing a new source request. */
  readonly initialIndex?: number | null;
  /** Wrap navigation from last to first and vice versa. */
  readonly repeat?: boolean;
  readonly onListenerError?: (error: unknown) => void;
}
export interface PlaylistNavigationOptions {
  readonly play?: boolean;
  /** No-op if selection changed before this queued command begins. */
  readonly expectedRevision?: number;
  /** No-op if the adopted media revision is no longer current when navigation is admitted. Reload rejects a conflict. */
  readonly expectedSourceRevision?: number;
  /** Cancel before source admission or suppress follow-up playback after admission. Does not roll back an accepted load. A queued command checks cancellation when processed; an aborted reload rejects a conflict. */
  readonly signal?: AbortSignal;
  /** Synchronous source admission policy, evaluated after pending selection is published, immediately before loading. False suppresses the load (reload rejects a conflict); no-op/reselect playback does not invoke this policy. */
  readonly canLoad?: () => boolean;
}
export interface VideoPlaylist {
  getState(): VideoPlaylistState;
  subscribe(listener: (state: VideoPlaylistState) => void): () => void;
  select(index: number, options?: PlaylistNavigationOptions): Promise<VideoPlaylistState>;
  /** Reopen the current accepted source without changing logical content. */
  reload(options?: PlaylistNavigationOptions): Promise<VideoPlaylistState>;
  next(options?: PlaylistNavigationOptions): Promise<VideoPlaylistState>;
  previous(options?: PlaylistNavigationOptions): Promise<VideoPlaylistState>;
  destroy(): void;
}
export class PlaylistDestroyedError extends Error { constructor(); }
export class PlaylistReloadConflictError extends Error { constructor(); }
export function createVideoPlaylist(player: VideoPlayer, items: readonly VideoPlaylistItem[], options?: VideoPlaylistOptions): VideoPlaylist;
