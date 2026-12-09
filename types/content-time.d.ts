import type {VideoPlayer,VideoState} from './index.js';

/** Source-bound content coordinate policy. Keep the same instance per mapping revision. */
export interface VideoContentCoordinates {
  readonly player:VideoPlayer;
  readonly sourceRevision:number;
  /** Null when the supplied raw observation is not confirmed usable content. */
  project(state:VideoState):VideoState|null;
  /** Resolve a content coordinate to an explicitly authorized raw seek destination, or null. */
  resolveSeek(contentTime:number,state:VideoState):number|null;
}
/** Resolve the mapping for a media revision, or null while it is unavailable. */
export type VideoContentCoordinatesResolver=(sourceRevision:number)=>VideoContentCoordinates|null;
