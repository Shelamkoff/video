import type {VideoSource} from '../index.js';
import type {VideoSourceContext,VideoSourceFactory,HlsSourceEngine} from '../browser.js';

export interface ImaDaiCuePoint {readonly start:number;readonly end:number;readonly played:boolean}
export interface ImaDaiStreamData {
  readonly url?:string;
  readonly manifestFormat?:string;
  readonly streamId?:string;
  readonly errorMessage?:string;
  readonly cuepoints?:readonly ImaDaiCuePoint[];
  readonly adProgressData?:{readonly currentTime?:number;readonly duration?:number};
}
export interface ImaDaiStreamEvent {getStreamData():ImaDaiStreamData}
export interface ImaDaiStreamManager<Request extends object> {
  addEventListener(type:string,listener:(event:ImaDaiStreamEvent)=>void):void;
  removeEventListener(type:string,listener:(event:ImaDaiStreamEvent)=>void):void;
  requestStream(request:Request):void;
  reset():void;
  processMetadata(type:'ID3',data:Uint8Array,timestamp:number):void;
  contentTimeForStreamTime(time:number):number;
  /** Required when enableVodSeeking is true. */
  previousCuePointForStreamTime?(time:number):ImaDaiCuePoint|null;
  streamTimeForContentTime?(time:number):number;
  getAdSkippableState?():boolean;
}
export interface ImaDaiApi<Request extends object> {
  readonly StreamManager:new(video:HTMLVideoElement,adUiElement:HTMLElement)=>ImaDaiStreamManager<Request>;
  readonly StreamEvent:{readonly Type:Readonly<Record<'LOADED'|'ERROR'|'AD_BREAK_STARTED'|'AD_BREAK_ENDED'|'AD_PERIOD_STARTED'|'AD_PERIOD_ENDED'|'AD_PROGRESS'|'SKIPPABLE_STATE_CHANGED',string> & Partial<Record<'CUEPOINTS_CHANGED',string>>>};
}
export interface ImaDaiSeekState {
  /** Cue metadata and VOD are known; individual commands still check ad/seek state. */
  readonly ready:boolean;
  readonly pending:boolean;
  readonly target:number|null;
  readonly break:ImaDaiCuePoint|null;
  readonly cuePoints:readonly ImaDaiCuePoint[]|null;
}
export interface ImaDaiState {
  readonly phase:'requesting'|'stream'|'ad'|'failed'|'disposed';
  readonly streamId:string|null;
  /** SDK-observed advertising/slate period, not proof of ad eligibility. */
  readonly inAd:boolean;
  readonly progress:Readonly<{currentTime:number;duration:number}>|null;
  readonly skippable:boolean;
  readonly seek:ImaDaiSeekState|null;
}
export interface ImaDaiSession {
  getState():ImaDaiState;
  /** SDK's read-only mapping; not permission to seek. Null for unknown time. */
  toContentTime(streamTime:number):number|null;
  /** Read-only mapping when VOD seeking is enabled and metadata is ready. */
  toStreamTime(contentTime:number):number|null;
  /** Cancel only the deferred continuation, not a playing advertisement. */
  cancelPendingSeek():boolean;
}
export interface ImaDaiHlsOptions<Request extends object,Config> {
  readonly createRequest:(context:VideoSourceContext)=>Request|Promise<Request>;
  /** Dedicated visible SDK UI, in the same document. Host owns layout. */
  readonly adUiElement:HTMLElement;
  readonly hlsConfig?:Config;
  readonly timeoutMs?:number;
  /** Opt-in VOD stream-time seek with SDK-confirmed snapback; default false. */
  readonly enableVodSeeking?:boolean;
  readonly onState?:(state:ImaDaiState,source:VideoSource)=>void|Promise<void>;
  readonly onSession?:(session:ImaDaiSession,source:VideoSource)=>void|Promise<void>;
  readonly onError?:(error:unknown)=>void|Promise<void>;
}
export class DaiSeekUnavailableError extends Error {constructor(message:string)}
export class ImaDaiStreamError extends Error {constructor(message:string)}
export function createImaDaiHlsSourceFactory<Request extends object,Config,Event extends string>(
  api:ImaDaiApi<Request>,Hls:{new(config?:Config):HlsSourceEngine<Event>;isSupported():boolean},
  options:ImaDaiHlsOptions<Request,Config>
):VideoSourceFactory;
