import {createYouTubeProvider} from './youtube.js';
import {createVimeoProvider} from './vimeo.js';
import {requireSourceKind} from './source.js';

function validateOptions(container,timeoutMs) {
  if (!container?.ownerDocument || typeof container.append !== 'function') throw new TypeError('An embed container is required');
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new RangeError('Embed readiness timeout must be 1–120000 milliseconds');
}

function checkAbort(signal) {
  if (signal?.aborted) throw signal.reason ?? new Error('Embed opening aborted');
}

function waitUntilReady(promise,signal,timeoutMs) {
  return new Promise((resolve,reject)=>{
    let settled=false;
    const finish=(callback,value)=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
      callback(value);
    };
    const abort=()=>finish(reject,signal.reason??new Error('Embed opening aborted'));
    const timer=setTimeout(()=>finish(reject,new Error('Embed readiness timeout')),timeoutMs);
    signal?.addEventListener('abort',abort,{once:true});
    Promise.resolve(promise).then(value=>finish(resolve,value),error=>finish(reject,error));
    if(signal?.aborted)abort();
  });
}

function createMount(container) {
  // A wrapper is owned by this session; the SDK may replace its inner node.
  const wrapper=container.ownerDocument.createElement('div');
  wrapper.style.width='100%';
  const target=container.ownerDocument.createElement('div');
  try{
    wrapper.append(target);
    container.append(wrapper);
  }catch(error){
    // A host can fail after inserting the wrapper. Roll back only our mount.
    try{wrapper.remove()}catch(cleanup){throw new AggregateError([error,cleanup],'Embed mount initialization failed')}
    throw error;
  }
  return {wrapper,target};
}

async function disposeEmbed(engine,wrapper,clear) {
  const failures=[];
  try{clear?.()}catch(error){failures.push(error)}
  try{await engine?.destroy()}catch(error){failures.push(error)}
  try{wrapper.remove()}catch(error){failures.push(error)}
  if(failures.length)throw new AggregateError(failures,'Embed cleanup failed');
}

function createEmbedDisposer(engine,wrapper,clear){
  let closing;
  return ()=>{
    if(closing)return closing;
    // Publish before invoking SDK destruction, which may reenter dispose.
    let resolve,reject;
    closing=new Promise((a,b)=>{resolve=a;reject=b});
    disposeEmbed(engine,wrapper,clear).then(resolve,reject);
    return closing;
  };
}

async function failOpening(error,engine,wrapper,clear) {
  try{await disposeEmbed(engine,wrapper,clear)}
  catch(cleanup){throw new AggregateError([error,cleanup],'Embed initialization failed')}
  throw error;
}

export function createYouTubeSourceFactory(Player,{container,width=640,height=360,timeoutMs=15000,pollInterval=250}={}) {
  validateOptions(container,timeoutMs);
  if(!Number.isFinite(width)||width<200||!Number.isFinite(height)||height<200)throw new RangeError('YouTube viewport must be at least 200 × 200 pixels');
  if(!Number.isFinite(pollInterval)||pollInterval<100||pollInterval>60000)throw new RangeError('pollInterval must be between 100 and 60000 ms');
  return async ({source,signal})=>{
    checkAbort(signal);
    const id=requireSourceKind(source,'youtube');
    if(!/^[A-Za-z0-9_-]{11}$/.test(id))throw new TypeError('Expected an 11-character YouTube video id');
    const {wrapper,target}=createMount(container);
    let engine,ready=false,disposed=false,initialError=null;
    const errors=new Set();
    let resolveReady,rejectReady;
    const readiness=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject});
    // The constructor may call an event synchronously before throwing.
    readiness.catch(()=>{});
    const clear=()=>{disposed=true;errors.clear()};
    try{
      checkAbort(signal);
      const origin=container.ownerDocument.defaultView?.location.origin;
      engine=new Player(target,{
        width,height,videoId:id,
        playerVars:{controls:1,autoplay:0,playsinline:1,...(origin&&origin!=='null'?{origin}:{})},
        events:{
          onReady(){if(!disposed)resolveReady()},
          onError(event){
            if(disposed)return;
            const code=String(event?.data??'error');
            const error={provider:'youtube',code,message:'YouTube playback error ('+code+')',fatal:true};
            if(!ready){
              initialError??=Object.assign(new Error(error.message),error);
              rejectReady(initialError);
              return;
            }
            for(const listener of [...errors])if(errors.has(listener))listener(error);
          }
        }
      });
      await waitUntilReady(readiness,signal,timeoutMs);
      checkAbort(signal);
      if(initialError)throw initialError;
      ready=true;
      const provider=createYouTubeProvider(engine,{pollInterval});
      return {
        initialSourceAccepted:true,
        provider:{
          ...provider,
          subscribeErrors(listener){
            const subscription=error=>listener(error);
            errors.add(subscription);
            return()=>errors.delete(subscription);
          }
        },
        dispose:createEmbedDisposer(engine,wrapper,clear)
      };
    }catch(error){return failOpening(error,engine,wrapper,clear)}
  };
}

function vimeoOptions(source) {
  const src=requireSourceKind(source,'vimeo');
  if(/^\d+$/.test(src)){
    const id=Number(src);
    if(!Number.isSafeInteger(id)||id<=0)throw new RangeError('Invalid Vimeo video id');
    return {id};
  }
  const url=new URL(src);
  if(url.protocol!=='https:'||!['vimeo.com','www.vimeo.com','player.vimeo.com'].includes(url.hostname)||url.port||url.username||url.password)throw new TypeError('Expected a Vimeo HTTPS URL or numeric video id');
  if(url.hostname==='www.vimeo.com')url.hostname='vimeo.com';
  return {url:url.href};
}

export function createVimeoSourceFactory(Player,{container,width=640,timeoutMs=15000}={}) {
  validateOptions(container,timeoutMs);
  if(!Number.isFinite(width)||width<=0)throw new RangeError('Invalid Vimeo viewport width');
  return async ({source,signal})=>{
    checkAbort(signal);
    const options=vimeoOptions(source);
    const {wrapper,target}=createMount(container);
    let engine;
    try{
      checkAbort(signal);
      engine=new Player(target,{...options,width,autoplay:false,controls:true,responsive:true});
      await waitUntilReady(engine.ready(),signal,timeoutMs);
      checkAbort(signal);
      return {initialSourceAccepted:true,provider:createVimeoProvider(engine),dispose:createEmbedDisposer(engine,wrapper)};
    }catch(error){return failOpening(error,engine,wrapper)}
  };
}
