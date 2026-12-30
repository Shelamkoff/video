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

import { mountVideoView, type VideoViewOptions } from '@shelamkoff/video/view';
import { createVideoChapters,createChapterNavigation } from '@shelamkoff/video/chapters';
import '@shelamkoff/video/styles.css';
declare const root: HTMLElement;
const chapterIndex=createVideoChapters([{start:0,title:'Intro'},{start:12,title:'Scene 1'}]);
const viewOptions: VideoViewOptions = { video, title: 'Trailer', previewSource: '/trailer.mp4', chapters: chapterIndex.items };
const controller = createVideoPlayer(createNativeProvider(video, { fullscreenTarget: root }));
const view = mountVideoView(root, controller, viewOptions);
const remove = controller.use({ id: 'extension', setup({ player, onCleanup }) { onCleanup(player.subscribe(() => {})); } });
view.slots.trailing.append(document.createElement('button'));
view.setMetadata({ title: 'Another trailer', previewSource: null, chapters: chapterIndex.items });
remove();
view.destroy();
controller.destroy();

import { createVideoPlaylist } from '@shelamkoff/video/playlist';
declare const sourcePlayer: import('@shelamkoff/video').VideoPlayer;
const playlist = createVideoPlaylist(sourcePlayer, [{ id: 'demo', source: { kind: 'native', src: '/demo.mp4' } }]);
const selection = await playlist.select(0, {signal:new AbortController().signal,canLoad:()=>true});
const stopPlaylist = playlist.subscribe(state => { const index: number | null = state.currentIndex; });
stopPlaylist();
playlist.destroy();

import { createAutoAdvancePlugin } from '@shelamkoff/video/plugins/auto-advance';
const autoList = createVideoPlaylist(sourcePlayer, []);
const removeAutoAdvance = sourcePlayer.use(createAutoAdvancePlugin(autoList, { play: false }));
removeAutoAdvance();
autoList.destroy();

import { createShakaProvider, type ShakaEngine, type ShakaVariant } from '@shelamkoff/video/shaka';
// Older structural adapters need not provide audio metadata; explicit null
// identifies a video-only rendition while undefined remains unknown.
const legacyVariant: ShakaVariant = {id: 1, active: true, height: 180, bandwidth: 250000, audioId: null};
const silentVariant: ShakaVariant = {...legacyVariant, audioCodec: null, audioMimeType: null};
const unknownAudioVariant: ShakaVariant = {...legacyVariant, audioCodec: undefined, audioMimeType: undefined};
declare const shaka: ShakaEngine;
const dashPlayer = createVideoPlayer(createShakaProvider(video, shaka));
await dashPlayer.loadSource({kind:'shaka',src:'/manifest.mpd'});
dashPlayer.destroy();

const chapterTitle: string | undefined=chapterIndex.at(15)?.title;

import { createVideoResume } from '@shelamkoff/video/resume';
const resume = createVideoResume(sourcePlayer,{key:'movie',storage:localStorage});
const restored: number | null=await resume.restore();
const removeResume=sourcePlayer.use(resume.plugin);
removeResume();

import { resolveVideoSource, openVideoSource } from '@shelamkoff/video/browser';
const resolvedSource = resolveVideoSource('/film.mp4');
const openedSession = await openVideoSource(resolvedSource, {video});
await openedSession.destroy();

import { parseVideoThumbnails } from '@shelamkoff/video/thumbnails';
const thumbs = parseVideoThumbnails('WEBVTT\n\n',{baseURL:'https://example.com/preview.vtt'});
const thumbUrl: string | undefined = thumbs.at(1)?.url;

import { createYouTubeSourceFactory, createVimeoSourceFactory, type YouTubeEmbedConfiguration, type VimeoEmbedConfiguration } from '@shelamkoff/video/embeds';
declare const YoutubeConstructor: new(element:HTMLElement,options:YouTubeEmbedConfiguration)=>YouTubePlayer & {destroy():void};
declare const VimeoConstructor: new(element:HTMLElement,options:VimeoEmbedConfiguration)=>VimeoPlayer & {ready():Promise<void>;destroy():Promise<void>};
const embedFactories={youtube:createYouTubeSourceFactory(YoutubeConstructor,{container:root}),vimeo:createVimeoSourceFactory(VimeoConstructor,{container:root})};

