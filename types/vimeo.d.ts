import type { VideoProvider } from './index.js';
/** The documented subset of an initialized Vimeo Player SDK instance. */
export interface VimeoPlayer {
  loadVideo?(source: number | string): Promise<unknown>;
  getCurrentTime(): Promise<number>;
  getAudioTracks?(): Promise<ReadonlyArray<{language: string; kind: string; label: string; enabled: boolean}>>;
  selectAudioTrack?(language: string, kind?: string): Promise<unknown>;
  getTextTracks?(): Promise<ReadonlyArray<{language: string; kind: string; label: string; mode: string}>>;
  enableTextTrack?(language: string, kind?: string): Promise<unknown>;
  disableTextTrack?(): Promise<unknown>;
  getQualities?(): Promise<ReadonlyArray<{id: string; label: string; active: boolean}>>;
  setQuality?(id: string): Promise<unknown>;
  getBuffered?(): Promise<ReadonlyArray<readonly [number, number]>>;
  getSeekable?(): Promise<ReadonlyArray<readonly [number, number]>>;
  getFullscreen?(): Promise<boolean>;
  getPictureInPicture?(): Promise<boolean>;
  requestFullscreen?(): Promise<void>;
  exitFullscreen?(): Promise<void>;
  requestPictureInPicture?(): Promise<void>;
  exitPictureInPicture?(): Promise<void>;
  getDuration(): Promise<number>;
  getPaused(): Promise<boolean>;
  getEnded(): Promise<boolean>;
  getSeeking(): Promise<boolean>;
  getVolume(): Promise<number>;
  getMuted(): Promise<boolean>;
  getPlaybackRate(): Promise<number>;
  on(event: string, callback: () => void): void;
  off(event: string, callback: () => void): void;
  play(): Promise<void>;
  pause(): Promise<void>;
  setCurrentTime(seconds: number): Promise<number>;
  setVolume(volume: number): Promise<number>;
  setMuted(muted: boolean): Promise<boolean>;
  setPlaybackRate(rate: number): Promise<number>;
}
export function createVimeoProvider(player: VimeoPlayer): VideoProvider;
