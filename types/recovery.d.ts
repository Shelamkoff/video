import type {VideoPlayer,VideoSource,VideoState,VideoPlaybackError,VideoPlugin,VideoContentCoordinatesResolver} from './index.js';
import type {VideoSourceSession} from './browser.js';
import type {VideoSessionOpener} from './session.js';
import type {VideoPlaylist} from './playlist.js';

export interface SourceRecoveryAttempt {
  readonly source:VideoSource;
  readonly delayMs?:number;
}
export interface SourceRecoveryContext {
  readonly logicalSource:VideoSource;
  readonly attempt:Readonly<{source:VideoSource;delayMs:number;index:number}>;
  readonly next:Readonly<{source:VideoSource;delayMs:number;index:number}>;
  readonly signal:AbortSignal;
}
export interface RecoveringSessionOptions {
  readonly plan:(source:VideoSource)=>readonly SourceRecoveryAttempt[];
  readonly shouldRetry:(error:unknown,context:SourceRecoveryContext)=>boolean|Promise<boolean>;
  /** Optional readiness/acceptance check; must cooperate with cancellation. */
  readonly verify?:(session:VideoSourceSession,signal:AbortSignal)=>void|Promise<void>;
}
export class VideoRecoveryExhaustedError extends AggregateError {constructor(errors:Iterable<unknown>)}
export function createRecoveringSessionOpener(openSource:VideoSessionOpener,options:RecoveringSessionOptions):VideoSessionOpener;
/** Wait for VOD duration or confirmed live metadata (not decoded frames). */
export function waitForVideoReady(player:VideoPlayer,options:{readonly timeoutMs:number;readonly signal?:AbortSignal;readonly position?:number;readonly coordinates?:VideoContentCoordinatesResolver}):Promise<VideoState>;

export interface PlaybackCheckpoint {
  readonly sourceRevision:number;
  readonly contentRevision:number;
  readonly position:number|null;
  readonly resume:boolean;
  /** Present only for an explicitly captured content-time checkpoint. */
  readonly coordinateSpace?:'content';
}
export interface PlaybackRecoveryResult {
  readonly status:'recovered'|'cancelled';
  /** Position accepted by the replacement provider, not a decoded frame. */
  readonly restoredPosition:number|null;
  readonly resumed:boolean;
}
export function capturePlaybackCheckpoint(player:VideoPlayer,options?:{readonly coordinates?:VideoContentCoordinatesResolver}):Promise<PlaybackCheckpoint|null>;
export function recoverVideoPlayback(player:VideoPlayer,options:{
  readonly checkpoint:PlaybackCheckpoint;
  readonly playlist?:VideoPlaylist;
  readonly timeoutMs:number;
  readonly signal?:AbortSignal;
  readonly blocked?:()=>boolean;
  readonly coordinates?:VideoContentCoordinatesResolver;
  readonly resume?:()=>void|Promise<void>;
}):Promise<PlaybackRecoveryResult>;

export interface AutomaticRecoveryState {
  readonly sourceRevision:number;
  readonly contentRevision:number;
  readonly attempts:number;
  readonly maxRecoveries:number;
  readonly busy:boolean;
  readonly phase:'idle'|'recovering'|'disposed';
  readonly lastOutcome:'recovered'|'cancelled'|'failed'|null;
}
export interface PlaybackRecoveryController {
  readonly plugin:VideoPlugin;
  getState():AutomaticRecoveryState;
  subscribe(listener:(state:AutomaticRecoveryState)=>void|Promise<void>):()=>void;
  cancel():boolean;
}
export function createPlaybackRecovery(player:VideoPlayer,options:{
  readonly playlist?:VideoPlaylist;
  readonly timeoutMs:number;
  readonly maxRecoveries:number;
  readonly shouldRecover:(error:VideoPlaybackError,checkpoint:PlaybackCheckpoint)=>boolean;
  readonly blocked?:()=>boolean;
  readonly coordinates?:VideoContentCoordinatesResolver;
  readonly resume?:()=>void|Promise<void>;
  readonly onError?:(error:unknown)=>void|Promise<void>;
  readonly onResult?:(result:PlaybackRecoveryResult)=>void|Promise<void>;
}):PlaybackRecoveryController;
