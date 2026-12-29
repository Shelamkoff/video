import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveVideoSource,openVideoSource,createHlsSourceFactory,createShakaSourceFactory,VideoSourceInUseError} from '../src/browser.js';

const id='dQw4w9WgXcQ';
test('URL resolver recognizes only supported YouTube video forms',()=>{
  for(const url of [
    'https://www.youtube.com/watch?v='+id+'&t=45',
    'https://youtu.be/'+id+'?si=abc',
    'https://www.youtube-nocookie.com/embed/'+id,
    'https://youtube.com/shorts/'+id,
    'https://youtube.com/live/'+id
  ]) assert.deepEqual(resolveVideoSource(url),{kind:'youtube',src:id});
  for(const url of ['https://youtube.com/playlist?list=x','https://youtube.com/watch?v=wrong','https://youtu.be/'+id+'/extra',
    'https://www.youtube.com/watch','https://youtube.com/watch?v=0'+id,'https://youtube.com/embed/'+id+'0',
    'https://youtu.be/other/'+id,'https://youtube.com/foo/shorts/'+id,'https://youtube.com/live/'+id+'/extra'])
    assert.throws(()=>resolveVideoSource(url),{name:'TypeError',message:/identify a YouTube video/});
  assert.throws(()=>resolveVideoSource('https://youtube.com:8443/watch?v='+id),/YouTube URL port/);
  assert.equal(resolveVideoSource('https://youtube.com.evil.example/watch?v='+id).kind,'native');
});
test('resolver preserves signed URLs, private Vimeo hashes and explicit source kinds',()=>{
  assert.deepEqual(resolveVideoSource('https://player.vimeo.com/video/123?h=secret'),{kind:'vimeo',src:'https://player.vimeo.com/video/123?h=secret'});
  assert.equal(resolveVideoSource('https://vimeo.com/123/abc').src,'https://vimeo.com/123/abc');
  assert.deepEqual(resolveVideoSource('/stream.M3U8?token=abc'),{kind:'hls',src:'/stream.M3U8?token=abc'});
  assert.deepEqual(resolveVideoSource('stream.mpd',{baseURL:'https://cdn.example/path/'}),{kind:'shaka',src:'https://cdn.example/path/stream.mpd'});
  assert.equal(resolveVideoSource('blob:https://example.com/abc').kind,'native');
  assert.equal(resolveVideoSource('http://media.example/movie.mp4').kind,'native');
  assert.deepEqual(resolveVideoSource({kind:'custom',src:'opaque'}),{kind:'custom',src:'opaque'});
  for(const url of ['javascript:alert(1)','data:text/html,test','https://u:p@youtube.com/watch?v='+id,'https://vimeo.com/channels/abc'])assert.throws(()=>resolveVideoSource(url),TypeError);
});
function fixture(loadSource, log=[]){
  return {provider:{getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},loadSource,destroy(){log.push('player')}},dispose(){log.push('engine')}};
}
test('open calls one registered factory, loads normalized source, and owns cleanup in order',async()=>{
  const log=[];
  const session=await openVideoSource('https://youtu.be/'+id,{factories:{youtube({source}){assert.equal(source.src,id);return fixture(s=>log.push(s.src),log)}}});
  assert.deepEqual(log,[id]);
  const a=session.destroy(),b=session.destroy();
  assert.equal(a,b);
  await a;
  assert.deepEqual(log,[id,'player','engine']);
  await assert.rejects(session.player.play(),/destroyed/);
});
test('failed opening releases controller and engine; cancellation during factory does not load',async()=>{
  const log=[];
  await assert.rejects(openVideoSource({kind:'custom',src:'a'},{factories:{custom:()=>fixture(()=>{throw Error('load failed')},log)}}),/load failed/);
  assert.deepEqual(log,['player','engine']);
  const controller=new AbortController();
  const aborted=[];
  await assert.rejects(openVideoSource({kind:'custom',src:'a'},{signal:controller.signal,factories:{custom(){controller.abort();return fixture(()=>aborted.push('load'),aborted)}}}),{name:'AbortError'});
  assert.deepEqual(aborted,['player','engine']);
});
test('factory lookup excludes inherited keys and native fallback needs an element',async()=>{
  await assert.rejects(openVideoSource({kind:'constructor',src:'a'}),/No source factory/);
  await assert.rejects(openVideoSource('/film.mp4'),/video element/);
  await assert.rejects(openVideoSource('/manifest.mpd'),/No source factory/);
  let assigned;
  const video={get src(){return assigned},set src(value){assigned=value;this.loaded=true},load(){throw Error('Redundant load')},canPlayType:()=> 'maybe'};
  const session=await openVideoSource('/native.m3u8',{video});
  assert.equal(video.src,'/native.m3u8');
  assert.equal(video.loaded,true);
  await session.player.loadSource({kind:'hls',src:'/second.m3u8'});
  assert.equal(video.src,'/second.m3u8');
  await assert.rejects(session.player.loadSource({kind:'native',src:'/wrong.mp4'}),TypeError);
  await session.destroy();
});
test('HLS and Shaka factories attach, load and dispose their own engine',async()=>{
  const log=[];
  const video={load(){throw Error('native load')},canPlayType:()=>''};
  class Hls {
    static isSupported(){return true}
    attachMedia(v){assert.equal(v,video);log.push('hls attach')}
    loadSource(url){log.push(url)}
    destroy(){log.push('hls destroy')}
  }
  class Shaka {
    async attach(v){assert.equal(v,video);log.push('shaka attach')}
    async load(url){log.push(url)}
    async destroy(){log.push('shaka destroy')}
  }
  const hls=await openVideoSource('/stream.m3u8',{video,factories:{hls:createHlsSourceFactory(Hls)}});
  await hls.destroy();
  const dash=await openVideoSource('/stream.mpd',{video,factories:{shaka:createShakaSourceFactory(Shaka,()=>{log.push('configure')})}});
  await dash.destroy();
  assert.deepEqual(log,['hls attach','/stream.m3u8','hls destroy','shaka attach','configure','/stream.mpd','shaka destroy']);
});
test('failed factory attachment releases SDK, and native HLS fallback uses the same source contract',async()=>{
  const log=[];
  class Broken {static isSupported(){return true}attachMedia(){throw Error('attach')}destroy(){log.push('destroy')}}
  const video={load(){},canPlayType:()=> 'probably'};
  await assert.rejects(openVideoSource('/stream.m3u8',{video,factories:{hls:createHlsSourceFactory(Broken)}}),/attach/);
  assert.deepEqual(log,['destroy']);
  const session=await openVideoSource('/stream.m3u8',{video,factories:{hls:createHlsSourceFactory(class {static isSupported(){return false}})}});
  assert.equal(video.src,'/stream.m3u8');
  await session.destroy();
});

