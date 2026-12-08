import type {VideoPlayer,VideoSource,VideoState} from './index.js';
import type {VideoSourceSession} from './browser.js';
import type {VideoSessionOpener} from './session.js';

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
export function waitForVideoReady(player:VideoPlayer,options:{readonly timeoutMs:number;readonly signal?:AbortSignal}):Promise<VideoState>;
