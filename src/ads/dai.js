import {createHlsProvider} from '../hls.js';
import {createShakaProvider} from '../shaka.js';
import {subscribeHlsPlaybackErrors,subscribeShakaPlaybackErrors} from '../media-errors.js';
import {requireMediaUrl} from '../source.js';
import {VideoSessionCleanupError} from '../session.js';
import {createDaiSeekPolicy,DaiSeekUnavailableError} from './dai-seek.js';
export {DaiSeekUnavailableError} from './dai-seek.js';

const reservedUi=new WeakSet();
const coordinateReaders=new WeakMap();
const names=['LOADED','ERROR','AD_BREAK_STARTED','AD_BREAK_ENDED','AD_PERIOD_STARTED','AD_PERIOD_ENDED','AD_PROGRESS','SKIPPABLE_STATE_CHANGED'];
const finite=value=>Number.isFinite(value)&&value>=0?value:null;
const aborted=signal=>signal?.reason??Object.assign(new Error('DAI opening cancelled'),{name:'AbortError'});
function checkAbort(signal){if(signal?.aborted)throw aborted(signal)}
function streamUrl(data,format){
  if(typeof data?.url!=='string'||!data.url.trim())throw new TypeError('DAI did not return a stream URL');
  if(data.manifestFormat!=null&&String(data.manifestFormat).toLowerCase()!==format)throw new Error('Unexpected DAI manifest format: expected '+format);
  const url=new URL(data.url);requireMediaUrl(url.href,false);return url.href;
}
export class ImaDaiStreamError extends Error {
  constructor(message){super(message);this.name='ImaDaiStreamError'}
}

// The announced cue list is validated and sorted by the seek policy.
function insideCue(points,time){
  let low=0,high=points.length;
  while(low<high){
    const mid=low+Math.floor((high-low)/2);
    if(points[mid].start<=time)low=mid+1;else high=mid;
  }
  return low>0&&time<points[low-1].end;
}

/**
 * Bind an accepted DAI VOD handle to the public player's current media revision.
 * Conversion is read-only. The public DAI player still owns every seek.
 */
export function createImaDaiContentCoordinates(player,session){
  const read=coordinateReaders.get(session);
  if(!player||typeof player.getState!=='function'||!Number.isSafeInteger(player.sourceRevision)||!read)
    throw new TypeError('Expected a video player and owned DAI session handle');
  const revision=player.sourceRevision;
  const current=()=>!player.destroyed&&!player.sourceLoading&&player.sourceRevision===revision;
  function usable(raw){
    if(!current()||!raw||raw.live!==false||raw.loading===true||raw.seeking===true||
      finite(raw.currentTime)===null||finite(raw.duration)===null||raw.duration<=0||raw.currentTime>raw.duration)return null;
    return read(raw);
  }
  function project(raw){
    const points=usable(raw);
    if(!points)return null;
    const duration=session.toContentTime(raw.duration);
    if(finite(duration)===null||duration<=0||duration>raw.duration||usable(raw)!==points)return null;
    const position=session.toContentTime(raw.currentTime);
    if(finite(position)===null||position>duration||position>raw.currentTime||
      usable(raw)!==points)return null;
    return Object.freeze({...raw,duration,currentTime:position,live:false});
  }
  function resolveSeek(seconds,raw){
    const points=usable(raw);
    if(!points||raw.ended===true||!player.capabilities.seek||finite(seconds)===null)return null;
    const content=project(raw);
    if(!content||seconds>content.duration||usable(raw)!==points)return null;
    const target=session.toStreamTime(seconds);
    if(finite(target)===null||target>raw.duration||usable(raw)!==points)return null;
    return target;
  }
  return Object.freeze({player,sourceRevision:revision,project,resolveSeek});
}

/** Full-service DAI, with owned HLS.js and StreamManager instances. */
export function createImaDaiHlsSourceFactory(api,Hls,options={}){
  if(typeof Hls!=='function'||typeof Hls.isSupported!=='function')throw new TypeError('Expected HLS.js constructor');
  return createDaiFactory(api,{format:'hls',supported:()=>Hls.isSupported(),create:()=>new Hls(options.hlsConfig)},options);
}

