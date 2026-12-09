import type {VideoPlayer,VideoPlugin} from '../index.js';

export interface StitchedAdInterval {
  readonly id:string;
  /** Inclusive stream-time start, seconds. */
  readonly start:number;
  /** Exclusive stream-time end, seconds. */
  readonly end:number;
}
export interface StitchedAdBreak extends StitchedAdInterval {
  readonly contentTime:number;
  readonly duration:number;
}
export type StitchedProjection=Readonly<
  {phase:'content';streamTime:number;contentTime:number;break:null;adTime:null;adRemaining:null} |
  {phase:'ad';streamTime:number;contentTime:number;break:StitchedAdBreak;adTime:number;adRemaining:number}
>;
export interface StitchedTimeline {
  readonly streamDuration:number;
  readonly contentDuration:number;
  readonly breaks:readonly StitchedAdBreak[];
  project(streamTime:number):StitchedProjection;
  toContentTime(streamTime:number):number;
  /** Earliest stream boundary, not a seek authorization. */
  toStreamTime(contentTime:number):number;
}
export function createStitchedTimeline(streamDuration:number,breaks?:readonly StitchedAdInterval[]):StitchedTimeline;
export type StitchedObserverState=Readonly<
  ({sourceRevision:number}&StitchedProjection) |
  {sourceRevision:number;phase:'unknown';streamTime:null;contentTime:null;break:null;adTime:null;adRemaining:null}
>;
export interface StitchedAdObserver {
  readonly plugin:VideoPlugin;
  getState():StitchedObserverState;
  refresh():void;
  /** False in ads and whenever stream timing is unknown/stale. */
  isContent():boolean;
}
export function createStitchedAdObserver(player:VideoPlayer,timeline:StitchedTimeline,options?:{
  readonly onChange?:(state:StitchedObserverState)=>void|Promise<void>;
  readonly onError?:(error:unknown)=>void|Promise<void>;
}):StitchedAdObserver;
