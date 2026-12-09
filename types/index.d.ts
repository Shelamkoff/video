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
  readonly buffering?: boolean | null;
  readonly loading?: boolean | null;
  /** True for confirmed live, false for known VOD, null when unknown. */
  readonly live?: boolean | null;
}
/** A provider-reported asynchronous error, not a rejected command. */
export interface VideoPlaybackError {
  readonly provider: string;
  readonly code: string;
  readonly message: string;
  /** Null when severity is not provided. */
  readonly fatal: boolean | null;
}
/** Choice ids are nonblank and unique within each returned list. Empty labels/languages are allowed. */
export interface VideoAudioTrack {
  readonly id: string;
  readonly label: string;
  readonly language: string;
  readonly active: boolean;
}
export interface VideoTextTrack {
  readonly id: string;
  readonly label: string;
  readonly language: string;
  readonly kind: 'captions' | 'subtitles';
  readonly active: boolean;
}
export interface VideoQuality {
  readonly id: string;
  readonly label: string;
  readonly active: boolean;
}
export type TimeRange = readonly [start: number, end: number];
/** Controller snapshots contain sorted, disjoint, finite, nonnegative ranges. */
export interface VideoTimeline {
  readonly buffered: readonly TimeRange[];
  readonly seekable: readonly TimeRange[];
}
/** Observed telemetry, never inferred from quality selection labels. Null is unknown. */
export interface VideoPlaybackDiagnostics {
  readonly width:number|null;
  readonly height:number|null;
  /** Provider's observed active stream/variant identity, not its manual quality setting. */
  readonly renditionId:string|null;
  /** Advertised stream bitrate, in bits per second. */
  readonly bitrateBps:number|null;
  readonly bandwidthEstimateBps:number|null;
  readonly totalVideoFrames:number|null;
  readonly droppedVideoFrames:number|null;
  readonly liveLatencySeconds:number|null;
  readonly liveLatencyBasis:'live-edge'|'capture-to-display'|null;
  /** SDK's own load-to-first-frame observation, when available. */
  readonly sdkTimeToFirstFrameSeconds:number|null;
}
export interface VideoDisplayState {
  readonly fullscreen: boolean | null;
  readonly pictureInPicture: boolean | null;
}
/** Built-in kinds: native/hls URL, youtube video id, vimeo id or HTTPS URL.
 * Custom providers may define their own kind and src semantics.
 */
