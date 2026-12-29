import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createImaDaiHlsSourceFactory,createImaDaiShakaSourceFactory,createImaDaiContentCoordinates,ImaDaiStreamError} from '../src/ads/dai.js';
import {openVideoSource} from '../src/browser.js';
import {VideoSessionCleanupError,createVideoSessionManager} from '../src/session.js';
import {createVideoChapters,createChapterNavigation} from '../src/chapters.js';
import {createVideoResume} from '../src/resume.js';

async function flush(){for(let i=0;i<80;i++)await Promise.resolve()}
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
const names=['CUEPOINTS_CHANGED','LOADED','ERROR','AD_BREAK_STARTED','AD_BREAK_ENDED','AD_PERIOD_STARTED','AD_PERIOD_ENDED','AD_PROGRESS','SKIPPABLE_STATE_CHANGED'];
function target(){
  const listeners=new Map(),saved=[];
  return {
    add(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn);saved.push([name,fn])},
    remove(name,fn){listeners.get(name)?.delete(fn)},
    emit(name,...args){for(const fn of [...(listeners.get(name)??[])])fn(...args)},
    count(){return [...listeners.values()].reduce((sum,list)=>sum+list.size,0)},
    saved
  };
}
function fixture(options={}){
  const calls=[],managers=[],engines=[],states=[],errors=[],handles=[],documentEvents=target();
  const doc={addEventListener:(...args)=>documentEvents.add(...args),removeEventListener:(...args)=>documentEvents.remove(...args)};
  const media=target();
  const video={ownerDocument:doc,paused:true,controls:true,autoplay:true,playbackRate:1.5,srcObject:null,
    currentTime:0,duration:20,ended:false,seeking:false,volume:1,muted:false,readyState:4,
    seekable:{length:1,start:()=>0,end:()=>20},buffered:{length:0},
    getAttribute:()=>null,querySelector:()=>null,removeAttribute(name){calls.push('clear:'+name)},
    load(){calls.push('media-load')},pause(){this.paused=true;calls.push('pause')},play(){this.paused=false;calls.push('play');return Promise.resolve()},
    addEventListener:(...args)=>media.add(...args),removeEventListener:(...args)=>media.remove(...args)};
  const adUiElement={ownerDocument:doc};
  class Manager{
    constructor(element,ui){assert.equal(element,video);assert.equal(ui,adUiElement);this.boundary=target();managers.push(this);calls.push('manager')}
    addEventListener(...args){this.boundary.add(...args)}
    removeEventListener(...args){this.boundary.remove(...args)}
    requestStream(request){calls.push(['request',request]);if(options.syncLoad)this.loaded()}
    emit(name,data={}){this.boundary.emit(name,{getStreamData:()=>data})}
    loaded(data={url:options.dash?'https://example.test/stream.mpd':'https://example.test/stream.m3u8',manifestFormat:options.dash?'dash':'hls',streamId:'sample'}){this.emit('LOADED',data)}
    reset(){calls.push('reset');if(options.resetFailure)throw Error('reset failed')}
    processMetadata(...args){calls.push(['metadata',...args])}
    contentTimeForStreamTime(time){return Math.max(0,time-2)}
    streamTimeForContentTime(time){return time+2}
    previousCuePointForStreamTime(time){return this.cuepoints?.filter(point=>point.start<=time).at(-1)??null}
    setCuePoints(points){this.cuepoints=points;this.emit('CUEPOINTS_CHANGED',{cuepoints:points})}
    getAdSkippableState(){return this.skippable===true}
  }
  class Hls{
    static isSupported(){return !options.unsupported}
    constructor(){this.boundary=target();this.levels=[];this.manualLevel=-1;this.currentLevel=-1;this.latestLevelDetails=options.unknownLive?null:{live:options.live??false};this.audioTracks=[{name:'English',lang:'en'}];this.audioTrack=0;this.subtitleTracks=[{name:'French',lang:'fr'}];this.subtitleTrack=0;this.subtitleDisplay=true;if(options.lateTracks){delete this.audioTracks;delete this.audioTrack;delete this.subtitleTracks;delete this.subtitleTrack}engines.push(this);calls.push('engine')}
    on(...args){this.boundary.add(...args)}
    off(...args){this.boundary.remove(...args)}
    attachMedia(element){assert.equal(element,video);calls.push('attach')}
    loadSource(url){calls.push(['load',url]);if(options.syncManifest)this.manifest()}
    manifest(){if(options.lateTracks){this.audioTracks=[{name:'English',lang:'en'}];this.audioTrack=0;this.subtitleTracks=[{name:'French',lang:'fr'}];this.subtitleTrack=0}this.boundary.emit('hlsManifestParsed','hlsManifestParsed',{})}
    metadata(samples){this.boundary.emit('hlsFragParsingMetadata','hlsFragParsingMetadata',{samples})}
    fail(fatal=true){this.boundary.emit('hlsError','hlsError',{fatal})}
    destroy(){calls.push('engine-destroy');if(options.destroyFailure)throw Error('engine destroy failed')}
  }
  class Shaka{
    static isBrowserSupported(){return !options.unsupported}
    constructor(){
      this.boundary=target();this.live=options.live??false;this.abr=true;
      engines.push(this);calls.push('shaka');
    }
    addEventListener(...args){this.boundary.add(...args)}
    removeEventListener(...args){this.boundary.remove(...args)}
    async attach(element){assert.equal(element,video);calls.push('attach');await options.attachGate?.promise}
    async load(url,startTime,mimeType){
      calls.push(['dash-load',url,startTime,mimeType]);await options.loadGate?.promise;
    }
    isLive(){return this.live}
    getVariantTracks(){return [{id:1,height:360,bandwidth:1000000,active:true,audioId:1}]}
    getTextTracks(){return []}
    getConfiguration(){return {abr:{enabled:this.abr}}}
    configure(path,value){assert.equal(path,'abr.enabled');this.abr=value;return true}
    selectVariantTrack(){}
    selectTextTrack(){}
    region(detail){this.boundary.emit('timelineregionenter',{detail})}
    fail(severity=2){this.boundary.emit('error',{detail:{severity,code:1,message:'Shaka failed'}})}
    async destroy(){calls.push('engine-destroy');await options.destroyGate?.promise;if(options.destroyFailure)throw Error('engine destroy failed')}
  }
  const api={StreamManager:Manager,StreamEvent:{Type:Object.fromEntries(names.map(name=>[name,name]))}};
  const request={videoId:'sample'},source={kind:'dai',src:'movie'};
  const factory=(options.dash?createImaDaiShakaSourceFactory:createImaDaiHlsSourceFactory)(api,options.dash?Shaka:Hls,{adUiElement,createRequest:()=>request,onState:value=>states.push(value),onSession:value=>handles.push(value),onError:error=>errors.push(error),...options.factory});
  const controller=new AbortController();
  const open=(signal=controller.signal)=>openVideoSource(source,{video,factories:{dai:factory},signal});
  return {api,Hls,Shaka,video,media,documentEvents,adUiElement,source,request,factory,open,controller,calls,managers,engines,states,errors,handles,
    manager:()=>managers.at(-1),engine:()=>engines.at(-1)};
}

