import type { VideoPlayer, VideoPlugin } from './index.js';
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
