// The host owns the display container and a dedicated, reusable AdsLoader.
const reservedLoaders=new WeakSet();

function abortReason(signal){
  return signal.reason??Object.assign(new Error('IMA request aborted'),{name:'AbortError'});
}
function eventType(value){
  if(typeof value!=='string'||!value.trim())throw new TypeError('Expected Google IMA SDK event constants');
  return value;
}
function sdkFailure(event){
  const cause=event.getError();
  const error=new Error(String(cause?.getMessage?.()??'IMA advertising error'),{cause});
  error.name='ImaAdError';
  error.code=cause?.getErrorCode?.()??null;
  return error;
}

/** Client-side IMA adapter for one unscheduled linear VAST break. */
export function createImaAdProvider(ima,loader,{id='ima',createRequest,getSize,renderingSettings}={}){
  if(typeof id!=='string'||!id.trim()||typeof createRequest!=='function'||typeof getSize!=='function')throw new TypeError('Expected IMA provider id, request factory and slot size');
  if(!loader||typeof loader!=='object'||['addEventListener','removeEventListener','requestAds','contentComplete'].some(name=>typeof loader[name]!=='function'))throw new TypeError('Expected a dedicated IMA AdsLoader');
  const ad=ima?.AdEvent?.Type;
  const types={
    managerLoaded:eventType(ima?.AdsManagerLoadedEvent?.Type?.ADS_MANAGER_LOADED),
    error:eventType(ima?.AdErrorEvent?.Type?.AD_ERROR),
    loaded:eventType(ad?.LOADED),linearChanged:eventType(ad?.LINEAR_CHANGED),
    started:eventType(ad?.STARTED),complete:eventType(ad?.COMPLETE),skipped:eventType(ad?.SKIPPED),
    allCompleted:eventType(ad?.ALL_ADS_COMPLETED)
  };
  const noFillCodes=[ima?.AdError?.ErrorCode?.VAST_EMPTY_RESPONSE,ima?.AdError?.ErrorCode?.VAST_NO_ADS_AFTER_WRAPPER];
  if(noFillCodes.some(code=>!Number.isInteger(code)))throw new TypeError('Expected Google IMA SDK error constants');

  return Object.freeze({
    id,
    async playBreak(context){
      const signal=context.signal;
      if(signal.aborted)throw abortReason(signal);
      if(reservedLoaders.has(loader))throw new Error('IMA AdsLoader is already reserved');
      reservedLoaders.add(loader);
      try{
        const request=await createRequest(context);
        if(signal.aborted)throw abortReason(signal);
        if(request===null)return 'no-fill';
        if(!request||typeof request!=='object')throw new TypeError('Expected an IMA AdsRequest or null');
        const outcome=await new Promise((resolve,reject)=>{
          const key=Object.freeze({});
          const removers=[];
          let manager=null,acquiringManager=false,pendingSettlement=null;
          let issued=false,settled=false,observed=false,skipped=false;
          function finish(outcome,error){
            if(settled)return;
            settled=true;
            // A matched terminal event can occur inside getAdsManager().
            // Wait for that synchronous acquisition to return before cleanup
            // so the returned manager is not left without an owner.
            if(acquiringManager){pendingSettlement={outcome,error};return}
            release(outcome,error);
          }
          function release(outcome,error){
            const failures=[];
            for(const remove of removers.splice(0).reverse()){
              try{remove()}catch(cleanup){failures.push(cleanup)}
            }
            if(manager){
              try{manager.destroy()}catch(cleanup){failures.push(cleanup)}
            }
            if(issued){
              try{loader.contentComplete()}catch(cleanup){failures.push(cleanup)}
            }
            if(failures.length){
              reject(new AggregateError(outcome==='error'?[error,...failures]:failures,'IMA advertising cleanup failed'));
              return;
            }
            if(outcome==='error')reject(error);
            else resolve(outcome);
          }
          function listen(target,name,handler){
            if(settled)return;
            removers.push(()=>target.removeEventListener(name,handler));
            target.addEventListener(name,handler);
          }
          function guarded(handler){
            return event=>{
              if(settled)return;
              try{handler(event)}catch(error){finish('error',error)}
            };
          }
          function onAbort(){
            // The borrowed SDK loader has no request-specific cancellation.
            // Retain the reservation until the matched terminal load response.
            if(manager||!issued)finish('error',abortReason(signal));
          }
          const checkLinear=event=>{
            if(event.getAd()?.isLinear()===false)throw new Error('Non-linear IMA advertisements are not supported');
          };
          try{
            listen(loader,types.error,guarded(event=>{
              if(event.getUserRequestContext()!==key)return;
              if(signal.aborted){finish('error',abortReason(signal));return}
              const error=sdkFailure(event);
              if(!manager&&noFillCodes.includes(error.code))finish('no-fill');
              else finish('error',error);
            }));
            listen(loader,types.managerLoaded,guarded(event=>{
              // Context lookup may synchronously settle the request.
              if(event.getUserRequestContext()!==key||settled||manager||acquiringManager)return;
              acquiringManager=true;
              try{manager=event.getAdsManager({currentTime:0},renderingSettings)}
              finally{
                acquiringManager=false;
                if(pendingSettlement){
                  const {outcome,error}=pendingSettlement;pendingSettlement=null;
                  release(outcome,error);
                }
              }
              if(settled)return;
              if(signal.aborted){finish('error',abortReason(signal));return}
              const points=manager.getCuePoints();
              if(settled)return;
              if(!Array.isArray(points)||points.length)throw new Error('IMA scheduled ad rules and VMAP are not supported by this provider');
              const size=getSize();
              if(settled)return;
              // Validate the same dimensions that will be passed to init.
              // Host accessors and markStarted() may change the supplied object.
              const width=size?.width;
              if(settled)return;
              const height=size?.height;
              if(settled)return;
              if(!Number.isFinite(width)||width<=0||!Number.isFinite(height)||height<=0)throw new RangeError('Invalid IMA ad slot size');
              listen(manager,types.error,guarded(event=>finish('error',sdkFailure(event))));
              listen(manager,types.loaded,guarded(checkLinear));
              listen(manager,types.linearChanged,guarded(checkLinear));
              listen(manager,types.started,guarded(event=>{checkLinear(event);observed=true}));
              listen(manager,types.complete,guarded(()=>{observed=true}));
              listen(manager,types.skipped,guarded(()=>{observed=true;skipped=true}));
              listen(manager,types.allCompleted,guarded(()=>{
                if(!observed){finish('error',new Error('IMA completed without confirmed ad playback'));return}
                finish(skipped?'skipped':'completed');
              }));
              // Conservatively close the waterfall before the SDK may render
              // or ping an impression. This does not claim an impression.
              if(settled)return;
              if(!context.markStarted()||signal.aborted){finish('error',abortReason(signal));return}
              if(settled)return;
              manager.init(width,height);
              if(!settled)manager.start();
            }));
            listen(signal,'abort',onAbort);
            if(signal.aborted){onAbort();return}
            issued=true;
            loader.requestAds(request,key);
          }catch(error){finish('error',error)}
        });
        if(signal.aborted)throw abortReason(signal);
        return outcome;
      }finally{reservedLoaders.delete(loader)}
    }
  });
}
