import type {AdProvider,AdBreakContext} from '../ads.js';

/** The documented HTML5 IMA constants used by this adapter. */
export interface ImaSdkEvents {
  readonly AdsManagerLoadedEvent: {readonly Type: {readonly ADS_MANAGER_LOADED:string}};
  readonly AdErrorEvent: {readonly Type: {readonly AD_ERROR:string}};
  readonly AdEvent: {readonly Type: Readonly<Record<'LOADED'|'LINEAR_CHANGED'|'STARTED'|'COMPLETE'|'SKIPPED'|'ALL_ADS_COMPLETED',string>>};
  readonly AdError: {readonly ErrorCode: {readonly VAST_EMPTY_RESPONSE:number;readonly VAST_NO_ADS_AFTER_WRAPPER:number}};
}
export interface ImaAdsLoader<Request extends object> {
  addEventListener(type:string,listener:(event:unknown)=>void):void;
  removeEventListener(type:string,listener:(event:unknown)=>void):void;
  requestAds(request:Request,userRequestContext:object):void;
  contentComplete():void;
}
export interface ImaAdProviderOptions<Request extends object> {
  readonly id?:string;
  /** Return an SDK AdsRequest or null. Consent and request configuration belong to the host. */
  readonly createRequest:(context:AdBreakContext)=>Request | null | Promise<Request | null>;
  readonly getSize:()=>Readonly<{width:number;height:number}>;
  readonly renderingSettings?:object;
}
/**
 * Borrow a dedicated reusable AdsLoader with an already initialized display
 * container. Linear, unscheduled VAST breaks only; the SDK owns skip UI.
 */
export function createImaAdProvider<Request extends object>(ima:ImaSdkEvents,loader:ImaAdsLoader<Request>,options:ImaAdProviderOptions<Request>):AdProvider;
