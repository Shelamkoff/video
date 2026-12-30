import type { VideoProvider } from './index.js';
import type { NativeProviderOptions } from './native.js';

/** Shaka variant subset. Variant selection preserves the active audio id or explicitly absent audio. */
export interface ShakaVariant {
  readonly id: number;
  readonly active: boolean;
  readonly height: number | null;
  readonly bandwidth: number;
  readonly audioId: number | null;
  readonly audioCodec?: string | null | undefined;
  readonly audioMimeType?: string | null | undefined;
}
export interface ShakaTextTrack {
  readonly id: number;
  readonly active: boolean;
  readonly language: string;
  readonly label?: string | null | undefined;
  readonly kind?: string | null | undefined;
}
export interface ShakaAudioTrack {
  readonly id?: number | undefined;
  readonly active: boolean;
  readonly language: string;
  readonly label: string | null;
  readonly roles?: readonly string[];
  readonly codecs?: string | null;
  readonly channelsCount?: number | null;
  readonly audioSamplingRate?: number | null;
  readonly spatialAudio?: boolean;
  readonly accessibilityPurpose?: string | null;
}
/** Borrowed initialized Shaka player; attach it to the same video first. */
export interface ShakaEngine<Variant extends ShakaVariant = ShakaVariant, Text extends ShakaTextTrack = ShakaTextTrack, Audio extends ShakaAudioTrack = ShakaAudioTrack> {
  load(url: string): Promise<unknown>;
  isLive?(): boolean;
  getStats?(): {readonly estimatedBandwidth?: number;readonly liveLatency?: number;readonly timeToFirstFrame?: number};
  isBuffering?(): boolean;
  seekRange?(): {start: number; end: number};
  goToLive?(): void;
  getVariantTracks(): readonly Variant[];
  selectVariantTrack(track: NoInfer<Variant>): void;
  getConfiguration(): { abr: { enabled: boolean } };
  configure(path: 'abr.enabled', enabled: boolean): boolean;
  getAudioTracks?(): readonly Audio[];
  selectAudioTrack?(track: NoInfer<Audio>): void;
  getTextTracks(): readonly Text[];
  selectTextTrack(track: NoInfer<Text> | null): void;
  isTextTrackVisible?(): boolean;
  setTextTrackVisibility?(visible: boolean): void;
  addEventListener(event: string, listener: () => void): void;
  removeEventListener(event: string, listener: () => void): void;
}
export function createShakaProvider<Variant extends ShakaVariant, Text extends ShakaTextTrack, Audio extends ShakaAudioTrack>(video: HTMLVideoElement, engine: ShakaEngine<Variant, Text, Audio>, options?: NativeProviderOptions): VideoProvider;
