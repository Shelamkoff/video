import type {VideoPlayer,VideoPlugin} from '../index.js';

export type PlaybackPhase = 'unknown' | 'loading' | 'buffering' | 'seeking' | 'playing' | 'paused' | 'ended';
export interface VideoAnalyticsMetrics {
  readonly sourceRevision: number;
  readonly samples: number;
  readonly phase: PlaybackPhase;
  readonly lastPosition: number | null;
  readonly observedPlayingSeconds: number;
  readonly observedBufferingSeconds: number;
  readonly observedLoadingSeconds: number;
  readonly playingTransitions: number;
  readonly bufferingEpisodes: number;
  readonly seekingEpisodes: number;
  readonly endedTransitions: number;
  readonly fatalErrors: number;
  readonly recoverableErrors: number;
  readonly unknownErrors: number;
}
export interface VideoAnalyticsOptions {
  /** Monotonic milliseconds; defaults to performance.now(). */
  readonly now?: () => number;
  /** Discard intervals longer than this limit; defaults to 2000 ms. */
  readonly maxGapMs?: number;
  readonly onSnapshot?: (metrics: VideoAnalyticsMetrics) => void;
  readonly onError?: (error: unknown) => void;
}
export interface VideoAnalytics {
  readonly plugin: VideoPlugin;
  getMetrics(): VideoAnalyticsMetrics;
}
export function createVideoAnalytics(player: VideoPlayer, options?: VideoAnalyticsOptions): VideoAnalytics;
