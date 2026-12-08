import type {VideoCollection,VideoCollectionState} from './collection.js';

export interface CollectionSelectorOptions {
  readonly groupLabel?: string;
  readonly itemLabel?: string;
  readonly groupPlaceholder?: string;
  readonly itemPlaceholder?: string;
  /** Called after a user-initiated selection is accepted; no playback is implied. */
  readonly onSelected?: (state: VideoCollectionState)=>void | Promise<void>;
  readonly onError?: (error: unknown)=>void | Promise<void>;
}
export interface CollectionSelector {
  setDisabled(disabled: boolean): void;
  destroy(): void;
}
/** Borrow the catalog and container. Destroy this selector before the catalog. */
export function mountCollectionSelector(container: HTMLElement,collection: VideoCollection,options?: CollectionSelectorOptions): CollectionSelector;
