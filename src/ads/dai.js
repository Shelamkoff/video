import {createHlsProvider} from '../hls.js';
import {requireMediaUrl} from '../source.js';
import {VideoSessionCleanupError} from '../session.js';

const reservedUi=new WeakSet();
const names=['LOADED','ERROR','AD_BREAK_STARTED','AD_BREAK_ENDED','AD_PERIOD_STARTED','AD_PERIOD_ENDED','AD_PROGRESS','SKIPPABLE_STATE_CHANGED'];
const finite=value=>Number.isFinite(value)&&value>=0?value:null;
const aborted=signal=>signal?.reason??Object.assign(new Error('DAI opening cancelled'),{name:'AbortError'});
function checkAbort(signal){if(signal?.aborted)throw aborted(signal)}
function streamUrl(data){
  if(typeof data?.url!=='string'||!data.url.trim())throw new TypeError('DAI did not return a stream URL');
  if(data.manifestFormat!=null&&String(data.manifestFormat).toLowerCase()!=='hls')throw new Error('Expected HLS DAI manifest');
  const url=new URL(data.url);requireMediaUrl(url.href,false);return url.href;
}
export class ImaDaiStreamError extends Error {
  constructor(message){super(message);this.name='ImaDaiStreamError'}
}

/** Full-service DAI, with owned HLS.js and StreamManager instances. */
export function createImaDaiHlsSourceFactory(api,Hls,{
  createRequest,adUiElement,hlsConfig,timeoutMs=20000,
  onState=()=>{},onError=error=>console.error(error),onSession=()=>{}
}={}){
  if(typeof api?.StreamManager!=='function'||typeof Hls!=='function'||typeof Hls.isSupported!=='function')throw new TypeError('Expected DAI and HLS.js constructors');
  const types=Object.fromEntries(names.map(name=>[name,api.StreamEvent?.Type?.[name]]));
  if(Object.values(types).some(value=>typeof value!=='string'||!value.trim())||new Set(Object.values(types)).size!==names.length)throw new TypeError('Expected distinct DAI event constants');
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
    if(!Hls.isSupported())throw new Error('HLS.js is required for DAI');
    occupied=true;reservedUi.add(adUiElement);
    const removers=[],errorListeners=new Set(),stateListeners=new Set();
    let manager,engine,closed=false,settled=false,opened=false,failed=false,issued=false,requested=false;
    let adBreak=false,adPeriod=false,streamId=null,progress=null,skippable=false;
    let phase='requesting',timer=null,resolveOpening,rejectOpening;
    const saved={controls:video.controls,autoplay:video.autoplay,playbackRate:video.playbackRate};
    let controlsOwned=false;
    function report(error){try{Promise.resolve(onError(error)).catch(()=>{})}catch{/* Observer isolation. */}}
    function call(fn,...args){try{Promise.resolve(fn(...args)).catch(report)}catch(error){report(error)}}
    const snapshot=()=>Object.freeze({phase,streamId,inAd:adBreak||adPeriod,progress,skippable});
    function publish(){
      call(onState,snapshot(),source);
      if(!closed)for(const listener of [...stateListeners])if(stateListeners.has(listener))call(listener);
    }
    function finishOpening(error){
      if(settled)return;
      settled=true;clearTimeout(timer);
      signal?.removeEventListener('abort',cancelOpening);
      if(error!==undefined)rejectOpening?.(error);else resolveOpening?.();
    }
    function cancelOpening(){failed=true;finishOpening(aborted(signal))}
    function fail(error){
      if(closed||failed)return;
      failed=true;phase='failed';progress=null;skippable=false;
      if(!opened){finishOpening(error);return}
      try{video.pause()}catch(pauseError){report(pauseError)}
      publish();
      const value=Object.freeze({provider:'ima-dai',code:'stream',message:error.message,fatal:true});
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
      if(name==='AD_BREAK_STARTED')adBreak=true;
      else if(name==='AD_BREAK_ENDED')adBreak=false;
      else if(name==='AD_PERIOD_STARTED')adPeriod=true;
      else if(name==='AD_PERIOD_ENDED')adPeriod=false;
      phase=adBreak||adPeriod?'ad':'stream';
      if(phase==='stream'){progress=null;skippable=false}
      else{
        if(name==='AD_BREAK_STARTED'||name==='AD_PERIOD_STARTED')progress=null;
        if(name==='AD_PROGRESS'){
          const data=event.getStreamData()?.adProgressData;
          const currentTime=finite(data?.currentTime),duration=finite(data?.duration);
          progress=currentTime!==null&&duration!==null&&duration>0&&currentTime<=duration?Object.freeze({currentTime,duration}):null;
        }
        skippable=typeof manager.getAdSkippableState==='function'&&manager.getAdSkippableState()===true;
      }
      publish();
    }
    function dispose(){
      if(closed)return;
      closed=true;phase='disposed';progress=null;skippable=false;adBreak=false;adPeriod=false;
      finishOpening(new ImaDaiStreamError('DAI session disposed'));
      const failures=[],cleanup=fn=>{try{fn()}catch(error){failures.push(error)}};
      for(const remove of removers.splice(0).reverse())cleanup(remove);
      errorListeners.clear();stateListeners.clear();
      if(controlsOwned)cleanup(()=>video.pause());
      if(manager)cleanup(()=>manager.reset());
      if(engine)cleanup(()=>engine.destroy());
      if(controlsOwned){
        cleanup(()=>{video.srcObject=null});
        cleanup(()=>video.removeAttribute('src'));
        cleanup(()=>video.load());
        if(!failures.length)cleanup(()=>Object.assign(video,saved));
      }
      if(!failures.length){occupied=false;reservedUi.delete(adUiElement)}
      publish();
      if(failures.length)throw new VideoSessionCleanupError(failures,'DAI session cleanup failed');
    }
    try{
      const request=await createRequest(context);checkAbort(signal);
      if(!request||typeof request!=='object')throw new TypeError('Expected DAI StreamRequest');
      // The SDK UI and separate host play/pause commands own this transport.
      // No ungated native seek or rate controls while snapback is absent.
      controlsOwned=true;video.controls=false;video.autoplay=false;video.playbackRate=1;
      manager=new api.StreamManager(video,adUiElement);
      engine=new Hls(hlsConfig);
      const opening=new Promise((resolve,reject)=>{resolveOpening=resolve;rejectOpening=reject});
      opening.catch(()=>{});
      timer=setTimeout(()=>fail(new ImaDaiStreamError('DAI opening timed out')),timeoutMs);
      signal?.addEventListener('abort',cancelOpening,{once:true});
      if(signal?.aborted)cancelOpening();
      for(const name of names)listen(manager,types[name],guard(event=>{
        if(name==='LOADED'){
          if(requested||settled)return;
          const data=event.getStreamData(),url=streamUrl(data);
          streamId=typeof data.streamId==='string'&&data.streamId?data.streamId:null;
          requested=true;engine.loadSource(url);
        }else if(name==='ERROR')fail(new ImaDaiStreamError(event.getStreamData()?.errorMessage||'DAI stream request failed'));
        else if(requested)updateAd(name,event);
      }));
      listen(engine,'hlsFragParsingMetadata',guard((_event,data)=>{
        if(!requested||!Array.isArray(data?.samples))return;
        for(const sample of data.samples){
          if(closed||failed)break;
          if(sample?.data instanceof Uint8Array&&sample.data.length&&Number.isFinite(sample.pts))
            manager.processMetadata('ID3',sample.data,sample.pts);
        }
      }),'on','off');
      listen(engine,'hlsManifestParsed',guard(()=>{if(requested&&!settled)finishOpening()}),'on','off');
      listen(engine,'hlsError',guard((_event,data)=>{
        if(data?.fatal===true&&!opened)fail(new ImaDaiStreamError('HLS DAI initialization failed'));
      }),'on','off');
      if(!settled){issued=true;engine.attachMedia(video);checkAbort(signal);if(!settled)manager.requestStream(request)}
      await opening;checkAbort(signal);
      if(failed)throw new ImaDaiStreamError('DAI stream failed before acceptance');
      opened=true;if(phase==='requesting')phase='stream';
      const native=createHlsProvider(video,engine,{fullscreenTarget});
      const {loadSource:_load,seek:_seek,goLive:_live,setPlaybackRate:_rate,
        requestPictureInPicture:_pip,exitPictureInPicture:_exitPip,requestFullscreen:_fullscreen,exitFullscreen:_exitFullscreen,
        ...controls}=native;
      function requireUsable(){if(closed||failed)throw new ImaDaiStreamError('DAI stream is not available')}
      function requireContent(){requireUsable();if(adBreak||adPeriod)throw new ImaDaiStreamError('DAI ad period owns playback settings')}
      const provider={
        ...controls,
        play(){requireUsable();return controls.play()},
        subscribe(listener){
          const remove=controls.subscribe(listener);stateListeners.add(listener);
          return()=>{stateListeners.delete(listener);remove()};
        },
        subscribeErrors(listener){
          const remove=controls.subscribeErrors(listener);errorListeners.add(listener);
          return()=>{errorListeners.delete(listener);remove()};
        },
        setQuality(id){requireContent();return controls.setQuality(id)}
      };
      for(const name of ['setAudioTrack','setTextTrack'])if(typeof controls[name]==='function'){
        provider[name]=id=>{requireContent();return controls[name](id)};
      }
      const handle=Object.freeze({
        getState:snapshot,
        toContentTime(time){
          requireUsable();
          if(!Number.isFinite(time)||time<0)throw new RangeError('Invalid DAI stream time');
          return finite(manager.contentTimeForStreamTime(time));
        }
      });
      call(onSession,handle,source);publish();checkAbort(signal);
      return {provider,initialSourceAccepted:true,dispose};
    }catch(error){
      try{dispose()}catch(cleanup){throw new VideoSessionCleanupError([error,cleanup],'DAI initialization and cleanup failed')}
      throw error;
    }
  };
}
