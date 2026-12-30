# Video

A framework-independent JavaScript video controller with a provider contract for integrating playback engines. Adapters cover native HTML video, HLS.js, Shaka Player (DASH/DRM), initialized YouTube and Vimeo players, and active Google Cast sessions. Optional modules provide a native control view, playlists, live navigation, chapters, thumbnails, resume positions, remote playback and analytics. The npm release is not yet available.

[Player demo](https://shelamkoff.github.io/video/) · [Series and ads demo](https://shelamkoff.github.io/video/extensions.html) — the root `index.html` also works from an ordinary static web server.

## Usage from the source checkout

Use a native video element with its browser controls:

```html
<video id="video" controls playsinline src="/media/example.mp4"></video>
<script type="module">
  import { createVideoPlayer } from './src/index.js';
  import { createNativeProvider } from './src/native.js';

  const video = document.querySelector('#video');
  const player = createVideoPlayer(createNativeProvider(video));
  player.subscribe(async () => console.log(await player.getState()));
  // Call player.destroy() when the surrounding view is removed.
</script>
```

For external providers, wrap an already initialized [YouTube IFrame API](https://developers.google.com/youtube/iframe_api_reference) or [Vimeo Player SDK](https://github.com/vimeo/player.js) instance:

```js
import { createVideoPlayer } from './src/index.js';
import { createYouTubeProvider } from './src/youtube.js';
import { createVimeoProvider } from './src/vimeo.js';

// youtubeSdk and vimeoSdk are existing ready SDK instances.
const youtube = createVideoPlayer(createYouTubeProvider(youtubeSdk));
const vimeo = createVideoPlayer(createVimeoProvider(vimeoSdk));
```

The YouTube adapter polls observed state only while subscribed (250 ms by default; configure `pollInterval` from 100 to 60000 ms). A retired polling interval cannot deliver observations to a replacement subscription lifetime. Accepted managed cue requests also invalidate any pending polling observation or remaining delivery from the previous source. After a managed cue request, adapters exposing the documented `getVideoUrl()` suppress observations and rate choices until the requested video identity is observed. Cue confirmation accepts the same YouTube links as `resolveVideoSource()`, including mobile Shorts and privacy-enhanced embed URLs. Identity confirmation and synchronous state/rate reads belong to the initiating accepted cue; a newer managed cue discards obsolete results and lookup failures. Current read failures still propagate. This is not a guarantee of media readiness. If the SDK does not expose identity, the adapter cannot distinguish delayed observations of the previous video. Direct external source changes during a managed cue are outside this guard; issue a new managed cue to replace it. YouTube volume commands use whole percentages. Missing or invalid volume readings remain `null`. Seeking status is unknown. The duration of a live video may represent elapsed stream time. Keep YouTube's native player visible and do not obscure it.

The native and Vimeo adapters subscribe to media events. Vimeo reads several SDK properties asynchronously, so its snapshots are not atomic. Buffered and seekable ranges accept both SDK object ranges and numeric tuple arrays, then use the controller's normalized time-range contract. Buffering is unknown before the first observation and after the last unsubscription. Events replayed during listener registration update buffering only if registration succeeds and the event is still current. Vimeo reports `loading: true` until every admitted SDK load settles. The controller's overlapping-load barrier remains unchanged.

Vimeo selects audio tracks by language and kind when the SDK supports it. Choices with the same language and kind are merged. A newer validated selection supersedes pending lookups of the same track type. Turning off subtitles also cancels a pending subtitle selection. Loading another source or destroying the player invalidates outstanding track lookups, including late failures. Commands already sent to Vimeo keep their original result, even after teardown.

If you use the native, HLS.js, Shaka or Vimeo adapter directly, call `provider.destroy?.()` to remove its state and error listeners and prevent new requests. The application can reuse the same media element or SDK instance with a fresh adapter. When using a controller, `player.destroy()` handles this for you.

Native, HLS.js and Shaka stop an unfinished track or quality change if a callback closes the player or loads another source. For example, closing the player during a subtitle switch prevents a follow-up command to show subtitles. Changes the browser or SDK already accepted stay in effect.

Native fullscreen can target a containing element via `createNativeProvider(video, { fullscreenTarget })`. The target must belong to the same document. For a fullscreen target in a Shadow DOM tree, the adapter observes and exits fullscreen through that target’s own tree, rather than the retargeted document host. Picture-in-picture ownership likewise follows the video’s own tree, independently of the fullscreen target. Native exit operations do nothing when another element owns the respective display mode. Call display-entry operations in response to a user gesture; browser restrictions still apply. YouTube display modes, manual quality and caption selection remain under its native controls. The API does not provide supported manual quality selection for YouTube.

All three adapters borrow their media element or SDK instance. Destroying the controller removes its subscriptions, but does not stop or remove the borrowed player. The caller manages SDK initialization, autoplay policy, source selection, and SDK destruction.

A custom `VideoProvider` may implement the [public contract](types/index.d.ts). The player owns the supplied adapter; do not share one adapter between controllers.

### HLS

For adaptive HLS playback, initialize [HLS.js](https://github.com/video-dev/hls.js) separately and connect it to your video element. Native HLS support can also be used with the native adapter.

```js
import Hls from 'hls.js';
import { createVideoPlayer } from './src/index.js';
import { createHlsProvider } from './src/hls.js';
import { createNativeProvider } from './src/native.js';

// In a bundler-based app with hls.js installed, use an existing <video>.
const video = document.querySelector('video');
const source = '/media/stream.m3u8';
let player;
let engine;
if (Hls.isSupported()) {
  engine = new Hls();
  engine.attachMedia(video);
  engine.loadSource(source);
  player = createVideoPlayer(createHlsProvider(video, engine));
} else if (video.canPlayType('application/vnd.apple.mpegurl')) {
  video.src = source;
  player = createVideoPlayer(createNativeProvider(video));
} else {
  throw new Error('HLS is not supported');
}
// On teardown: player.destroy(); engine?.destroy();
```

HLS quality selection supports `auto` and ids returned by `getQualities()`. Changes request the next level rather than forcing an immediate buffer flush. The active flag represents the selected mode or level, not proof that the corresponding frames are already rendering. The adapter borrows the HLS engine; initialize, recover and destroy it yourself.

### DASH and encrypted streams

Attach an initialized [Shaka Player](https://shaka-project.github.io/shaka-player/docs/api/tutorial-basic-usage.html) to the same native video element, then wrap it with `createShakaProvider(video, engine, options?)` from `@shelamkoff/video/shaka`. Use `player.loadSource({ kind: 'shaka', src: '/stream.mpd' })` for DASH (Shaka also supports HLS). Configure license servers and authentication on the Shaka engine before loading protected streams using its [DRM configuration](https://shaka-project.github.io/shaka-player/docs/api/tutorial-drm-config.html). The adapter does not implement a DRM system or hold license credentials. Browser CDM, content and license-server compatibility still determine playback.

Quality choices preserve the selected audio stream when its id is available. Explicitly video-only variants (null audio id, codec and MIME type) can switch between their available resolutions; an unknown audio identity, including muxed variants with audio but no audio id, conservatively limits manual choices to the current variant. Manual selection disables ABR, and `auto` re-enables it. Subtitles are controlled through Shaka, not native text tracks. The caller owns attachment, DRM/network configuration, recovery and engine destruction. The adapter does not destroy the engine.

## Open a source by URL

```js
import Hls from 'hls.js';
import { openVideoSource, createHlsSourceFactory } from '@shelamkoff/video/browser';

const session = await openVideoSource('/stream.m3u8', {
  video: document.querySelector('video'),
  factories: { hls: createHlsSourceFactory(Hls) }
});
await session.player.play();
// await session.destroy();
```

`resolveVideoSource(input, {baseURL}?)` recognizes YouTube video URLs, Vimeo video URLs, HLS manifests and DASH manifests; other media URLs use the native provider. Explicit descriptors override guessing. No network request or SDK download is performed during resolution. You can provide source factories by kind to `openVideoSource`; `createHlsSourceFactory` and `createShakaSourceFactory` own and initialize the supplied SDK constructors. Native playback works without a factory, including native HLS where advertised. The native HLS fallback continues accepting HLS source descriptors for subsequent loads. For YouTube/Vimeo, use the built-in embed factories below or register a custom factory that returns `{provider, dispose?, initialSourceAccepted?}`. Set `initialSourceAccepted: true` only if the factory has already accepted the exact initial `context.source`; the controller adopts it with source revision zero. Otherwise opening invokes `loadSource()` once. `session.source` is the immutable initial descriptor, not a live source observation. The opening promise resolves after the provider accepts the load (not necessarily after buffering); the session owns its controller and factory cleanup. `session.destroy()` is idempotent, destroys its controller synchronously before returning, and awaits engine cleanup. The media element remains reserved until asynchronous cleanup settles. Cleanup callbacks must not await the closing promise of their own session. Destruction refused by the controller during plugin setup leaves the session and its reservation intact; retry after setup. Optional abort signals are cooperative for custom factories and application configuration callbacks. The owned Shaka factory interrupts its initial attach/load wait on abort and performs terminal SDK disposal before releasing the media element. A late SDK rejection is observed; an engine whose destruction never settles still retains its reservation. An opening signal does not cancel later source commands after a session is opened. Factories must release any resources they allocate before rejecting. When `video` is supplied, opening reserves that element until session destruction finishes (or opening cleanup completes); overlapping opens reject with `VideoSourceInUseError`. After a failed cleanup the reservation is released, but the caller must ensure the media element is safe to reuse. Manually created providers and embed containers without `video` are outside this reservation.

### Switch providers without replacing the public player

```js
import { createVideoSessionManager, createBrowserSessionOpener } from '@shelamkoff/video/session';
import { createHlsSourceFactory } from '@shelamkoff/video/browser';

const manager = createVideoSessionManager({
  openSource: createBrowserSessionOpener(container, {
    createFactories: () => ({ hls: createHlsSourceFactory(Hls) })
  })
});
const player = manager.player;
await manager.open('/film.mp4');
await player.loadSource({kind: 'hls', src: '/stream.m3u8'});
// Plugins and subscriptions installed on player survive the switch.
await manager.destroy();
```

The manager owns replaceable sessions and one stable controller. It waits for old session disposal before opening a replacement, including when the kind is unchanged. Current capabilities reflect the active provider; read them again after switching. Pending source commands are rejected by the normal controller barriers; outstanding routed mutations also prevent a switch. Failed initialization leaves no committed source; failed old-session disposal requires a new manager. No automatic rollback or playback transfer is implied. The browser opener creates and removes its own surface/video, and uses the existing factories. For embeds, create the official YouTube/Vimeo factory with the callback's `surface` as its container; never obscure embed controls. A custom opener must return an exclusively owned session whose destruction stops playback. A native custom view must be remounted for each new media surface; it is not automatically moved between engines. Use the async manager destruction API to await SDK release.

### Prepare the next video

```js
const opener = createBrowserSessionOpener(container);
const manager = createVideoSessionManager({openSource: opener, prepareSource: opener.prepare});
await manager.open('/first.mp4');
await manager.prepare('/next.mp4'); // Optional speculative preload.
await manager.open('/next.mp4');    // Reuses the exact prepared session.
```

Preparation reserves one independent hidden video and never changes the active source revision or starts playback. The matching load adopts that video; another load or `clearPrepared()` aborts and releases it. The optional `preparationId` identifies the exact reservation; `clearPrepared(id)` is a no-op if a different reservation has replaced it. Native browser preload is advisory, not a buffer-readiness guarantee. The host chooses whether and when to prepare the next playlist item. By default the built-in browser preparer accepts native sources. Explicitly pass `prepareKinds: ['native', 'hls', 'shaka']` to enable independent streaming engines, with the appropriate factories. The factory context's `prepared` flag lets the host choose speculative buffer/network settings. Optional `verifyPrepared(session, signal)` can wait for metadata or a host-defined readiness criterion. A known fatal failure before activation, including a synchronous fatal observation during the browser preparer’s error-subscription handoff, causes disposal and ordinary opening; cleanup failure prevents another open. Custom preparers retain the explicit pre-activation unavailability contract. No hidden YouTube/Vimeo embeds are prepared. Buffer targets are advisory, not a byte budget; the host controls eligibility and resource policy. Destroy the manager to release both active and prepared resources.

### Automatically prepare the next playlist item

```js
import { createPlaylistPreload } from '@shelamkoff/video/plugins/preload';

const preload = createPlaylistPreload(manager, series, {
  leadSeconds: 15,
  shouldPrepare: ({ next }) => next.source.kind === 'native' || next.source.kind === 'hls',
  blocked: () => ads.getState().busy
});
const removePreload = manager.player.use(preload.plugin);
```

The optional plugin requests one preparation near the end of confirmed playing VOD. The application supplies the lead time and explicit network/eligibility policy. Use it with a manager configured to prepare the chosen kinds. It never advances the playlist or starts video/ads; the normal navigation command adopts the prepared source. Call `refresh()` when external policy changes, or `cancel()` to discard the slot and suppress further attempts for this media revision. During installation, exclusively delegate the preparation slot to this plugin; do not interleave manual preparations. Uninstall initiates cleanup; await `manager.clearPrepared()` after removal or destroy the manager to await release.

### Retry and fallback while opening a source

```js
import { createRecoveringSessionOpener, waitForVideoReady } from '@shelamkoff/video/recovery';

const openSource = createRecoveringSessionOpener(opener, {
  plan: source => [
    {source},
    {source, delayMs: 1000},
    {source: {kind: 'native', src: '/equivalent-backup.mp4'}}
  ],
  shouldRetry: error => isTransientPlaybackError(error),
  async verify(session, signal) {
    await waitForVideoReady(session.player, {signal, timeoutMs: 10000});
  }
});
const manager = createVideoSessionManager({openSource});
```

The application supplies the finite plan, error policy and equivalent authorized sources. Failed attempts are disposed before retry. Cancellation and uncertain resource cleanup never trigger fallback. `manager.source` remains the logical source and `manager.resolvedSource` identifies the concrete transport. The optional readiness helper verifies positive duration or confirmed live metadata, not decoded frames. It has a bounded timeout and detaches its observers. Opening does not start playback. For a managed Shaka VOD load, native seekable ranges are withheld until initial media data readiness is observed after SDK load acceptance: Shaka startup positioning can overwrite an earlier seek even when duration is known. Metadata-only readiness and the SDK load acknowledgement stay unchanged; a position-specific readiness request still uses its bounded timeout. Once initial readiness is observed it is not withdrawn solely because a later seek buffers. Borrowed host-loaded media and confirmed SDK live seek ranges are unchanged.

### Recover the current playback

```js
import { capturePlaybackCheckpoint, recoverVideoPlayback } from '@shelamkoff/video/recovery';

// Keep a checkpoint from the current playable media generation.
const checkpoint = await capturePlaybackCheckpoint(player);
if (checkpoint) {
  // Invoke after a host-classified recoverable failure.
  await recoverVideoPlayback(player, {
    checkpoint, playlist: series, timeoutMs: 10000,
    blocked: () => ads.getState().busy || countdown.getState().phase === 'waiting',
    resume: () => ads.play()
  });
}
```

`reloadSource()` reopens a previously accepted logical source; `playlist.reload()` retains the current item and updates its source binding. The technical media revision advances while the logical content revision and consumed ad breaks remain unchanged. Recovery restores a known positive position only within the new seekable VOD range, resumes only previously playing content, and discards stale work after a source change. Use a recovering opener for bounded retry/fallback during the reload. For opt-in automatic error recovery, install the separate controller below.

For stitched VOD, capture with `capturePlaybackCheckpoint(player, {coordinates})` and pass the same resolver to `recoverVideoPlayback` or `createPlaybackRecovery`. Content checkpoints are tagged and cannot be restored as raw media positions. The resolver must provide the replacement session's own mapping after reload; missing metadata or unavailable seek destinations never trigger a raw seek or a restart from zero. Recovery waits for confirmed content, and may time out if the new session requires playback of an initial ad before mapping is available. The host owns that advertising/recovery decision.

### Automatic runtime recovery

```js
import { createPlaybackRecovery } from '@shelamkoff/video/recovery';

const recovery = createPlaybackRecovery(player, {
  playlist: series,
  timeoutMs: 10000,
  maxRecoveries: 2,
  shouldRecover: error => error.fatal === true && isTransientPlaybackError(error),
  blocked: () => ads.getState().busy || countdown.getState().phase === 'waiting',
  resume: () => ads.play()
});
const uninstall = player.use(recovery.plugin);
// Render recovery.getState().busy; recovery.cancel() cancels follow-up work.
```

The optional plugin captures the last usable playback checkpoint, coalesces error bursts, and bounds recovery admissions per logical content generation. It never classifies provider errors itself. Cancel or uninstall to prevent late seek/resume; previously accepted source commands are not undone. Keep user commands gated during recovery and exclude ad/countdown ownership through the host predicate. A failed recovery does not recursively retry: the opener's finite plan owns retries.

## YouTube and Vimeo embeds

```js
import { openVideoSource } from '@shelamkoff/video/browser';
import { createYouTubeSourceFactory, createVimeoSourceFactory } from '@shelamkoff/video/embeds';

// YT.Player and Vimeo.Player are official SDK constructors already loaded by the application.
const factories = {
  youtube: createYouTubeSourceFactory(YT.Player, {container}),
  vimeo: createVimeoSourceFactory(Vimeo.Player, {container})
};
const session = await openVideoSource(videoURL, {factories});
await session.destroy();
```

The factories create and own only their own embed wrapper, wait for SDK readiness, and clean it up on failure or session destruction. The constructor receives the initial video, which is adopted without a redundant `cueVideoById()` or `loadVideo()` call. SDK readiness is not proof of initial media readiness; errors during initialization reject opening, while later playback errors are separate observations. The default readiness timeout is 15 seconds (configurable via `timeoutMs`); abort signals also stop the readiness wait. YouTube retains its official controls and requires a viewport of at least 200 × 200 pixels; use a larger viewport for controls. Do not mount the native overlay on embedded providers. The app supplies the already-loaded SDK constructors and is responsible for consent, script loading and the surrounding layout. Before readiness, a YouTube SDK error rejects opening with an `Error` carrying `provider`, `code` (a string) and `fatal`. After readiness, use `session.player.subscribeErrors()` to observe playback failures. Codes 101 and 150 indicate that the provider refused embedded playback. The code alone does not establish why.

## Change the source

Use `player.loadSource({kind, src})` with the adapter already attached to the player:

| Adapter | `kind` | `src` |
| --- | --- | --- |
| HTML video | `native` | Relative or HTTP(S)/blob URL |
| HLS.js | `hls` | Relative or HTTP(S) manifest URL |
| Shaka | `shaka` | Relative or HTTP(S) manifest URL |
| YouTube | `youtube` | Video id |
| Vimeo | `vimeo` | Numeric id as a string, or full Vimeo HTTPS URL including the unlisted hash if required |

The promise confirms the provider's source request; native/HLS/YouTube may still be loading or cueing. During a managed native source change, observations and time ranges from the previous resource are suppressed until the selected resource has metadata (or a terminal load failure is reported). Vimeo and Shaka wait for their SDK load promises. Loading does not request playback, but underlying autoplay configuration may apply. Check `capabilities.source`; older/custom SDKs without source loading reject as unsupported. A second load while the first is pending rejects with `SourceLoadInProgressError`. While a load command is pending, new source-scoped mutations (`play`, `seek`, `goLive`, rate, quality and track selection) reject with the same error. A new load also rejects with `SourceCommandInProgressError` if any of these mutations are still awaiting their provider result; `operations` lists the pending operation names. The caller must wait for them, or destroy/reopen a stalled session. Pause, volume, mute and display controls remain available during source loading. This is a command barrier, not a guarantee of decoder readiness or cancellation of already accepted SDK actions. A rejection may leave the provider partially changed. Switch within the existing adapter; switching between different provider kinds requires a different adapter. Source ownership and network readiness remain with the provider. `sourceLoading` indicates an outstanding source command, not media readiness. While a source command is pending, `getState()` reports loading with unknown media observations; source-scoped timeline, rate, quality and track queries return empty lists without querying the previous source. Existing provider capabilities still apply. A source-scoped read that settles after its source revision changes or the player is destroyed returns an unknown state or empty observations instead of obsolete data or errors. While a replacement command is pending, the unknown state reports loading. Current provider errors and malformed current observations still reject. The controller invalidates state at the start and settlement of accepted source commands, even on failure or with a silent SDK; listeners can receive additional provider notifications.

## Playlists

```js
import { createVideoPlaylist } from './src/playlist.js';

const playlist = createVideoPlaylist(player, [
  { id: 'one', title: 'First', source: { kind: 'native', src: '/first.mp4' } },
  { id: 'two', title: 'Second', source: { kind: 'native', src: '/second.mp4' } }
], { repeat: true });
await playlist.select(0);
await playlist.next({ play: true });
// On teardown: playlist.destroy(); player.destroy();
```

The demo uses the playlist and the optional auto-advance plugin. The playlist borrows a source-capable player and serializes its navigation commands (up to 32 waiting requests). Items and snapshots are immutable. By default no item is selected; `initialIndex` adopts a source the caller already loaded. `repeat` wraps navigation, and `select(index)`, `next()`, `previous()` return snapshots after acceptance of the source and optional playback request. A boundary or reselect is a no-op (reselect can still request play while its source binding is current). Follow-up playback is suppressed if another source replaces the accepted selection before the play request. `subscribe(listener)` delivers changed selection/pending snapshots; returns an unsubscriber; observer exceptions are sent to `onListenerError` (defaults to console.error). `getState()` reads the current snapshot including `currentIndex`, `pendingIndex`, `current`, `canNext`, `canPrevious`, and `revision`. Pass `expectedRevision` in navigation options to make a queued command a no-op if another source load has begun in the meantime. An optional navigation `signal` prevents an aborted command from loading when it reaches the queue head or after a pending-selection notification; cancellation after accepted loading preserves the selection but suppresses follow-up play. An aborted reload rejects with `PlaylistReloadConflictError`. Auto-advance, coordinated ad completion and recovery forward their cancellation to this boundary. An optional synchronous `canLoad` policy is evaluated after the pending-selection notification, immediately before loading. Recovery uses it to recheck host ownership (for example an active ad) when a queued reload actually reaches admission. A source load rejected before admission preserves the confirmed selection; a provider load rejected after admission clears the uncertain selection. Rejected playback does not undo an accepted source. Autoplay and user activation restrictions remain in effect. Do not issue direct source loads while the playlist owns selection. `destroy()` rejects active/queued navigation waits and prevents late notifications or follow-up playback, but does not cancel an already accepted provider load or destroy the player. For optional auto-advance, install `createAutoAdvancePlugin(playlist, { play: true, onError })` from `@shelamkoff/video/plugins/auto-advance` (or `./src/plugins/auto-advance.js` in a checkout) with `player.use(...)`. The plugin observes end transitions only after seeing a non-ended, non-loading, non-seeking observation which is not explicitly paused. Confirmed live streams do not advance. An ended observation while seeking neither advances the playlist nor consumes the armed end transition; wait for a settled end observation. A newer notification during an asynchronous end-state read requires a fresh end observation before advancing, so replaying the same item does not skip it. Stale asynchronous reads from previous selections are detached, so even a pending SDK promise cannot block observations of a new selection. It advances once per observed end, respects playlist wrapping, and does not retry failed playback automatically. The provider must report end state reliably; source acceptance itself does not prove readiness. Uninstall it before destroying its playlist.


## Media collections and series

Use `createVideoCollection(player, {id, groups})` from `@shelamkoff/video/collection` for ordered groups of playable items. A collection owns an internal playlist and exposes the same serialized navigation API, plus `selectGroup(id)` and `selectItem(id)`. Empty groups are visible in metadata but skipped during sequential navigation. When a queued group (or season) selection is processed, it retains the then-current committed item if it belongs to that group; otherwise it selects the first item.

```js
import { createVideoSeries } from '@shelamkoff/video/series';

const series = createVideoSeries(player, {
  id: 'show',
  seasons: [
    { id: 's1', number: 1, episodes: [
      { id: 's1e1', number: 1, title: 'Pilot',
        source: { kind: 'native', src: '/s1e1.mp4' } }
    ] },
    { id: 's2', number: 2, episodes: [
      { id: 's2e1', number: 1,
        source: { kind: 'native', src: '/s2e1.mp4' } }
    ] }
  ]
});
await series.selectSeason('s1');
await series.nextEpisode({ play: true });
series.destroy();
```

Season and episode order follows input order; IDs are unique, season numbers are unique, and episode numbers are unique within each season. Season zero may represent specials. State includes immutable catalog, current and pending season/episode, and the flat playlist revision. `initialItemId` adopts a source already loaded. Existing auto-advance accepts either collection or series. Both borrow the player and require compatible source kinds. Mount native group/item selectors with `mountCollectionSelector(container, series, {groupLabel: 'Season', itemLabel: 'Episode'})` from `@shelamkoff/video/collection-view`. The optional `onSelected` callback runs after a user-initiated selection is accepted; it does not automatically start playback. The controlled selectors are independent of any embedding form; a native form reset does not change catalog selection or its displayed values. Import `styles.css` for the scoped selector styles. Call `selector.destroy()` before destroying its catalog. Catalog updates, multiple providers per item and remote progress storage are not part of this initial API.


## Advertising

```js
import { createAdController } from '@shelamkoff/video/ads';

const ads = createAdController(player, {
  providers: [myAdProvider, backupAdProvider],
  schedule: [
    { id: 'before', position: 'pre' },
    { id: 'intermission', position: 120 },
    { id: 'after', position: 'post' }
  ]
});
const removeAds = player.use(ads.plugin);
await ads.play(); // Route content start here instead of player.play().
```

Providers implement `playBreak({ break, sourceRevision, signal, markStarted })` and return `completed`, `skipped`, or `no-fill`. Call `markStarted()` before playback/impression; stop if it returns false. Registration order is the waterfall; failure or no-fill before a start may fall back, but a started ad never falls back to another provider. A provider owns its ad media/SDK, tracking, UI, abort handling and per-break cleanup. Settle only once playback has stopped. An optional `skip(context)` method acknowledges a skip request; eligibility belongs to the provider. `runBreak(id)` explicitly runs a scheduled break. `getState()`, `subscribe()`, `onEvent` and `onError` expose ad-specific observations. Each `break-start` is paired with one `break-end` after the provider settles. A cancelled break emits its original source revision and `result: "cancelled"`, including after removal or source replacement; this is a terminal observation, not an impression or authorization to resume playback.

The plugin schedules mid-rolls for observed playing VOD at or beyond their time markers and post-rolls after an observed playback-to-end transition; it does not schedule mid/post-roll for confirmed live streams. Each break is attempted at most once per logical content revision. For distinct episode schedules, pass a synchronous `schedule: ({ contentRevision }) => preparedPlan.schedule` resolver. Prepare the plan before starting content; the resolver is validated and cached for that logical generation, including transport reloads. Invalid or missing schedules reject explicit playback rather than silently bypassing ads. Source changes and removal abort active ads; a stalled provider retains the reservation until it settles. Late aggregate failures, including failed provider cleanup, are reported with the original break and source context even after cancellation. Ordinary cancellation does not trigger a fallback or restart content. An explicit play or manual break supersedes earlier pending state observations; new observations resume after the operation settles. A newer same-source notification also supersedes an unfinished automatic admission: an older playing observation can establish that playback occurred, but cannot start a break or announce completion. Automatic scheduling reevaluates the latest observation after settlement. Mid-roll resumes only previously playing content, post-roll does not resume. Route content starts through `ads.play()`, or pass `onPlay: () => ads.play()` to the native view. Direct player commands do not enforce this routing. Do not issue raw content play/seek commands during an ad or install a separate auto-advance observer alongside advertising. Remove the plugin before destroying its external ad container. The controller cannot be reinstalled after removal.

Use `createLinearAdProvider(adVideo, {resolveAds})` from `@shelamkoff/video/ads/linear` for direct ad clips. The resolver returns an ordered array of `{src, skippableAfter?}` or an empty array for no-fill. The provider plays clips on a dedicated, initially empty, non-looping video element (not the content video), supports per-clip skipping and clears its own media and listeners before settling. The application owns the ad element's layout, user activation and ad authorization. A clip that starts but fails is not replayed through another provider. A break returns skipped if at least one clip was skipped.

For coordinated episode advancement, use `createAdPlaylistCompletion(player, series, () => ads.play())` from `@shelamkoff/video/ads/playlist` as `onContentEnded` in the ad controller options. The handler runs after all post-roll requests have settled, including no-fill and provider failure. It selects the next item without starting it and invokes the ad-aware play command only if the expected source and selection revisions still match. This works with flat playlists, collections and series. Do not install the independent auto-advance plugin at the same time. The app must uninstall the advertising controller before destroying the catalog. Direct source changes invalidate old end callbacks; custom completion callbacks receive a scoped abort signal.

### Google IMA (linear VAST)

```js
import { createImaAdProvider } from '@shelamkoff/video/ads/ima';

// The application owns the official SDK, an initialized AdDisplayContainer,
// a dedicated AdsLoader, and consent/request settings.
const imaProvider = createImaAdProvider(google.ima, adsLoader, {
  createRequest: () => {
    const request = new google.ima.AdsRequest();
    request.adTagUrl = authorizedVastTag;
    request.linearAdSlotWidth = 640;
    request.linearAdSlotHeight = 360;
    return request;
  },
  getSize: () => ({width: 640, height: 360})
});
```

Initialize IMA's display container directly in a user gesture and keep its SDK-rendered UI visible. Use a dedicated ad container/playback surface, not the content video as the custom ad element. Pass `imaProvider` among the controller's providers. The adapter borrows one exclusive reusable loader, creates an owned manager per matched request, and settles after the SDK's terminal event and cleanup. It supports unscheduled linear VAST responses/ad pods only; VMAP/ad rules, DAI and non-linear overlays require other modes. The official SDK owns its skip button, clicks and tracking. A start reservation is not an impression. Explicit loader no-fill may fall back; a request that reaches SDK start cannot fall back. Cancellation during a pending load waits for the correlated SDK response, then cleans it up without starting. Use the SDK's actual network tests to validate any production integration.

No SDK, standalone VAST parser, consent collection, verified tracking or server-side insertion is bundled. Only advertise content you are authorized to monetize; YouTube's ads remain under the official player.

## Live and DVR

`getState().live` distinguishes confirmed live content from known VOD (`false`) and unknown status (`null`). It is independent of numeric duration. HLS uses playlist details, Shaka uses its live classification, Cast uses the receiver stream type, and native playback recognizes unbounded duration. YouTube does not provide a reliable live flag through the IFrame API, so finite elapsed duration is not treated as proof of VOD. `goLive()` requests the provider's current live target when `capabilities.goLive` is true; it rejects for unavailable or non-live streams. HLS uses the SDK's live sync position, Shaka delegates to `goToLive` (or its seek range), and native playback seeks to its latest available range end. The view displays LIVE and limits DVR seeking to the latest available range instead of assuming a zero-based timeline. The resume plugin refuses confirmed live content; when classification is unknown, the application must use it only for known VOD.

## Resume position

```js
import { createVideoResume } from './src/resume.js';

// After loading a VOD source and waiting for metadata/seekable ranges:
const resume = createVideoResume(player, { key: 'movie-42', storage: localStorage });
await resume.restore();
const stopSaving = player.use(resume.plugin);
// Stop saving before changing sources, then create a new resume session.
```

The optional plugin saves on playback observations at position changes of at least `intervalSeconds` (5 seconds by default), pause or end. Crossing `endThreshold` in either direction bypasses the interval so the plugin clears near-end positions immediately and saves a valid position when the viewer seeks back. By default, valid positions start at 5 seconds and exclude the last 10 seconds. `save()` and `restore()` return the saved/requested time or null; `clear()` removes only this key. Restore is explicit, never automatically rewinds an active viewer, and checks finite duration and available seek ranges. Storage is an injected synchronous Web Storage-like object; failures propagate from explicit operations and go to `onError` during auto-save. A session is tied to `player.sourceRevision`, which advances when a source command begins, including failed provider loads. Pending saves cannot overwrite a more recent committed save, recreate a cleared key, or write after player destruction. Clear and newer restore requests invalidate older pending restores before seeking; accepted seeks cannot be cancelled. Loading observations are not persisted. Direct changes to borrowed video/SDK sources are outside this guard: uninstall before such changes. This is VOD-only and not a cross-device sync service.


## Watch history

```js
import { createVideoHistory } from '@shelamkoff/video/history';

const history = createVideoHistory(player, series, {
  key: 'profile-42:series-7',
  storage: localStorage,
  blocked: () => ads.getState().busy
});
const removeHistory = player.use(history.plugin);
const next = history.getContinueItem();
if (next) await series.selectEpisode(next.id);
// After the chosen media's metadata and seek ranges are ready, before play:
await history.restore();
await ads.play();
```

History records independent positions, duration, observed completion and update time for each item in a playlist, collection or series. The application supplies a unique catalog/viewing-profile namespace and synchronous storage; there is no remote tracking. Records are immutable and newest-first; completed items remain completed until cleared. `getContinueItem()` selects the most recent unfinished item, or the next unfinished item after the latest completed item (no wrapping). The plugin saves observed playback at media-time intervals, on pause and on end, but never attributes a raw source change to an old selection. Explicit `save()` and `restore()` require an installed plugin and a matching accepted source revision. Restore never starts playback. Use `blocked` to suppress observations during ads, and call `await history.save()` from the ad completion callback before advancing the playlist, so completed episodes are recorded even when ad playback suppresses observation. Remove the plugin before destroying the playlist. Clearing an episode invalidates its pending writes. Later playback observations may save again. Existing single-video resume keys remain independent.

For both resume and history, a synchronous storage adapter may call `clear()` for the same key inside `setItem()`. The controller immediately hides that position, finishes the storage call and removes the key before the save settles. The cancelled save returns `null`. History reports the successful removal once. If both storage operations fail, the save reports both errors in an `AggregateError`.


## Intro, recap and credits

```js
import { createVideoSegments, createSegmentSkip } from '@shelamkoff/video/segments';

const segments = createVideoSegments([
  { id: 'intro', kind: 'intro', start: 5, end: 65, label: 'Skip intro' }
]);
// A series episode may instead supply its own segments in its metadata.
const skip = createSegmentSkip(player, segments, {
  blocked: () => ads.getState().busy
});
const candidate = await skip.getCandidate();
// On an explicit user action:
if (candidate) await skip.skip(candidate.id);
skip.destroy();
```

Segments have unique IDs, extensible kinds and finite non-overlapping half-open intervals in media seconds. The session belongs to one source revision; recreate it after a source change. It rechecks current media state and seekability before issuing a seek, rejects obsolete observations and does not start playback or advance the playlist. Confirmed live, loading, ended, seeking and host-blocked states have no candidate. Series episodes accept optional `segments` metadata and expose the normalized index as `currentEpisode.segments`.

## Image previews

```js
import { parseVideoThumbnails } from '@shelamkoff/video/thumbnails';

const response = await fetch('/previews/index.vtt');
if (!response.ok) throw new Error('Thumbnail manifest unavailable');
const thumbnails = parseVideoThumbnails(await response.text(), {baseURL: response.url});
view.setMetadata({title: 'Movie', thumbnails});
```

The parser accepts a WebVTT image-thumbnail subset: a cue with one HTTP(S) image URL or a relative URL, optionally ending in `#xywh=x,y,width,height` (pixel sprite regions). Cues are immutable, non-overlapping, half-open intervals; use `thumbnails.at(seconds)` to look up a frame. Gaps display time only. Malformed input, unsupported schemes/fragments, oversized manifests and overlapping cues reject. The view requests images lazily on pointer hover and uses the sprite region without drawing to canvas. When a thumbnail index is supplied, no second preview video is loaded. Clear thumbnails or pass new metadata when changing media. Serve the VTT and images from trusted origins; fetching the VTT is the application's responsibility.

## Playback analytics

```js
import { createVideoAnalytics } from '@shelamkoff/video/plugins/analytics';

const analytics = createVideoAnalytics(player, { onSnapshot: metrics => console.log(metrics) });
const remove = player.use(analytics.plugin);
const metrics = analytics.getMetrics();
// remove();
```

Metrics contain the current source revision, sampled phase, position, observed playback/loading/buffering intervals, phase transitions and error severity counts. A source change resets metrics and detaches obsolete observations; a pending read from the previous source does not block the new source. The controller supplies an explicit loading observation while the new source command is pending. Durations attribute time to the preceding observed phase and discard observation gaps above `maxGapMs` (default 2000); the optional monotonic `now` clock returns milliseconds. A failed state observation or clock read breaks the timing baseline without inventing a phase transition; the next valid observation starts a new timing interval. These are local, sampled metrics, not exact frame-rendering, QoE, bandwidth or unique viewing-time measurements. No data is sent anywhere by the library. `onSnapshot` receives immutable observations; `onError` handles observation failures. Removing the plugin stops observations and leaves its last metrics readable.

## Remote playback

Use `createRemotePlayback(video)` from `@shelamkoff/video/remote-playback` for the browser's route picker, connection state and availability. It uses the standard Remote Playback API or Safari's AirPlay picker if available. `prompt()` must be called in direct response to user interaction; `subscribe(listener)` monitors only while subscribed and returns an unsubscriber; `destroy()` releases monitoring without disconnecting the borrowed media. An unknown availability (`null`) is not a proof of absence. For Remote Playback and the AirPlay fallback, a subscribed DOM media element restarts availability monitoring when the host removes `disableRemotePlayback`. The AirPlay fallback also respects changes to `x-webkit-airplay="deny"`. The optional button stays hidden while disabled. Browser support and actual receiver compatibility vary.

For the optional view button, install `player.use(createRemotePlaybackPlugin(video, view.slots.trailing))`. The plugin borrows the video and view slot and cleans up its own button and listeners. This is browser-managed routing, not a Google Cast Sender/Receiver SDK integration.

### Google Cast SDK

For a sender application with an already connected [Google Cast session](https://developers.google.com/cast/docs/web_sender/integrate), wrap the borrowed session and official media SDK:

```js
import { createVideoPlayer } from '@shelamkoff/video';
import { createCastProvider } from '@shelamkoff/video/cast';

const session = cast.framework.CastContext.getInstance().getCurrentSession();
if (!session) throw new Error('Select a receiver first');
const player = createVideoPlayer(createCastProvider(session, chrome.cast.media));
await player.loadSource({kind: 'cast', src: 'https://cdn.example/movie.mp4'});
await player.play();
```

The adapter checks the receiver connection and records the numeric `mediaSessionId` when available before building each play, pause or seek request. It checks the target again before sending the command, including whether media is still present when no numeric ID was available. A missing media target, changed media ID or an intervening provider load cancels the unsent request. Commands already sent keep the receiver's acknowledgement or rejection even after disconnect or teardown.

Volume and mute refer to the receiver. The adapter observes estimated media time and receiver state without network status polling. A retired local polling interval cannot deliver observations to a replacement subscription lifetime. Accepted source loads invalidate outstanding observations and remaining delivery from the old polling sample. Unknown values remain null. Source loads accept absolute HTTP(S) media URLs, infer content type from common extensions or use the supplied `contentType(url)` callback, and request autoplay off. The media must be reachable and supported by the receiver. Direct provider load requests remain independently acknowledged: loading stays true until every admitted request settles. The public controller retains its existing source-command barrier. The application still owns SDK loading, receiver discovery/selection, session transfer and termination. Destroying the provider stops local observation and leaves the receiver session running. No automatic transfer from local playback or real-device compatibility is guaranteed.

## Chapters

`createVideoChapters(items)` from `@shelamkoff/video/chapters` returns sorted immutable chapter intervals and `at(seconds)` for a media-time lookup. Each entry has a nonnegative finite `start`, a nonempty `title`, and an optional exclusive `end`. Intervals cannot overlap. Without an explicit end, a chapter extends to the next start. The last chapter can be open-ended, represented by `end: Infinity`. Lookup returns null in gaps. Supply the original entries or the returned `index.items` as `chapters` in the view options or `view.setMetadata({ title, chapters })` to show chapter markers, chapter names in seek previews and a chapter selector. Replacing explicit chapters updates an already visible hover caption at its current preview time, without reloading an unchanged preview resource. The view replaces explicit chapter metadata on each metadata update. When `chapters` is omitted, the view discovers native `<track kind="chapters" src="...vtt">` cues by default. Set `autoChapters: false` to disable discovery, or `chapterLanguage` to select an exact language tag (case-insensitive). An explicit array, including `[]`, takes precedence. The view temporarily enables the selected disabled track in hidden mode; chapter observers share that library-owned mode and restore it only after the last observer releases it, if still hidden. The standalone `chaptersFromCues(cues)` and `observeNativeChapters(video, listener, options?)` APIs expose the same flat chapter index; malformed or overlapping native cues produce an empty index and report an error. The application owns track elements, their URLs and removal on source changes. Extraction directly from arbitrary streaming manifests is not provided.

## Styled controls

```html
<link rel="stylesheet" href="./src/styles.css">
<div id="player"><video controls playsinline src="/media/example.mp4"></video></div>
<script type="module">
  import { createVideoPlayer } from './src/index.js';
  import { createNativeProvider } from './src/native.js';
  import { mountVideoView } from './src/view.js';

  const root = document.querySelector('#player');
  const video = root.querySelector('video');
  const player = createVideoPlayer(createNativeProvider(video, { fullscreenTarget: root }));
  const view = mountVideoView(root, player, {
    video, title: 'Example', subtitle: 'Chapter 1',
    previewSource: video.src
  });
  // On teardown: view.destroy(); player.destroy();
</script>
```

The view borrows the player, root and a direct child native video. State, timeline and display reads are independently coalesced per animation frame, with at most one current read of each kind per media generation. A stalled or rejected auxiliary query cannot block playback state rendering. Timeline and display readers follow capability changes on state notifications, coalesced by frame; dropping a capability detaches its pending observation and clears cached data. The controls, view-owned keyboard shortcut description and available setting rows follow these changes as well. A removed setting capability discards obsolete choices; already admitted commands are not rolled back. The optional error subscription also follows observed capability transitions, detaching obsolete callbacks and using the native error event when no provider error subscription is available. Old pending SDK reads cannot block rendering after source invalidation. The view discards its late result, but cannot cancel a promise owned by an external SDK. Use the same native element for the provider and view. Do not mount over YouTube/Vimeo iframes. Optional `onBack`, `onPrevious`, `onNext` callbacks provide navigation; absent actions are hidden. `hideDelay` is in milliseconds (default 3000; 0 disables auto-hide). Preview frames are loaded on pointer hover from an optional matching progressive video URL; the auxiliary video element is created only on the first frame-preview request. Timestamp, chapter and image-thumbnail previews do not allocate it. `view.setMetadata({ title, subtitle, previewSource })` replaces metadata when the source changes. `view.slots.leading` and `view.slots.trailing` are optional DOM extension points; consumers own anything they mount inside them. View-owned range and settings controls are independent of any embedding form; a native form reset does not change their confirmed or pending values, and consumer-owned slot controls retain their normal form ownership. `view.destroy()` removes only the view and restores native controls, and is idempotent. Cleanup attempts all owned restoration steps even if an individual step throws, then reports any failures as an aggregate error. The root remains reserved until these attempts finish. Call it before destroying the player. Focus the player surface for Space/K (play/pause), M (mute), F (fullscreen) and Left/Right (5-second seek). These shortcuts do not capture keys in nested controls, including when the player root is itself an open shadow host. If the root itself owns a closed shadow tree with consumer controls, the browser hides their original key event targets; the view cannot distinguish those events from a directly focused root. Mount the player on an ordinary element inside that closed tree, or have the consumer stop propagation of its own keyboard events before they reach the player root. The view supplies a fallback group role and accessible name (`accessibleLabel`, default `Video player`) when the application has not supplied them. Settings use a labelled disclosure, close on focus leaving the disclosure or an outside pointer action, and restore focus on Escape, including in open or closed Shadow DOM trees. Focused controls keep the player surface visible while playing. Pending settings reads disable their controls; source changes discard old choices. While settings are open, choices are refreshed at a bounded interval (`settingsRefreshInterval`, 1000 ms by default), with at most one current read per setting. A stalled quality query does not prevent other settings from refreshing. A pending setting command prevents another command for that control and preserves its selection until acknowledgement. Playback-rate acknowledgement is reconciled with a state observation admitted after it, not a cached value or an older in-flight read; a failed observation does not confirm the rate. A newer focused draft remains owned by the user. A pressed volume slider retains its gesture draft; release reconciles any observed conflicting volume without issuing another volume command. The seek slider commits a gesture only for the media where it started; if a source changes during a native range press, late input and release events from that gesture cannot seek the replacement. Fresh pointer and keyboard gestures operate on the new media. Closing settings stops the refresh timer. If a chapter seek fails, the still-current chapter choice returns to the observed chapter (or the chapter placeholder in a gap), so the same destination can be chosen again. A newer chapter choice, media or metadata replacement, or closing the disclosure retires that correction. View-owned accessibility attributes are removed on teardown. On touch devices a single tap reveals controls, while two taps on the same left/right side seek backward/forward by `doubleTapSeek` seconds (default 10; 0 disables double-tap seeking). The center and drag gestures do not seek, even if a drag returns to its starting point before release; native controls remain accessible.

Import `@shelamkoff/video/view` and `@shelamkoff/video/styles.css` when using the package. Override the CSS custom properties (`--vp-color`, `--vp-accent`, `--vp-muted`, `--vp-radius`, `--vp-padding`, `--vp-control-size`, `--vp-scrim`, `--vp-track`, `--vp-buffer`, `--vp-menu-bg`) on the player root to theme the view.

## Plugins

Plugins extend a single player without modifying its provider. Each has a unique nonempty id and synchronous setup; register disposal as resources are acquired.

```js
const remove = player.use({
  id: 'position',
  setup({ player, onCleanup }) {
    const unsubscribe = player.subscribe(() => {
      player.getState().then(state => {
        console.log(state.currentTime);
      }).catch(console.error);
    });
    onCleanup(unsubscribe);
  }
});
// remove(); // Optional; also removed by player.destroy().
```

Setup must return undefined (as enforced by the TypeScript contract). Plugin methods receive the plugin object as their receiver. Duplicate ids reject; failed setup rolls back registered cleanup. Uninstall is idempotent and ids can be reused. Cleanup runs in reverse registration order; player destruction disposes plugins in reverse installation order before releasing remaining subscriptions and its provider. Cleanup failures are aggregated. Installing another plugin or destroying the player during setup is not allowed. Plugins own any asynchronous tasks they start; guard their late results and cancel them during cleanup. Plugin cleanup, provider unsubscription and provider destruction are synchronous contracts. Returned promises are unsupported and reported as cleanup errors; asynchronous SDK disposal belongs in an owning source session. Plugins are trusted application code, not sandboxed extensions.

## Public API

| Operation | Contract |
| --- | --- |
| `getState()` | Fresh immutable snapshot of provider observations; missing or invalid observations are null (infinite live duration is preserved). Includes loading and buffering where available. Command rejections remain separate from asynchronous playback errors. In the native view a confirmed fatal playback error remains visible through unrelated commands; it is cleared by a media generation change or a native playing event. |
| `subscribeErrors(listener)` | Subscribe to normalized asynchronous provider errors (code, message, provider, fatal/null); supported native, HLS.js, Shaka, Vimeo and managed YouTube embeds. Missing error fields receive fallback values; unknown severity is null. Returns unsubscriber. |
| `subscribe(listener)` | State invalidation from the provider and from the start/settlement of accepted source commands, including silent providers. Returns an idempotent unsubscribe function. No initial notification is guaranteed. |
| `play()`, `pause()` | Request playback or pause; a resolved promise means the adapter accepted or completed the request, not that playback has necessarily started. |
| `goLive()` | Request the current provider live target; native, HLS.js and Shaka when a live target is available. |
| `seek(seconds)` | Request a nonnegative finite time in seconds; the provider controls available seek ranges. |
| `setVolume(volume)`, `setMuted(muted)` | Request volume in [0,1] or a boolean mute state. |
| `setPlaybackRate(rate)` | Request a positive finite playback rate; the provider decides supported rates. |
| `capabilities` | Immutable flags indicating optional operations exposed by this adapter, not per-media or browser guarantees. |
| `getPlaybackRates()` | Frozen, sorted, unique positive finite provider-advertised rates; YouTube. |
| `getAudioTracks()`, `setAudioTrack(id)` | Enumerate and select an audio track by id; native when exposed, HLS.js, recent Shaka SDKs, Vimeo when exposed. |
| `getTextTracks()`, `setTextTrack(id)` | Enumerate captions/subtitles and select an id from the current list, or pass null to disable them; native, Vimeo, HLS.js, Shaka. HLS uses manifest subtitles when present and native in-band captions otherwise; switching through a manifest subtitle command or managed source replacement releases its previously selected fallback caption without disabling unrelated host tracks. |
| `getQualities()`, `setQuality(id)` | Enumerate and select provider qualities by id; Vimeo (subject to availability), HLS.js and Shaka. |
| `getTimeline()` | Frozen, sorted, disjoint buffered and seekable time ranges in seconds. Overlapping or touching ranges are merged; invalid ranges reject. Native, HLS.js, Shaka and Vimeo. |
| `getDisplayState()` | Observed fullscreen and picture-in-picture status; unknown values are null. Native-view toggles and the fullscreen shortcut are unavailable until their corresponding state is observed; direct provider commands remain independently available. |
| `requestFullscreen()`, `exitFullscreen()` | Request or exit fullscreen when supported. |
| `requestPictureInPicture()`, `exitPictureInPicture()` | Request or exit picture-in-picture when supported. |
| `use(plugin)` | Synchronously install a plugin and return its uninstaller. |
| `destroy()` | Synchronously unsubscribe and release the adapter; idempotent, including after a cleanup error. |

Choice lists are immutable snapshots in provider order, with unique nonblank opaque ids, string labels/languages and boolean active flags. Malformed choice lists and invalid rates reject rather than expose ambiguous selections; empty labels/languages are permitted. Selection ids are not trimmed or reinterpreted, and `null` disables text tracks. Commands and state reads reject after destruction. Unsupported optional operations reject with `UnsupportedOperationError`; invalid values reject without calling the provider. Provider errors propagate. Apart from the source transition barrier, concurrent requests are not serialized or cancelled by the controller; pending requests may settle after destruction. Subscriptions stop delivering after unsubscription or destruction. Listener failures (including rejected promises) are reported to the optional `createVideoPlayer(provider, {onListenerError})` callback, which defaults to `console.error`; they do not interrupt commands or other subscriptions. Adapter authors must implement independent subscriptions and release their owned resources; the controller does not own borrowed media elements or SDK instances unless the adapter contract says otherwise.

[MIT](LICENSE)


### Next-item countdown

```js
import { createNextItemCountdown } from '@shelamkoff/video/countdown';
import { createAdPlaylistCompletion } from '@shelamkoff/video/ads/playlist';

const countdown = createNextItemCountdown({ delayMs: 5000 });
const onContentEnded = createAdPlaylistCompletion(player, series, () => ads.play(), {
  beforeNext: countdown.wait
});
// Pass onContentEnded to createAdController's options.
// Render countdown.getState() / subscribe(); call cancel() or advance().
```

The optional gate starts after post-roll cleanup and before selecting the next item. Expiry or `advance()` allows continuation; `cancel()` leaves the completed item selected. Replay, admission of a manual advertising break, source changes and removal of the ad controller invalidate the old decision. The controller reserves the new operation before dispatching completion cancellation, preventing reentrant commands from claiming playback. The controller rechecks actual content completion after post-roll cleanup. The helper rechecks the accepted source, playlist selection and current end state before navigation, both with and without a gate. A newer state notification during an asynchronous end-state read requires another current sample; the temporary subscription is released on cancellation or before navigation. The default without a gate remains immediate after that observation. Destroy the countdown when removing its surrounding view; the countdown does not own the player, ads or playlist.


## Viewer preferences

```js
import { createVideoPreferences } from '@shelamkoff/video/preferences';

const preferences = createVideoPreferences({ key: 'profile-42', storage: localStorage });
// After a successful user setting command:
await preferences.capture(player, { fields: ['playbackRate'] });
// Or update explicit semantic preferences:
preferences.update({ text: false, quality: { mode: 'auto' } });
// After another source is ready, before playback:
const result = await preferences.apply(player, { blocked: () => ads.getState().busy });
```

Volume, mute, rate, audio, captions/subtitles and quality are stored independently of watch history. Null leaves a preference unspecified; false for text explicitly disables subtitles. Audio and text use semantic language/label metadata (text also uses kind), not provider track IDs. An empty label allows unique language matching; manual quality requires an unambiguous exact label, automatic quality uses the provider's `auto` choice. Unsupported or unavailable choices are reported without arbitrary substitution. Captures are explicit and cannot overwrite newer edits to the same field. If a synchronous storage adapter reenters the same preferences instance during a write, nested edits are staged in order and flushed before the outer write returns; storage failures propagate to that outer operation. Source changes and host cancellation prevent late commands, but cannot undo accepted SDK operations. The application owns the timing of capture/apply; no settings observation or network synchronization is installed automatically.


The native view exposes `onPreferenceChanged: field => preferences.capture(player, { fields: [field] })` (use an async callback that resolves to void in TypeScript). It calls this hook only after an acknowledged user settings command for the current media generation, including keyboard mute; failed commands do not persist a preference. The series demo stores viewer settings locally and applies them before the first ad-aware start of each source, after metadata is ready. This is an explicit host integration, not automatic persistence by the core.


## System media controls

```js
import { createVideoMediaSession } from '@shelamkoff/video/media-session';

const systemMedia = createVideoMediaSession(player, {
  onPlay: () => ads.play(),
  blocked: () => ads.getState().busy || recovery.getState().busy,
  async onNext() { await series.nextEpisode(); },
  async onPrevious() { await series.previousEpisode(); },
  async onSkipAd() { await ads.skip(); }
});
systemMedia.setMetadata({title: 'Episode 1', album: 'Series', artwork: [{src: '/poster.jpg'}]});
const removeSystemMedia = player.use(systemMedia.plugin);
```

The optional bridge registers supported system media actions, publishes metadata and valid VOD position, and follows the current source/provider. Set metadata after accepted content selection; logical content changes clear old metadata, technical reloads retain it. Call `refresh()` when external ownership gates change. Content actions are suppressed while blocked; ad skip is a separate explicit host command. Only one library owner may use the document's MediaSession at a time; remove the plugin before handing it to another player. Unsupported APIs/actions degrade gracefully. The bridge cannot control OS defaults outside its registered handlers. Browser/OS support and actual hardware controls vary. The series demo publishes the selected episode metadata and routes system next/previous through the ad-aware start.


## Playback quality diagnostics

```js
import { createVideoQoE } from '@shelamkoff/video/plugins/qoe';

const qoe = createVideoQoE(player, {
  blocked: () => ads.getState().busy,
  onSnapshot: metrics => renderDiagnostics(metrics)
});
const removeQoE = player.use(qoe.plugin);
const stopAdObservation = ads.subscribe(() => qoe.refresh());
// For an actual unblocked content-start command:
qoe.markPlayRequested();
try { await player.play(); } catch (error) { qoe.cancelPlayRequest(); throw error; }
```

Native, HLS.js and Shaka providers expose `player.getPlaybackDiagnostics()` when `player.capabilities.diagnostics` is true. Read observed dimensions, actual/selected rendition identity, declared bitrate, SDK bandwidth estimate, native frame counters, and SDK-specific live latency or TTFF when available. Unknown values remain null. QoE aggregates sampled startup-to-progress time, playing/loading/rebuffering intervals, rendition changes, frame deltas, playback errors and technical reloads per logical content. Refresh on host gate changes to exclude ads; mark startup only at actual unblocked content playback. Samples are bounded and may miss transitions; SDK TTFF and sampled startup latency are distinct. No reporting network is bundled. Remove the subscription and plugin before destroying the player.


### Linear VMAP plans

```js
import { createVmapPlan, createVmapImaRequestFactory } from '@shelamkoff/video/ads/vmap';

const plan = createVmapPlan(vmapXml, { duration: 120 });
const createRequest = createVmapImaRequestFactory({
  getPlan: () => plan,
  createRequest: () => {
    const request = new google.ima.AdsRequest();
    request.linearAdSlotWidth = 640;
    request.linearAdSlotHeight = 360;
    return request;
  }
});
// Use createRequest in createImaAdProvider, and plan.schedule in createAdController.
```

Compile supplied linear VMAP XML to pre/mid/post breaks, clock and percentage offsets, explicit opportunities and bounded repeat occurrences. Equivalent millisecond-aligned breaks retain document order; repeated occurrences stop before the content end. Fractional opportunity positions are not rounded to milliseconds. VAST tags and embedded VAST are passed separately to the advertising provider. The optional IMA request helper rejects unsupported source policies, custom templates and VMAP-level tracking/extensions; a host-aware provider can consume the preserved descriptors. No hidden fetching, tracking or full SDK-managed VMAP/ad-rules mode is implied. Supply the same plan for both schedule and request resolution, including across transport reloads. For episode-specific plans use the per-content schedule resolver and `AdBreakContext.contentRevision`.

Fixed clock offsets and repeat intervals are combined in integer milliseconds while representable, then converted to seconds. Repeats stop before the content end; an unrepresentable repeated position is rejected rather than duplicated. Percentage and application-resolved offsets retain their supplied seconds-based precision. Percentage repeats use the exact remaining duration to exclude an occurrence at the content end, including when duration lies between millisecond ticks.


### Stitched VOD (SSAI timeline)

```js
import { createStitchedTimeline, createStitchedAdObserver } from '@shelamkoff/video/ads/ssai';

const timeline = createStitchedTimeline(140, [
  { id: 'pre', start: 0, end: 20 },
  { id: 'mid', start: 70, end: 80 }
]);
const stitched = createStitchedAdObserver(player, timeline);
const removeStitched = player.use(stitched.plugin);
```

For already-stitched VOD, provide authoritative stream duration and ad intervals. Project stream time to content time and observe ad periods without starting separate client-side ads. The observer is bound to the current source revision and reports unknown when metadata does not match; use its sampled `isContent()` state for host UI gating, not as the authoritative ad policy. The public player's time remains stream time. Map history and other content coordinates explicitly, and apply the ad platform's seek policy; timeline conversion never authorizes skipping ads. Live SSAI, vendor-specific manifest metadata and Google IMA DAI request/tracking integration are not bundled in this initial module.


### Google IMA DAI (full-service HLS)

```js
import { openVideoSource } from '@shelamkoff/video/browser';
import { createImaDaiHlsSourceFactory } from '@shelamkoff/video/ads/dai';

const dai = createImaDaiHlsSourceFactory(google.ima.dai.api, Hls, {
  adUiElement,
  createRequest: () => configuredStreamRequest(),
  onState: state => renderAdState(state)
});
const session = await openVideoSource({kind: 'dai', src: 'movie-id'}, {
  video, factories: {dai}
});
await session.player.play();
```

The optional transport owns a DAI StreamManager and HLS.js instance, forwards timed ID3 to the SDK and observes ad/slate periods. Host supplies authorized stream requests, a dedicated empty video, visible SDK UI and play/pause controls. The public player's time is stream time; the optional session handle maps it to content time. Default DAI mode has no seek, rate, native transport controls, fullscreen or PiP. Enable VOD seeking explicitly as described below. SDK skip UI remains available where supported. No implicit unmonetized fallback. Do not use client-side ad scheduling on the same inventory. Await `session.destroy()` to release resources. Native-only HLS and Pod Serving are not implemented in this slice.


#### DAI VOD seek policy

Set `enableVodSeeking: true` only for full-service VOD. After confirmed VOD metadata and SDK cue points, call `player.seek(streamTime)`. A request crossing an unplayed ad redirects to its start, and the original destination is resumed only after the SDK confirms completion and no other required break is skipped. Use the session handle's `toStreamTime(contentSeconds)` for a content-coordinate request and pass the result to the player. The mapping alone never authorizes seeking. Inspect `handle.getState().seek` for readiness/pending state and call `handle.cancelPendingSeek()` to cancel the deferred continuation. Native controls remain disabled; live/unknown streams cannot use this VOD command. No automatic play or ad impression reporting.


#### DAI content-time plugins

```js
import { createImaDaiContentCoordinates } from '@shelamkoff/video/ads/dai';

// handle is captured via onSession; bind only after the owning player has accepted this source.
const mapping = createImaDaiContentCoordinates(player, handle);
const coordinates = revision => revision === mapping.sourceRevision ? mapping : null;
// Pass coordinates to history, resume, segment skip, chapter navigation or playlist preload.
```

With `enableVodSeeking: true`, confirmed VOD and SDK cue metadata, this mapping uses the SDK's own content time and duration. Ads, unresolved metadata, pending snapback, and failed or stale sessions yield no content observation. Mapped seeks go through the public DAI player's existing snapback policy; an accepted request does not guarantee immediate arrival. Bind the correct handle to the current source revision after each successful open or reload. Live and default non-seekable DAI do not expose this mapping.

#### Full-service DASH VOD

```js
import { createImaDaiShakaSourceFactory } from '@shelamkoff/video/ads/dai';
const dai = createImaDaiShakaSourceFactory(google.ima.dai.api, shaka.Player, {
  adUiElement,
  createRequest: () => configuredDashVodRequest(),
  enableVodSeeking: true,
  configure(engine) { engine.configure('streaming.bufferingGoal', 10); }
});
```

Use the same `openVideoSource({kind: 'dai', src: movieId}, {video, factories: {dai}})` flow. The independent Shaka engine forwards DASH timeline metadata to the same DAI SDK and uses the same ad ownership/seek policy. Configure only a fresh engine; do not attach/load or initialize a second advertising manager. Opening waits for Shaka load and confirmed mode (VOD by default); asynchronous engine cleanup is awaited.


#### Full-service live DAI

Use the HLS or Shaka factory with `streamMode: 'live'`, an authorized SDK LiveStreamRequest and the corresponding HLS/DASH format. Explicit mode waits for actual stream-type metadata and rejects mismatches. The default HLS auto mode and Shaka VOD mode remain compatible. Live sessions never enable VOD snapback; raw native controls, DVR seek, goLive and rate changes remain unavailable. Read the player's live state, timeline and diagnostics; `handle.getState().streamMode` reports the first confirmed session type. The SDK's live time conversion uses stream coordinates. Do not combine with client-side advertising for the same inventory.


#### Content-time history, segments, chapters and preload

```js
import { createStitchedContentCoordinates } from '@shelamkoff/video/ads/ssai';

const mapping = createStitchedContentCoordinates(player, timeline);
const coordinates = revision => revision === mapping.sourceRevision ? mapping : null;
// Pass coordinates to createVideoHistory, createVideoResume, createSegmentSkip,
// createChapterNavigation or createPlaylistPreload.
```

These consumers use content time when explicitly configured. Supply authoritative metadata for each media revision and return null while it is unavailable. Ads and mismatched observations do not produce content positions. When passed to playlist preload, leadSeconds and the policy context use content time; no new preparation starts during an ad or unavailable mapping. A previously accepted preparation is not implicitly discarded, and the plugin still does not advance or skip advertising. The default policy denies forward seeks that cross inserted ads; an explicit service-aware authorization callback can delegate to the advertising provider's own seek policy. Actual commands are still issued on the original player in raw stream coordinates. Use a separate storage namespace for content-time history. Native controls and other unadapted consumers still use stream time.

Content-coordinate resume autosave coalesces observations for one mapping instance. A replacement or removal of that mapping detaches obsolete pending observations and resets position throttling for the replacement; publish a player state notification when the resolver changes. Late reads cannot overwrite the new position or report errors for obsolete metadata.
