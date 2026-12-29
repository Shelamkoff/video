import type {VideoProvider} from './index.js';

export interface CastMediaStatus {
  /** Cast media identity, when exposed by the receiver SDK. */
  readonly mediaSessionId?: number;
  readonly playerState: string;
  readonly idleReason?: string | null;
  readonly media?: {readonly duration?: number | null; readonly streamType?: string} | null;
  readonly playbackRate?: number;
  getEstimatedTime(): number;
}
export interface CastSession<Load, Play, Pause, Seek> {
  getMediaSession(): (CastMediaStatus & {
    play(request: Play, success: () => void, failure: (error: unknown) => void): void;
    pause(request: Pause, success: () => void, failure: (error: unknown) => void): void;
    seek(request: Seek, success: () => void, failure: (error: unknown) => void): void;
  }) | null;
  getSessionState?(): string;
  getVolume(): number | null;
  isMute(): boolean | null;
  loadMedia(request: Load): Promise<unknown>;
  setVolume(volume: number): Promise<unknown>;
  setMute(muted: boolean): Promise<unknown>;
}
export interface CastMediaApi<Info, Load extends {autoplay: boolean}, Play, Pause, Seek extends {currentTime?: number | null}> {
  MediaInfo: new(contentId: string, contentType: string) => Info;
  LoadRequest: new(info: Info) => Load;
  PlayRequest: new() => Play;
  PauseRequest: new() => Pause;
  SeekRequest: new() => Seek;
}
export interface CastProviderOptions {
  readonly contentType?: (absoluteUrl: string) => string | null;
  readonly pollInterval?: number;
}
export function createCastProvider<Info, Load extends {autoplay: boolean}, Play, Pause, Seek extends {currentTime?: number | null}>(session: CastSession<Load,Play,Pause,Seek>, mediaApi: CastMediaApi<Info,Load,Play,Pause,Seek>, options?: CastProviderOptions): VideoProvider;
