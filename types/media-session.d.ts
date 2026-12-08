import type {VideoPlayer,VideoPlugin} from './index.js';

export interface VideoMediaMetadata {
  readonly title?:string;
  readonly artist?:string;
  readonly album?:string;
  readonly artwork?:readonly Readonly<{src:string;sizes?:string;type?:string}>[];
}
export interface VideoMediaActionContext {
  readonly sourceRevision:number;
  readonly contentRevision:number;
  /** Aborted when the source changes or the bridge is removed. */
  readonly signal:AbortSignal;
}
export type VideoMediaAction = (context:VideoMediaActionContext)=>void|Promise<void>;
export interface VideoMediaSessionOptions {
  /** Defaults to navigator.mediaSession; null explicitly disables integration. */
  readonly session?:MediaSession|null;
  readonly createMetadata?:((metadata:MediaMetadataInit)=>MediaMetadata)|null;
  readonly seekOffset?:number;
  /** Gate content commands during ads or another host-owned operation. */
  readonly blocked?:()=>boolean;
  readonly onPlay?:VideoMediaAction;
  readonly onPause?:VideoMediaAction;
  readonly onNext?:VideoMediaAction;
  readonly onPrevious?:VideoMediaAction;
  readonly onStop?:VideoMediaAction;
  /** Independent of the content gate; the host checks ad skip eligibility. */
  readonly onSkipAd?:VideoMediaAction;
  readonly onError?:(error:unknown)=>void|Promise<void>;
}
export interface VideoMediaSession {
  readonly supported:boolean;
  readonly plugin:VideoPlugin;
  getRegisteredActions():readonly MediaSessionAction[];
  /** Bind metadata to the current logical content generation. */
  setMetadata(metadata:VideoMediaMetadata|null):void;
  /** Explicitly refresh after a host gate changes. */
  refresh():void;
}
export function createVideoMediaSession(player:VideoPlayer,options?:VideoMediaSessionOptions):VideoMediaSession;