test('one video element is reserved during opening, playback and asynchronous disposal',async()=>{
  const video={}, otherVideo={};
  let finishOpening, finishDisposal, calls=0;
  const openingGate=new Promise(resolve=>{finishOpening=resolve});
  const disposalGate=new Promise(resolve=>{finishDisposal=resolve});
  const options={video,factories:{custom:async()=>{
    calls++;
    await openingGate;
    return {...fixture(()=>{}),dispose:()=>disposalGate};
  }}};
  const source={kind:'custom',src:'movie'};
  const opening=openVideoSource(source,options);
  await assert.rejects(openVideoSource(source,{...options,factories:{custom:()=>{calls++;return fixture(()=>{})}}}),VideoSourceInUseError);
  assert.equal(calls,1);
  const independent=await openVideoSource(source,{...options,video:otherVideo,factories:{custom:()=>fixture(()=>{})}});
  await independent.destroy();
  finishOpening();
  const session=await opening;
  await assert.rejects(openVideoSource(source,options),VideoSourceInUseError);
  const closing=session.destroy();
  await assert.rejects(openVideoSource(source,options),VideoSourceInUseError);
  finishDisposal();
  await closing;
  const second=await openVideoSource(source,options);
  assert.equal(calls,2);
  await second.destroy();
});

