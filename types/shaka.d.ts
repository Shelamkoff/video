import type { VideoProvider } from './index.js';
import type { NativeProviderOptions } from './native.js';

/** Shaka variant subset. Variant selection preserves the active audio id. */
export interface ShakaVariant {
  readonly id: number;
  readonly active: boolean;
  readonly height: number | null;
  readonly bandwidth: number;
  readonly audioId: number | null;
}
export interface ShakaTextTrack {
  readonly id: number;
  readonly active: boolean;
  readonly language: string;
  readonly label: string | null;
  readonly kind: string | null;
}
/** Borrowed initialized Shaka player; attach it to the same video first. */
export interface ShakaEngine<Variant extends ShakaVariant = ShakaVariant, Text extends ShakaTextTrack = ShakaTextTrack> {
  load(url: string): Promise<unknown>;
  getVariantTracks(): readonly Variant[];
  selectVariantTrack(track: Variant): void;
  getConfiguration(): { abr: { enabled: boolean } };
  configure(path: 'abr.enabled', enabled: boolean): boolean;
  getTextTracks(): readonly Text[];
  selectTextTrack(track: Text | null): void;
  isTextTrackVisible?(): boolean;
  setTextTrackVisibility?(visible: boolean): void;
  addEventListener(event: string, listener: () => void): void;
  removeEventListener(event: string, listener: () => void): void;
}
export function createShakaProvider<Variant extends ShakaVariant, Text extends ShakaTextTrack>(video: HTMLVideoElement, engine: ShakaEngine<Variant, Text>, options?: NativeProviderOptions): VideoProvider;