test('DAI accepts a manifest once, forwards raw ID3 and preserves SDK ownership of ad periods',async()=>{
  const f=fixture(),pending=f.open();await flush();
  assert.deepEqual(f.calls,['manager','engine','attach',['request',f.request]]);
  f.manager().loaded();f.manager().loaded();
  const bytes=new Uint8Array([73,68,51]);
  f.engine().metadata([{data:bytes,pts:1.25},{data:'text',pts:2},{data:bytes,pts:NaN},{data:new Uint8Array(),pts:0}]);
  f.engine().manifest();const session=await pending;
  assert.equal(f.calls.filter(x=>Array.isArray(x)&&x[0]==='load').length,1);
  assert.deepEqual(f.calls.filter(x=>Array.isArray(x)&&x[0]==='metadata'),[['metadata','ID3',bytes,1.25]]);
  const handle=f.handles[0];assert.equal(handle.toContentTime(8),6);
  assert.equal(handle.getState().phase,'stream');assert.equal(Object.isFrozen(handle.getState()),true);
  assert.equal(session.player.capabilities.seek,false);assert.equal(session.player.capabilities.playbackRate,false);
  assert.equal(session.player.capabilities.goLive,false);assert.equal(session.player.capabilities.source,false);
  assert.equal(f.video.controls,false);assert.equal(f.video.autoplay,false);assert.equal(f.video.playbackRate,1);
  await assert.rejects(session.player.seek(5),{name:'UnsupportedOperationError'});
  await session.player.play();
  f.manager().emit('AD_BREAK_STARTED');f.manager().emit('AD_PERIOD_STARTED');
  f.manager().skippable=true;f.manager().emit('AD_PROGRESS',{adProgressData:{currentTime:1,duration:3}});
  assert.deepEqual(handle.getState().progress,{currentTime:1,duration:3});
  assert.equal(handle.getState().skippable,true);
  await assert.rejects(session.player.setQuality('auto'),ImaDaiStreamError);
  f.manager().emit('AD_BREAK_ENDED');assert.equal(handle.getState().inAd,true);
  f.manager().emit('AD_PERIOD_ENDED');assert.equal(handle.getState().inAd,false);
  assert.equal(handle.getState().progress,null);
  f.manager().emit('AD_PERIOD_STARTED');assert.equal(handle.getState().inAd,true);
  f.manager().emit('AD_PROGRESS',{adProgressData:{currentTime:8,duration:3}});assert.equal(handle.getState().progress,null);
  f.manager().emit('AD_PERIOD_ENDED');await session.player.setQuality('auto');
  assert.equal(f.engine().nextLevel,-1);
  const old=f.manager().boundary.saved.find(([name])=>name==='AD_PERIOD_STARTED')[1];
  await session.destroy();await session.destroy();
  assert.equal(f.manager().boundary.count(),0);assert.equal(f.engine().boundary.count(),0);
  assert.equal(f.video.controls,true);assert.equal(f.video.autoplay,true);assert.equal(f.video.playbackRate,1.5);
  assert.equal(handle.getState().phase,'disposed');old({});assert.equal(handle.getState().phase,'disposed');
  assert.throws(()=>handle.toContentTime(5),ImaDaiStreamError);
  assert.equal(f.calls.filter(x=>x==='reset').length,1);
  assert.equal(f.calls.filter(x=>x==='engine-destroy').length,1);
});

test('synchronous SDK events settle safely; runtime DAI failure pauses and reports without fallback',async()=>{
  const f=fixture({syncLoad:true,syncManifest:true}),session=await f.open();
  const observed=[];session.player.subscribeErrors(error=>observed.push(error));
  await session.player.play();
  f.manager().emit('ERROR',{errorMessage:'stream failed'});
  assert.equal(f.video.paused,true);assert.equal(f.handles[0].getState().phase,'failed');
  assert.equal(observed[0].provider,'ima-dai');assert.equal(observed[0].fatal,true);
  assert.equal(f.errors[0].message,'stream failed');await assert.rejects(session.player.play(),ImaDaiStreamError);
  f.manager().emit('ERROR',{errorMessage:'duplicate'});assert.equal(observed.length,1);
  await session.destroy();
});

test('opening rejects invalid manifests, explicit SDK failure and fatal HLS initialization errors',async()=>{
  for(const reason of ['missing','dash','scheme','credentials','sdk','hls']){
    const f=fixture(),pending=f.open(),rejected=assert.rejects(pending);
    await flush();
    if(reason==='sdk')f.manager().emit('ERROR',{errorMessage:'no stream'});
    else if(reason==='hls'){f.manager().loaded();f.engine().fail()}
    else f.manager().loaded({
      url:reason==='missing'?'':reason==='scheme'?'javascript:alert(1)':reason==='credentials'?'https://a:b@example.test/manifest.m3u8':'https://example.test/manifest.mpd',
      manifestFormat:reason==='dash'?'dash':'hls'
    });
    await rejected;assert.equal(f.manager().boundary.count(),0);assert.equal(f.engine().boundary.count(),0);
    assert.ok(f.calls.includes('reset'));assert.ok(f.calls.includes('engine-destroy'));
  }
});

test('abort and timeout dispose the owned opening and prevent late manifest work',async t=>{
  const f=fixture(),pending=f.open(),rejected=assert.rejects(pending,{name:'AbortError'});
  await flush();const old=f.manager().boundary.saved.find(([name])=>name==='LOADED')[1];
  f.controller.abort();await rejected;old({getStreamData:()=>({url:'https://example.test/a.m3u8'})});
  assert.equal(f.calls.some(x=>Array.isArray(x)&&x[0]==='load'),false);
  assert.equal(f.manager().boundary.count(),0);
  t.mock.timers.enable({apis:['setTimeout']});
  const timed=fixture({factory:{timeoutMs:100}}),opening=timed.open(),failure=assert.rejects(opening,/timed out/);
  await flush();t.mock.timers.tick(100);await failure;
  assert.equal(timed.engine().boundary.count(),0);assert.ok(timed.calls.includes('reset'));
});

test('request creation is cooperative and cancelled before allocating SDK resources',async()=>{
  const hold=deferred(),f=fixture({factory:{createRequest:()=>hold.promise}});
  const pending=f.open(),failure=assert.rejects(pending,{name:'AbortError'});
  await flush();f.controller.abort();hold.resolve({});await failure;
  assert.equal(f.managers.length,0);assert.equal(f.engines.length,0);
});

test('cleanup failure retains factory reservation and attempts all cleanup steps',async()=>{
  const f=fixture({syncLoad:true,syncManifest:true,resetFailure:true}),session=await f.open();
  await assert.rejects(session.destroy(),AggregateError);
  assert.ok(f.calls.includes('engine-destroy'));assert.ok(f.calls.includes('clear:src'));
  await assert.rejects(f.open(),/already owns/);
  const bad=fixture({resetFailure:true}),pending=bad.open(),failure=assert.rejects(pending,VideoSessionCleanupError);
  await flush();bad.manager().emit('ERROR',{errorMessage:'failed'});await failure;
  assert.ok(bad.calls.includes('engine-destroy'));
});

test('configuration and media ownership reject invalid boundaries without starting a stream',async()=>{
  const f=fixture();
  assert.throws(()=>createImaDaiHlsSourceFactory(null,f.Hls),TypeError);
  assert.throws(()=>createImaDaiHlsSourceFactory({...f.api,StreamEvent:{Type:{}}},f.Hls),TypeError);
  assert.throws(()=>createImaDaiHlsSourceFactory(f.api,f.Hls),TypeError);
  assert.throws(()=>createImaDaiHlsSourceFactory(f.api,f.Hls,{adUiElement:f.adUiElement,createRequest:()=>({}),timeoutMs:0}),RangeError);
  f.video.paused=false;await assert.rejects(f.open(),/empty, paused/);f.video.paused=true;
  const noHls=fixture({unsupported:true});await assert.rejects(noHls.open(),/HLS.js is required/);
  const invalid=fixture({factory:{createRequest:()=>null}});await assert.rejects(invalid.open(),TypeError);assert.equal(invalid.managers.length,0);
});


test('SDK UI ownership cannot be shared across independent factory instances',async()=>{
  const f=fixture({syncLoad:true,syncManifest:true}),first=await f.open();
  const another=createImaDaiHlsSourceFactory(f.api,f.Hls,{adUiElement:f.adUiElement,createRequest:()=>f.request});
  const anotherVideo={...f.video,controls:false};
  await assert.rejects(another({source:f.source,video:anotherVideo}),/already owns/);
  await first.destroy();
  // The shared UI is no longer reserved after terminal cleanup.
  const second=await f.open();await second.destroy();
});

