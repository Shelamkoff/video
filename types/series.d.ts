import type {VideoPlayer} from './index.js';
import type {PlaylistNavigationOptions} from './playlist.js';
import type {CollectionItem,CollectionItemInput,VideoCollection,VideoCollectionState,VideoCollectionOptions} from './collection.js';

import type {VideoSegmentInput,VideoSegments} from './segments.js';

export interface VideoEpisodeInput extends CollectionItemInput {readonly number: number; readonly segments?:readonly VideoSegmentInput[]}
export interface VideoSeasonInput {
  readonly id: string;
  readonly title?: string;
  readonly number: number;
  readonly episodes: readonly VideoEpisodeInput[];
}
export interface VideoSeriesInput {
  readonly id: string;
  readonly title?: string;
  readonly seasons: readonly VideoSeasonInput[];
}
export interface VideoEpisode extends CollectionItem {readonly number: number;readonly segments:VideoSegments}
export interface VideoSeason {
  readonly id: string;
  readonly title: string;
  readonly number: number;
  readonly episodes: readonly VideoEpisode[];
}
export interface VideoSeriesState extends VideoCollectionState {
  readonly series: Readonly<{id: string; title: string; seasons: readonly VideoSeason[]}>;
  readonly currentSeason: VideoSeason | null;
  readonly currentEpisode: VideoEpisode | null;
  readonly pendingSeason: VideoSeason | null;
  readonly pendingEpisode: VideoEpisode | null;
}
export interface VideoSeries extends VideoCollection {
  getState(): VideoSeriesState;
  subscribe(listener: (state: VideoSeriesState)=>void): ()=>void;
  select(index: number, options?: PlaylistNavigationOptions): Promise<VideoSeriesState>;
  selectGroup(id: string, options?: PlaylistNavigationOptions): Promise<VideoSeriesState>;
  selectItem(id: string, options?: PlaylistNavigationOptions): Promise<VideoSeriesState>;
  reload(options?: PlaylistNavigationOptions): Promise<VideoSeriesState>;
  next(options?: PlaylistNavigationOptions): Promise<VideoSeriesState>;
  previous(options?: PlaylistNavigationOptions): Promise<VideoSeriesState>;
  selectSeason(id: string, options?: PlaylistNavigationOptions): Promise<VideoSeriesState>;
  selectEpisode(id: string, options?: PlaylistNavigationOptions): Promise<VideoSeriesState>;
  nextEpisode(options?: PlaylistNavigationOptions): Promise<VideoSeriesState>;
  previousEpisode(options?: PlaylistNavigationOptions): Promise<VideoSeriesState>;
  getCurrentSeason(): VideoSeason | null;
  getCurrentEpisode(): VideoEpisode | null;
}
export function createVideoSeries(player: VideoPlayer,input: VideoSeriesInput,options?: VideoCollectionOptions): VideoSeries;
