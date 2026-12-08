import type { VideoProvider } from './index.js';
/** The documented subset of an initialized YouTube IFrame Player API instance. */
export interface YouTubePlayer {
  getPlayerState(): number;
  getCurrentTime(): number;
  getDuration(): number;
  /** Optional documented identity observation for asynchronous cue requests. */
  getVideoUrl?(): string;
  getVolume(): number;
  isMuted(): boolean;
  getPlaybackRate(): number;
  getAvailablePlaybackRates?(): number[];
  cueVideoById?(videoId: string): void;
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  setVolume(volume: number): void;
  mute(): void;
  unMute(): void;
  setPlaybackRate(rate: number): void;
}
export interface YouTubeProviderOptions {
  /** Poll interval in milliseconds, 100–60000; defaults to 250. */
  readonly pollInterval?: number;
}
export function createYouTubeProvider(player: YouTubePlayer, options?: YouTubeProviderOptions): VideoProvider;
