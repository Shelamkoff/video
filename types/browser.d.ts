import type {VideoSource,VideoProvider,VideoPlayer} from './index.js';
import type {HlsEngine} from './hls.js';
import type {ShakaEngine,ShakaVariant,ShakaTextTrack,ShakaAudioTrack} from './shaka.js';

export function resolveVideoSource(input: string | VideoSource, options?: {readonly baseURL?: string | undefined}): VideoSource;
export interface VideoSourceContext {
  readonly source: VideoSource;
  readonly video: HTMLVideoElement | undefined;
  readonly fullscreenTarget: HTMLElement | undefined;
  readonly signal: AbortSignal | undefined;
}
export interface VideoSourceResources {
  readonly provider: VideoProvider;
  /** True only when the factory has already accepted context.source. Opening then skips loadSource; revision starts at zero. */
  readonly initialSourceAccepted?: boolean;
  readonly dispose?: () => void | Promise<void>;
}
export type VideoSourceFactory = (context: VideoSourceContext) => VideoSourceResources | Promise<VideoSourceResources>;
export interface OpenVideoSourceOptions {
  readonly video?: HTMLVideoElement;
  readonly fullscreenTarget?: HTMLElement;
  readonly baseURL?: string;
  readonly factories?: Readonly<Record<string, VideoSourceFactory>>;
  /** Cooperative opening cancellation. The owned Shaka factory interrupts initial attach/load and awaits disposal. */
  readonly signal?: AbortSignal;
}
export interface VideoSourceSession {
  readonly player: VideoPlayer;
  /** Initial source used to open this session, not a mutable playback observation. */
  readonly source: VideoSource;
  /** Concrete transport source when a recovery opener resolves a fallback. */
  readonly resolvedSource?: VideoSource;
  /** Destroy the controller immediately, then await owned SDK cleanup. */
  destroy(): Promise<void>;
}
export function openVideoSource(input: string | VideoSource, options?: OpenVideoSourceOptions): Promise<VideoSourceSession>;
export interface HlsSourceEngine<Event extends string = string> extends HlsEngine<Event> {
  attachMedia(video: HTMLVideoElement): void;
  destroy(): void;
}
export function createHlsSourceFactory<Config, Event extends string>(Hls: {
  new(config?: Config): HlsSourceEngine<Event>;
  isSupported(): boolean;
}, config?: Config): VideoSourceFactory;
type ShakaTrackReader = {
  getVariantTracks(): readonly ShakaVariant[];
  getTextTracks(): readonly ShakaTextTrack[];
  getAudioTracks?(): readonly ShakaAudioTrack[];
  attach(video: HTMLVideoElement): Promise<unknown>;
  destroy(): Promise<unknown>;
};
type AudioOf<E> = E extends {getAudioTracks(): readonly (infer A extends ShakaAudioTrack)[]} ? A : ShakaAudioTrack;
type CompatibleShaka<E extends ShakaTrackReader> = ShakaEngine<
  ReturnType<E['getVariantTracks']>[number],
  ReturnType<E['getTextTracks']>[number],
  AudioOf<E>
>;
/** Preserve the concrete SDK instance type in the configuration callback. */
export function createShakaSourceFactory<E extends ShakaTrackReader>(
  Player: new() => E & CompatibleShaka<NoInfer<E>>,
  configure?: (engine:E) => void | Promise<void>
): VideoSourceFactory;

/** The provided media element is reserved by an opening or live session. */
export class VideoSourceInUseError extends Error { constructor(); }
