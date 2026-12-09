import type {VideoPlayer} from './index.js';
import type {VideoContentCoordinatesResolver} from './content-time.js';

export interface VideoSegmentInput {
  readonly id:string;
  readonly kind:string;
  readonly start:number;
  readonly end:number;
  readonly label?:string;
}
export interface VideoSegment extends VideoSegmentInput {readonly label:string}
export interface VideoSegments {
  readonly items:readonly VideoSegment[];
  /** Lookup in half-open [start, end) intervals. */
  at(seconds:number):VideoSegment|null;
}
export interface SegmentSkip {
  getCandidate():Promise<VideoSegment|null>;
  /** Request a seek only when the specified segment is still current. */
  skip(id:string):Promise<boolean>;
  destroy():void;
}
export function createVideoSegments(input?:readonly VideoSegmentInput[]):VideoSegments;
export function createSegmentSkip(player:VideoPlayer,index:VideoSegments,options?:{readonly blocked?:()=>boolean;readonly coordinates?:VideoContentCoordinatesResolver}):SegmentSkip;