test('a stream request aborted during SDK attach is never issued',async()=>{
  const f=fixture();
  const attach=f.Hls.prototype.attachMedia;
  f.Hls.prototype.attachMedia=function(video){attach.call(this,video);f.controller.abort()};
  await assert.rejects(f.open(),{name:'AbortError'});
  assert.equal(f.calls.some(x=>Array.isArray(x)&&x[0]==='request'),false);
  assert.equal(f.manager().boundary.count(),0);assert.ok(f.calls.includes('engine-destroy'));
});


test('SDK state notifications and settings remain scoped to ad ownership and unsubscribe correctly',async()=>{
  const f=fixture({syncLoad:true,syncManifest:true}),session=await f.open();
  const player=session.player,handle=f.handles[0];
  const audio=(await player.getAudioTracks())[0].id,text=(await player.getTextTracks())[0].id;
  let notices=0;
  const stop=player.subscribe(()=>notices++);
  f.manager().emit('AD_PERIOD_STARTED');
  assert.equal(notices,1);
  await assert.rejects(player.setAudioTrack(audio),ImaDaiStreamError);
  await assert.rejects(player.setTextTrack(null),ImaDaiStreamError);
  f.manager().skippable=true;f.manager().emit('SKIPPABLE_STATE_CHANGED');
  assert.equal(handle.getState().skippable,true);
  f.manager().emit('AD_PERIOD_ENDED');
  await player.setAudioTrack(audio);await player.setTextTrack(text);await player.setTextTrack(null);
  assert.equal(f.engine().subtitleTrack,-1);assert.equal(notices,3);
  assert.throws(()=>handle.toContentTime(-1),RangeError);
  f.manager().contentTimeForStreamTime=()=>NaN;assert.equal(handle.toContentTime(2),null);
  stop();f.manager().emit('AD_PERIOD_STARTED');assert.equal(notices,3);
  await player.pause();await session.destroy();
  assert.equal(f.manager().boundary.count(),0);assert.equal(f.engine().boundary.count(),0);
});

test('metadata errors stop the DAI session instead of silently continuing without SDK tracking',async()=>{
  const f=fixture({syncLoad:true,syncManifest:true}),session=await f.open(),seen=[];
  const stop=session.player.subscribeErrors(error=>seen.push(error));
  f.manager().processMetadata=()=>{throw Error('metadata processing failed')};
  await session.player.play();
  f.engine().metadata([{data:new Uint8Array([73,68,51]),pts:1}]);
  assert.equal(f.video.paused,true);assert.equal(f.handles[0].getState().phase,'failed');
  assert.equal(seen.length,1);assert.equal(seen[0].message,'metadata processing failed');
  await assert.rejects(session.player.play(),ImaDaiStreamError);
  stop();await session.destroy();
});

test('only the correct source kind and dedicated empty media can start DAI',async()=>{
  const f=fixture();
  await assert.rejects(f.factory({source:{kind:'native',src:'movie'},video:f.video}),TypeError);
  await assert.rejects(f.factory({source:f.source,video:undefined}),TypeError);
  const external={...f.video,ownerDocument:{}};
  await assert.rejects(f.factory({source:f.source,video:external}),/share a document/);
  for(const video of [{...f.video,srcObject:{}},{...f.video,getAttribute:()=>'/old.mp4'},{...f.video,querySelector:()=>({})}])
    await assert.rejects(f.factory({source:f.source,video}),/empty, paused/);
  assert.equal(f.managers.length,0);
});

test('ad-state observers cannot own the SDK transaction',async()=>{
  const f=fixture({syncLoad:true,syncManifest:true,factory:{
    onState(){throw Error('observer failed')},
    onSession(){return Promise.reject(Error('session observer failed'))},
    onError(){return Promise.reject(Error('report failed'))}
  }});
  const session=await f.open();
  await session.player.play();f.manager().emit('AD_PERIOD_STARTED');
  await session.destroy();await flush();
  assert.equal(f.manager().boundary.count(),0);
});

test('a fatal attach error does not send a DAI stream request',async()=>{
  const f=fixture();
  const attach=f.Hls.prototype.attachMedia;
  f.Hls.prototype.attachMedia=function(video){attach.call(this,video);this.fail()};
  await assert.rejects(f.open(),/HLS DAI initialization failed/);
  assert.equal(f.calls.some(x=>Array.isArray(x)&&x[0]==='request'),false);
  assert.equal(f.engine().boundary.count(),0);
});


test('opt-in DAI seek binds SDK cuepoints to the actual media and completes only matching breaks',async()=>{
  const f=fixture({syncLoad:true,syncManifest:true,factory:{enableVodSeeking:true}}),session=await f.open();
  const player=session.player,handle=f.handles[0];
  assert.equal(player.capabilities.seek,true);assert.equal(handle.getState().seek.ready,false);
  await assert.rejects(player.seek(10),/not ready/);
  const points=[{start:0,end:2,played:true},{start:5,end:7,played:false},{start:12,end:14,played:false}];
  f.manager().setCuePoints(points);assert.equal(handle.getState().seek.ready,true);
  f.video.currentTime=3;
  assert.equal(handle.toStreamTime(14),16);
  await player.seek(16);assert.equal(f.video.currentTime,5);assert.equal(handle.getState().seek.pending,true);
  assert.equal(f.video.paused,true); // No implicit play.
  f.manager().emit('AD_BREAK_STARTED');f.manager().emit('AD_PERIOD_STARTED');
  await assert.rejects(player.seek(8),/already pending/);
  points[1].played=true;f.video.currentTime=7;
  f.manager().emit('AD_BREAK_ENDED');assert.equal(f.video.currentTime,7);
  f.manager().emit('AD_PERIOD_ENDED');assert.equal(f.video.currentTime,12);
  f.manager().emit('AD_BREAK_STARTED');f.manager().emit('AD_PERIOD_STARTED');
  points[2].played=true;f.video.currentTime=14;
  f.manager().emit('AD_PERIOD_ENDED');assert.equal(f.video.currentTime,14);
  f.manager().emit('AD_BREAK_ENDED');assert.equal(f.video.currentTime,16);
  assert.equal(handle.getState().seek.pending,false);
  f.engine().latestLevelDetails.live=true;
  await assert.rejects(player.seek(10),/not ready/);
  await session.destroy();assert.equal(handle.getState().seek.ready,false);
});

test('DAI seeks respect disjoint media ranges and never skip an unreachable required break',async()=>{
  const f=fixture({syncLoad:true,syncManifest:true,factory:{enableVodSeeking:true}});
  const session=await f.open();
  try{
    f.video.currentTime=3;
    f.video.seekable={length:2,start:i=>[0,8][i],end:i=>[4,20][i]};
    const point={start:5,end:7,played:false};
    f.manager().setCuePoints([point]);
    await assert.rejects(session.player.seek(12),/destination is not available/);
    assert.equal(f.video.currentTime,3);
    assert.equal(f.handles[0].getState().seek.pending,false);
    point.played=true;
    await assert.rejects(session.player.seek(6),/destination is not available/);
    assert.equal(f.video.currentTime,3);
    await session.player.seek(8);
    assert.equal(f.video.currentTime,8);
  }finally{await session.destroy()}
});

test('default DAI disables VOD seeking, opt-in mode validates required SDK contracts',async()=>{
  const f=fixture({syncLoad:true,syncManifest:true}),session=await f.open();
  assert.equal(f.handles[0].getState().seek,null);
  assert.equal(f.handles[0].cancelPendingSeek(),false);
  assert.throws(()=>f.handles[0].toStreamTime(3),/not ready/);
  await session.destroy();
  assert.throws(()=>createImaDaiHlsSourceFactory(f.api,f.Hls,{adUiElement:f.adUiElement,createRequest:()=>({}),enableVodSeeking:1}),TypeError);
  const missing=fixture({factory:{enableVodSeeking:true}});
  missing.api.StreamManager.prototype.previousCuePointForStreamTime=undefined;
  await assert.rejects(missing.open(),/does not expose VOD seeking methods/);
  assert.ok(missing.calls.includes('engine-destroy'));
});


