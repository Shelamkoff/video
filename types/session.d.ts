import type {VideoPlayer,VideoSource} from './index.js';
import type {VideoSourceFactory,VideoSourceSession} from './browser.js';

/** Return a fresh owned session; destruction must stop playback and release its resources. */
export type VideoSessionOpener = (source:VideoSource,signal:AbortSignal)=>VideoSourceSession|Promise<VideoSourceSession>;
export interface PreparedVideoSourceSession extends VideoSourceSession {
  /** Make the independently prepared, non-playing source visible/active. */
  activate():void|Promise<void>;
}
export type VideoSessionPreparer = (source:VideoSource,signal:AbortSignal)=>PreparedVideoSourceSession|Promise<PreparedVideoSourceSession>;
export interface VideoSessionManager {
  /** Stable controller identity; capabilities follow the active provider. */
  readonly player:VideoPlayer;
  readonly source:VideoSource|null;
  readonly resolvedSource:VideoSource|null;
  /** Accepted speculative session, not a guarantee of decoder/buffer readiness. */
  readonly preparedSource:VideoSource|null;
  prepare(input:string|VideoSource):Promise<boolean>;
  clearPrepared():Promise<void>;
  open(input:string|VideoSource):Promise<void>;
  /** Destroy the public controller and await all owned sessions. */
  destroy():Promise<void>;
}
export function createVideoSessionManager(options:{readonly openSource:VideoSessionOpener;readonly prepareSource?:VideoSessionPreparer;readonly onError?:(error:unknown)=>void|Promise<void>;readonly baseURL?:string}):VideoSessionManager;
export class NoVideoSourceError extends Error {constructor()}
/** An opener could not establish terminal cleanup; the manager must not reopen. */
export class VideoSessionCleanupError extends AggregateError {constructor(errors:Iterable<unknown>,message?:string)}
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
export interface BrowserVideoSourceSession extends PreparedVideoSourceSession {
  readonly surface:HTMLDivElement;
  readonly video:HTMLVideoElement|undefined;
}
export interface BrowserSessionOpener {
  (source:VideoSource,signal:AbortSignal):Promise<BrowserVideoSourceSession>;
  /** Only native sources; creates a hidden independent video with preload=auto. */
  prepare(source:VideoSource,signal:AbortSignal):Promise<BrowserVideoSourceSession>;
}
export function createBrowserSessionOpener(container:HTMLElement,options?:BrowserSessionOptions):BrowserSessionOpener;
