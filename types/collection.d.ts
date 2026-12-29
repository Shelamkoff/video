import type {VideoPlayer,VideoSource} from './index.js';
import type {VideoPlaylist,VideoPlaylistState,PlaylistNavigationOptions,VideoPlaylistOptions} from './playlist.js';

export interface CollectionItemInput {
  readonly id: string;
  readonly title?: string;
  readonly source: VideoSource;
  readonly poster?: string;
}
export interface CollectionGroupInput {
  readonly id: string;
  readonly title?: string;
  readonly items: readonly CollectionItemInput[];
}
export interface VideoCollectionInput {
  readonly id: string;
  readonly title?: string;
  readonly groups: readonly CollectionGroupInput[];
}
export interface CollectionItem {
  readonly id: string;
  readonly title: string;
  readonly source: VideoSource;
  readonly poster: string | null;
}
export interface CollectionGroup {
  readonly id: string;
  readonly title: string;
  readonly items: readonly CollectionItem[];
}
export interface CollectionCatalog {
  readonly id: string;
  readonly title: string;
  readonly groups: readonly CollectionGroup[];
}
export interface VideoCollectionState extends VideoPlaylistState {
  readonly collection: CollectionCatalog;
  readonly currentGroup: CollectionGroup | null;
  readonly currentItem: CollectionItem | null;
  readonly pendingGroup: CollectionGroup | null;
  readonly pendingItem: CollectionItem | null;
}
export interface VideoCollectionOptions extends Omit<VideoPlaylistOptions,'initialIndex'> {
  /** Adopt the specified already-loaded item; no source command is issued. */
  readonly initialItemId?: string | null;
}
export interface VideoCollection extends VideoPlaylist {
  getState(): VideoCollectionState;
  subscribe(listener: (state: VideoCollectionState)=>void): ()=>void;
  select(index: number, options?: PlaylistNavigationOptions): Promise<VideoCollectionState>;
  selectItem(id: string, options?: PlaylistNavigationOptions): Promise<VideoCollectionState>;
  /** When the queued request executes, select the first item or retain the current item in the requested group. */
  selectGroup(id: string, options?: PlaylistNavigationOptions): Promise<VideoCollectionState>;
  reload(options?: PlaylistNavigationOptions): Promise<VideoCollectionState>;
  next(options?: PlaylistNavigationOptions): Promise<VideoCollectionState>;
  previous(options?: PlaylistNavigationOptions): Promise<VideoCollectionState>;
}
export function createVideoCollection(player: VideoPlayer, input: VideoCollectionInput, options?: VideoCollectionOptions): VideoCollection;