test('seek readiness follows HLS metadata without duplicate SDK-state publications on ordinary timeupdates',async()=>{
  const f=fixture({syncLoad:true,syncManifest:true,factory:{enableVodSeeking:true}}),session=await f.open();
  const handle=f.handles[0];
  f.engine().latestLevelDetails=null;
  f.manager().setCuePoints([]);
  assert.equal(handle.getState().seek.ready,false);
  const notices=f.states.length;
  f.media.emit('timeupdate');
  assert.equal(f.states.length,notices);
  f.engine().latestLevelDetails={live:false};
  f.engine().boundary.emit('hlsLevelLoaded','hlsLevelLoaded',{});
  assert.equal(handle.getState().seek.ready,true);
  assert.equal(f.states.length,notices+1);
  f.media.emit('timeupdate');f.media.emit('seeked');
  assert.equal(f.states.length,notices+1);
  f.engine().latestLevelDetails.live=true;
  f.engine().boundary.emit('hlsLevelUpdated','hlsLevelUpdated',{});
  assert.equal(handle.getState().seek.ready,false);
  assert.equal(f.states.length,notices+2);
  await session.destroy();
  assert.equal(f.media.count(),0);assert.equal(f.engine().boundary.count(),0);
});


test('full-service DASH VOD shares DAI lifetime and forwards Shaka manifest events with exact timestamps',async()=>{
  const f=fixture({dash:true,syncLoad:true,factory:{enableVodSeeking:true,configure(engine){assert.equal(engine,f.engine());engine.configure('abr.enabled',false)}}});
  const session=await f.open(),player=session.player,handle=f.handles[0];
  assert.deepEqual(f.calls,['manager','shaka','attach',['request',f.request],['dash-load','https://example.test/stream.mpd',undefined,'application/dash+xml']]);
  assert.equal(handle.getState().phase,'stream');assert.equal(player.capabilities.seek,true);
  f.engine().region({schemeIdUri:'urn:other',startTime:4,eventNode:{attributes:{messageData:'ignore'}}});
  f.engine().region({schemeIdUri:'urn:google:dai:2018',startTime:1.5,eventNode:{attributes:{messageData:'google_one'}}});
  f.engine().region({schemeIdUri:'urn:google:dai:2018',startTime:2,eventElement:{attributes:{messageData:{value:'google_two'}}}});
  assert.deepEqual(f.calls.filter(x=>Array.isArray(x)&&x[0]==='metadata'),[
    ['metadata','urn:google:dai:2018','google_one',1.5],['metadata','urn:google:dai:2018','google_two',2]
  ]);
  f.manager().setCuePoints([{start:0,end:2,played:true},{start:5,end:7,played:false}]);
  f.video.currentTime=3;
  await player.seek(10);assert.equal(f.video.currentTime,5);
  f.manager().emit('AD_BREAK_STARTED');f.manager().emit('AD_PERIOD_STARTED');
  await assert.rejects(player.setQuality('auto'),ImaDaiStreamError);
  f.manager().cuepoints[1].played=true;f.video.currentTime=7;
  f.manager().emit('AD_BREAK_ENDED');f.manager().emit('AD_PERIOD_ENDED');
  assert.equal(f.video.currentTime,10);assert.equal(handle.getState().seek.pending,false);
  await player.setQuality('auto');assert.equal(f.engine().abr,true);
  await session.destroy();assert.equal(f.engine().boundary.count(),0);assert.equal(f.manager().boundary.count(),0);
  assert.equal(f.media.count(),0);assert.equal(handle.getState().phase,'disposed');
});

test('DASH opening waits for Shaka load and awaits disposal after cancellation of attach or load',async()=>{
  for(const phase of ['attach','load']){
    const hold=deferred(),destroyGate=deferred();
    const f=fixture({dash:true,syncLoad:true,[phase+'Gate']:hold,destroyGate});
    const pending=f.open(),rejected=assert.rejects(pending,{name:'AbortError'});
    await flush();
    const requests=()=>f.calls.filter(x=>Array.isArray(x)&&x[0]==='request').length;
    assert.equal(requests(),phase==='attach'?0:1);
    f.controller.abort();await flush();
    assert.ok(f.calls.includes('engine-destroy'));
    let settled=false;rejected.then(()=>{settled=true});await flush();assert.equal(settled,false);
    hold.resolve();await flush();
    assert.equal(requests(),phase==='attach'?0:1);
    destroyGate.resolve();await rejected;
    assert.equal(f.engine().boundary.count(),0);assert.equal(f.handles.length,0);
  }
});

test('DASH rejects wrong manifest format, live playback and fatal initialization errors',async()=>{
  for(const mode of ['format','live','fatal','load rejection']){
    const gate=deferred(),f=fixture({dash:true,syncLoad:false,live:mode==='live',loadGate:mode==='load rejection'?gate:undefined});
    const pending=f.open(),rejected=assert.rejects(pending);await flush();
    if(mode==='format')f.manager().loaded({url:'https://example.test/stream.m3u8',manifestFormat:'hls'});
    else if(mode==='fatal')f.engine().fail();
    else{
      f.manager().loaded();
      if(mode==='load rejection')gate.reject(Error('load rejected'));
    }
    await rejected;assert.ok(f.calls.includes('reset'));assert.ok(f.calls.includes('engine-destroy'));
    assert.equal(f.engine().boundary.count(),0);assert.equal(f.handles.length,0);
  }
});

test('malformed DASH advertising metadata fails closed and never reaches the SDK',async()=>{
  const f=fixture({dash:true,syncLoad:true}),session=await f.open(),errors=[];
  session.player.subscribeErrors(error=>errors.push(error));
  await session.player.play();
  f.engine().region({schemeIdUri:'urn:google:dai:2018',startTime:NaN,eventNode:{attributes:{messageData:'google_invalid'}}});
  assert.equal(f.video.paused,true);assert.equal(f.handles[0].getState().phase,'failed');
  assert.equal(errors[0].message,'Invalid DASH DAI timed metadata');
  assert.equal(f.calls.filter(x=>Array.isArray(x)&&x[0]==='metadata').length,0);
  await session.destroy();
});

test('Shaka configuration, browser support and asynchronous cleanup failures are explicit',async()=>{
  const f=fixture({dash:true,unsupported:true});
  await assert.rejects(f.open(),/Shaka is not supported/);
  const config=fixture({dash:true,factory:{configure(){throw Error('configuration rejected')}}});
  await assert.rejects(config.open(),/configuration rejected/);
  assert.ok(config.calls.includes('engine-destroy'));
  const cleanup=fixture({dash:true,syncLoad:true,destroyFailure:true}),session=await cleanup.open();
  await assert.rejects(session.destroy(),AggregateError);
  await assert.rejects(cleanup.open(),/already owns/);
  assert.ok(cleanup.calls.includes('clear:src'));
});


