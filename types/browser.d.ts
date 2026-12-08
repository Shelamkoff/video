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
  readonly dispose?: () => void | Promise<void>;
}
export type VideoSourceFactory = (context: VideoSourceContext) => VideoSourceResources | Promise<VideoSourceResources>;
export interface OpenVideoSourceOptions {
  readonly video?: HTMLVideoElement;
  readonly fullscreenTarget?: HTMLElement;
  readonly baseURL?: string;
  readonly factories?: Readonly<Record<string, VideoSourceFactory>>;
  readonly signal?: AbortSignal;
}
export interface VideoSourceSession {
  readonly player: VideoPlayer;
  readonly source: VideoSource;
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
export function createShakaSourceFactory<V extends ShakaVariant,T extends ShakaTextTrack,A extends ShakaAudioTrack,E extends ShakaEngine<V,T,A> & {
  attach(video: HTMLVideoElement): Promise<unknown>;
  destroy(): Promise<unknown>;
}>(Player: new() => E, configure?: (engine:E) => void | Promise<void>): VideoSourceFactory;

/** The provided media element is reserved by an opening or live session. */
export class VideoSourceInUseError extends Error { constructor(); }