import { createVideoAnalytics } from '@shelamkoff/video/plugins/analytics';
const analytics = createVideoAnalytics(sourcePlayer);
const removeAnalytics = sourcePlayer.use(analytics.plugin);
const observedSeconds: number = analytics.getMetrics().observedPlayingSeconds;
removeAnalytics();

// @ts-expect-error Async setup is forbidden by the plugin lifecycle contract.
sourcePlayer.use({id:'invalid-async-plugin',async setup(){}});

import { SourceCommandInProgressError } from '@shelamkoff/video';
const conflict = new SourceCommandInProgressError(['seek']);
const operation: string | undefined = conflict.operations[0];
// @ts-expect-error Conflict operations are immutable.
conflict.operations.push('play');

import {createVideoCollection} from '@shelamkoff/video/collection';
import {createVideoSeries} from '@shelamkoff/video/series';
const catalog = createVideoCollection(sourcePlayer,{id:'course',groups:[{id:'module',items:[{id:'lesson',source:{kind:'native',src:'/lesson.mp4'}}]}]});
const catalogItem = (await catalog.selectGroup('module')).currentItem;
const stopCatalogAdvance=sourcePlayer.use(createAutoAdvancePlugin(catalog));
stopCatalogAdvance();catalog.destroy();
const serial=createVideoSeries(sourcePlayer,{id:'show',seasons:[{id:'s1',number:1,episodes:[{id:'e1',number:1,source:{kind:'native',src:'/e1.mp4'}}]}]});
const serialEpisode=(await serial.selectSeason('s1')).currentEpisode;
const serialNumber: number | undefined=serialEpisode?.number;
const stopSerialAdvance=sourcePlayer.use(createAutoAdvancePlugin(serial));
stopSerialAdvance();serial.destroy();

import {createAdController,type AdProvider} from '@shelamkoff/video/ads';
const emptyAdProvider: AdProvider={id:'empty',playBreak:()=> 'no-fill'};
const adController=createAdController(sourcePlayer,{providers:[emptyAdProvider],schedule:[{id:'pre',position:'pre'}]});
const removeAds=sourcePlayer.use(adController.plugin);
await adController.play();
const outcome=await adController.runBreak('pre');
const didSkip: boolean=await adController.skip();
removeAds();

import {createLinearAdProvider} from '@shelamkoff/video/ads/linear';
declare const adVideo: HTMLVideoElement;
const directAds: AdProvider=createLinearAdProvider(adVideo,{resolveAds:()=>[{src:'/ad.mp4',skippableAfter:5}]});

import {mountCollectionSelector} from '@shelamkoff/video/collection-view';
const seriesSelector=mountCollectionSelector(root,serial,{groupLabel:'Season',itemLabel:'Episode'});
seriesSelector.setDisabled(true);seriesSelector.destroy();
const routedViewOptions: VideoViewOptions={video,onPlay:()=>adController.play()};

import {createAdPlaylistCompletion} from '@shelamkoff/video/ads/playlist';
const completeWithAds=createAdPlaylistCompletion(sourcePlayer,serial,()=>adController.play());
const coordinatedAds=createAdController(sourcePlayer,{providers:[directAds],onContentEnded:completeWithAds});

import {createImaAdProvider,type ImaSdkEvents,type ImaAdsLoader} from '@shelamkoff/video/ads/ima';
declare const ima: ImaSdkEvents;
declare const imaLoader: ImaAdsLoader<{adTagUrl:string}>;
const imaProvider: AdProvider=createImaAdProvider(ima,imaLoader,{
  createRequest:()=>({adTagUrl:'https://example.com/vast'}),getSize:()=>({width:640,height:360})
});

import {createVideoHistory,type WatchHistoryRecord} from '@shelamkoff/video/history';
const watchHistory=createVideoHistory(sourcePlayer,serial,{key:'profile:series',storage:localStorage,blocked:()=>adController.getState().busy});
const removeHistory=sourcePlayer.use(watchHistory.plugin);
const savedEpisode:WatchHistoryRecord|null=await watchHistory.save();
const resumeTime:number|null=await watchHistory.restore();
removeHistory();