test('explicit HLS live mode waits for confirmed media playlist and never exposes VOD seek',async()=>{
  const f=fixture({syncLoad:true,syncManifest:true,unknownLive:true,factory:{streamMode:'live'}});
  let accepted=false;
  const opening=f.open().then(value=>{accepted=true;return value});
  await flush();assert.equal(accepted,false);assert.equal(f.handles.length,0);
  f.engine().latestLevelDetails={live:true};
  f.engine().boundary.emit('hlsLevelLoaded','hlsLevelLoaded',{});
  const session=await opening,handle=f.handles[0];
  assert.equal(handle.getState().streamMode,'live');
  assert.equal((await session.player.getState()).live,true);
  assert.equal(session.player.capabilities.seek,false);assert.equal(session.player.capabilities.goLive,false);
  assert.equal(handle.getState().seek,null);
  await assert.rejects(session.player.seek(10),{name:'UnsupportedOperationError'});
  f.manager().contentTimeForStreamTime=value=>value;
  assert.equal(handle.toContentTime(14),14);
  f.manager().emit('AD_PERIOD_STARTED');
  assert.equal(handle.getState().inAd,true);
  await assert.rejects(session.player.setQuality('auto'),ImaDaiStreamError);
  f.manager().emit('AD_PERIOD_ENDED');assert.equal(handle.getState().inAd,false);
  // A finite ended playlist does not become a seek-authorized VOD.
  f.engine().latestLevelDetails.live=false;
  f.engine().boundary.emit('hlsLevelUpdated','hlsLevelUpdated',{});
  assert.equal(handle.getState().streamMode,'live');assert.equal(session.player.capabilities.seek,false);
  await session.destroy();assert.equal(f.engine().boundary.count(),0);
});

test('HLS default auto preserves early acceptance and publishes late mode evidence once',async()=>{
  const f=fixture({syncLoad:true,syncManifest:true,unknownLive:true}),session=await f.open();
  const handle=f.handles[0],notices=f.states.length;
  assert.equal(handle.getState().streamMode,'unknown');
  f.engine().latestLevelDetails={live:true};
  f.engine().boundary.emit('hlsLevelLoaded','hlsLevelLoaded',{});
  assert.equal(handle.getState().streamMode,'live');assert.equal(f.states.length,notices+1);
  f.engine().boundary.emit('hlsLevelUpdated','hlsLevelUpdated',{});
  assert.equal(f.states.length,notices+1);
  await session.destroy();
});

test('explicit live Shaka accepts full-service DASH and preserves manifest metadata processing',async()=>{
  const f=fixture({dash:true,live:true,syncLoad:true,factory:{streamMode:'live'}}),session=await f.open();
  assert.equal(f.handles[0].getState().streamMode,'live');assert.equal((await session.player.getState()).live,true);
  assert.equal(session.player.capabilities.seek,false);assert.equal(session.player.capabilities.goLive,false);
  f.engine().region({schemeIdUri:'urn:google:dai:2018',startTime:8,eventNode:{attributes:{messageData:'google_live'}}});
  assert.deepEqual(f.calls.filter(x=>Array.isArray(x)&&x[0]==='metadata'),[['metadata','urn:google:dai:2018','google_live',8]]);
  await session.player.play();f.manager().emit('AD_PERIOD_STARTED');
  assert.equal(f.handles[0].getState().phase,'ad');
  f.manager().emit('AD_PERIOD_ENDED');assert.equal(f.handles[0].getState().phase,'stream');
  await session.destroy();
  assert.equal(f.manager().boundary.count(),0);assert.equal(f.engine().boundary.count(),0);
});

test('explicit mode mismatch cannot accept an ordinary source as live or a live source as VOD',async()=>{
  for(const dash of [false,true]){
    for(const [streamMode,live] of [['vod',true],['live',false]]){
      const f=fixture({dash,live,syncLoad:true,syncManifest:true,factory:{streamMode}});
      await assert.rejects(f.open(),/Expected confirmed DAI/);
      assert.equal(f.handles.length,0);assert.ok(f.calls.includes('engine-destroy'));
    }
  }
  const f=fixture();
  for(const factory of [{streamMode:'invalid'},{streamMode:'live',enableVodSeeking:true}]){
    assert.throws(()=>createImaDaiHlsSourceFactory(f.api,f.Hls,{adUiElement:f.adUiElement,createRequest:()=>({}),...factory}),TypeError);
  }
});

test('explicit live HLS with unknown playlist mode aborts or times out without accepting',async t=>{
  const f=fixture({syncLoad:true,syncManifest:true,unknownLive:true,factory:{streamMode:'live'}});
  const opening=f.open(),rejected=assert.rejects(opening,{name:'AbortError'});
  await flush();f.controller.abort();await rejected;
  assert.equal(f.handles.length,0);assert.equal(f.engine().boundary.count(),0);
  t.mock.timers.enable({apis:['setTimeout']});
  const timed=fixture({syncLoad:true,syncManifest:true,unknownLive:true,factory:{streamMode:'live',timeoutMs:100}});
  const pending=timed.open(),failure=assert.rejects(pending,/timed out/);
  await flush();t.mock.timers.tick(100);await failure;
  assert.equal(timed.handles.length,0);assert.ok(timed.calls.includes('engine-destroy'));
});


test('fatal transport errors terminate live DAI even without a public error observer',async()=>{
  for(const dash of [false,true]){
    const f=fixture({dash,live:true,syncLoad:true,syncManifest:true,factory:{streamMode:'live'}}),session=await f.open();
    await session.player.play();
    if(dash)f.engine().fail(1);else f.engine().fail(false);
    assert.equal(f.handles[0].getState().phase,'stream');assert.equal(f.video.paused,false);
    if(dash)f.engine().fail();else f.engine().fail();
    assert.equal(f.handles[0].getState().phase,'failed');assert.equal(f.video.paused,true);
    await assert.rejects(session.player.play(),ImaDaiStreamError);
    assert.equal(f.errors.length,1);
    await session.destroy();assert.equal(f.engine().boundary.count(),0);assert.equal(f.media.count(),0);
  }
});

test('one owned transport error observer preserves error details without duplicates',async()=>{
  for(const dash of [false,true]){
    const f=fixture({dash,syncLoad:true,syncManifest:true}),session=await f.open(),seen=[],second=[];
    const provider=dash?'shaka':'hls';
    const before=f.engine().boundary.count();
    const off=session.player.subscribeErrors(error=>seen.push(error));
    session.player.subscribeErrors(error=>second.push(error));
    assert.equal(f.engine().boundary.count(),before);
    if(dash)f.engine().fail(1);else f.engine().fail(false);
    assert.deepEqual(seen.map(x=>[x.provider,x.fatal]),[[provider,false]]);
    assert.deepEqual(second,seen);
    off();
    if(dash)f.engine().fail();else f.engine().fail();
    if(dash)f.engine().fail();else f.engine().fail();
    assert.deepEqual(seen.map(x=>x.fatal),[false]);
    assert.deepEqual(second.map(x=>[x.provider,x.fatal]),[[provider,false],[provider,true]]);
    assert.equal(f.errors.length,1);
    await session.destroy();
  }
});

test('native media fatal errors stop the DAI session and detach the owned error observer',async()=>{
  const f=fixture({syncLoad:true,syncManifest:true}),session=await f.open(),seen=[];
  session.player.subscribeErrors(error=>seen.push(error));await session.player.play();
  f.video.error={code:3,message:'decode failed'};f.media.emit('error');
  assert.equal(f.video.paused,true);assert.equal(f.handles[0].getState().phase,'failed');
  assert.deepEqual(seen,[{provider:'native',code:'3',message:'decode failed',fatal:true}]);
  await assert.rejects(session.player.play(),ImaDaiStreamError);
  await session.destroy();assert.equal(f.media.count(),0);
});

test('a native media failure during opening is terminal and does not issue another manifest request',async()=>{
  const f=fixture(),pending=f.open(),failure=assert.rejects(pending,/Native DAI initialization failed/);
  await flush();f.video.error={code:4,message:'unsupported media'};f.media.emit('error');
  await failure;
  assert.equal(f.handles.length,0);assert.equal(f.media.count(),0);
  assert.ok(f.calls.includes('engine-destroy'));
});


