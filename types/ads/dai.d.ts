import type {VideoSource} from '../index.js';
import type {VideoSourceContext,VideoSourceFactory,HlsSourceEngine} from '../browser.js';

export interface ImaDaiStreamData {
  readonly url?:string;
  readonly manifestFormat?:string;
  readonly streamId?:string;
  readonly errorMessage?:string;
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
  getAdSkippableState?():boolean;
}
export interface ImaDaiApi<Request extends object> {
  readonly StreamManager:new(video:HTMLVideoElement,adUiElement:HTMLElement)=>ImaDaiStreamManager<Request>;
  readonly StreamEvent:{readonly Type:Readonly<Record<'LOADED'|'ERROR'|'AD_BREAK_STARTED'|'AD_BREAK_ENDED'|'AD_PERIOD_STARTED'|'AD_PERIOD_ENDED'|'AD_PROGRESS'|'SKIPPABLE_STATE_CHANGED',string>>};
}
export interface ImaDaiState {
  readonly phase:'requesting'|'stream'|'ad'|'failed'|'disposed';
  readonly streamId:string|null;
  /** SDK-observed advertising/slate period, not proof of ad eligibility. */
  readonly inAd:boolean;
  readonly progress:Readonly<{currentTime:number;duration:number}>|null;
  readonly skippable:boolean;
}
export interface ImaDaiSession {
  getState():ImaDaiState;
  /** SDK's read-only mapping; not permission to seek. Null for unknown time. */
  toContentTime(streamTime:number):number|null;
}
export interface ImaDaiHlsOptions<Request extends object,Config> {
  readonly createRequest:(context:VideoSourceContext)=>Request|Promise<Request>;
  /** Dedicated visible SDK UI, in the same document. Host owns layout. */
  readonly adUiElement:HTMLElement;
  readonly hlsConfig?:Config;
  readonly timeoutMs?:number;
  readonly onState?:(state:ImaDaiState,source:VideoSource)=>void|Promise<void>;
  readonly onSession?:(session:ImaDaiSession,source:VideoSource)=>void|Promise<void>;
  readonly onError?:(error:unknown)=>void|Promise<void>;
}
export class ImaDaiStreamError extends Error {constructor(message:string)}
export function createImaDaiHlsSourceFactory<Request extends object,Config,Event extends string>(
  api:ImaDaiApi<Request>,Hls:{new(config?:Config):HlsSourceEngine<Event>;isSupported():boolean},
  options:ImaDaiHlsOptions<Request,Config>
):VideoSourceFactory;