import {createVideoSegments,createSegmentSkip} from '@shelamkoff/video/segments';
const segmentIndex=createVideoSegments([{id:'intro',kind:'intro',start:0,end:15}]);
const segmentSkip=createSegmentSkip(sourcePlayer,segmentIndex,{blocked:()=>adController.getState().busy});
const skipCandidate=await segmentSkip.getCandidate();
if(skipCandidate)await segmentSkip.skip(skipCandidate.id);
segmentSkip.destroy();

import {createNextItemCountdown} from '@shelamkoff/video/countdown';
const nextCountdown=createNextItemCountdown({delayMs:5000});
const delayedCompletion=createAdPlaylistCompletion(sourcePlayer,serial,()=>adController.play(),{beforeNext:nextCountdown.wait});
const nextCountdownState=nextCountdown.getState();
const remainingSeconds:number=nextCountdownState.remainingSeconds;
nextCountdown.cancel();nextCountdown.destroy();

import {createVideoPreferences,type ViewerPreferences,type PreferenceApplyResult} from '@shelamkoff/video/preferences';
const viewerPreferences=createVideoPreferences({key:'profile',storage:localStorage});
const savedSettings:ViewerPreferences=viewerPreferences.update({volume:.5,text:false,quality:{mode:'auto'}});
await viewerPreferences.capture(sourcePlayer,{fields:['audio','text']});
const appliedSettings:PreferenceApplyResult=await viewerPreferences.apply(sourcePlayer,{blocked:()=>adController.getState().busy});
viewerPreferences.clear();

const persistentView:VideoViewOptions={video,async onPreferenceChanged(field){await viewerPreferences.capture(sourcePlayer,{fields:[field]})}};

import {createVideoSessionManager,createBrowserSessionOpener} from '@shelamkoff/video/session';
const switchingManager=createVideoSessionManager({openSource:createBrowserSessionOpener(root)});
await switchingManager.open('/movie.mp4');
const stablePlayer:import('@shelamkoff/video').VideoPlayer=switchingManager.player;
const mixedPlaylist=createVideoPlaylist(stablePlayer,[{id:'one',source:{kind:'native',src:'/movie.mp4'}},{id:'two',source:{kind:'hls',src:'/stream.m3u8'}}]);
mixedPlaylist.destroy();await switchingManager.destroy();

const browserOpener=createBrowserSessionOpener(root);
const preloadManager=createVideoSessionManager({openSource:browserOpener,prepareSource:browserOpener.prepare});
await preloadManager.open('/first.mp4');
await preloadManager.prepare('/next.mp4');
const prepared=preloadManager.preparedSource;
const preparedId:symbol|null|undefined=preloadManager.preparationId;
if(preparedId)await preloadManager.clearPrepared(preparedId);
await preloadManager.open('/next.mp4');await preloadManager.clearPrepared();await preloadManager.destroy();

import {createRecoveringSessionOpener,waitForVideoReady} from '@shelamkoff/video/recovery';
const recoveringOpener=createRecoveringSessionOpener(browserOpener,{
  plan:source=>[{source},{source,delayMs:1000},{source:{kind:'native',src:'/backup.mp4'}}],
  shouldRetry:()=>true,
  async verify(session,signal){await waitForVideoReady(session.player,{signal,timeoutMs:10000})}
});
const recoveryManager=createVideoSessionManager({openSource:recoveringOpener});
await recoveryManager.open('/movie.mp4');
const resolvedTransport=recoveryManager.resolvedSource;
await recoveryManager.destroy();

import {capturePlaybackCheckpoint,recoverVideoPlayback} from '@shelamkoff/video/recovery';
const checkpoint=await capturePlaybackCheckpoint(stablePlayer);
if(checkpoint)await recoverVideoPlayback(stablePlayer,{checkpoint,playlist:mixedPlaylist,timeoutMs:10000});
await serial.reload({play:false});
const logicalRevision:number=sourcePlayer.contentRevision;

import {createPlaybackRecovery} from '@shelamkoff/video/recovery';
const autoRecovery=createPlaybackRecovery(stablePlayer,{playlist:mixedPlaylist,timeoutMs:10000,maxRecoveries:2,shouldRecover:error=>error.fatal===true});
const removeRecovery=stablePlayer.use(autoRecovery.plugin);
autoRecovery.getState();autoRecovery.cancel();removeRecovery();

