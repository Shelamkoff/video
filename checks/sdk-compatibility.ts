/// <reference types="youtube" />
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

import VimeoPlayer from '@vimeo/player';
import { createVimeoProvider } from '@shelamkoff/video/vimeo';
import { createYouTubeProvider } from '@shelamkoff/video/youtube';
import { createYouTubeSourceFactory, createVimeoSourceFactory } from '@shelamkoff/video/embeds';
declare const vimeoSdk: VimeoPlayer;
declare const youtubeSdk: YT.Player;
declare const container: HTMLElement;
const iframeProviders: VideoProvider[] = [createVimeoProvider(vimeoSdk),createYouTubeProvider(youtubeSdk)];
const embedFactories = {youtube:createYouTubeSourceFactory(YT.Player,{container}),vimeo:createVimeoSourceFactory(VimeoPlayer,{container})};

import {createImaDaiHlsSourceFactory,type ImaDaiApi} from '@shelamkoff/video/ads/dai';
declare const daiSdk:ImaDaiApi<{videoId:string}>;
const daiFactory=createImaDaiHlsSourceFactory(daiSdk,Hls,{
  adUiElement:container,createRequest:()=>({videoId:'sample'}),hlsConfig:{enableWorker:false}
});

import {createImaDaiShakaSourceFactory,type ImaDaiDashApi} from '@shelamkoff/video/ads/dai';
declare const dashDaiSdk:ImaDaiDashApi<{videoId:string;format:'dash'}>;
const daiDashFactory=createImaDaiShakaSourceFactory(dashDaiSdk,shaka.Player,{
  adUiElement:container,createRequest:()=>({videoId:'sample',format:'dash'}),enableVodSeeking:true,
  configure(engine){engine.configure('streaming.bufferingGoal',6)}
});

declare const liveDaiSdk:ImaDaiDashApi<{assetKey:string;format:'dash'}>;
const daiLiveDashFactory=createImaDaiShakaSourceFactory(liveDaiSdk,shaka.Player,{
  adUiElement:container,streamMode:'live',createRequest:()=>({assetKey:'sample',format:'dash'})
});
