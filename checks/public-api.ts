import { createVideoPlayer, type VideoState, type VideoProvider } from '@shelamkoff/video';
import { createNativeProvider } from '@shelamkoff/video/native';
import { createYouTubeProvider, type YouTubePlayer } from '@shelamkoff/video/youtube';
import { createVimeoProvider, type VimeoPlayer } from '@shelamkoff/video/vimeo';

declare const youtube: YouTubePlayer;
declare const vimeo: VimeoPlayer;
declare const video: HTMLVideoElement;

const adapters: VideoProvider[] = [
  createNativeProvider(video),
  createYouTubeProvider(youtube),
  createVimeoProvider(vimeo)
];

for (const adapter of adapters) {
  const player = createVideoPlayer(adapter);
  const state: VideoState = await player.getState();
  const time: number | null = state.currentTime;
  const unsubscribe = player.subscribe(() => {});
  if (player.capabilities.seek && time !== null) await player.seek(time);
  // @ts-expect-error volume must be numeric
  await player.setVolume('loud');
  // @ts-expect-error snapshots are read-only
  state.paused = false;
  unsubscribe();
  player.destroy();
}