import {createVideoMediaSession} from '@shelamkoff/video/media-session';
const systemMedia=createVideoMediaSession(sourcePlayer,{onPlay:()=>adController.play(),blocked:()=>adController.getState().busy,
  async onNext(){await serial.nextEpisode()},async onSkipAd(){await adController.skip()}});
systemMedia.setMetadata({title:'Episode',artwork:[{src:'/poster.jpg',sizes:'640x360'}]});
const removeSystemMedia=sourcePlayer.use(systemMedia.plugin);
systemMedia.refresh();removeSystemMedia();

import type {VideoPlaybackDiagnostics} from '@shelamkoff/video';
if(sourcePlayer.capabilities.diagnostics){
  const diagnostics:VideoPlaybackDiagnostics=await sourcePlayer.getPlaybackDiagnostics();
  const estimated:number|null=diagnostics.bandwidthEstimateBps;
}

import {createVideoQoE,type VideoQoEMetrics} from '@shelamkoff/video/plugins/qoe';
const qoe=createVideoQoE(sourcePlayer,{blocked:()=>adController.getState().busy});
const removeQoE=sourcePlayer.use(qoe.plugin);
qoe.markPlayRequested();
const qoeMetrics:VideoQoEMetrics=qoe.getMetrics();
qoe.cancelPlayRequest();qoe.refresh();removeQoE();

const streamingPreparer=createBrowserSessionOpener(root,{
  prepareKinds:['native','hls','shaka'],
  createFactories({prepared}){const speculative:boolean=prepared;return {}},
  async verifyPrepared(session,signal){await waitForVideoReady(session.player,{timeoutMs:10000,...(signal?{signal}:{})})}
});
const streamManager=createVideoSessionManager({openSource:streamingPreparer,prepareSource:streamingPreparer.prepare});
await streamManager.prepare('/next.m3u8');await streamManager.clearPrepared();
const streamPlaylist=createVideoPlaylist(streamManager.player,[{id:'one',source:{kind:'native',src:'/movie.mp4'}},{id:'two',source:{kind:'hls',src:'/stream.m3u8'}}]);

import {createPlaylistPreload,type PlaylistPreloadState} from '@shelamkoff/video/plugins/preload';
const preload=createPlaylistPreload(streamManager,streamPlaylist,{leadSeconds:15,shouldPrepare:context=>context.next.source.kind==='hls'});
const stopPreload=streamManager.player.use(preload.plugin);
const preloadState:PlaylistPreloadState=preload.getState();
preload.refresh();await preload.cancel();stopPreload();

const perContentAds=createAdController(sourcePlayer,{
  schedule:({contentRevision})=>[{id:'pre-'+contentRevision,position:'pre'}],
  providers:[{id:'per-content',playBreak:context=>{const revision:number=context.contentRevision;return 'no-fill'}}]
});

import {createVmapPlan,createVmapImaRequestFactory} from '@shelamkoff/video/ads/vmap';
const vmapPlan=createVmapPlan('<vmap:VMAP xmlns:vmap="http://www.iab.net/videosuite/vmap" version="1.0"/>',{duration:120});
const vmapRequest=createVmapImaRequestFactory({getPlan:()=>vmapPlan,createRequest:()=>({adTagUrl:'',adsResponse:''})});
const vmapProvider:AdProvider=createImaAdProvider(ima,imaLoader,{createRequest:vmapRequest,getSize:()=>({width:640,height:360})});

import {createStitchedTimeline,createStitchedAdObserver,createStitchedContentCoordinates} from '@shelamkoff/video/ads/ssai';
const stitchedTimeline=createStitchedTimeline(140,[{id:'pre',start:0,end:20}]);
const stitchedObserver=createStitchedAdObserver(sourcePlayer,stitchedTimeline);
const offStitched=sourcePlayer.use(stitchedObserver.plugin);
const logicalTime:number=stitchedTimeline.toContentTime(25);
stitchedObserver.isContent();offStitched();

