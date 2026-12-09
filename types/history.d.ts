import type {VideoPlayer,VideoPlugin} from './index.js';
import type {VideoPlaylist,VideoPlaylistState} from './playlist.js';
import type {VideoResumeStorage} from './resume.js';
import type {VideoContentCoordinatesResolver} from './content-time.js';

export interface WatchHistoryRecord {
  readonly itemId:string;
  readonly position:number;
  readonly duration:number;
  readonly completed:boolean;
  readonly updatedAt:number;
}
export interface VideoHistoryOptions {
  /** Application-provided namespace unique to the catalog and viewing profile. */
  readonly key:string;
  readonly storage:VideoResumeStorage;
  readonly intervalSeconds?:number;
  /** Epoch milliseconds. */
  readonly now?:()=>number;
  /** A synchronous host gate, e.g. while advertisements own playback. */
  readonly blocked?:()=>boolean;
  /** Optional source-bound content coordinates; null suppresses observations and restore. */
  readonly coordinates?:VideoContentCoordinatesResolver;
  readonly onChange?:(record:WatchHistoryRecord|null,itemId:string)=>void|Promise<void>;
  readonly onError?:(error:unknown)=>void|Promise<void>;
}
export interface VideoHistory {
  readonly plugin:VideoPlugin;
  get(itemId:string):WatchHistoryRecord|null;
  getHistory():readonly WatchHistoryRecord[];
  getContinueItem():VideoPlaylistState['current'];
  /** Explicit save of the currently accepted, ready item. */
  save():Promise<WatchHistoryRecord|null>;
  /** Restore only before playback, when media and seek range are ready. */
  restore():Promise<number|null>;
  clear(itemId:string):void;
}
export function createVideoHistory(player:VideoPlayer,playlist:VideoPlaylist,options:VideoHistoryOptions):VideoHistory;