test('HLS controls discover tracks only after manifest acceptance, while error ownership starts earlier',async()=>{
  const f=fixture({syncLoad:true,lateTracks:true});
  const opening=f.open();
  await flush();
  assert.equal(f.engine().audioTracks,undefined);assert.equal(f.handles.length,0);
  assert.ok(f.engine().boundary.count()>0);
  f.engine().manifest();
  const session=await opening,player=session.player;
  assert.equal(player.capabilities.audioTracks,true);assert.equal(player.capabilities.textTracks,true);
  assert.equal((await player.getAudioTracks())[0].language,'en');
  assert.equal((await player.getTextTracks())[0].language,'fr');
  await player.setAudioTrack((await player.getAudioTracks())[0].id);
  await player.setTextTrack(null);
  assert.equal(f.engine().subtitleTrack,-1);
  await session.destroy();assert.equal(f.engine().boundary.count(),0);assert.equal(f.media.count(),0);
});

function configureMappedSample(f){
  const points=[{start:0,end:2,played:true},{start:5,end:7,played:false},{start:18,end:20,played:false}];
  const manager=f.manager();
  // SDK-shaped mapping for a sample with a preroll, midroll and postroll.
  manager.contentTimeForStreamTime=time=>time-points.reduce((sum,p)=>sum+Math.max(0,Math.min(time,p.end)-p.start),0);
  manager.streamTimeForContentTime=time=>{let stream=time;for(const p of points)if(stream>=p.start)stream+=p.end-p.start;return stream};
  manager.setCuePoints(points);
  return points;
}

for(const dash of [false,true])test('DAI '+(dash?'DASH':'HLS')+' coordinates project only confirmed content and preserve actual stream completion',async()=>{
  const f=fixture({dash,syncLoad:true,syncManifest:true,factory:{enableVodSeeking:true}}),session=await f.open();
  const player=session.player,handle=f.handles[0],mapping=createImaDaiContentCoordinates(player,handle);
  assert.throws(()=>createImaDaiContentCoordinates(player,{}),TypeError);
  f.video.currentTime=3;
  assert.equal(mapping.project(await player.getState()),null);
  configureMappedSample(f);
  const state=await player.getState(),content=mapping.project(state);
  assert.equal(content.currentTime,1);assert.equal(content.duration,14);
  assert.equal(content.paused,true);assert.equal(content.ended,false);assert.equal(Object.isFrozen(content),true);
  assert.equal(mapping.resolveSeek(10,state),14);
  assert.equal(mapping.resolveSeek(15,state),null);
  // A raw observation cannot be projected if the current playhead has
  // entered an announced ad before SDK events arrive.
  f.video.currentTime=5;
  assert.equal(mapping.project(state),null);
  assert.equal(mapping.project(await player.getState()),null);
  f.video.currentTime=8;
  const inCue={...await player.getState(),currentTime:6};
  assert.equal(mapping.project(inCue),null);
  f.manager().emit('AD_PERIOD_STARTED');
  assert.equal(mapping.project(await player.getState()),null);
  f.manager().emit('AD_PERIOD_ENDED');
  assert.equal(mapping.project(await player.getState()).currentTime,4);
  f.video.seeking=true;assert.equal(mapping.project(await player.getState()),null);
  f.video.seeking=false;
  assert.equal(mapping.project({...await player.getState(),duration:19}),null);
  assert.equal(mapping.project({...await player.getState(),ended:true}),null);
  f.video.currentTime=19;assert.equal(mapping.project(await player.getState()),null);
  f.video.currentTime=20;f.video.ended=true;
  const ended=mapping.project(await player.getState());
  assert.equal(ended.ended,true);assert.equal(ended.currentTime,14);assert.equal(ended.duration,14);
  assert.equal(mapping.resolveSeek(0,await player.getState()),null);
  f.video.ended=false;f.video.currentTime=8;
  const manager=f.manager(),convert=manager.contentTimeForStreamTime;
  manager.contentTimeForStreamTime=()=>NaN;
  assert.equal(mapping.project(await player.getState()),null);
  manager.contentTimeForStreamTime=convert;
  f.manager().emit('ERROR',{errorMessage:'session failed'});
  assert.equal(mapping.project(await player.getState()),null);
  await session.destroy();assert.equal(mapping.project(state),null);
});

test('mapped DAI chapter navigation uses the public snapback policy rather than completing a raw seek',async()=>{
  const f=fixture({syncLoad:true,syncManifest:true,factory:{enableVodSeeking:true}}),session=await f.open();
  const player=session.player,points=configureMappedSample(f),handle=f.handles[0];
  const mapping=createImaDaiContentCoordinates(player,handle);
  const chapters=createChapterNavigation(player,createVideoChapters([{start:0,title:'Start'},{start:10,title:'Later'}]),{coordinates:()=>mapping});
  f.video.currentTime=3;
  assert.equal((await chapters.getCurrent()).title,'Start');
  assert.equal(await chapters.seek(10),true);
  assert.equal(f.video.currentTime,5);
  assert.equal(handle.getState().seek.pending,true);
  assert.equal(mapping.project(await player.getState()),null);
  assert.equal(await chapters.seek(0),false);
  f.video.currentTime=8; // A late playhead update alone cannot complete the pending operation.
  assert.equal(mapping.project(await player.getState()),null);
  f.video.currentTime=5;
  f.manager().emit('AD_BREAK_STARTED');f.manager().emit('AD_PERIOD_STARTED');
  points[1].played=true;f.video.currentTime=7;
  f.manager().emit('AD_BREAK_ENDED');f.manager().emit('AD_PERIOD_ENDED');
  assert.equal(f.video.currentTime,14);assert.equal(handle.getState().seek.pending,false);
  assert.equal((await chapters.getCurrent()).title,'Later');
  assert.equal(f.video.paused,true);
  chapters.destroy();await session.destroy();
});

test('DAI coordinates are unavailable for default, live, and stale session revisions',async()=>{
  for(const options of [{},{live:true,factory:{streamMode:'live'}}]){
    const f=fixture({syncLoad:true,syncManifest:true,...options}),session=await f.open();
    const mapping=createImaDaiContentCoordinates(session.player,f.handles[0]);f.video.currentTime=3;
    assert.equal(mapping.project(await session.player.getState()),null);
    assert.equal(mapping.resolveSeek(1,await session.player.getState()),null);
    await session.destroy();
  }
  const f=fixture({syncLoad:true,syncManifest:true,factory:{enableVodSeeking:true}}),g=fixture({syncLoad:true,syncManifest:true,factory:{enableVodSeeking:true}});
  const manager=createVideoSessionManager({openSource:(source,signal)=>openVideoSource(source,{
    video:source.src==='a'?f.video:g.video,factories:{dai:source.src==='a'?f.factory:g.factory},signal
  })});
  const player=manager.player;
  await manager.open({kind:'dai',src:'a'});configureMappedSample(f);f.video.currentTime=8;
  const old=createImaDaiContentCoordinates(player,f.handles[0]),state=await player.getState();
  assert.equal(old.project(state).currentTime,4);
  await manager.open({kind:'dai',src:'b'});configureMappedSample(g);g.video.currentTime=8;
  assert.equal(old.project(await player.getState()),null);
  const fresh=createImaDaiContentCoordinates(player,g.handles[0]);
  assert.equal(fresh.project(await player.getState()).currentTime,4);
  await manager.destroy();assert.equal(fresh.project(state),null);
});

test('mapped DAI resume persists content time and restores through required advertising',async()=>{
  const f=fixture({syncLoad:true,syncManifest:true,factory:{enableVodSeeking:true}}),session=await f.open();
  const player=session.player,handle=f.handles[0],points=configureMappedSample(f);
  const mapping=createImaDaiContentCoordinates(player,handle),values=new Map();
  const storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
  const resume=createVideoResume(player,{key:'dai',storage,minPosition:1,endThreshold:0,coordinates:()=>mapping});
  f.video.currentTime=14;
  assert.equal(await resume.save(),10);
  f.video.currentTime=3;
  assert.equal(await resume.restore(),10);
  assert.equal(f.video.currentTime,5);
  assert.equal(handle.getState().seek.pending,true);
  assert.equal(await resume.save(),null);
  f.manager().emit('AD_BREAK_STARTED');f.manager().emit('AD_PERIOD_STARTED');
  points[1].played=true;f.video.currentTime=7;
  f.manager().emit('AD_BREAK_ENDED');f.manager().emit('AD_PERIOD_ENDED');
  assert.equal(f.video.currentTime,14);
  assert.equal(handle.getState().seek.pending,false);
  await session.destroy();
});

