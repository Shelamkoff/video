import type {AdProvider,AdBreakContext} from '../ads.js';

export interface LinearAdvertisement {
  readonly src: string;
  /** Seconds of this clip before skip is accepted. Null or omitted means not skippable. */
  readonly skippableAfter?: number | null;
}
export interface LinearAdProviderOptions {
  readonly id?: string;
  readonly resolveAds: (context: AdBreakContext)=>readonly LinearAdvertisement[] | Promise<readonly LinearAdvertisement[]>;
}
/** Borrows a dedicated, initially empty, non-looping HTMLVideoElement, not the content element. */
export function createLinearAdProvider(video: HTMLVideoElement,options: LinearAdProviderOptions): AdProvider;
