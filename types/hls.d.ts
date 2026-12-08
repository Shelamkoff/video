import type { VideoProvider } from './index.js';
import type { NativeProviderOptions } from './native.js';
export interface HlsLevel {
  readonly height: number;
  readonly bitrate: number;
  readonly name?: string | undefined;
}
/** Structural subset of an initialized HLS.js instance. */
export interface HlsEngine<Event extends string = string> {
  readonly levels: readonly HlsLevel[] | null;
  readonly manualLevel: number;
  readonly currentLevel?: number;
  readonly bandwidthEstimate?: number;
  readonly latency?: number;
  readonly latestLevelDetails?: {readonly live: boolean} | null;
  readonly liveSyncPosition?: number | null;
  nextLevel: number;
  readonly audioTracks?: readonly { readonly name?: string | undefined; readonly lang?: string | undefined }[];
  audioTrack?: number;
  readonly subtitleTracks?: readonly { readonly name?: string | undefined; readonly lang?: string | undefined; readonly characteristics?: string | undefined }[];
  subtitleTrack?: number;
  subtitleDisplay?: boolean;
  loadSource?(url: string): void;
  on(event: Event, listener: () => void): unknown;
  off(event: Event, listener: () => void): unknown;
}
export function createHlsProvider<Event extends string>(video: HTMLVideoElement, engine: HlsEngine<Event>, options?: NativeProviderOptions): VideoProvider;
