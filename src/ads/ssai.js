function finite(value,name){
  if(!Number.isFinite(value)||value<0)throw new RangeError(name+' must be finite and nonnegative');
  return value;
}
function upperBound(values,target,key){
  let low=0,high=values.length;
  while(low<high){
    const mid=low+Math.floor((high-low)/2);
    if(values[mid][key]<=target)low=mid+1;else high=mid;
  }
  return low;
}
function lowerBound(values,target,key){
  let low=0,high=values.length;
  while(low<high){
    const mid=low+Math.floor((high-low)/2);
    if(values[mid][key]<target)low=mid+1;else high=mid;
  }
  return low;
}

/**
 * Immutable mapping of a known VOD stream that already contains ads.
 * This module describes time, not authorization to seek or skip an ad.
 */
export function createStitchedTimeline(streamDuration,input=[]){
  finite(streamDuration,'Stream duration');
  if(streamDuration===0)throw new RangeError('Stream duration must be positive');
  if(!Array.isArray(input))throw new TypeError('Expected stitched ad intervals');
  const ids=new Set();
  const values=Array.from(input,entry=>{
    if(!entry||typeof entry.id!=='string'||!entry.id.trim()||ids.has(entry.id))throw new TypeError('Stitched ad ids must be unique nonempty strings');
    const start=finite(entry.start,'Ad start'),end=finite(entry.end,'Ad end');
    if(end<=start||end>streamDuration)throw new RangeError('Invalid stitched ad interval');
    ids.add(entry.id);
    return {id:entry.id,start,end};
  }).sort((a,b)=>a.start-b.start);
  let streamCursor=0,contentCursor=0;
  const breaks=Object.freeze(values.map(entry=>{
    if(entry.start<streamCursor)throw new RangeError('Stitched ad intervals must not overlap');
    const gap=entry.start-streamCursor;
    const contentTime=contentCursor+gap;
    if(gap>0&&contentTime<=contentCursor)throw new RangeError('Stitched content gap is not representable');
    contentCursor=contentTime;streamCursor=entry.end;
    return Object.freeze({...entry,contentTime,duration:entry.end-entry.start});
  }));
  const tail=streamDuration-streamCursor;
  const contentDuration=contentCursor+tail;
  if(tail>0&&contentDuration<=contentCursor)throw new RangeError('Stitched content tail is not representable');
  function streamTime(value){
    finite(value,'Stream time');
    if(value>streamDuration)throw new RangeError('Stream time exceeds duration');
    return value;
  }
  function contentTime(value){
    finite(value,'Content time');
    if(value>contentDuration)throw new RangeError('Content time exceeds duration');
    return value;
  }
  function projection(value){
    const time=streamTime(value);
    const previous=breaks[upperBound(breaks,time,'start')-1];
    if(previous&&time<previous.end)return {
      phase:'ad',streamTime:time,contentTime:previous.contentTime,break:previous,
      adTime:time-previous.start,adRemaining:previous.end-time
    };
    return {
      phase:'content',streamTime:time,
      contentTime:time===streamDuration?contentDuration:previous?Math.min(contentDuration,previous.contentTime+(time-previous.end)):time,
      break:null,adTime:null,adRemaining:null
    };
  }
  return Object.freeze({
    streamDuration,contentDuration,breaks,
    project(time){return Object.freeze(projection(time))},
    toContentTime(time){return projection(time).contentTime},
    /** Earliest stream boundary for a content coordinate, including adjacent ads. */
    toStreamTime(time){
      contentTime(time);
      const index=lowerBound(breaks,time,'contentTime');
      const next=breaks[index];
      if(next?.contentTime===time)return next.start;
      const previous=breaks[index-1];
      if(time===contentDuration)return streamDuration;
      return previous?Math.min(next?.start??streamDuration,previous.end+(time-previous.contentTime)):time;
    }
  });
}

/**
 * Read-only source-bound observer of a known stitched VOD. The application
 * owns ad policy, transport, metadata verification and all playback commands.
 */
