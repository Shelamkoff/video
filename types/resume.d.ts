import type { VideoPlayer, VideoPlugin } from './index.js';
import type {VideoContentCoordinatesResolver} from './content-time.js';
export interface VideoResumeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
export interface VideoResumeOptions {
  readonly key: string;
  readonly storage: VideoResumeStorage;
  readonly minPosition?: number;
  readonly endThreshold?: number;
  readonly intervalSeconds?: number;
  /** Optional content-coordinate policy; mapped restoration requires paused content. */
  readonly coordinates?:VideoContentCoordinatesResolver;
  readonly onError?: (error: unknown) => void;
}
export interface VideoResume {
  /** Save a valid VOD position, or return null without a new position. */
  save(): Promise<number | null>;
  /** Call after metadata/seek ranges are ready, for the current source. */
  restore(): Promise<number | null>;
  clear(): void;
  readonly plugin: VideoPlugin;
}
export function createVideoResume(player: VideoPlayer, options: VideoResumeOptions): VideoResume;
