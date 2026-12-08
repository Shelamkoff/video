# Video

A framework-independent JavaScript video controller with a provider contract for integrating playback engines. This is an initial alpha; the repository contains the core controller, not yet a complete video player or an npm release.

Use `createVideoPlayer(provider)` with a `VideoProvider` implementing the [public contract](types/index.d.ts). The player owns the supplied adapter; do not share one adapter between controllers.

| Operation | Contract |
| --- | --- |
| `getState()` | Fresh immutable snapshot of provider observations; unknown fields are null. |
| `subscribe(listener)` | Notify that state may have changed; returns an idempotent unsubscribe function. No initial notification is guaranteed. |
| `play()`, `pause()` | Request playback or pause; a resolved promise means the adapter accepted or completed the request, not that playback has necessarily started. |
| `seek(seconds)` | Request a nonnegative finite time in seconds; the provider controls available seek ranges. |
| `setVolume(volume)`, `setMuted(muted)` | Request volume in [0,1] or a boolean mute state. |
| `setPlaybackRate(rate)` | Request a positive finite playback rate; the provider decides supported rates. |
| `capabilities` | Immutable flags indicating optional operations exposed by this adapter, not per-media or browser guarantees. |
| `destroy()` | Synchronously unsubscribe and release the adapter; idempotent, including after a cleanup error. |

Commands and state reads reject after destruction. Unsupported optional operations reject with `UnsupportedOperationError`; invalid values reject without calling the provider. Provider errors propagate. Concurrent requests are not serialized or cancelled by the controller; pending requests may settle after destruction. Subscriptions stop delivering after unsubscription or destruction. Listeners should not throw. Adapter authors must implement independent subscriptions and release their owned resources; the controller does not own borrowed media elements or SDK instances unless the adapter contract says otherwise.

[MIT](LICENSE)
