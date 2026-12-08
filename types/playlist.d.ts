import type { VideoPlayer, VideoSource } from './index.js';

export interface VideoPlaylistItem {
  readonly id: string;
  readonly title?: string;
  readonly source: VideoSource;
}
export interface VideoPlaylistState {
  readonly items: readonly Readonly<{ id: string; title: string; source: VideoSource }>[];
  readonly currentIndex: number | null;
  readonly pendingIndex: number | null;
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
}
export interface VideoPlaylist {
  getState(): VideoPlaylistState;
  subscribe(listener: (state: VideoPlaylistState) => void): () => void;
  select(index: number, options?: PlaylistNavigationOptions): Promise<VideoPlaylistState>;
  next(options?: PlaylistNavigationOptions): Promise<VideoPlaylistState>;
  previous(options?: PlaylistNavigationOptions): Promise<VideoPlaylistState>;
  destroy(): void;
}
export class PlaylistDestroyedError extends Error { constructor(); }
export function createVideoPlaylist(player: VideoPlayer, items: readonly VideoPlaylistItem[], options?: VideoPlaylistOptions): VideoPlaylist;
