import {test} from 'node:test';
import assert from 'node:assert/strict';
import {observeNativeChapters} from '../src/chapters.js';
import {createVideoPlayer} from '../src/index.js';
import {createVideoPlaylist} from '../src/playlist.js';
import {createVideoAnalytics} from '../src/plugins/analytics.js';
import {createAutoAdvancePlugin} from '../src/plugins/auto-advance.js';
import {createRemotePlayback, createRemotePlaybackPlugin} from '../src/remote-playback.js';

const turn = () => new Promise(resolve => setImmediate(resolve));

// A lazy thenable can expose a subscription only on its first read.
function rejection(error) {
  let reads = 0;
  return {
    get then() {
      if (++reads !== 1) throw Error('duplicate subscription');
      return (_, reject) => reject(error);
    },
    get reads() { return reads; }
  };
}

test('native chapter callbacks and their error reporters subscribe once per result', async () => {
  const failure = Error('chapter callback failed');
  const result = rejection(failure), log = rejection(Error('log failed')), errors = [];
  const stop = observeNativeChapters({}, () => result, {
    onError(error) { errors.push(error); return log; }
  });
  stop();
  await turn();
  assert.deepEqual(errors, [failure]);
  assert.equal(result.reads, 1);
  assert.equal(log.reads, 1);
});

function playerFixture(getState = () => ({paused: true})) {
  return createVideoPlayer({
    getState,
    subscribe: () => () => {},
    loadSource() {}, play() {}, pause() {}
  });
}

test('a playlist selection reports the original subscriber failure and still commits', async () => {
  const player = playerFixture();
  const failure = Error('pending selection observer failed');
  const errors = [], log = rejection(Error('log failed'));
  const playlist = createVideoPlaylist(player, [{id: 'intro', source: {kind: 'custom', src: 'first'}}], {
    onListenerError(error) { errors.push(error); return log; }
  });
  try {
    playlist.subscribe(state => state.pendingIndex === 0 ? rejection(failure) : undefined);
    await playlist.select(0);
    await turn();
    assert.equal(playlist.getState().currentIndex, 0);
    assert.deepEqual(errors, [failure]);
    assert.equal(log.reads, 1);
  } finally { playlist.destroy(); player.destroy(); }
});

test('analytics reports a failed snapshot without rereading the callback result', async () => {
  const player = playerFixture();
  const failure = Error('snapshot failed'), errors = [];
  const log = rejection(Error('log failed'));
  const analytics = createVideoAnalytics(player, {
    onSnapshot: () => rejection(failure),
    onError(error) { errors.push(error); return log; }
  });
  try {
    player.use(analytics.plugin);
    await turn();
    assert.equal(analytics.getMetrics().samples, 1);
    assert.deepEqual(errors, [failure]);
    assert.equal(log.reads, 1);
  } finally { player.destroy(); }
});

test('remote playback reports the subscriber error without losing the connection state', async () => {
  const failure = Error('connection observer failed'), errors = [];
  const log = rejection(Error('log failed'));
  const remote = Object.assign(new EventTarget(), {state: 'disconnected', prompt() {}});
  const video = Object.assign(new EventTarget(), {remote});
  const controller = createRemotePlayback(video, {
    onError(error) { errors.push(error); return log; }
  });
  try {
    controller.subscribe(() => rejection(failure));
    remote.state = 'connected';
    remote.dispatchEvent(new Event('connect'));
    await turn();
    assert.equal(controller.getState().state, 'connected');
    assert.deepEqual(errors, [failure]);
    assert.equal(log.reads, 1);
  } finally { controller.destroy(); }
});

test('a remote picker failure observes the host error callback only once', async () => {
  const failure = Error('cannot open picker'), errors = [];
  const log = rejection(Error('log failed'));
  const remote = Object.assign(new EventTarget(), {
    state: 'disconnected', prompt() { throw failure; }
  });
  const video = Object.assign(new EventTarget(), {remote});
  const button = Object.assign(new EventTarget(), {setAttribute() {}, remove() {}});
  const slot = {ownerDocument: {createElement: () => button}, append() {}};
  const player = playerFixture();
  try {
    player.use(createRemotePlaybackPlugin(video, slot, {
      onError(error) { errors.push(error); return log; }
    }));
    button.dispatchEvent(new Event('click'));
    await turn();
    assert.deepEqual(errors, [failure]);
    assert.equal(log.reads, 1);
  } finally { player.destroy(); }
});

test('auto-advance observes the result of a failed state report once', async () => {
  const failure = Error('cannot read state'), errors = [];
  const log = rejection(Error('log failed'));
  const player = playerFixture(() => { throw failure; });
  const playlist = createVideoPlaylist(player, [{id: 'intro', source: {kind: 'custom', src: 'first'}}], {
    initialIndex: 0
  });
  try {
    player.use(createAutoAdvancePlugin(playlist, {
      onError(error) { errors.push(error); return log; }
    }));
    await turn();
    assert.deepEqual(errors, [failure]);
    assert.equal(log.reads, 1);
    assert.equal(playlist.getState().currentIndex, 0);
  } finally { player.destroy(); playlist.destroy(); }
});
