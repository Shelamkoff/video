import Hls from 'hls.js';
import shaka from 'shaka-player';
import { createHlsProvider } from '@shelamkoff/video/hls';
import { createShakaProvider } from '@shelamkoff/video/shaka';
import { createHlsSourceFactory, createShakaSourceFactory } from '@shelamkoff/video/browser';
import { createVideoPlayer, type VideoProvider } from '@shelamkoff/video';

declare const video: HTMLVideoElement;
declare const hls: Hls;
declare const dash: shaka.Player;
const providers: VideoProvider[] = [
  createHlsProvider(video, hls),
  createShakaProvider(video, dash)
];
const hlsFactory = createHlsSourceFactory(Hls, { enableWorker: false });
const shakaFactory = createShakaSourceFactory(shaka.Player, engine => {
  engine.configure('streaming.bufferingGoal', 6);
  engine.getStats();
});
for (const provider of providers) createVideoPlayer(provider).destroy();