test('direct DAI resource disposal shares terminal completion during reentrant and overlapping cleanup',async()=>{
  for(const destroyFailure of [false,true]){
    const hold=deferred(),f=fixture({dash:true,syncLoad:true,destroyGate:hold,destroyFailure});
    const context={source:f.source,video:f.video,signal:f.controller.signal};
    const owned=await f.factory(context);
    const manager=f.manager(),reset=manager.reset.bind(manager);
    let nested;
    manager.reset=()=>{nested=owned.dispose();reset()};
    const closing=owned.dispose();
    const outcome=closing.then(()=>({ok:true}),error=>({error}));
    try{
      assert.equal(nested,closing);
      assert.equal(owned.dispose(),closing);
      await flush();
      let settled=false;
      void outcome.then(()=>{settled=true});
      await flush();assert.equal(settled,false);
      assert.equal(f.handles[0].getState().phase,'disposed');
      await assert.rejects(f.factory(context),/already owns/);
      assert.equal(f.calls.filter(x=>x==='reset').length,1);
      assert.equal(f.calls.filter(x=>x==='engine-destroy').length,1);
    }finally{hold.resolve();await outcome}
    const result=await outcome;
    assert.equal(owned.dispose(),closing);
    if(destroyFailure){
      assert.ok(result.error instanceof VideoSessionCleanupError);
      await assert.rejects(owned.dispose(),error=>error===result.error);
      await assert.rejects(f.factory(context),/already owns/);
    }else{
      assert.equal(result.ok,true);
      assert.equal(f.video.controls,true);assert.equal(f.video.autoplay,true);assert.equal(f.video.playbackRate,1.5);
      const replacement=await f.factory(context);await replacement.dispose();
    }
  }
});


test('direct DAI resources release all transport subscriptions and reject new subscriptions after disposal',async()=>{
  for(const dash of [false,true]){
    const f=fixture({dash,syncLoad:true,syncManifest:true});
    const owned=await f.factory({source:f.source,video:f.video,signal:f.controller.signal});
    const {provider}=owned;
    let states=0,errors=0;
    const stateListener=()=>{states++},errorListener=()=>{errors++};
    const first=provider.subscribe(stateListener),second=provider.subscribe(stateListener);
    const firstError=provider.subscribeErrors(errorListener),secondError=provider.subscribeErrors(errorListener);
    f.manager().emit('AD_PERIOD_STARTED');
    assert.deepEqual([states,errors],[2,0]);
    f.engine().fail(dash?1:false);
    assert.equal(errors,2);
    // Transport errors may also notify state observers. Count the next
    // SDK ad event independently of transport-specific invalidations.
    first();firstError();
    const previousStates=states;
    f.manager().emit('AD_PERIOD_ENDED');
    assert.equal(states,previousStates+1);
    f.engine().fail(dash?1:false);
    assert.equal(errors,3);
    const beforeClose=[states,errors];
    const old=f.media.saved.find(([name])=>name==='timeupdate')?.[1];
    assert.equal(typeof old,'function');
    assert.ok(f.media.count()>0&&f.documentEvents.count()>0);
    const closing=owned.dispose();
    assert.throws(()=>provider.subscribe(stateListener),ImaDaiStreamError);
    assert.throws(()=>provider.subscribeErrors(errorListener),ImaDaiStreamError);
    await closing;
    assert.equal(f.media.count(),0);assert.equal(f.documentEvents.count(),0);
    assert.equal(f.manager().boundary.count(),0);assert.equal(f.engine().boundary.count(),0);
    for(const [name,fn] of f.media.saved)if(name==='timeupdate')fn();
    f.manager().emit('AD_PERIOD_STARTED');f.engine().fail(dash?1:false);
    assert.deepEqual([states,errors],beforeClose);
    second();second();secondError();first();firstError();
    assert.equal(f.media.count()+f.documentEvents.count(),0);
    const replacement=await f.factory({source:f.source,video:f.video,signal:f.controller.signal});
    await replacement.dispose();
  }
});

test('direct DAI disposal attempts remaining observer cleanup after a failed transport unsubscribe',async()=>{
  const f=fixture({syncLoad:true,syncManifest:true});
  const owned=await f.factory({source:f.source,video:f.video,signal:f.controller.signal});
  let notices=0;
  owned.provider.subscribe(()=>{notices++});
  owned.provider.subscribe(()=>{notices++});
  const remove=f.video.removeEventListener,failure=Error('native observer cleanup failed');
  let rejected=false;
  f.video.removeEventListener=(name,fn)=>{
    if(!rejected&&name==='timeupdate'){rejected=true;throw failure}
    remove(name,fn);
  };
  await assert.rejects(owned.dispose(),error=>error instanceof VideoSessionCleanupError&&
    error.errors.some(entry=>String(entry).includes('unsubscription failed')));
  assert.equal(rejected,true);
  assert.equal(f.documentEvents.count(),0);
  assert.equal(f.engine().boundary.count(),0);assert.equal(f.manager().boundary.count(),0);
  assert.equal(f.calls.filter(x=>x==='engine-destroy').length,1);
  assert.equal(f.calls.filter(x=>x==='reset').length,1);
  assert.equal(f.media.count(),1);
  f.media.emit('timeupdate');
  assert.equal(notices,0);
  await assert.rejects(f.factory({source:f.source,video:f.video,signal:f.controller.signal}),/already owns/);
});


test('a disposed direct DAI provider cannot mutate media adopted by a replacement session',async()=>{
  for(const dash of [false,true]){
    const f=fixture({dash,syncLoad:true,syncManifest:true});
    const context={source:f.source,video:f.video,signal:f.controller.signal};
    const old=await f.factory(context);
    const closing=old.dispose();
    // Reject even during an asynchronous transport teardown.
    for(const action of [()=>old.provider.pause(),()=>old.provider.setVolume(.1),()=>old.provider.setMuted(true)]){
      assert.throws(action,ImaDaiStreamError);
    }
    await closing;
    const next=await f.factory(context);
    try{
      next.provider.setVolume(.7);next.provider.setMuted(false);
      await next.provider.play();
      const before=f.calls.slice();
      for(const action of [()=>old.provider.play(),()=>old.provider.pause(),()=>old.provider.setVolume(.1),()=>old.provider.setMuted(true)]){
        assert.throws(action,ImaDaiStreamError);
      }
      assert.equal(f.video.paused,false);
      assert.equal(f.video.volume,.7);
      assert.equal(f.video.muted,false);
      assert.deepEqual(f.calls,before);
      // A failure is not disposal: local audio and pause remain available
      // while this replacement session still owns the dedicated element.
      f.manager().emit('ERROR',{errorMessage:'stream failed'});
      next.provider.setVolume(.4);next.provider.setMuted(true);
      next.provider.pause();
      assert.equal(f.video.volume,.4);assert.equal(f.video.muted,true);assert.equal(f.video.paused,true);
      assert.throws(()=>next.provider.play(),ImaDaiStreamError);
    }finally{await next.dispose()}
  }
});