import {createImaDaiHlsSourceFactory,createImaDaiContentCoordinates,type ImaDaiApi,type ImaDaiSession} from '@shelamkoff/video/ads/dai';
import type {HlsSourceEngine} from '@shelamkoff/video/browser';
declare const daiApi:ImaDaiApi<{videoId:string}>;
declare const daiHls:{new(config?:object):HlsSourceEngine;isSupported():boolean};
const daiFactory=createImaDaiHlsSourceFactory(daiApi,daiHls,{
  adUiElement:root,createRequest:()=>({videoId:'sample'}),enableVodSeeking:true,
  onSession(session:ImaDaiSession){const contentTime:number|null=session.toContentTime(2);const streamTime:number|null=session.toStreamTime(2);session.cancelPendingSeek()}
});

import {createImaDaiShakaSourceFactory,type ImaDaiDashApi} from '@shelamkoff/video/ads/dai';
declare const daiDashApi:ImaDaiDashApi<{videoId:string}>;
declare const daiShaka:new()=>ShakaEngine & {attach(video:HTMLVideoElement):Promise<void>;destroy():Promise<void>;isLive():boolean};
const daiDashFactory=createImaDaiShakaSourceFactory(daiDashApi,daiShaka,{adUiElement:root,createRequest:()=>({videoId:'sample'}),enableVodSeeking:true});

import type {VideoContentCoordinates,VideoContentCoordinatesResolver} from '@shelamkoff/video';
const stitchedCoordinates:VideoContentCoordinates=createStitchedContentCoordinates(sourcePlayer,stitchedTimeline,{
  authorizeSeek:({crossedBreaks})=>crossedBreaks.length===0
});
declare const acceptedDaiHandle:ImaDaiSession;
const daiCoordinates:VideoContentCoordinates=createImaDaiContentCoordinates(sourcePlayer,acceptedDaiHandle);
const resolveDaiCoordinates:VideoContentCoordinatesResolver=revision=>revision===daiCoordinates.sourceRevision?daiCoordinates:null;
const daiChapterNavigation=createChapterNavigation(sourcePlayer,chapterIndex,{coordinates:resolveDaiCoordinates});
const mappedCheckpoint=await capturePlaybackCheckpoint(sourcePlayer,{coordinates:resolveDaiCoordinates});
if(mappedCheckpoint)await recoverVideoPlayback(sourcePlayer,{checkpoint:mappedCheckpoint,coordinates:resolveDaiCoordinates,timeoutMs:10000});
const mappedRecovery=createPlaybackRecovery(sourcePlayer,{coordinates:resolveDaiCoordinates,timeoutMs:10000,maxRecoveries:1,shouldRecover:error=>error.fatal===true});
mappedRecovery.cancel();
daiChapterNavigation.destroy();
const resolveStitchedCoordinates:VideoContentCoordinatesResolver=revision=>revision===stitchedCoordinates.sourceRevision?stitchedCoordinates:null;
const mappedHistory=createVideoHistory(sourcePlayer,serial,{key:'content:series',storage:localStorage,coordinates:resolveStitchedCoordinates});
const mappedResume=createVideoResume(sourcePlayer,{key:'content:movie',storage:localStorage,coordinates:resolveStitchedCoordinates});
const mappedSegments=createSegmentSkip(sourcePlayer,segmentIndex,{coordinates:resolveStitchedCoordinates});
const mappedChapters=createChapterNavigation(sourcePlayer,chapterIndex,{coordinates:resolveStitchedCoordinates});
const preloadCoordinates=createStitchedContentCoordinates(streamManager.player,stitchedTimeline);
const mappedPreload=createPlaylistPreload(streamManager,streamPlaylist,{leadSeconds:10,coordinates:revision=>revision===preloadCoordinates.sourceRevision?preloadCoordinates:null,shouldPrepare:context=>context.remainingSeconds<=10});
const removeMappedPreload=streamManager.player.use(mappedPreload.plugin);mappedPreload.refresh();await mappedPreload.cancel();removeMappedPreload();streamPlaylist.destroy();await streamManager.destroy();
await mappedHistory.save();await mappedResume.restore();await mappedSegments.getCandidate();await mappedChapters.seek(12);
mappedSegments.destroy();mappedChapters.destroy();
