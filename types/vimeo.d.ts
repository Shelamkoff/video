import type { VideoProvider } from './index.js';
/** The documented subset of an initialized Vimeo Player SDK instance. */
export interface VimeoPlayer {
  getCurrentTime(): Promise<number>;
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
