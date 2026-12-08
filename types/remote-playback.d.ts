import type {VideoPlugin} from './index.js';
export interface RemotePlaybackState {
  readonly mode: 'remote' | 'airplay' | null;
  readonly supported: boolean;
  readonly available: boolean | null;
  readonly state: 'connecting' | 'connected' | 'disconnected' | null;
}
export interface RemotePlaybackOptions {
  readonly onError?: (error: unknown) => void;
}
export interface VideoRemotePlayback {
  getState(): RemotePlaybackState;
  subscribe(listener: (state: RemotePlaybackState) => void): () => void;
  /** Call directly from user interaction. */
  prompt(): Promise<void>;
  destroy(): void;
}
export function createRemotePlayback(video: HTMLMediaElement, options?: RemotePlaybackOptions): VideoRemotePlayback;
export function createRemotePlaybackPlugin(video: HTMLMediaElement, slot: HTMLElement, options?: RemotePlaybackOptions): VideoPlugin;
