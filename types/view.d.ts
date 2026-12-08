import type { VideoThumbnails } from './thumbnails.js';
import type { VideoChapter } from './chapters.js';
import type { VideoPlayer } from './index.js';
import type { VideoPreferenceField } from './preferences.js';
export interface VideoMetadata {
  readonly chapters?: readonly VideoChapter[];
  /** Optional image index, preferred over a second video preview. */
  readonly thumbnails?: VideoThumbnails | null;
  readonly title?: string;
  readonly subtitle?: string;
  /** A progressive video URL matching the current source, or null. */
  readonly previewSource?: string | null;
}
export interface VideoViewOptions extends VideoMetadata {
  readonly video: HTMLVideoElement;
  /** Fallback accessible name when the root has no explicit label. */
  readonly accessibleLabel?: string;
  readonly onBack?: () => void | Promise<void>;
  readonly onPrevious?: () => void | Promise<void>;
  readonly onNext?: () => void | Promise<void>;
  /** Optional content-start route, e.g. pre-roll coordination. Pause remains native. */
  readonly onPlay?: () => void | Promise<void>;
  /** After an acknowledged user setting command on the current media generation. */
  readonly onPreferenceChanged?: (field: VideoPreferenceField) => void | Promise<void>;
  /** Discover native chapter cues when explicit chapters are omitted (default true). */
  readonly autoChapters?: boolean;
  /** Optional exact language tag for native chapter selection. */
  readonly chapterLanguage?: string;
  readonly hideDelay?: number;
  /** Open settings refresh interval in milliseconds, 250–60000; defaults to 1000. */
  readonly settingsRefreshInterval?: number;
  /** Seconds per double tap on a side of the video; defaults to 10, 0 disables seeking. */
  readonly doubleTapSeek?: number;
}
export interface VideoView {
  setMetadata(metadata?: VideoMetadata): void;
  destroy(): void;
  readonly slots: Readonly<{leading: HTMLElement; trailing: HTMLElement}>;
}
export function mountVideoView(root: HTMLElement, player: VideoPlayer, options: VideoViewOptions): VideoView;