test('failed or aborted opening releases element reservation after cleanup',async()=>{
  const video={};
  const source={kind:'custom',src:'movie'};
  let finishCleanup;
  const gate=new Promise(resolve=>{finishCleanup=resolve});
  let startCleanup;
  const cleanupStarted=new Promise(resolve=>{startCleanup=resolve});
  const failed=openVideoSource(source,{video,factories:{custom:()=>({...fixture(()=>{throw Error('load failed')}),dispose(){startCleanup();return gate}})}});
  // A failure before disposal must fail the test instead of spinning forever.
  await Promise.race([cleanupStarted,failed.then(()=>assert.fail('Unexpectedly opened a failed source'))]);
  try{
    await assert.rejects(openVideoSource(source,{video,factories:{custom:()=>fixture(()=>{})}}),VideoSourceInUseError);
  }finally{finishCleanup()}
  await assert.rejects(failed,/load failed/);
  const controller=new AbortController();
  await assert.rejects(openVideoSource(source,{video,signal:controller.signal,factories:{custom:()=>{controller.abort();return fixture(()=>{})}}}),{name:'AbortError'});
  const next=await openVideoSource(source,{video,factories:{custom:()=>fixture(()=>{})}});
  await next.destroy();
});

test('failed disposal releases reservation after the cleanup attempt and retains the rejection',async()=>{
  const video={};
  const source={kind:'custom',src:'movie'};
  const session=await openVideoSource(source,{video,factories:{custom:()=>({...fixture(()=>{}),dispose(){throw Error('engine cleanup')}})}});
  const closing=session.destroy();
  await assert.rejects(closing,AggregateError);
  assert.equal(session.destroy(),closing);
  const next=await openVideoSource(source,{video,factories:{custom:()=>fixture(()=>{})}});
  await next.destroy();
});

test('factory may adopt its accepted initial source without invoking loadSource again',async()=>{
  const calls=[],source={kind:'custom',src:'initial'};
  const session=await openVideoSource(source,{factories:{custom:context=>({
    ...fixture(request=>calls.push(request.src)),initialSourceAccepted:true
  })}});
  assert.deepEqual(calls,[]);
  assert.equal(session.player.sourceRevision,0);
  assert.deepEqual(session.source,source);
  await session.player.loadSource({kind:'custom',src:'next'});
  assert.deepEqual(calls,['next']);assert.equal(session.player.sourceRevision,1);
  assert.deepEqual(session.source,source);
  await session.destroy();
});
test('reload of a factory-adopted source retries transport without replacing logical content',async()=>{
  const calls=[];
  const input={kind:'custom',src:'  initial  '};
  const session=await openVideoSource(input,{factories:{custom:()=>({
    ...fixture(request=>calls.push(request)),initialSourceAccepted:true
  })}});
  try{
    input.src='changed';
    assert.deepEqual(calls,[]);
    assert.equal(session.player.contentRevision,0);
    await session.player.reloadSource();
    assert.deepEqual(calls,[{kind:'custom',src:'initial'}]);
    assert.equal(session.player.sourceRevision,1);
    assert.equal(session.player.contentRevision,0);
  }finally{await session.destroy()}
});
test('adoption is opt-in and malformed adoption flags trigger owned cleanup',async()=>{
  const calls=[];
  const source={kind:'custom',src:'initial'};
  const session=await openVideoSource(source,{factories:{custom:()=>({...fixture(request=>calls.push(request.src)),initialSourceAccepted:false})}});
  assert.deepEqual(calls,['initial']);assert.equal(session.player.sourceRevision,1);
  await session.destroy();
  const log=[];
  await assert.rejects(openVideoSource(source,{factories:{custom:()=>({...fixture(()=>log.push('load'),log),initialSourceAccepted:'true'})}}),TypeError);
  assert.deepEqual(log,['player','engine']);
});

