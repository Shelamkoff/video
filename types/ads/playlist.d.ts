import type {VideoPlayer} from '../index.js';
import type {VideoPlaylist,VideoPlaylistState} from '../playlist.js';
import type {AdContentEndedContext} from '../ads.js';

export interface AdPlaylistNextContext extends AdContentEndedContext {
  readonly current:NonNullable<VideoPlaylistState['current']>;
  readonly next:VideoPlaylistState['items'][number];
}
export interface AdPlaylistCompletionOptions {
  /** Return true to continue, false to leave the completed item selected. */
  readonly beforeNext?:(context:AdPlaylistNextContext)=>boolean|Promise<boolean>;
}
/** Coordinate post-roll, optional next-item decision, next selection and ad-aware play. */
export function createAdPlaylistCompletion(player:VideoPlayer,playlist:VideoPlaylist,play:()=>void|Promise<void>,options?:AdPlaylistCompletionOptions):(context:AdContentEndedContext)=>Promise<void>;
