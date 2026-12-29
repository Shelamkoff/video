import type {VideoPlayer,VideoPlugin} from './index.js';

export interface AdBreak {readonly id: string; readonly position: 'pre' | 'post' | number}
export type AdProviderOutcome = 'completed' | 'skipped' | 'no-fill';
export type AdBreakOutcome = AdProviderOutcome | 'failed' | 'cancelled' | 'already-attempted';
export interface AdBreakContext {
  readonly break: AdBreak;
  readonly sourceRevision: number;
  /** Logical content identity; unchanged on transport reload. */
  readonly contentRevision: number;
  readonly signal: AbortSignal;
  /** Call before any ad playback/impression. False means the request is no longer current. */
  markStarted(): boolean;
}
export interface AdProvider {
  readonly id: string;
  /** Settle only after all per-break playback and resources have stopped. */
  playBreak(context: AdBreakContext): AdProviderOutcome | Promise<AdProviderOutcome>;
  /** Provider determines eligibility; true acknowledges a skip request. */
  skip?(context: AdBreakContext): boolean | Promise<boolean>;
}
export interface AdFailureContext {
  readonly sourceRevision: number;
  readonly break: AdBreak | null;
  readonly providerId: string | null;
}
/** A begun break emits one terminal break-end after provider settlement, including cancelled breaks. */
export interface AdEvent {
  readonly type: 'break-start' | 'provider-started' | 'provider-error' | 'break-end';
  readonly sourceRevision: number;
  readonly break: AdBreak;
  readonly providerId: string | null;
  readonly result: AdBreakOutcome | null;
}
export interface AdState {
  readonly sourceRevision: number;
  readonly installed: boolean;
  /** True while an ad operation owns the playback reservation, including cancellation. */
  readonly busy: boolean;
  readonly phase: 'idle' | 'preparing' | 'playing' | 'cancelling' | 'disposed';
  readonly break: AdBreak | null;
  readonly providerId: string | null;
  /** A skip operation is exposed, not proof of eligibility at this instant. */
  readonly skipAvailable: boolean;
  /** Consumed breaks for the logical content revision, including transport reloads. */
  readonly attemptedBreakIds: readonly string[];
}
export interface AdContentEndedContext {
  readonly sourceRevision: number;
  /** Invalidated by source changes or plugin removal. */
  readonly signal: AbortSignal;
}
export interface AdScheduleContext {
  readonly sourceRevision:number;
  readonly contentRevision:number;
}
export interface AdControllerOptions {
  readonly providers: readonly AdProvider[];
  /** Static schedule, or synchronous resolver cached once per logical content generation. */
  readonly schedule?: readonly AdBreak[] | ((context:AdScheduleContext)=>readonly AdBreak[]);
  readonly onError?: (error: unknown, context: AdFailureContext)=>void | Promise<void>;
  readonly onEvent?: (event: AdEvent)=>void | Promise<void>;
  /** After observed content completion and all post-rolls, including no-fill. */
  readonly onContentEnded?: (context: AdContentEndedContext)=>void | Promise<void>;
}
export interface AdController {
  readonly plugin: VideoPlugin;
  getState(): AdState;
  subscribe(listener: (state: AdState)=>void): ()=>void;
  /** Route the content start through this method to execute scheduled pre-roll. */
  play(): Promise<void>;
  runBreak(id: string): Promise<AdBreakOutcome>;
  skip(): Promise<boolean>;
}
export class AdBreakInProgressError extends Error {constructor()}
export function createAdController(player: VideoPlayer,options: AdControllerOptions): AdController;
