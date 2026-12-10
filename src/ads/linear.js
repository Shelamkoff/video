import {normalizeVideoSource,requireMediaUrl} from '../source.js';

// A dedicated ad element must never have two active owners.
const reservedElements=new WeakSet();
function aborted(signal){
  if(signal.aborted)throw signal.reason??Object.assign(new Error('Advertising aborted'),{name:'AbortError'});
}
function clips(input,signal){
  if(!Array.isArray(input))throw new TypeError('Expected an array of linear advertisements');
  try{
    return Array.from(input,clip=>{
      aborted(signal);
      const source=clip?.src;
      aborted(signal);
      const src=requireMediaUrl(normalizeVideoSource({kind:'native',src:source}).src,true);
      const skippableAfter=clip.skippableAfter??null;
      aborted(signal);
      if(skippableAfter!==null&&(!Number.isFinite(skippableAfter)||skippableAfter<0))throw new RangeError('Invalid skip delay');
      return Object.freeze({src,skippableAfter});
    });
  }catch(error){
    // Resolver-owned accessors can cancel or throw while being observed.
    aborted(signal);
    throw error;
  }
}

/** A trusted direct-video ad provider using its own dedicated media element. */
export function createLinearAdProvider(video,{id='linear',resolveAds}={}){
  if(!video||typeof video!=='object'||['addEventListener','removeEventListener','play','pause','removeAttribute','load'].some(name=>typeof video[name]!=='function'))throw new TypeError('Expected a dedicated video element');
  if(typeof id!=='string'||!id.trim()||typeof resolveAds!=='function')throw new TypeError('Expected a provider id and ad resolver');
  let active=null;

  function playClip(session,clip,first){
    const {context}=session,signal=context.signal;
    return new Promise((resolve,reject)=>{
      const listeners=[];
      let settled=false,ownsMedia=false,writingMedia=false,pendingSettlement=null;
      const task={clip,finish:null,requested:false};
      session.task=task;
      const finish=(outcome,error)=>{
        if(settled)return;
        settled=true;session.task=null;
        if(writingMedia){pendingSettlement={outcome,error};return}
        release(outcome,error);
      };
      function release(outcome,error){
        const failures=[];
        for(const [target,name,handler] of listeners.splice(0)){
          try{target.removeEventListener(name,handler)}catch(cleanup){failures.push(cleanup)}
        }
        if(ownsMedia){
          for(const clean of [()=>video.pause(),()=>video.removeAttribute('src'),()=>video.load()]){
            try{clean()}catch(cleanup){failures.push(cleanup)}
          }
        }
        if(failures.length){reject(new AggregateError(outcome==='error'?[error,...failures]:failures,'Linear advertisement cleanup failed'));return}
        if(outcome==='error')reject(error);
        else resolve(outcome);
      }
      // Terminal callbacks may run inside a borrowed synchronous media
      // operation. Release after it returns, without awaiting its result.
      function writeMedia(write){
        writingMedia=true;
        try{return write()}
        finally{
          writingMedia=false;
          if(pendingSettlement){
            const {outcome,error}=pendingSettlement;pendingSettlement=null;
            release(outcome,error);
          }
        }
      }
      task.finish=finish;
      const listen=(target,name,handler)=>{
        listeners.push([target,name,handler]);target.addEventListener(name,handler);
      };
      // Media events can arrive outside the promise executor or after a
      // terminal dispatch has already released this clip's ownership.
      const observe=handler=>()=>{
        if(settled)return;
        try{handler()}catch(error){finish('error',error)}
      };
      try{
        aborted(signal);
        // A src assignment can precede the native resource transition.
        // Do not complete this clip from an earlier resource's ended state.
        listen(video,'ended',observe(()=>{
          if(task.requested&&video.currentSrc===video.src&&video.readyState>=1&&video.ended===true)finish('completed');
        }));
        listen(video,'error',observe(()=>{
          if(!task.requested)return;
          const error=video.error;
          if(error)finish('error',new Error(error.message||'Advertisement playback failed'));
        }));
        listen(signal,'abort',()=>finish('error',signal.reason??new Error('Advertising aborted')));
        aborted(signal);
        if(first&&!context.markStarted())throw signal.reason??new Error('Advertising request is no longer current');
        // markStarted can synchronously notify observers that cancel the request.
        if(settled)return;
        aborted(signal);
        ownsMedia=true;
        writeMedia(()=>{video.src=clip.src});
        if(settled)return;
        task.requested=true;
        Promise.resolve(writeMedia(()=>video.play())).catch(error=>finish('error',error));
      }catch(error){finish('error',error)}
    });
  }

  return Object.freeze({
    id,
    async playBreak(context){
      if(active||reservedElements.has(video))throw new Error('Advertisement element is already reserved');
      aborted(context.signal);
      const session={context,task:null};
      active=session;reservedElements.add(video);
      try{
        // Reserve before consulting the borrowed media boundary, which may reenter.
        if(video.srcObject!=null||video.loop===true||video.hasAttribute?.('src')||video.querySelector?.('source'))throw new Error('Expected an empty, non-looping advertisement element');
        aborted(context.signal);
        const resolved=await resolveAds(context);
        // Cancellation invalidates the resolver result before reading its clips.
        aborted(context.signal);
        const list=clips(resolved,context.signal);
        aborted(context.signal);
        if(!list.length)return 'no-fill';
        let skipped=false;
        for(const [index,clip] of list.entries()){
          aborted(context.signal);
          if(await playClip(session,clip,index===0)==='skipped')skipped=true;
        }
        // A terminal media event may have settled the clip immediately
        // before cancellation, including cancellation during cleanup.
        aborted(context.signal);
        return skipped?'skipped':'completed';
      }finally{active=null;reservedElements.delete(video)}
    },
    skip(context){
      const task=active?.task;
      if(active?.context!==context||context.signal.aborted||!task?.requested||task.clip.skippableAfter===null)return false;
      if(video.currentSrc!==video.src||video.readyState<1)return false;
      const position=video.currentTime;
      if(!Number.isFinite(position)||position<task.clip.skippableAfter)return false;
      // A media observation may synchronously settle the active clip.
      if(active?.task!==task||context.signal.aborted)return false;
      task.finish('skipped');return true;
    }
  });
}
