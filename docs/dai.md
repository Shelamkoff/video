# Google IMA DAI: full-service HLS

The optional source factory accepts kind 'dai' and an opaque host-defined identifier in src. The host supplies the SDK scripts, request parameters, authorized inventory, consent, dedicated empty video and an unobstructed dedicated SDK UI. It owns the UI layout. Each factory owns a fresh StreamManager and HLS.js instance, and holds a reservation until confirmed terminal disposal. Use a fresh factory/UI per browser surface. No hidden speculative DAI requests.

Listen before requestStream; LOADED supplies an HTTP(S) HLS manifest. Acceptance waits for HLS manifest parsing, not decoded frames. Abort or bounded timeout releases owned resources. Host request creation is cooperative before SDK allocation. Raw HLS ID3 metadata and timestamps are forwarded to StreamManager.processMetadata. AD_BREAK and AD_PERIOD events jointly describe observed advertising/slate ownership, including repeated periods. SDK owns tracking, skip/click UI and ad eligibility; no custom impressions or pings. The handle exposes immutable SDK observations and read-only content-time mapping. Runtime DAI failures pause and report; no implicit ad-free fallback.

Initial conservative mode omits seeking, goLive, rate changes, fullscreen and PiP, and disables native controls for the DAI session. Host supplies play/pause controls and unobstructed SDK UI. Audio/text/quality commands are gated during observed ad periods. The public timeline remains stream time. Do not mount the ordinary native view or combine with client-side advertising for the same inventory. Snapback, content-time seek policy, native-only HLS, DASH metadata and Pod Serving are separate modes. Restore borrowed element settings only after successful cleanup. Dispose listeners, SDK polling, HLS and media; cleanup failure is terminal.

References:
- https://developers.google.com/ad-manager/dynamic-ad-insertion/sdk/html5/get-started/full-service
- https://developers.google.com/ad-manager/dynamic-ad-insertion/sdk/html5/timed-metadata
- https://developers.google.com/ad-manager/dynamic-ad-insertion/sdk/html5/reference/class/google.ima.dai.api.StreamManager
- https://developers.google.com/ad-manager/dynamic-ad-insertion/sdk/html5/reference/namespace/google.ima.dai.api.StreamEvent
- https://developers.google.com/ad-manager/dynamic-ad-insertion/sdk/html5/snapback
- https://developers.google.com/ad-manager/dynamic-ad-insertion/streams

Network acceptance: the separate Real DAI SDK smoke workflow uses Google's public test-only Tears of Steel HLS VOD request. It requires actual forward playback, an observed SDK ad period followed by its end and advancing content time, and terminal disposal. Boundary tests do not substitute for this network evidence.
