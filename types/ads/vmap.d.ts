import type {AdBreak,AdBreakContext} from '../ads.js';

export class VmapFormatError extends Error {constructor(message:string)}
export class VmapUnsupportedError extends Error {constructor(message:string)}
export interface VmapSourcePolicy {
  readonly id:string|null;
  readonly allowMultipleAds:boolean|null;
  readonly followRedirects:boolean|null;
}
export type VmapAdSource=Readonly<VmapSourcePolicy & (
  {kind:'tag';templateType:string;uri:string} |
  {kind:'vast';xml:string} |
  {kind:'custom';templateType:string;data:string}
)>;
export interface VmapBreak extends AdBreak {
  readonly index:number;
  readonly occurrence:number;
  readonly breakId:string|null;
  readonly timeOffset:string;
  readonly repeatAfter:number|null;
  readonly source:VmapAdSource|null;
  readonly tracking:readonly Readonly<{event:'breakStart'|'breakEnd'|'error';uri:string}>[];
  readonly extensions:readonly string[];
}
export interface VmapPlan {
  readonly version:'1.0'|'1.0.1';
  readonly breaks:readonly VmapBreak[];
  readonly schedule:readonly AdBreak[];
  readonly extensions:readonly string[];
  getBreak(id:string):VmapBreak|null;
}
export interface VmapPlanOptions {
  /** Known VOD duration in seconds; required for interior percentages and repeats. */
  readonly duration?:number;
  /** Reject expansion beyond this number of occurrences; default 1000. */
  readonly maxBreaks?:number;
  readonly resolveOpportunity?:(oneBasedIndex:number)=>'pre'|'post'|number;
  /** Defaults to the browser's XML DOMParser. Custom parsers must disable external entities. */
  readonly parseXml?:(xml:string)=>Document;
  readonly serializeXml?:(node:Element)=>string;
}
export function createVmapPlan(xml:string,options?:VmapPlanOptions):VmapPlan;
export function createVmapImaRequestFactory<Request extends {adTagUrl?:string;adsResponse?:string|Document}>(options:{
  /** Synchronously resolve the same plan used by the advertising schedule. */
  readonly getPlan:(context:AdBreakContext)=>VmapPlan;
  /** Fresh request, with no tag or response set; host supplies consent/slot configuration. */
  readonly createRequest:(context:AdBreakContext,entry:VmapBreak)=>Request|Promise<Request>;
}):(context:AdBreakContext)=>Promise<Request|null>;