/** Full-service DASH, with an independent, manually integrated Shaka player. */
export function createImaDaiShakaSourceFactory(api,Player,options={}){
  if(typeof Player!=='function'||options.configure!==undefined&&typeof options.configure!=='function')throw new TypeError('Expected Shaka constructor and optional configuration callback');
  return createDaiFactory(api,{format:'dash',supported:()=>typeof Player.isBrowserSupported!=='function'||Player.isBrowserSupported(),create:()=>new Player(),configure:options.configure},options);
}

function createDaiFactory(api,transport,{
  createRequest,adUiElement,timeoutMs=20000,enableVodSeeking=false,
  streamMode=transport.format==='dash'?'vod':'auto',
  onState=()=>{},onError=error=>console.error(error),onSession=()=>{}
}){
  if(typeof api?.StreamManager!=='function')throw new TypeError('Expected DAI StreamManager constructor');
  const dash=transport.format==='dash';
  if(typeof enableVodSeeking!=='boolean')throw new TypeError('enableVodSeeking must be boolean');
  if(!['auto','vod','live'].includes(streamMode))throw new TypeError('Invalid DAI stream mode');
  if(streamMode==='live'&&enableVodSeeking)throw new TypeError('VOD seeking is not available in DAI live mode');
  const subscribedNames=enableVodSeeking?[...names,'CUEPOINTS_CHANGED']:names;
  const types=Object.fromEntries(subscribedNames.map(name=>[name,api.StreamEvent?.Type?.[name]]));
  if(Object.values(types).some(value=>typeof value!=='string'||!value.trim())||new Set(Object.values(types)).size!==subscribedNames.length)throw new TypeError('Expected distinct DAI event constants');
  if(!adUiElement||typeof adUiElement!=='object'||[createRequest,onState,onError,onSession].some(fn=>typeof fn!=='function'))throw new TypeError('Expected DAI request, SDK UI and observer callbacks');
  if(!Number.isFinite(timeoutMs)||timeoutMs<=0||timeoutMs>2147483647)throw new RangeError('Invalid DAI opening timeout');
  let occupied=false;
  return async context=>{
    const {source,video,fullscreenTarget,signal}=context;
    checkAbort(signal);
    if(source.kind!=='dai'||!video||typeof video.pause!=='function')throw new TypeError('Expected dedicated DAI media');
    if(occupied||reservedUi.has(adUiElement))throw new Error('DAI factory or SDK UI already owns a session');
    if(video.ownerDocument!==adUiElement.ownerDocument)throw new TypeError('DAI video and UI must share a document');
    if(video.paused===false||video.srcObject!=null||video.getAttribute('src')||video.querySelector('source'))throw new TypeError('DAI requires an empty, paused media element');
    if(!transport.supported())throw new Error(dash?'Shaka is not supported for DAI':'HLS.js is required for DAI');
    occupied=true;reservedUi.add(adUiElement);
    const removers=[],errorListeners=new Set(),stateListeners=new Set(),stateRemovers=new Set();
    let manager,engine,closed=false,settled=false,opened=false,failed=false,issued=false,requested=false;
    let terminalError=null;
    let adBreak=false,adPeriod=false,streamId=null,progress=null,skippable=false,adGeneration=0;
    let phase='requesting',timer=null,resolveOpening,rejectOpening,seekPolicy=null,lastSeekReady=null;
    let observedMode='unknown',manifestParsed=false;
    const saved={controls:video.controls,autoplay:video.autoplay,playbackRate:video.playbackRate};
    let controlsOwned=false,disposal=null;
    function report(error){try{Promise.resolve(onError(error)).catch(()=>{})}catch{/* Observer isolation. */}}
    function call(fn,...args){try{Promise.resolve(fn(...args)).catch(report)}catch(error){report(error)}}
    const snapshot=()=>Object.freeze({phase,streamId,streamMode:observedMode,inAd:adBreak||adPeriod,progress,skippable,seek:seekPolicy?.getState()??null});
    function publish(){
      const value=snapshot();lastSeekReady=value.seek?.ready??null;
      call(onState,value,source);
      if(!closed)for(const listener of [...stateListeners])if(stateListeners.has(listener))call(listener);
    }
    function finishOpening(error){
      if(settled)return;
      settled=true;clearTimeout(timer);
      signal?.removeEventListener('abort',cancelOpening);
      if(error!==undefined)rejectOpening?.(error);else resolveOpening?.();
    }
    function observeMode(){
      // Bind the kind of logical stream to the first confirmed transport
      // observation. A live playlist ending later is not a new VOD session.
      if(observedMode!=='unknown'||!requested)return false;
      const live=dash?engine.isLive():engine.latestLevelDetails?.live;
      if(typeof live!=='boolean')return false;
      observedMode=live?'live':'vod';
      return true;
    }
    function acceptManifest(){
      if(closed||failed||settled||!requested||!manifestParsed)return;
      observeMode();
      if(observedMode==='unknown'&&(dash||streamMode!=='auto'))return;
      if(streamMode!=='auto'&&observedMode!==streamMode){
        fail(new ImaDaiStreamError('Expected confirmed DAI '+streamMode+' stream'));return;
      }
      finishOpening();
    }
    function cancelOpening(){failed=true;finishOpening(aborted(signal))}
    function fail(error,transportError){
      if(closed||failed)return;
      terminalError=error;failed=true;phase='failed';progress=null;skippable=false;seekPolicy?.dispose();
      if(!opened){finishOpening(error);return}
      try{video.pause()}catch(pauseError){report(pauseError)}
      publish();
      const value=transportError??Object.freeze({provider:'ima-dai',code:'stream',message:error.message,fatal:true});
      for(const listener of [...errorListeners])if(errorListeners.has(listener))call(listener,value);
      report(error);
    }
    function guard(fn){
      return (...args)=>{
        if(closed||failed||!issued||!opened&&signal?.aborted)return;
        try{fn(...args)}catch(error){fail(error instanceof Error?error:new ImaDaiStreamError(String(error)))}
      };
    }
    function listen(target,name,fn,add='addEventListener',remove='removeEventListener'){
      removers.push(()=>target[remove](name,fn));
      target[add](name,fn);
    }
    function updateAd(name,event){
      const generation=++adGeneration;
      const current=()=>!closed&&!failed&&adGeneration===generation;
      if(name==='AD_BREAK_STARTED')adBreak=true;
      else if(name==='AD_BREAK_ENDED')adBreak=false;
      else if(name==='AD_PERIOD_STARTED')adPeriod=true;
      else if(name==='AD_PERIOD_ENDED')adPeriod=false;
      phase=adBreak||adPeriod?'ad':'stream';
      if(phase==='stream'){progress=null;skippable=false}
      else if(name==='AD_BREAK_STARTED'||name==='AD_PERIOD_STARTED')progress=null;
      // Preserve break transition order before SDK reads that may reenter.
      if(name==='AD_BREAK_STARTED')seekPolicy?.breakStarted();
      if(name==='AD_BREAK_ENDED')seekPolicy?.breakEnded();
      if(!current())return;
      if(phase==='ad'){
        if(name==='AD_PROGRESS'){
          const data=event.getStreamData()?.adProgressData;
          if(!current())return;
          const currentTime=finite(data?.currentTime),duration=finite(data?.duration);
          if(!current())return;
          progress=currentTime!==null&&duration!==null&&duration>0&&currentTime<=duration?Object.freeze({currentTime,duration}):null;
        }
        const available=typeof manager.getAdSkippableState==='function'&&manager.getAdSkippableState()===true;
        if(!current())return;
        skippable=available;
      }
      publish();
      if(current())seekPolicy?.advance();
    }
    function dispose(){
      if(disposal)return disposal;
      // Publish the terminal completion before invoking any SDK cleanup.
      // Reentrant callers must await the same work, including any failure.
      let resolve,reject;
      disposal=new Promise((a,b)=>{resolve=a;reject=b});
      closed=true;phase='disposed';progress=null;skippable=false;adBreak=false;adPeriod=false;
      void (async()=>{
        const failures=[],cleanup=fn=>{try{fn()}catch(error){failures.push(error)}};
        cleanup(()=>seekPolicy?.dispose());
        cleanup(()=>finishOpening(new ImaDaiStreamError('DAI session disposed')));
        for(const remove of [...stateRemovers])cleanup(remove);
        for(const remove of removers.splice(0).reverse())cleanup(remove);
        errorListeners.clear();stateListeners.clear();
        if(controlsOwned)cleanup(()=>video.pause());
        if(manager)cleanup(()=>manager.reset());
        if(engine){try{await engine.destroy()}catch(error){failures.push(error)}}
        if(controlsOwned){
          cleanup(()=>{video.srcObject=null});
          cleanup(()=>video.removeAttribute('src'));
          cleanup(()=>video.load());
          if(!failures.length)cleanup(()=>Object.assign(video,saved));
        }
        if(!failures.length){occupied=false;reservedUi.delete(adUiElement)}
        publish();
        if(failures.length)throw new VideoSessionCleanupError(failures,'DAI session cleanup failed');
      })().then(resolve,reject);
      return disposal;
    }
    try{
      const request=await createRequest(context);checkAbort(signal);
      if(!request||typeof request!=='object')throw new TypeError('Expected DAI StreamRequest');
      // The SDK UI and separate host play/pause commands own this transport.
      // No ungated native seek or rate controls while snapback is absent.
      controlsOwned=true;video.controls=false;video.autoplay=false;video.playbackRate=1;
      manager=new api.StreamManager(video,adUiElement);
      engine=transport.create();
      if(dash){
        if(typeof engine.isLive!=='function'||typeof engine.attach!=='function'||typeof engine.load!=='function'||typeof engine.destroy!=='function')throw new TypeError('Expected an owned Shaka player');
        // Host configuration is cooperative before opening. It may configure
        // DRM, networking and buffering, but must not attach/load or install
        // another ad manager.
        if(transport.configure)await transport.configure(engine);
        checkAbort(signal);
      }
      if(enableVodSeeking){
        if(typeof manager.previousCuePointForStreamTime!=='function'||typeof manager.streamTimeForContentTime!=='function')throw new TypeError('DAI SDK does not expose VOD seeking methods');
        seekPolicy=createDaiSeekPolicy({
          getDuration:()=>video.duration,getPosition:()=>video.currentTime,
          isVod:()=>observedMode==='vod'&&(dash?engine.isLive()===false:engine.latestLevelDetails?.live===false),
          isSeeking:()=>video.seeking===true,isAd:()=>adBreak||adPeriod,
          isUsable:()=>opened&&!closed&&!failed&&video.readyState>=1,
          isSeekable:time=>{
            const ranges=video.seekable;
            for(let i=0;i<ranges.length;i++)if(time>=ranges.start(i)&&time<=ranges.end(i))return true;
            return false;
          },
          previousCuePoint:time=>manager.previousCuePointForStreamTime(time),
          seek:time=>{video.currentTime=time},
          onChange:publish,onError:report
        });
        // These observations also handle SDK flag updates arriving after
        // AD_BREAK_ENDED, without a timer or fabricated completion.
        const observeSeek=()=>{
          if(closed||failed)return;
          seekPolicy.advance();
          // Native/HLS state observers already receive their own media events.
          // Only publish an additional notification for a policy transition.
          if(seekPolicy.getState().ready!==lastSeekReady)publish();
        };
        for(const name of ['timeupdate','seeked','durationchange','loadedmetadata','ended'])listen(video,name,observeSeek);
        if(dash){for(const name of ['loaded','manifestupdated'])listen(engine,name,observeSeek)}
        else for(const name of ['hlsLevelLoaded','hlsLevelUpdated'])listen(engine,name,observeSeek,'on','off');
      }
      // Own a single error subscription for the entire session, including
      // initialization. Fatal transport errors cannot be ignored when a host
      // has not yet subscribed. Keep the original provider/code for observers.
      const subscribeTransportErrors=dash?subscribeShakaPlaybackErrors:subscribeHlsPlaybackErrors;
      const opening=new Promise((resolve,reject)=>{resolveOpening=resolve;rejectOpening=reject});
      opening.catch(()=>{});
      timer=setTimeout(()=>fail(new ImaDaiStreamError('DAI opening timed out')),timeoutMs);
      signal?.addEventListener('abort',cancelOpening,{once:true});
      if(signal?.aborted)cancelOpening();
      removers.push(subscribeTransportErrors(video,engine,error=>{
        if(closed||failed)return;
        if(error.fatal===true){
          const message=opened?error.message:error.provider==='native'?'Native DAI initialization failed':dash?'Shaka DAI initialization failed':'HLS DAI initialization failed';
          fail(new ImaDaiStreamError(message),error);
        }else if(opened){
          for(const listener of [...errorListeners])if(errorListeners.has(listener))call(listener,error);
        }
      }));
      for(const name of subscribedNames)listen(manager,types[name],guard(event=>{
        if(name==='LOADED'){
          if(requested||settled)return;
          const data=event.getStreamData();
          if(closed||failed||settled||signal?.aborted)return;
          const url=streamUrl(data,transport.format);
          streamId=typeof data.streamId==='string'&&data.streamId?data.streamId:null;
          if(closed||failed||settled||signal?.aborted)return;
          requested=true;
          if(dash){
            // Shaka's load promise, rather than a manifest event, is the
            // source acceptance boundary. Observe late rejections too.
            Promise.resolve(engine.load(url,undefined,'application/dash+xml')).then(()=>{
              if(closed||failed||settled)return;
              manifestParsed=true;acceptManifest();
            }).catch(error=>fail(error instanceof Error?error:new ImaDaiStreamError(String(error))));
          }else engine.loadSource(url);
        }else if(name==='ERROR')fail(new ImaDaiStreamError(event.getStreamData()?.errorMessage||'DAI stream request failed'));
        else if(name==='CUEPOINTS_CHANGED'){seekPolicy.updateCuePoints(event.getStreamData()?.cuepoints);seekPolicy.advance()}
        else if(requested)updateAd(name,event);
      }));
      if(dash){
        listen(engine,'timelineregionenter',guard(event=>{
          const detail=event?.detail;
          if(!requested||detail?.schemeIdUri!=='urn:google:dai:2018')return;
          // Shaka 5 represents Event as an XML node with raw string
          // attributes; the older DOM representation exposes Attr.value.
          const attribute=(detail.eventNode??detail.eventElement)?.attributes?.messageData;
          const mediaId=typeof attribute==='string'?attribute:attribute?.value;
          if(typeof mediaId!=='string'||!mediaId.trim()||finite(detail.startTime)===null)throw new ImaDaiStreamError('Invalid DASH DAI timed metadata');
          manager.processMetadata('urn:google:dai:2018',mediaId,detail.startTime);
        }));
        if(!settled){
          issued=true;
          Promise.resolve(engine.attach(video)).then(()=>{
            if(closed||failed||settled)return;
            checkAbort(signal);
            manager.requestStream(request);
          }).catch(error=>fail(error instanceof Error?error:new ImaDaiStreamError(String(error))));
        }
      }else{
        listen(engine,'hlsFragParsingMetadata',guard((_event,data)=>{
          if(!requested||!Array.isArray(data?.samples))return;
          for(const sample of data.samples){
            if(closed||failed)break;
            if(sample?.data instanceof Uint8Array&&sample.data.length&&Number.isFinite(sample.pts))
              manager.processMetadata('ID3',sample.data,sample.pts);
          }
        }),'on','off');
        listen(engine,'hlsManifestParsed',guard(()=>{
          if(!requested||settled)return;
          manifestParsed=true;acceptManifest();
        }),'on','off');
        // Explicit live/VOD modes need media-playlist evidence, not just
        // successful parsing of a multivariant master playlist.
        for(const name of ['hlsLevelLoaded','hlsLevelUpdated'])listen(engine,name,guard(()=>{
          if(!requested)return;
          const changed=observeMode();
          if(!settled)acceptManifest();
          else if(opened&&changed)publish();
        }),'on','off');
        if(!settled){issued=true;engine.attachMedia(video);checkAbort(signal);if(!settled)manager.requestStream(request)}
      }
      await opening;checkAbort(signal);
      function requireAcceptance(){
        checkAbort(signal);
        if(failed)throw terminalError??new ImaDaiStreamError('DAI stream failed before acceptance');
      }
      requireAcceptance();
      opened=true;if(phase==='requesting')phase='stream';
      const native=dash?createShakaProvider(video,engine,{fullscreenTarget}):createHlsProvider(video,engine,{fullscreenTarget});
      const {loadSource:_load,seek:_seek,goLive:_live,setPlaybackRate:_rate,
        requestPictureInPicture:_pip,exitPictureInPicture:_exitPip,requestFullscreen:_fullscreen,exitFullscreen:_exitFullscreen,
        ...controls}=native;
      function requireOpen(){if(closed)throw new ImaDaiStreamError('DAI stream is not available')}
      function requireUsable(){requireOpen();if(failed)throw new ImaDaiStreamError('DAI stream is not available')}
      function requireContent(){requireUsable();if(adBreak||adPeriod)throw new ImaDaiStreamError('DAI ad period owns playback settings')}
      const provider={
        ...controls,
        ...(seekPolicy?{seek:time=>seekPolicy.request(time)}:{}),
        play(){requireUsable();return controls.play()},
        // Allow pause and local audio adjustments on a failed but still
        // owned session. Once disposal starts these commands belong to
        // neither the old transport nor any replacement media owner.
        pause(){requireOpen();return controls.pause()},
        setVolume(value){requireOpen();return controls.setVolume(value)},
        setMuted(value){requireOpen();return controls.setMuted(value)},
        subscribe(listener){
          if(closed)throw new ImaDaiStreamError('DAI stream is not available');
          if(typeof listener!=='function')throw new TypeError('Expected a state listener');
          let active=true;
          // Independent subscription identity, even when the same callback
          // is registered twice. Direct factory consumers also own no
          // transport subscriptions beyond the factory's disposal boundary.
          const notify=()=>{if(active&&!closed)listener()};
          const remove=controls.subscribe(notify);
          const unsubscribe=()=>{
            if(!active)return;
            active=false;
            stateListeners.delete(notify);stateRemovers.delete(unsubscribe);
            remove();
          };
          if(closed){unsubscribe();return unsubscribe}
          stateListeners.add(notify);stateRemovers.add(unsubscribe);
          return unsubscribe;
        },
        subscribeErrors(listener){
          if(closed)throw new ImaDaiStreamError('DAI stream is not available');
          if(typeof listener!=='function')throw new TypeError('Expected an error listener');
          const notify=error=>listener(error);
          errorListeners.add(notify);
          return()=>{errorListeners.delete(notify)};
        },
        setQuality(id){requireContent();return controls.setQuality(id)}
      };
      for(const name of ['setAudioTrack','setTextTrack'])if(typeof controls[name]==='function'){
        provider[name]=id=>{requireContent();return controls[name](id)};
      }
      const handle=Object.freeze({
        getState:snapshot,
        cancelPendingSeek(){return seekPolicy?.cancel()??false},
        toStreamTime(time){
          requireUsable();
          if(!Number.isFinite(time)||time<0)throw new RangeError('Invalid DAI content time');
          if(!seekPolicy||!seekPolicy.getState().ready)throw new DaiSeekUnavailableError('DAI VOD cue points are not ready');
          return finite(manager.streamTimeForContentTime(time));
        },
        toContentTime(time){
          requireUsable();
          if(!Number.isFinite(time)||time<0)throw new RangeError('Invalid DAI stream time');
          return finite(manager.contentTimeForStreamTime(time));
        }
      });
      coordinateReaders.set(handle,raw=>{
        if(!opened||closed||failed||phase!=='stream'||adBreak||adPeriod||
          video.seeking===true||video.duration!==raw.duration||raw.ended===true&&video.ended!==true)return null;
        const observed=seekPolicy?.getState();
        if(!observed?.ready||observed.pending||!observed.cuePoints)return null;
        // The SDK ad event may arrive after the raw playhead enters a cue.
        const position=video.currentTime;
        if(finite(position)===null||position>raw.duration||
          insideCue(observed.cuePoints,raw.currentTime)||insideCue(observed.cuePoints,position))return null;
        return observed.cuePoints;
      });
      requireAcceptance();
      call(onSession,handle,source);
      requireAcceptance();
      publish();
      requireAcceptance();
      return {provider,initialSourceAccepted:true,dispose};
    }catch(error){
      try{await dispose()}catch(cleanup){throw new VideoSessionCleanupError([error,cleanup],'DAI initialization and cleanup failed')}
      throw error;
    }
  };
}
