export interface VideoChapter {
  readonly start: number;
  readonly end?: number;
  readonly title: string;
}
export interface VideoChapterInterval {
  readonly start: number;
  readonly end: number;
  readonly title: string;
}
export interface VideoChapters {
  readonly items: readonly VideoChapterInterval[];
  /** A chapter containing this finite media time, or null in a gap. */
  at(seconds: number): VideoChapterInterval | null;
}
export function createVideoChapters(chapters?: readonly VideoChapter[]): VideoChapters;
