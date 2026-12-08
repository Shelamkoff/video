import type { VideoProvider } from './index.js';
export interface NativeProviderOptions {
  /** Element to enter fullscreen; defaults to the video. Must belong to the same document. */
  readonly fullscreenTarget?: HTMLElement;
}
export function createNativeProvider(video: HTMLVideoElement, options?: NativeProviderOptions): VideoProvider;
