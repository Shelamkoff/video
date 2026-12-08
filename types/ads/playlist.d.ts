import type {VideoPlayer} from '../index.js';
import type {VideoPlaylist} from '../playlist.js';
import type {AdContentEndedContext} from '../ads.js';

/** Coordinate post-roll, next selection and the caller's ad-aware play command. */
export function createAdPlaylistCompletion(player: VideoPlayer,playlist: VideoPlaylist,play: ()=>void | Promise<void>): (context: AdContentEndedContext)=>Promise<void>;