export interface VideoSource {
  readonly kind: string;
  readonly src: string;
}
type Awaitable<T> = T | Promise<T>;
export interface VideoProvider {
  getState(): Awaitable<VideoState>;
  subscribe(listener: () => void): () => void;
  subscribeErrors?(listener: (error: VideoPlaybackError) => void): () => void;
  loadSource?(source: VideoSource): Awaitable<void>;
  play(): Awaitable<void>;
  pause(): Awaitable<void>;
  seek?(seconds: number): Awaitable<void>;
  goLive?(): Awaitable<void>;
  setVolume?(volume: number): Awaitable<void>;
  setMuted?(muted: boolean): Awaitable<void>;
  setPlaybackRate?(rate: number): Awaitable<void>;
  getPlaybackRates?(): Awaitable<readonly number[]>;
  getAudioTracks?(): Awaitable<readonly VideoAudioTrack[]>;
  setAudioTrack?(id: string): Awaitable<void>;
  getTextTracks?(): Awaitable<readonly VideoTextTrack[]>;
  setTextTrack?(id: string | null): Awaitable<void>;
  getQualities?(): Awaitable<readonly VideoQuality[]>;
  setQuality?(id: string): Awaitable<void>;
  getTimeline?(): Awaitable<VideoTimeline>;
  getPlaybackDiagnostics?(): Awaitable<Partial<VideoPlaybackDiagnostics>>;
  getDisplayState?(): Awaitable<VideoDisplayState>;
  requestFullscreen?(): Awaitable<void>;
  exitFullscreen?(): Awaitable<void>;
  requestPictureInPicture?(): Awaitable<void>;
  exitPictureInPicture?(): Awaitable<void>;
  destroy?(): void;
}
/** Synchronous, per-player extension. Register resource cleanup during setup. */
export interface VideoPlugin {
  readonly id: string;
  setup(context: VideoPluginContext): undefined;
}
export interface VideoPluginContext {
  readonly player: VideoPlayer;
  onCleanup(cleanup: () => void): void;
}
export interface VideoPlayer {
  /** Install a unique plugin; returns its idempotent uninstaller. */
  use(plugin: VideoPlugin): () => void;
  readonly capabilities: Readonly<{source: boolean; errors: boolean; seek: boolean; goLive: boolean; volume: boolean; mute: boolean; playbackRate: boolean; playbackRates: boolean; audioTracks: boolean; audioTrackSelection: boolean; textTracks: boolean; textTrackSelection: boolean; qualities: boolean; qualitySelection: boolean; timeline: boolean; diagnostics: boolean; displayState: boolean; fullscreen: boolean; pictureInPicture: boolean}>;
  /** Advances at the start of each accepted source command, even on provider failure. */
  readonly sourceRevision: number;
  /** Logical content generation; unchanged by an explicit same-source reload. */
  readonly contentRevision: number;
  /** Whether a source command is pending, not whether media is ready. */
  readonly sourceLoading: boolean;
  /** True after synchronous destruction begins. */
  readonly destroyed: boolean;
  getState(): Promise<VideoState & { readonly buffering: boolean | null; readonly loading: boolean | null; readonly live: boolean | null }>;
  subscribe(listener: () => void): () => void;
  subscribeErrors(listener: (error: VideoPlaybackError) => void): () => void;
  loadSource(source: VideoSource): Promise<void>;
  /** Reload the last successfully accepted source, preserving logical content identity. */
  reloadSource(): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(seconds: number): Promise<void>;
  /** Request the provider's live target; rejects if unavailable. */
  goLive(): Promise<void>;
  setVolume(volume: number): Promise<void>;
  setMuted(muted: boolean): Promise<void>;
  setPlaybackRate(rate: number): Promise<void>;
  /** Frozen, strictly positive, finite, sorted, unique provider-advertised rates. */
  getPlaybackRates(): Promise<readonly number[]>;
  getAudioTracks(): Promise<readonly VideoAudioTrack[]>;
  setAudioTrack(id: string): Promise<void>;
  getTextTracks(): Promise<readonly VideoTextTrack[]>;
  setTextTrack(id: string | null): Promise<void>;
  getQualities(): Promise<readonly VideoQuality[]>;
  setQuality(id: string): Promise<void>;
  getTimeline(): Promise<VideoTimeline>;
  getPlaybackDiagnostics(): Promise<VideoPlaybackDiagnostics>;
  getDisplayState(): Promise<VideoDisplayState>;
  requestFullscreen(): Promise<void>;
  exitFullscreen(): Promise<void>;
  requestPictureInPicture(): Promise<void>;
  exitPictureInPicture(): Promise<void>;
  destroy(): void;
}
export class UnsupportedOperationError extends Error {
  readonly operation: string;
  constructor(operation: string);
}
export class SourceLoadInProgressError extends Error {
  constructor();
}
/** An outstanding source-scoped mutation prevents starting a source load. */
export class SourceCommandInProgressError extends Error {
  readonly operations: readonly string[];
  constructor(operations: readonly string[]);
}
export interface VideoPlayerOptions {
  /** Receives synchronous or asynchronous observer failures; defaults to console.error. */
  readonly onListenerError?: (error: unknown) => void | Promise<void>;
  /** Opt in to fresh immutable snapshots of optional provider method availability. */
  readonly dynamicCapabilities?: boolean;
}
export function createVideoPlayer(provider: VideoProvider, options?: VideoPlayerOptions): VideoPlayer;

export type {VideoContentCoordinates,VideoContentCoordinatesResolver} from './content-time.js';
