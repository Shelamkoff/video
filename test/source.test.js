import { test } from 'node:test';
import { createVideoPlayer, SourceLoadInProgressError, UnsupportedOperationError } from '../src/index.js';
import { createNativeProvider } from '../src/native.js';
import { createYouTubeProvider } from '../src/youtube.js';
import { createVimeoProvider } from '../src/vimeo.js';
import { createHlsProvider } from '../src/hls.js';
import { createShakaProvider } from '../src/shaka.js';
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

test('invalid descriptors leave the current media and both source revisions untouched',async()=>{
  const calls=[];
  const player=createVideoPlayer(provider({loadSource(source){calls.push(source)}}));
  try{
    await player.loadSource({kind:'custom',src:'  original  '});
    const revision=player.sourceRevision,content=player.contentRevision;
    for(const source of [null,'video.mp4',Object.assign(()=>{},{kind:'native',src:'one'})]){
      await assert.rejects(player.loadSource(source),{name:'TypeError',message:/source must be an object/});
    }
    for(const source of [
      {kind:'   ',src:'file'},{kind:'native',src:'   '},
      {kind:{trim:()=> 'custom'},src:'file'},{kind:'custom',src:{trim:()=> 'file'}}
    ]){
      await assert.rejects(player.loadSource(source),{name:'TypeError',message:/kind and a nonempty src/});
    }
    assert.equal(player.sourceRevision,revision);
    assert.equal(player.contentRevision,content);
    assert.deepEqual(calls,[{kind:'custom',src:'original'}]);
    await player.reloadSource();
    assert.deepEqual(calls[1],calls[0]);
  }finally{player.destroy()}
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
  assert.throws(()=>adapter.loadSource({kind:'native',src:'https://demo@example.com/video'}),/credentials/);
  assert.throws(()=>adapter.loadSource({kind:'native',src:'file:///video.mp4'}),/URL scheme/);
  assert.equal(count,1);
});

for(const [kind,create] of [['native',createNativeProvider],['hls',createHlsProvider],['shaka',createShakaProvider]]){
  for(const action of ['close','replace']){
    test(`${kind} discards a pending source after ${action} during descriptor validation`,async()=>{
      const writes=[];
      const video={load(){},set src(value){writes.push(value)}};
      const sdk={loadSource(value){writes.push(value)},load(value){writes.push(value)}};
      const adapter=kind==='native'?create(video):create(video,sdk);
      let nested;
      await adapter.loadSource({kind,get src(){
        if(action==='close')adapter.destroy();
        else nested=adapter.loadSource({kind,src:'/current'});
        return '/obsolete';
      }});
      await nested;
      assert.deepEqual(writes,action==='close'?[]:['/current']);
    });
  }
}

for(const [kind,create,method] of [['hls',createHlsProvider,'loadSource'],['shaka',createShakaProvider,'load']]){
  test(`${kind} stops before dispatch if the SDK closes the adapter during load method lookup`,async()=>{
    const writes=[];
    const sdk={[method](){}};
    const adapter=create({},sdk);
    Object.defineProperty(sdk,method,{get(){
      adapter.destroy();
      return value=>writes.push(value);
    }});
    await adapter.loadSource({kind,src:'/obsolete'});
    assert.deepEqual(writes,[]);
  });
}

for(const step of ['read','detach']){
  test('native source loading stops when the srcObject '+step+' closes the adapter',()=>{
    const writes=[];
    const video={
      get srcObject(){if(step==='read')adapter.destroy();return {}},
      set srcObject(value){writes.push(value);adapter.destroy()},
      set src(value){writes.push(value)},
      load(){}
    };
    const adapter=createNativeProvider(video);
    adapter.loadSource({kind:'native',src:'/obsolete.mp4'});
    assert.deepEqual(writes,step==='read'?[]:[null]);
  });
}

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

