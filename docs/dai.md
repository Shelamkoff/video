# Google IMA DAI: full-service HLS

The optional source factory accepts kind 'dai' and an opaque host-defined identifier in src. The host supplies the SDK scripts, request parameters, authorized inventory, consent, dedicated empty video and an unobstructed dedicated SDK UI. It owns the UI layout. Each factory owns a fresh StreamManager and HLS.js instance, and holds a reservation until confirmed terminal disposal. Use a fresh factory/UI per browser surface. No hidden speculative DAI requests.

Listen before requestStream; LOADED supplies an HTTP(S) HLS manifest. Acceptance waits for HLS manifest parsing, not decoded frames. Abort or bounded timeout releases owned resources. Host request creation is cooperative before SDK allocation. Raw HLS ID3 metadata and timestamps are forwarded to StreamManager.processMetadata. AD_BREAK and AD_PERIOD events jointly describe observed advertising/slate ownership, including repeated periods. SDK owns tracking, skip/click UI and ad eligibility; no custom impressions or pings. The handle exposes immutable SDK observations and read-only content-time mapping. Runtime DAI failures pause and report; no implicit ad-free fallback.

Default mode omits seeking, goLive, rate changes, fullscreen and PiP, and disables native controls for the DAI session. Host supplies play/pause controls and unobstructed SDK UI. Audio/text/quality commands are gated during observed ad periods. The public timeline remains stream time. Do not mount the ordinary native view or combine with client-side advertising for the same inventory. Opt-in VOD snapback is described below. Native-only HLS, DASH metadata and Pod Serving are separate modes. Restore borrowed element settings only after successful cleanup. Dispose listeners, SDK polling, HLS and media; cleanup failure is terminal.

References:
- https://developers.google.com/ad-manager/dynamic-ad-insertion/sdk/html5/get-started/full-service
- https://developers.google.com/ad-manager/dynamic-ad-insertion/sdk/html5/timed-metadata
- https://developers.google.com/ad-manager/dynamic-ad-insertion/sdk/html5/reference/class/google.ima.dai.api.StreamManager
- https://developers.google.com/ad-manager/dynamic-ad-insertion/sdk/html5/reference/namespace/google.ima.dai.api.StreamEvent
- https://developers.google.com/ad-manager/dynamic-ad-insertion/sdk/html5/snapback
- https://developers.google.com/ad-manager/dynamic-ad-insertion/streams

Network acceptance: the separate Real DAI SDK smoke workflow uses Google's public test-only Tears of Steel HLS VOD request. It requires actual forward playback, an observed SDK ad period followed by its end and advancing content time, and terminal disposal. Boundary tests do not substitute for this network evidence.


## Opt-in VOD seeking and snapback

Enable enableVodSeeking explicitly for a known full-service VOD request. The public seek capability is then present; individual calls reject until HLS confirms VOD, media metadata is available and the SDK has delivered a validated CUEPOINTS_CHANGED list (including an explicitly empty list). Live and unknown streams cannot use this command. Raw/native controls remain disabled. The host must route all seeks through player.seek(streamTime); neither the read-only content-time mapping nor a cue point is permission to skip ads.

The policy checks current SDK cuepoint geometry and fresh played status via previousCuePointForStreamTime. Missing or changed data rejects rather than inferring an ad was played. Redirect a request that would cross an unplayed cue to its start, selecting the earliest outstanding required cue. Keep one deferred target; reject concurrent seeks, seeks while an SDK ad/slate period owns playback, or a current media position inside an announced cue even if SDK state has not caught up. Require actual seekable range and bounded finite stream time. No implicit play; a paused viewer may resume normally. The policy does not alter playback speed or SDK tracking. Only a matching observed AD_BREAK_STARTED/ENDED pair, cleared ad-period state, a fresh SDK played flag, and position at/after the completed cue permit deferred continuation. Recheck all prior cues, so one completion cannot authorize skipping another. A destination already reached does not rewind. Invalidated cue geometry, cancellation, terminal failures or destruction clear the pending target. No automatic retry of unavailable targets. The UI can render seek.ready/pending and cancelPendingSeek (cancels the deferred continuation only). SDK/host observations remain separate from this policy. The read-only handle's toStreamTime uses the SDK mapping; submit the result through the public player, not the DOM element.

This is a conservative VOD mode, not a full client-side enforcement/security boundary. Host keeps exclusive ownership of the video, uses explicit playback controls and does not issue raw seeks. Reference: https://developers.google.com/ad-manager/dynamic-ad-insertion/sdk/html5/snapback and https://developers.google.com/ad-manager/dynamic-ad-insertion/sdk/html5/reference/interface/google.ima.dai.api.StreamData .

The separate network test verifies ordinary content-time mapping/seek after preroll and requests a destination beyond two upcoming sample mid-rolls. It requires the public seek policy to redirect to both SDK-confirmed ad periods before reaching the requested stream coordinate. Only the official test inventory is used.
