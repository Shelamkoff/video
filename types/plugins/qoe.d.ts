import type {VideoPlayer,VideoPlugin,VideoPlaybackDiagnostics} from '../index.js';

export type QoEPhase='unknown'|'loading'|'startup-buffering'|'playing'|'rebuffering'|'seeking'|'paused'|'ended'|'blocked';
export interface VideoQoEMetrics {
  readonly contentRevision:number;
  readonly sourceRevision:number;
  readonly phase:QoEPhase;
  readonly samples:number;
  readonly lastPosition:number|null;
  /** Time from an explicit content-play marker to observed forward playback progress. Not rendered TTFF. */
  readonly startupSeconds:number|null;
  /** Number of technical source revision changes within this logical content generation, not successful recoveries. */
  readonly transportReloads:number;
  readonly observedPlayingSeconds:number;
  readonly observedStartupBufferingSeconds:number;
  readonly observedRebufferingSeconds:number;
  readonly observedLoadingSeconds:number;
  readonly rebufferingEpisodes:number;
  readonly rebufferRatio:number|null;
  /** Observed changes between consecutive known SDK rendition/variant identities. */
  readonly renditionSwitches:number;
  readonly observedTotalFrames:number|null;
  readonly observedDroppedFrames:number|null;
  readonly droppedFrameRatio:number|null;
  readonly fatalErrors:number;
  readonly recoverableErrors:number;
  readonly unknownErrors:number;
  readonly diagnostics:VideoPlaybackDiagnostics|null;
}
export interface VideoQoEOptions {
  readonly now?:()=>number;
  /** Ignore sampled intervals exceeding this length, default 2000 ms. */
  readonly maxGapMs?:number;
  /** Minimum interval between diagnostic reads, default 500 ms. Zero disables throttling. */
  readonly diagnosticIntervalMs?:number;
  readonly blocked?:()=>boolean;
  readonly onSnapshot?:(metrics:VideoQoEMetrics)=>void|Promise<void>;
  readonly onError?:(error:unknown)=>void|Promise<void>;
}
export interface VideoQoE {
  readonly plugin:VideoPlugin;
  getMetrics():VideoQoEMetrics;
  /** Explicitly refresh when a host ownership gate changes. */
  refresh():void;
  /** Call before the actual content play command, outside ad ownership. */
  markPlayRequested():boolean;
  cancelPlayRequest():boolean;
}
export function createVideoQoE(player:VideoPlayer,options?:VideoQoEOptions):VideoQoE;
