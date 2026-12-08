export interface ThumbnailRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
export interface VideoThumbnail {
  readonly start: number;
  readonly end: number;
  readonly url: string;
  readonly region: ThumbnailRegion | null;
}
export interface VideoThumbnails {
  readonly items: readonly VideoThumbnail[];
  at(seconds: number): VideoThumbnail | null;
}
/** Strict WebVTT image sidecar subset, with HTTP(S) URLs and optional pixel xywh. */
export function parseVideoThumbnails(text: string, options: {readonly baseURL: string}): VideoThumbnails;