// A fatal transport event during synchronous host notification is still an
// opening failure: the factory has not returned the accepted session yet.
for(const dash of [false,true]){
  for(const point of ['session','state']){
    test('DAI '+(dash?'DASH':'HLS')+' rejects fatal transport failure during '+point+' publication',async()=>{
      const states=[],handles=[];
      let fired=false;
      const fail=()=>{
        if(fired)return;
        fired=true;
        f.engine().fail();
      };
      const f=fixture({dash,syncLoad:true,syncManifest:true,factory:{
        onSession(handle){handles.push(handle);if(point==='session')fail()},
        onState(value){states.push(value.phase);if(point==='state'&&value.phase==='stream')fail()}
      }});
      let accepted;
      try{
        const result=await f.open().then(session=>{accepted=session;return {status:'fulfilled'}},
          error=>({status:'rejected',error}));
        assert.equal(result.status,'rejected');
        assert.ok(result.error instanceof ImaDaiStreamError);
        assert.equal(result.error,f.errors[0]);
        assert.equal(f.errors.length,1);
        assert.deepEqual(states,point==='session'?['failed','disposed']:['stream','failed','disposed']);
        assert.equal(handles.length,1);
        assert.equal(handles[0].getState().phase,'disposed');
        assert.equal(f.manager().boundary.count(),0);
        assert.equal(f.engine().boundary.count(),0);
        assert.equal(f.media.count(),0);
        assert.equal(f.calls.filter(call=>call==='reset').length,1);
        assert.equal(f.calls.filter(call=>call==='engine-destroy').length,1);
        assert.equal(f.video.controls,true);
        assert.equal(f.video.autoplay,true);
        assert.equal(f.video.playbackRate,1.5);
        // A failed acceptance released ownership; the factory remains reusable.
        const next=await f.open();
        await next.destroy();
      }finally{await accepted?.destroy()}
    });
  }
}


for(const dash of [false,true]){
  for(const point of ['event','metadata']){
    for(const action of ['abort','fatal']){
      test('DAI '+(dash?'DASH':'HLS')+' refuses transport load after '+action+' during '+point+' observation',async()=>{
        const f=fixture({dash}),reason=Error('opening cancelled during stream observation');
        const pending=f.open();
        const rejected=assert.rejects(pending,error=>action==='abort'?error===reason:
          error instanceof ImaDaiStreamError&&/DAI initialization failed/.test(error.message));
        await flush();
        const data={url:dash?'https://example.test/stream.mpd':'https://example.test/stream.m3u8',
          manifestFormat:dash?'dash':'hls'};
        let reads=0,invalidated=false;
        function invalidate(){
          if(invalidated)return;
          invalidated=true;
          if(action==='abort')f.controller.abort(reason);else f.engine().fail();
        }
        Object.defineProperty(data,'streamId',{get(){reads++;if(point==='metadata')invalidate();return 'sample'}});
        f.manager().boundary.emit('LOADED',{getStreamData(){if(point==='event')invalidate();return data}});
        await rejected;
        assert.equal(invalidated,true);
        if(point==='event')assert.equal(reads,0);
        assert.equal(f.calls.some(call=>Array.isArray(call)&&['load','dash-load'].includes(call[0])),false);
        assert.equal(f.manager().boundary.count(),0);
        assert.equal(f.engine().boundary.count(),0);
        assert.equal(f.media.count(),0);
        assert.equal(f.calls.filter(call=>call==='reset').length,1);
        assert.equal(f.calls.filter(call=>call==='engine-destroy').length,1);
        assert.equal(f.video.controls,true);
        assert.equal(f.video.autoplay,true);
        assert.equal(f.video.playbackRate,1.5);
      });
    }
  }
}


for(const dash of [false,true]){
  for(const action of ['ad','fatal','dispose','metadata','invalid-duration']){
    test('DAI '+(dash?'DASH':'HLS')+' discards content conversion invalidated by '+action,async()=>{
      for(const operation of ['project','resolveSeek']){
        const f=fixture({dash,syncLoad:true,syncManifest:true,factory:{enableVodSeeking:true}});
        const session=await f.open();
        let disposal;
        try{
          const player=session.player,points=configureMappedSample(f),manager=f.manager();
          f.video.currentTime=8;
          const state=await player.getState();
          const mapping=createImaDaiContentCoordinates(player,f.handles[0]);
          const convert=manager.contentTimeForStreamTime,reads=[],seeks=[];
          const resolve=manager.streamTimeForContentTime;
          manager.streamTimeForContentTime=time=>{seeks.push(time);return resolve(time)};
          manager.contentTimeForStreamTime=time=>{
            reads.push(time);
            if(reads.length===1){
              if(action==='ad')manager.emit('AD_PERIOD_STARTED');
              else if(action==='fatal')f.engine().fail();
              else if(action==='dispose')disposal=session.destroy();
              else if(action==='metadata')manager.setCuePoints(points.map(point=>({...point})));
              else if(action==='invalid-duration')return NaN;
            }
            return convert(time);
          };
          const result=operation==='project'?mapping.project(state):mapping.resolveSeek(10,state);
          assert.equal(result,null,operation);
          assert.deepEqual(reads,[20],operation);
          assert.deepEqual(seeks,[],operation);
          assert.equal(f.video.currentTime,8);
        }finally{await (disposal??session.destroy())}
        assert.equal(f.manager().boundary.count(),0);
        assert.equal(f.engine().boundary.count(),0);
      }
    });
  }
}


for(const dash of [false,true]){
  for(const point of ['progress','skippable']){
    for(const action of ['end','newer','fatal','dispose']){
      test('DAI '+(dash?'DASH':'HLS')+' keeps '+action+' authoritative during '+point+' observation',async()=>{
        const f=fixture({dash,syncLoad:true,syncManifest:true});
        const session=await f.open();
        let disposal;
        try{
          const manager=f.manager(),handle=f.handles[0];
          manager.emit('AD_PERIOD_STARTED');
          f.states.length=0;
          let armed=true,reads=0;
          function invalidate(){
            if(!armed)return;
            armed=false;
            if(action==='end')manager.emit('AD_PERIOD_ENDED');
            else if(action==='newer')manager.emit('AD_PROGRESS',{adProgressData:{currentTime:3,duration:5}});
            else if(action==='fatal')f.engine().fail();
            else disposal=session.destroy();
          }
          manager.getAdSkippableState=()=>{
            if(point==='skippable'&&armed){invalidate();return true}
            return false;
          };
          const data={get currentTime(){reads++;return 1},duration:5};
          manager.boundary.emit('AD_PROGRESS',{getStreamData(){
            if(point==='progress')invalidate();
            return {adProgressData:data};
          }});
          if(disposal)await disposal;
          assert.equal(armed,false);
          assert.equal(reads,point==='progress'?0:1);
          const expectedPhase=action==='end'?'stream':action==='newer'?'ad':action==='fatal'?'failed':'disposed';
          const expectedProgress=action==='newer'?{currentTime:3,duration:5}:null;
          const state=handle.getState();
          assert.equal(state.phase,expectedPhase);
          assert.deepEqual(state.progress,expectedProgress);
          assert.equal(state.skippable,false);
          assert.equal(f.states.length,1);
          assert.deepEqual(f.states[0],state);
        }finally{await (disposal??session.destroy())}
        assert.equal(f.manager().boundary.count(),0);
        assert.equal(f.engine().boundary.count(),0);
      });
    }
  }
}

for(const dash of [false,true]){
  test('DAI '+(dash?'DASH':'HLS')+' discards progress values invalidated while reading the SDK object',async()=>{
    const f=fixture({dash,syncLoad:true,syncManifest:true});
    const session=await f.open();
    try{
      const manager=f.manager(),handle=f.handles[0];
      manager.emit('AD_PERIOD_STARTED');f.states.length=0;
      manager.emit('AD_PROGRESS',{adProgressData:{
        get currentTime(){manager.emit('AD_PERIOD_ENDED');return 1},
        duration:5
      }});
      const state=handle.getState();
      assert.equal(state.phase,'stream');
      assert.equal(state.progress,null);
      assert.equal(state.skippable,false);
      assert.equal(f.states.length,1);
      assert.deepEqual(f.states[0],state);
    }finally{await session.destroy()}
  });
}