test('session teardown immediately rejects new controller commands and preserves reentrant closing identity',async()=>{
  const video={},source={kind:'custom',src:'initial'},calls=[];
  let finish;
  const gate=new Promise(resolve=>{finish=resolve});
  const options={video,factories:{custom:()=>({...fixture(()=>{},calls),dispose(){calls.push('dispose');return gate}})}};
  const session=await openVideoSource(source,options);
  let reentrant;
  session.player.use({id:'reentrant-close',setup({onCleanup}){onCleanup(()=>{reentrant=session.destroy()})}});
  const closing=session.destroy();
  assert.equal(session.player.destroyed,true);
  assert.equal(reentrant,closing);assert.equal(session.destroy(),closing);
  await assert.rejects(session.player.play(),/destroyed/);
  assert.deepEqual(calls,['player','dispose']);
  await assert.rejects(openVideoSource(source,options),VideoSourceInUseError);
  finish();await closing;
  const reopened=await openVideoSource(source,options);
  await reopened.destroy();
});

test('session teardown refused during plugin setup keeps the controller, engine and reservation intact',async()=>{
  const video={},source={kind:'custom',src:'initial'},calls=[];
  const options={video,factories:{custom:()=>fixture(()=>{},calls)}};
  const session=await openVideoSource(source,options);
  let blocked;
  session.player.use({id:'invalid-close',setup(){blocked=session.destroy()}});
  await assert.rejects(blocked,/during plugin setup/);
  assert.equal(session.player.destroyed,false);
  assert.deepEqual(calls,[]);
  await assert.rejects(openVideoSource(source,options),VideoSourceInUseError);
  const accepted=session.destroy();
  assert.notEqual(accepted,blocked);
  await accepted;
  assert.equal(session.player.destroyed,true);
  assert.deepEqual(calls,['player','engine']);
  const reopened=await openVideoSource(source,options);await reopened.destroy();
});

test('aborting owned Shaka attachment starts disposal without awaiting a stalled attach',async()=>{
  const controller=new AbortController(),video={},calls=[];
  let settleAttach,settleDispose;
  const attachGate=new Promise(resolve=>{settleAttach=resolve});
  const disposeGate=new Promise(resolve=>{settleDispose=resolve});
  class Player{
    attach(){calls.push('attach');return attachGate}
    load(){calls.push('load')}
    destroy(){calls.push('destroy');return disposeGate}
  }
  const opts={video,signal:controller.signal,factories:{shaka:createShakaSourceFactory(Player)}};
  const opening=openVideoSource('/stream.mpd',opts);
  const rejected=assert.rejects(opening,{name:'AbortError'});
  for(let i=0;i<16&&!calls.includes('attach');i++)await Promise.resolve();
  assert.deepEqual(calls,['attach']);
  controller.abort();
  for(let i=0;i<24&&!calls.includes('destroy');i++)await Promise.resolve();
  assert.deepEqual(calls,['attach','destroy']);
  await assert.rejects(openVideoSource({kind:'custom',src:'competing'},{video,factories:{custom:()=>fixture(()=>{})}}),VideoSourceInUseError);
  settleDispose();await rejected;
  settleAttach();await Promise.resolve();
  assert.deepEqual(calls,['attach','destroy']);
  const reopened=await openVideoSource({kind:'custom',src:'next'},{video,factories:{custom:()=>fixture(()=>{})}});
  await reopened.destroy();
});

test('aborting owned Shaka initial load disposes before releasing reservation and ignores late load rejection',async()=>{
  const controller=new AbortController(),video={},calls=[];
  let rejectLoad,settleDispose;
  const loadGate=new Promise((_,reject)=>{rejectLoad=reject});
  const disposeGate=new Promise(resolve=>{settleDispose=resolve});
  class Player{
    async attach(){calls.push('attach')}
    load(){calls.push('load');return loadGate}
    destroy(){calls.push('destroy');return disposeGate}
  }
  const opts={video,signal:controller.signal,factories:{shaka:createShakaSourceFactory(Player)}};
  const opening=openVideoSource('/stream.mpd',opts);
  const reason=Error('opening cancelled');
  const rejected=assert.rejects(opening,error=>error===reason);
  for(let i=0;i<32&&!calls.includes('load');i++)await Promise.resolve();
  assert.deepEqual(calls,['attach','load']);
  controller.abort(reason);
  for(let i=0;i<32&&!calls.includes('destroy');i++)await Promise.resolve();
  assert.deepEqual(calls,['attach','load','destroy']);
  await assert.rejects(openVideoSource({kind:'custom',src:'competing'},{video,factories:{custom:()=>fixture(()=>{})}}),VideoSourceInUseError);
  settleDispose();await rejected;
  rejectLoad(Error('late SDK failure'));await Promise.resolve();
  const next=await openVideoSource({kind:'custom',src:'next'},{video,factories:{custom:()=>fixture(()=>{})}});
  await next.destroy();
  assert.deepEqual(calls,['attach','load','destroy']);
});

