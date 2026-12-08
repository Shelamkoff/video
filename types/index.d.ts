/** Seconds; null means unknown. Infinite duration can describe a live timeline. */
export interface VideoState {
  readonly currentTime: number | null;
  readonly duration: number | null;
  readonly paused: boolean | null;
  readonly ended: boolean | null;
  readonly seeking: boolean | null;
  /** Normalized volume in [0, 1], or null if unknown. */
  readonly volume: number | null;
  readonly muted: boolean | null;
  readonly playbackRate: number | null;
}
type Awaitable<T> = T | Promise<T>;
export interface VideoProvider {
  getState(): Awaitable<VideoState>;
  subscribe(listener: () => void): () => void;
  play(): Awaitable<void>;
  pause(): Awaitable<void>;
  seek?(seconds: number): Awaitable<void>;
  setVolume?(volume: number): Awaitable<void>;
  setMuted?(muted: boolean): Awaitable<void>;
  setPlaybackRate?(rate: number): Awaitable<void>;
  destroy?(): void;
}
export interface VideoPlayer {
  readonly capabilities: Readonly<{seek: boolean; volume: boolean; mute: boolean; playbackRate: boolean}>;
  getState(): Promise<VideoState>;
  subscribe(listener: () => void): () => void;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(seconds: number): Promise<void>;
  setVolume(volume: number): Promise<void>;
  setMuted(muted: boolean): Promise<void>;
  setPlaybackRate(rate: number): Promise<void>;
  destroy(): void;
}
export class UnsupportedOperationError extends Error {
  readonly operation: string;
  constructor(operation: string);
}
export function createVideoPlayer(provider: VideoProvider): VideoPlayer;
