import { test } from 'node:test';
import { createVideoPlayer, SourceLoadInProgressError, UnsupportedOperationError } from '../src/index.js';
import { createNativeProvider } from '../src/native.js';
import { createYouTubeProvider } from '../src/youtube.js';
import { createVimeoProvider } from '../src/vimeo.js';
import { createHlsProvider } from '../src/hls.js';
import assert from 'node:assert/strict';

function provider(extra = {}) {
  return { getState: () => ({}), subscribe: () => () => {}, play() {}, pause() {}, ...extra };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((a,b) => {resolve=a; reject=b});
  return {promise,resolve,reject};
}

test('source requests are copied and overlapping loads reject without touching the provider', async () => {
  const wait = deferred();
  let received;
  const player = createVideoPlayer(provider({loadSource(source) {received=source; return wait.promise}}));
  const source = {kind:'custom', src:'one'};
  const first = player.loadSource(source);
  source.src='mutated';
  assert.deepEqual(received,{kind:'custom',src:'one'});
  assert.equal(Object.isFrozen(received),true);
  await assert.rejects(player.loadSource({kind:'custom',src:'two'}),SourceLoadInProgressError);
  wait.resolve();
  await first;
  await player.loadSource({kind:'custom',src:'three'});
  assert.equal(received.src,'three');
  player.destroy();
});

test('failed loads release the source lock, destroyed players reject', async () => {
  let count=0;
  const player=createVideoPlayer(provider({loadSource(){if(++count===1)throw Error('network')}}));
  await assert.rejects(player.loadSource({kind:'custom',src:'one'}),/network/);
  await player.loadSource({kind:'custom',src:'two'});
  player.destroy();
  await assert.rejects(player.loadSource({kind:'custom',src:'three'}),/destroyed/);
});

test('missing source capability and malformed descriptors reject explicitly', async () => {
  const player=createVideoPlayer(provider());
  assert.equal(player.capabilities.source,false);
  await assert.rejects(player.loadSource({kind:'native',src:'/movie.mp4'}),UnsupportedOperationError);
  for(const source of [null,{}, {kind:'native',src:''},{kind:'native',src:1},{kind:'',src:'/movie'}]){
    await assert.rejects(player.loadSource(source),TypeError);
  }
  player.destroy();
});

test('native source loading resets borrowed media, rejects invalid kind and unsafe URL before changing it', async () => {
  let count=0;
  let assigned='/old.mp4';
  const video={get src(){return assigned},set src(value){assigned=value;count++},srcObject:{},load(){throw Error('Redundant load')}};
  const adapter=createNativeProvider(video);
  await adapter.loadSource({kind:'native',src:'/new.mp4'});
  assert.equal(video.src,'/new.mp4');assert.equal(video.srcObject,null);assert.equal(count,1);
  for(const source of [{kind:'youtube',src:'abcdefghijk'},{kind:'native',src:'javascript:alert(1)'},{kind:'native',src:'https://user:pass@example.com/media'}]){
    assert.throws(()=>adapter.loadSource(source),TypeError);
  }
  assert.equal(video.src,'/new.mp4');assert.equal(count,1);
});

test('YouTube cues by id without calling playback', async () => {
  let id;
  const adapter=createYouTubeProvider({cueVideoById(value){id=value}});
  adapter.loadSource({kind:'youtube',src:'abcdefghijk'});
  assert.equal(id,'abcdefghijk');
  assert.throws(()=>adapter.loadSource({kind:'youtube',src:'https://youtu.be/abcdefghijk'}),TypeError);
  assert.equal(id,'abcdefghijk');
});

test('Vimeo preserves private link hash and passes numeric ids as numbers', async () => {
  const values=[];
  const adapter=createVimeoProvider({loadVideo(value){values.push(value);return Promise.resolve()}});
  await adapter.loadSource({kind:'vimeo',src:'12345'});
  await adapter.loadSource({kind:'vimeo',src:'https://player.vimeo.com/video/12345?h=abc'});
  await assert.rejects(adapter.loadSource({kind:'vimeo',src:'https://vimeo.com.evil.example/video/1'}),TypeError);
  assert.deepEqual(values,[12345,'https://player.vimeo.com/video/12345?h=abc']);
});

test('HLS changes manifest via engine without altering attached video or reusing old quality ids', async () => {
  const video={src:'blob:media',load(){throw Error('native load must not run')}};
  let manifest;
  const engine={levels:[{height:720,bitrate:1000000}],manualLevel:-1,loadSource(src){manifest=src}};
  const adapter=createHlsProvider(video,engine);
  const old=adapter.getQualities()[1].id;
  adapter.loadSource({kind:'hls',src:'/live.m3u8'});
  assert.equal(manifest,'/live.m3u8');
  assert.equal(video.src,'blob:media');
  assert.throws(()=>adapter.setQuality(old),RangeError);
  assert.equal(createHlsProvider(video,{}).loadSource,undefined);
});