test('aborting the opening signal after successful Shaka opening cannot cancel later source commands',async()=>{
  const controller=new AbortController(),video={},calls=[];
  class Player{
    async attach(){calls.push('attach')}
    async load(url){calls.push(url)}
    async destroy(){calls.push('destroy')}
  }
  const session=await openVideoSource('/first.mpd',{video,signal:controller.signal,factories:{shaka:createShakaSourceFactory(Player)}});
  controller.abort();
  await session.player.loadSource({kind:'shaka',src:'/second.mpd'});
  assert.deepEqual(calls,['attach','/first.mpd','/second.mpd']);
  await session.destroy();
  assert.deepEqual(calls,['attach','/first.mpd','/second.mpd','destroy']);
});

test('custom factory cancellation remains cooperative until the factory settles and releases resources',async()=>{
  const video={},controller=new AbortController(),log=[];
  let complete;
  const gate=new Promise(resolve=>{complete=resolve});
  const opts={video,signal:controller.signal,factories:{custom:async()=>{await gate;return fixture(()=>log.push('load'),log)}}};
  const opening=openVideoSource({kind:'custom',src:'a'},opts);
  const rejected=assert.rejects(opening,{name:'AbortError'});
  controller.abort();
  await assert.rejects(openVideoSource({kind:'custom',src:'b'},{video,factories:{custom:()=>fixture(()=>{})}}),VideoSourceInUseError);
  assert.deepEqual(log,[]);
  complete();await rejected;
  assert.deepEqual(log,['player','engine']);
});


test('source opening rejects invalid factories and releases the reservation after combined cleanup failures',async()=>{
  const video={},source={kind:'custom',src:'movie'};
  for(const custom of [null,1,()=>null,()=>({provider:{},dispose:1})]){
    await assert.rejects(openVideoSource(source,{video,factories:{custom}}),TypeError);
  }
  for(const candidate of [null,1,'video'])await assert.rejects(openVideoSource(source,{video:candidate,factories:{custom:()=>fixture(()=>{})}}),TypeError);
  const failure=new Error('load failed'),playerCleanup=new Error('provider cleanup failed'),engineCleanup=new Error('engine cleanup failed');
  const custom=()=>({
    provider:{getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},loadSource(){throw failure},destroy(){throw playerCleanup}},
    dispose(){throw engineCleanup}
  });
  await assert.rejects(openVideoSource(source,{video,factories:{custom}}),error=>{
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors[0],failure);
    assert.equal(error.errors.length,3);
    assert.equal(error.errors[2],engineCleanup);
    return true;
  });
  const session=await openVideoSource(source,{video,factories:{custom:()=>fixture(()=>{})}});
  await session.destroy();
});

test('unsupported HLS and failed attachment cleanup do not retain the media reservation',async()=>{
  class Unsupported{static isSupported(){return false}}
  const video={load(){},canPlayType:()=>''};
  await assert.rejects(openVideoSource('/stream.m3u8',{video,factories:{hls:createHlsSourceFactory(Unsupported)}}),/HLS is not supported/);
  const attachFailure=new Error('attach failed'),cleanupFailure=new Error('cleanup failed');
  class Broken{
    static isSupported(){return true}
    attachMedia(){throw attachFailure}
    destroy(){throw cleanupFailure}
  }
  await assert.rejects(openVideoSource('/stream.m3u8',{video,factories:{hls:createHlsSourceFactory(Broken)}}),error=>{
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors,[attachFailure,cleanupFailure]);
    return true;
  });
  const session=await openVideoSource('/movie.mp4',{video});
  await session.destroy();
});
