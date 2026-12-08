import type {VideoPlayer,VideoSource} from './index.js';
import type {VideoSourceFactory,VideoSourceSession} from './browser.js';

/** Return a fresh owned session; destruction must stop playback and release its resources. */
export type VideoSessionOpener = (source:VideoSource,signal:AbortSignal)=>VideoSourceSession|Promise<VideoSourceSession>;
export interface VideoSessionManager {
  /** Stable controller identity; capabilities follow the active provider. */
  readonly player:VideoPlayer;
  readonly source:VideoSource|null;
  open(input:string|VideoSource):Promise<void>;
  /** Destroy the public controller and await all owned sessions. */
  destroy():Promise<void>;
}
export function createVideoSessionManager(options:{readonly openSource:VideoSessionOpener;readonly onError?:(error:unknown)=>void|Promise<void>;readonly baseURL?:string}):VideoSessionManager;
export class NoVideoSourceError extends Error {constructor()}
export interface BrowserSessionContext {
  readonly source:VideoSource;
  readonly surface:HTMLDivElement;
  readonly video:HTMLVideoElement|undefined;
}
export interface BrowserSessionOptions {
  readonly createFactories?:(context:BrowserSessionContext)=>Readonly<Record<string,VideoSourceFactory>>;
  readonly configureVideo?:(video:HTMLVideoElement,source:VideoSource)=>void;
  readonly fullscreenTarget?:HTMLElement;
}
export interface BrowserVideoSourceSession extends VideoSourceSession {
  readonly surface:HTMLDivElement;
  readonly video:HTMLVideoElement|undefined;
}
export function createBrowserSessionOpener(container:HTMLElement,options?:BrowserSessionOptions):(source:VideoSource,signal:AbortSignal)=>Promise<BrowserVideoSourceSession>;
