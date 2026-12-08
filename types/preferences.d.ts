import type {VideoPlayer} from './index.js';
import type {VideoResumeStorage} from './resume.js';

export interface AudioPreference {readonly language:string;readonly label:string}
export interface TextPreference extends AudioPreference {readonly kind:'captions'|'subtitles'}
export type QualityPreference = Readonly<{mode:'auto'}> | Readonly<{mode:'manual';label:string}>;
export interface ViewerPreferences {
  readonly volume:number|null;
  readonly muted:boolean|null;
  readonly playbackRate:number|null;
  readonly audio:AudioPreference|null;
  /** False explicitly disables captions; null leaves them unchanged. */
  readonly text:TextPreference|false|null;
  readonly quality:QualityPreference|null;
}
export type VideoPreferenceField=keyof ViewerPreferences;
export interface PreferenceOperationOptions {
  readonly fields?:readonly VideoPreferenceField[];
  readonly signal?:AbortSignal;
  readonly blocked?:()=>boolean;
}
export interface PreferenceApplyResult {
  readonly applied:readonly VideoPreferenceField[];
  readonly skipped:readonly Readonly<{field:VideoPreferenceField;reason:'unsupported'|'unavailable'}>[];
  /** A source/host/storage change invalidated remaining work, not a rollback. */
  readonly cancelled:boolean;
}
export interface VideoPreferences {
  get():ViewerPreferences;
  update(patch:Partial<ViewerPreferences>):ViewerPreferences;
  clear():void;
  /** Explicitly capture observations after a user setting command. */
  capture(player:VideoPlayer,options?:PreferenceOperationOptions):Promise<ViewerPreferences|null>;
  /** Apply selected stored settings to ready media; never start playback. */
  apply(player:VideoPlayer,options?:PreferenceOperationOptions):Promise<PreferenceApplyResult>;
}
export function createVideoPreferences(options:{readonly key:string;readonly storage:VideoResumeStorage}):VideoPreferences;
