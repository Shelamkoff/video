import type {VideoSource,VideoPlayer,VideoContentCoordinates} from '../index.js';
import type {VideoSourceContext,VideoSourceFactory,HlsSourceEngine} from '../browser.js';
import type {ShakaEngine,ShakaVariant,ShakaTextTrack,ShakaAudioTrack} from '../shaka.js';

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
  /** First confirmed transport classification; unknown until observed. */
  readonly streamMode:'unknown'|'vod'|'live';
  /** SDK-observed advertising/slate period, not proof of ad eligibility. */
  readonly inAd:boolean;
  readonly progress:Readonly<{currentTime:number;duration:number}>|null;
  readonly skippable:boolean;
  readonly seek:ImaDaiSeekState|null;
}
export interface ImaDaiSession {
  getState():ImaDaiState;
  /** SDK's read-only mapping; live returns stream time, not ad-excluded content time. Null for unknown time. */
  toContentTime(streamTime:number):number|null;
  /** Read-only mapping when VOD seeking is enabled and metadata is ready. */
  toStreamTime(contentTime:number):number|null;
  /** Cancel only the deferred continuation, not a playing advertisement. */
  cancelPendingSeek():boolean;
}
/** Bind the accepted handle to the owning public player's current media revision.
 * Requires confirmed VOD and opt-in seek metadata. Unknown/ad/pending observations return null.
 * Mapped seeks must be executed through that player's DAI snapback policy.
 */
export function createImaDaiContentCoordinates(player:VideoPlayer,session:ImaDaiSession):VideoContentCoordinates;
export interface ImaDaiHlsOptions<Request extends object,Config> {
  readonly createRequest:(context:VideoSourceContext)=>Request|Promise<Request>;
  /** Dedicated visible SDK UI, in the same document. Host owns layout. */
  readonly adUiElement:HTMLElement;
  readonly hlsConfig?:Config;
  readonly timeoutMs?:number;
  /** Explicit mode verifies manifest metadata before acceptance. Defaults: HLS auto, Shaka vod. */
  readonly streamMode?:'auto'|'vod'|'live';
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

/** Additional documented DASH metadata overload. */
export interface ImaDaiDashStreamManager<Request extends object> extends ImaDaiStreamManager<Request> {
  processMetadata(type:'ID3',data:Uint8Array,timestamp:number):void;
  processMetadata(type:'urn:google:dai:2018',data:string,timestamp:number):void;
}
export interface ImaDaiDashApi<Request extends object> extends ImaDaiApi<Request> {
  readonly StreamManager:new(video:HTMLVideoElement,adUiElement:HTMLElement)=>ImaDaiDashStreamManager<Request>;
}
type DaiShakaTrackReader = {
  getVariantTracks():readonly ShakaVariant[];
  getTextTracks():readonly ShakaTextTrack[];
  getAudioTracks?():readonly ShakaAudioTrack[];
  attach(video:HTMLVideoElement):Promise<unknown>;
  destroy():Promise<unknown>;
  isLive():boolean;
};
type AudioOf<E> = E extends {getAudioTracks():readonly (infer A extends ShakaAudioTrack)[]} ? A : ShakaAudioTrack;
type DaiCompatibleShaka<E extends DaiShakaTrackReader> = ShakaEngine<
  ReturnType<E['getVariantTracks']>[number],ReturnType<E['getTextTracks']>[number],AudioOf<E>
>;
export interface ImaDaiShakaOptions<Request extends object,Engine> extends Omit<ImaDaiHlsOptions<Request,never>,'hlsConfig'> {
  /** Cooperative configuration of the owned player before attachment. */
  readonly configure?:(engine:Engine)=>void|Promise<void>;
}
/** Full-service MPEG-DASH VOD/live, with manual IMA metadata integration. */
export function createImaDaiShakaSourceFactory<Request extends object,E extends DaiShakaTrackReader>(
  api:ImaDaiDashApi<Request>,
  Player:(new()=>E & DaiCompatibleShaka<NoInfer<E>>) & {isBrowserSupported?():boolean},
  options:ImaDaiShakaOptions<Request,E>
):VideoSourceFactory;