test('silent source commands notify at start and settlement and never query obsolete media while pending',async()=>{
  const wait=deferred();let calls=0,reads=0,src='old';
  const p=createVideoPlayer(provider({
    getState(){reads++;return {currentTime:src==='old'?75:2,duration:100,loading:false}},
    getTimeline(){reads++;return {buffered:[[0,100]],seekable:[[0,100]]}},
    getQualities(){reads++;return [{id:'old',label:'Old',active:true}]},
    getAudioTracks(){reads++;return []},getTextTracks(){reads++;return []},getPlaybackRates(){reads++;return [1]},
    async loadSource(source){calls++;await wait.promise;src=source.src}
  }));
  const notices=[],observations=[];
  p.subscribe(()=>{notices.push([p.sourceRevision,p.sourceLoading]);observations.push(p.getState())});
  const load=p.loadSource({kind:'custom',src:'new'});
  assert.equal(calls,1);
  assert.deepEqual(notices,[[1,true]]);
  assert.equal(p.sourceLoading,true);
  assert.equal((await observations[0]).loading,true);
  assert.equal((await observations[0]).currentTime,null);
  assert.deepEqual(await p.getTimeline(),{buffered:[],seekable:[]});
  for(const name of ['getQualities','getAudioTracks','getTextTracks','getPlaybackRates'])assert.deepEqual(await p[name](),[]);
  assert.equal(reads,0);
  await assert.rejects(p.loadSource({kind:'custom',src:'other'}),SourceLoadInProgressError);
  assert.deepEqual(notices,[[1,true]]);
  wait.resolve();await load;
  assert.deepEqual(notices,[[1,true],[1,false]]);
  assert.equal((await observations[1]).currentTime,2);
  assert.equal(reads,1);
  p.destroy();
});

test('failed accepted source commands invalidate subscribers at settlement and rejected inputs do not',async()=>{
  const failure=Error('load failed');
  const p=createVideoPlayer(provider({loadSource(){throw failure}}));
  const notices=[];
  p.subscribe(()=>notices.push([p.sourceRevision,p.sourceLoading]));
  await assert.rejects(p.loadSource(null),TypeError);
  assert.deepEqual(notices,[]);
  await assert.rejects(p.loadSource({kind:'custom',src:'a'}),error=>error===failure);
  assert.deepEqual(notices,[[1,true],[1,false]]);
  assert.equal(p.sourceLoading,false);
  p.destroy();
});

test('observer errors and reentrant unsubscribe do not interrupt source loading or other listeners',async()=>{
  let called=0;
  const failures=[],notices=[];
  const p=createVideoPlayer(provider({loadSource(){called++}}),{onListenerError:error=>{failures.push(error.message)}});
  p.subscribe(()=>{throw Error('sync observer')});
  p.subscribe(async()=>{throw Error('async observer')});
  let off;
  off=p.subscribe(()=>{notices.push('removed');off()});
  p.subscribe(()=>notices.push(p.sourceLoading));
  await p.loadSource({kind:'custom',src:'a'});
  await Promise.resolve();
  assert.equal(called,1);
  assert.deepEqual(notices,['removed',true,false]);
  assert.deepEqual(failures.sort(),['async observer','async observer','sync observer','sync observer']);
  p.destroy();
});

test('destroying during a source notification prevents provider invocation and late notifications',async()=>{
  let called=0,notices=0;
  const p=createVideoPlayer(provider({loadSource(){called++}}));
  p.subscribe(()=>{notices++;p.destroy()});
  p.subscribe(()=>notices++);
  await assert.rejects(p.loadSource({kind:'custom',src:'a'}),/destroyed/);
  assert.equal(called,0);
  assert.equal(notices,1);
  assert.equal(p.sourceLoading,false);
});

test('pending source load settles without notifications after destruction',async()=>{
  const wait=deferred();
  const p=createVideoPlayer(provider({loadSource:()=>wait.promise}));
  let count=0;p.subscribe(()=>count++);
  const load=p.loadSource({kind:'custom',src:'a'});
  assert.equal(count,1);
  p.destroy();wait.resolve();await load;
  assert.equal(count,1);
  assert.equal(p.sourceLoading,false);
});
