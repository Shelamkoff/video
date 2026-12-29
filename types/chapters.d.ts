export interface VideoChapter {
  readonly start: number;
  /** Exclusive end. Only the last chapter in playback order may specify Infinity. */
  readonly end?: number;
  readonly title: string;
}
export interface VideoChapterInterval {
  readonly start: number;
  /** Exclusive end, or Infinity for an open last chapter. */
  readonly end: number;
  readonly title: string;
}
export interface VideoChapters {
  readonly items: readonly VideoChapterInterval[];
  /** A chapter containing this finite media time, or null in a gap. */
  at(seconds: number): VideoChapterInterval | null;
}
export function createVideoChapters(chapters?: readonly VideoChapter[]): VideoChapters;

/** Reads the flat chapter subset of already loaded native cues. */
export function chaptersFromCues(cues: ArrayLike<TextTrackCue> | Iterable<TextTrackCue> | null | undefined): VideoChapters;
export interface NativeChapterOptions {
  readonly language?: string;
  readonly onError?: (error: unknown) => void;
}
/** Observes the native chapter track, using hidden mode only while needed. */
export function observeNativeChapters(video: HTMLMediaElement, listener: (chapters: VideoChapters) => void, options?: NativeChapterOptions): () => void;


import type {VideoPlayer} from './index.js';
import type {VideoContentCoordinatesResolver} from './content-time.js';
export interface ChapterNavigation {
  getCurrent():Promise<VideoChapterInterval|null>;
  /** Request a known chapter start; does not start playback. */
  seek(start:number):Promise<boolean>;
  destroy():void;
}
export function createChapterNavigation(player:VideoPlayer,index:VideoChapters,options?:{
  readonly blocked?:()=>boolean;
  readonly coordinates?:VideoContentCoordinatesResolver;
}):ChapterNavigation;
