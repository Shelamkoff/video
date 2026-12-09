import type {VideoPlayer,VideoSource} from './index.js';
import type {VideoSourceFactory,VideoSourceSession} from './browser.js';

/** Return a fresh owned session; destruction must stop playback and release its resources. */
export type VideoSessionOpener = (source:VideoSource,signal:AbortSignal)=>VideoSourceSession|Promise<VideoSourceSession>;
export interface PreparedVideoSourceSession extends VideoSourceSession {
  /** Make the independently prepared, non-playing source visible/active. Before activation side effects, an unusable candidate may reject with PreparedVideoSourceUnavailableError. */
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
  /** Includes an opening, accepted or disposing speculative session. */
  readonly preparationReserved:boolean;
  /** Opaque identity of the current preparation, including opening and cleanup.
   * Optional for existing custom manager implementations. */
  readonly preparationId?:symbol|null;
  prepare(input:string|VideoSource):Promise<boolean>;
  /** If an identifier is supplied, clear only that exact reservation. */
  clearPrepared(expectedId?:symbol):Promise<void>;
  open(input:string|VideoSource):Promise<void>;
  /** Destroy the public controller and await all owned sessions. */
  destroy():Promise<void>;
}
export function createVideoSessionManager(options:{readonly openSource:VideoSessionOpener;readonly prepareSource?:VideoSessionPreparer;readonly onError?:(error:unknown)=>void|Promise<void>;readonly baseURL?:string}):VideoSessionManager;
export class NoVideoSourceError extends Error {constructor()}
/** An unusable preparation, rejected before activation side effects. */
export class PreparedVideoSourceUnavailableError extends Error {constructor(message?:string,options?:ErrorOptions)}
/** An opener could not establish terminal cleanup; the manager must not reopen. */
export class VideoSessionCleanupError extends AggregateError {constructor(errors:Iterable<unknown>,message?:string)}
export interface BrowserSessionContext {
  readonly source:VideoSource;
  readonly surface:HTMLDivElement;
  readonly video:HTMLVideoElement|undefined;
  /** True when creating an independent speculative surface. */
  readonly prepared:boolean;
}
export type BrowserPreparationKind='native'|'hls'|'shaka';
export interface BrowserSessionOptions {
  readonly createFactories?:(context:BrowserSessionContext)=>Readonly<Record<string,VideoSourceFactory>>;
  readonly configureVideo?:(video:HTMLVideoElement,source:VideoSource)=>void;
  readonly fullscreenTarget?:HTMLElement;
  /** Defaults to native only. Explicitly enable HLS/Shaka speculative sessions. */
  readonly prepareKinds?:readonly BrowserPreparationKind[];
  /** Optional cooperative readiness check before accepting a preparation. Never start playback. */
  readonly verifyPrepared?:(session:VideoSourceSession,signal:AbortSignal|undefined)=>void|Promise<void>;
}
export interface BrowserVideoSourceSession extends PreparedVideoSourceSession {
  readonly surface:HTMLDivElement;
  readonly video:HTMLVideoElement|undefined;
}
export interface BrowserSessionOpener {
  (source:VideoSource,signal:AbortSignal):Promise<BrowserVideoSourceSession>;
  /** Explicitly permitted kinds; creates a hidden independent video with preload=auto. */
  prepare(source:VideoSource,signal:AbortSignal):Promise<BrowserVideoSourceSession>;
}
export function createBrowserSessionOpener(container:HTMLElement,options?:BrowserSessionOptions):BrowserSessionOpener;
