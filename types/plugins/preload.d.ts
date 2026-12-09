import type {VideoPlugin,VideoSource,VideoContentCoordinatesResolver} from '../index.js';
import type {VideoSessionManager} from '../session.js';
import type {VideoPlaylist,VideoPlaylistState} from '../playlist.js';

export interface PlaylistPreloadContext {
  readonly sourceRevision:number;
  readonly current:NonNullable<VideoPlaylistState['current']>;
  readonly next:VideoPlaylistState['items'][number];
  /** Content duration in mapped mode; raw media duration otherwise. */
  readonly duration:number;
  readonly position:number;
  readonly remainingSeconds:number;
}
export interface PlaylistPreloadState {
  readonly phase:'idle'|'preparing'|'prepared'|'failed'|'skipped'|'disposed';
  readonly sourceRevision:number;
  readonly nextItemId:string|null;
  readonly preparedSource:VideoSource|null;
}
export interface PlaylistPreloadOptions {
  readonly leadSeconds:number;
  /** Explicit synchronous host eligibility policy, including network/data-saver constraints. */
  readonly shouldPrepare:(context:PlaylistPreloadContext)=>boolean;
  /** Suppress new speculative work during ads or other host ownership. */
  readonly blocked?:()=>boolean;
  /** Optional source-bound content timeline. Null metadata or an ad observation suppresses new preparation. */
  readonly coordinates?:VideoContentCoordinatesResolver;
  readonly onPrepared?:(context:PlaylistPreloadContext)=>void|Promise<void>;
  readonly onError?:(error:unknown)=>void|Promise<void>;
}
export interface PlaylistPreload {
  readonly plugin:VideoPlugin;
  getState():PlaylistPreloadState;
  refresh():void;
  /** Discard owned preparation and suppress further attempts for this media revision. */
  cancel():Promise<void>;
}
/** The plugin exclusively uses the manager's preparation slot while installed. */
export function createPlaylistPreload(manager:VideoSessionManager,playlist:VideoPlaylist,options:PlaylistPreloadOptions):PlaylistPreload;