export function createStitchedAdObserver(player,timeline,{
  onChange=()=>{},onError=error=>console.error(error)
}={}){
  if(!player||typeof player.getState!=='function'||typeof player.subscribe!=='function')throw new TypeError('Expected a video player');
  if(!timeline||typeof timeline.project!=='function'||!Number.isFinite(timeline.streamDuration)||timeline.streamDuration<=0)throw new TypeError('Expected a stitched timeline');
  if(typeof onChange!=='function'||typeof onError!=='function')throw new TypeError('Expected stitched observer callbacks');
  const revision=player.sourceRevision;
  const unknown=()=>Object.freeze({sourceRevision:revision,phase:'unknown',streamTime:null,contentTime:null,break:null,adTime:null,adRemaining:null});
  let state=unknown(),active=false,disposed=false,token=null,dirty=false;
  function report(error){try{Promise.resolve(onError(error)).catch(()=>{})}catch{/* Observer errors do not own playback. */}}
  function publish(value){
    if(value.phase===state.phase&&value.streamTime===state.streamTime&&value.break===state.break)return;
    state=value;
    try{Promise.resolve(onChange(state)).catch(report)}catch(error){report(error)}
  }
  function current(){return active&&!player.destroyed&&!player.sourceLoading&&player.sourceRevision===revision}
  function refresh(){
    if(!active)return;
    if(!current()){
      token=null;dirty=false;publish(unknown());return;
    }
    dirty=true;
    if(token)return;
    const read={};token=read;dirty=false;
    void (async()=>{
      try{
        const value=await player.getState();
        if(token!==read||!current())return;
        if(value.live===true||value.loading===true||value.seeking===true||value.duration!==timeline.streamDuration||
          !Number.isFinite(value.currentTime)||value.currentTime<0||value.currentTime>timeline.streamDuration){
          publish(unknown());return;
        }
        const projected=Object.freeze({...timeline.project(value.currentTime),sourceRevision:revision});
        // A structural timeline may invoke application code. Do not publish
        // a projection after its read or source ownership was invalidated.
        if(token!==read||!current())return;
        publish(projected);
      }catch(error){if(token===read&&current()){publish(unknown());report(error)}}
      finally{if(token===read){token=null;if(dirty&&active)refresh()}}
    })();
  }
  const plugin=Object.freeze({
    id:'video.ssai-observer',
    setup({player:owner,onCleanup}){
      if(owner!==player)throw new TypeError('Stitched observer belongs to a different player');
      if(active||disposed)throw new Error('Stitched observer cannot be reinstalled');
      if(player.sourceRevision!==revision||player.sourceLoading)throw new Error('Stitched timeline belongs to a different source revision');
      active=true;
      onCleanup(()=>{active=false;disposed=true;token=null;dirty=false;state=unknown()});
      onCleanup(player.subscribe(refresh));
      refresh();
    }
  });
  return Object.freeze({
    plugin,refresh,
    getState(){return current()?state:unknown()},
    /** Conservative host gate: unknown timing is not confirmed content. */
    isContent(){return current()&&state.phase==='content'}
  });
}


/**
 * Content coordinates for an authoritative, fixed stitched VOD.
 * Never implicitly authorize a forward seek across an ad.
 */
export function createStitchedContentCoordinates(player,timeline,{authorizeSeek}={}){
  if(!player||typeof player.getState!=='function'||!Number.isSafeInteger(player.sourceRevision))throw new TypeError('Expected a video player');
  if(!timeline||typeof timeline.project!=='function'||typeof timeline.toStreamTime!=='function'||
    !Array.isArray(timeline.breaks)||!Number.isFinite(timeline.streamDuration)||timeline.streamDuration<=0||
    !Number.isFinite(timeline.contentDuration)||timeline.contentDuration<0)throw new TypeError('Expected a stitched timeline');
  if(authorizeSeek!==undefined&&typeof authorizeSeek!=='function')throw new TypeError('Expected a synchronous stitched seek policy');
  const revision=player.sourceRevision;
  const current=()=>!player.destroyed&&!player.sourceLoading&&player.sourceRevision===revision;
  function project(state){
    if(!current()||!state||state.live===true||state.loading===true||state.seeking===true||
      state.duration!==timeline.streamDuration||!Number.isFinite(state.currentTime)||state.currentTime<0||
      state.currentTime>timeline.streamDuration||timeline.contentDuration<=0)return null;
    const value=timeline.project(state.currentTime);
    if(value.phase!=='content')return null;
    const projected=Object.freeze({...state,currentTime:value.contentTime,duration:timeline.contentDuration,live:false});
    return current()?projected:null;
  }
  function resolveSeek(seconds,state){
    const value=project(state);
    if(!value||value.ended===true||!Number.isFinite(seconds)||seconds<0||seconds>value.duration)return null;
    const target=timeline.toStreamTime(seconds);
    if(!Number.isFinite(target)||target<0||target>timeline.streamDuration)return null;
    const crossed=Object.freeze(target>state.currentTime?timeline.breaks.filter(entry=>entry.start<target&&entry.end>state.currentTime):[]);
    if(!current())return null;
    // Without a host policy only seeks that do not skip a forward ad
    // interval are allowed. A target at an ad's start remains permissible.
    if(authorizeSeek===undefined)return crossed.length?null:target;
    const allowed=authorizeSeek(Object.freeze({sourceRevision:revision,from:state.currentTime,to:target,contentTime:seconds,crossedBreaks:crossed}));
    if(typeof allowed!=='boolean')throw new TypeError('Stitched seek policy must return a boolean');
    return allowed&&current()?target:null;
  }
  return Object.freeze({player,sourceRevision:revision,project,resolveSeek});
}
