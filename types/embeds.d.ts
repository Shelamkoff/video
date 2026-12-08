import type {VideoSourceFactory} from './browser.js';
import type {YouTubePlayer} from './youtube.js';
import type {VimeoPlayer} from './vimeo.js';

export interface YouTubeEmbedOptions {
  readonly container: HTMLElement;
  readonly width?: number;
  readonly height?: number;
  readonly timeoutMs?: number;
  readonly pollInterval?: number;
}
export interface YouTubeEmbedConfiguration {
  width: number;
  height: number;
  videoId: string;
  playerVars: {controls: number; autoplay: number; playsinline: number; origin?: string};
  events: {onReady(): void; onError(event: {data: number}): void};
}
export function createYouTubeSourceFactory(Player: new (element: HTMLElement, options: YouTubeEmbedConfiguration) => YouTubePlayer & {destroy(): void}, options: YouTubeEmbedOptions): VideoSourceFactory;
export interface VimeoEmbedOptions {
  readonly container: HTMLElement;
  readonly width?: number;
  readonly timeoutMs?: number;
}
export interface VimeoEmbedConfiguration {
  id?: number;
  url?: `https://vimeo.com/${string}` | `https://player.vimeo.com/video/${string}`;
  width: number;
  autoplay: boolean;
  controls: boolean;
  responsive: boolean;
}
export function createVimeoSourceFactory(Player: new (element: HTMLElement, options: VimeoEmbedConfiguration) => VimeoPlayer & {ready(): Promise<unknown>; destroy(): Promise<unknown>}, options: VimeoEmbedOptions): VideoSourceFactory;
