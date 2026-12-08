import type { VideoChapter } from './chapters.js';
import type { VideoPlayer } from './index.js';
export interface VideoMetadata {
  readonly chapters?: readonly VideoChapter[];
  readonly title?: string;
  readonly subtitle?: string;
  /** A progressive video URL matching the current source, or null. */
  readonly previewSource?: string | null;
}
export interface VideoViewOptions extends VideoMetadata {
  readonly video: HTMLVideoElement;
  readonly onBack?: () => void | Promise<void>;
  readonly onPrevious?: () => void | Promise<void>;
  readonly onNext?: () => void | Promise<void>;
  readonly hideDelay?: number;
}
export interface VideoView {
  setMetadata(metadata?: VideoMetadata): void;
  destroy(): void;
  readonly slots: Readonly<{leading: HTMLElement; trailing: HTMLElement}>;
}
export function mountVideoView(root: HTMLElement, player: VideoPlayer, options: VideoViewOptions): VideoView;
