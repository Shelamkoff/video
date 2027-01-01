import {resolveContentCoordinates,projectContentState,planContentSeek} from './content-time.js';
import {observeListener} from './observer-result.js';

/**
 * Chapters cover [start, next start), with an optional earlier exclusive end.
 * The initial gap and gaps between explicit ends and next starts return null.
 */
export function createVideoChapters(input = []) {
  if (!Array.isArray(input)) throw new TypeError('Chapters must be an array');
  const chapters = Array.from(input, entry => {
    const { start, title } = entry ?? {};
    if (!Number.isFinite(start) || start < 0 || typeof title !== 'string' || !title.trim()) {
      throw new TypeError('Chapter requires a nonnegative finite start and a nonempty title');
    }
    const { end } = entry;
    // A normalized index uses Infinity for an open last chapter. The overlap
    // check below rejects it anywhere else, after sorting by playback time.
    if (end !== undefined && end !== Infinity && (!Number.isFinite(end) || end <= start)) {
      throw new RangeError('Chapter end must be a number greater than start');
    }
    return { start, title, end };
  }).sort((a,b) => a.start-b.start);
  const items = Object.freeze(chapters.map((chapter,index) => {
    const next = chapters[index+1]?.start ?? Infinity;
    if (next <= chapter.start || (chapter.end !== undefined && chapter.end > next)) {
      throw new RangeError('Chapter intervals must not overlap or share a start');
    }
    return Object.freeze({start:chapter.start,end:chapter.end ?? next,title:chapter.title});
  }));
  function at(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    let low = 0, high = items.length;
    while (low < high) {
      const mid = low + Math.floor((high-low)/2);
      if (items[mid].start <= seconds) low = mid+1;
      else high = mid;
    }
    const chapter = items[low-1];
    return chapter && seconds < chapter.end ? chapter : null;
  }
  return Object.freeze({items,at});
}

/** Convert loaded native chapter cues into the same flat, immutable index. */
export function chaptersFromCues(cues) {
  return createVideoChapters(Array.from(cues ?? [], cue => ({
    start: cue.startTime,
    end: cue.endTime,
    title: (typeof cue.getCueAsHTML === 'function' ? cue.getCueAsHTML().textContent : cue.text)?.trim()
  })));
}

// Multiple chapter consumers can use the same temporarily enabled native track.
// Weak keys and per-activation leases distinguish library-owned hidden mode
// from a host-enabled track or a newer activation after a host mode change.
const chapterModeLeases=new WeakMap();

/**
 * Observe the selected native chapter track, including asynchronously loaded
 * WebVTT. Only a disabled selected track is switched to hidden; no captions
 * or other media state are modified.
 */
export function observeNativeChapters(video, listener, {language, onError = error => console.error(error)} = {}) {
  if(typeof listener!=='function'||typeof onError!=='function')throw new TypeError('Expected chapter callbacks');
  if(language!==undefined&&typeof language!=='string')throw new TypeError('Chapter language must be a string');
  const report=error=>{
    try{
      const result=onError(error);
      observeListener(result);
    }catch{/* An observer cannot block cleanup. */}
  };
  const notify=index=>{
    try{
      const result=listener(index);
      observeListener(result,report);
    }catch(error){report(error)}
  };
  const list=video?.textTracks;
  if(!list||typeof list.addEventListener!=='function') {
    notify(createVideoChapters());
    return ()=>{};
  }
  let active=true, selected=null, ownedMode=null, refreshing=false, dirty=false, signature=null;
  const removers=[];
  const listen=(target,name,handler,capture=false)=>{
    // Record rollback before registration in case the boundary installs and then throws.
    removers.push(()=>target.removeEventListener(name,handler,capture));
    target.addEventListener(name,handler,capture);
  };
  function publish(index) {
    if(!active)return;
    const next=JSON.stringify(index.items);
    if(next===signature)return;
    signature=next;
    notify(index);
  }
  function detach(){
    const track=selected;
    const lease=ownedMode;
    selected=null;ownedMode=null;
    if(!track)return;
    const failures=[];
    try{track.removeEventListener('cuechange',refresh)}catch(error){failures.push(error)}
    try{
      let restore=false;
      if(lease&&--lease.owners===0&&chapterModeLeases.get(track)===lease){
        chapterModeLeases.delete(track);
        restore=true;
      }
      if(restore&&track.mode==='hidden')track.mode='disabled'
    }catch(error){failures.push(error)}
    if(failures.length===1)throw failures[0];
    if(failures.length)throw new AggregateError(failures,'Native chapter track cleanup failed');
  }
  function choose(){
    const tracks=Array.from(list).filter(track=>track.kind==='chapters');
    if(language!==undefined)return tracks.find(track=>track.language?.toLowerCase()===language.toLowerCase())??null;
    return tracks.find(track=>track.mode!=='disabled')??tracks[0]??null;
  }
  function refresh(){
    if(!active)return;
    dirty=true;
    if(refreshing)return;
    refreshing=true;
    try{
      while(active&&dirty){
        dirty=false;
        try{
          const next=choose();
          if(next!==selected){
            detach();
            // Track hooks can dispose the observer synchronously.
            if(!active)break;
            if(next){
              // A host can dispose the observer before it stores the listener.
              // Only take ownership after registration has returned.
              try{
                next.addEventListener('cuechange',refresh);
                if(active)selected=next;
              }finally{
                if(!selected)next.removeEventListener('cuechange',refresh);
              }
              const mode=active?next.mode:null;
              if(active&&mode==='disabled'){
                ownedMode={owners:1};
                chapterModeLeases.set(next,ownedMode);
                next.mode='hidden';
              }else if(active&&mode==='hidden'){
                const lease=chapterModeLeases.get(next);
                if(lease){
                  lease.owners++;
                  ownedMode=lease;
                }
              }
            }
          }
          if(!active)break;
          publish(chaptersFromCues(selected?.cues));
        }catch(error){
          publish(createVideoChapters());
          report(error);
        }
      }
    }finally{refreshing=false}
  }
  function clear(){
    publish(createVideoChapters());
  }
  function destroy(){
    if(!active)return;
    active=false;dirty=false;
    for(const remove of removers.splice(0)){
      try{remove()}catch(error){report(error)}
    }
    try{detach()}catch(error){report(error)}
  }
  try{
    for(const name of ['addtrack','removetrack','change'])listen(list,name,refresh);
    listen(video,'loadedmetadata',refresh);
    // HTMLTrackElement load/error do not bubble; capture handles child tracks.
    listen(video,'load',refresh,true);
    listen(video,'error',refresh,true);
    listen(video,'loadstart',clear);
    listen(video,'emptied',clear);
    refresh();
  }catch(error){destroy();throw error}
  return destroy;
}


/** Explicit chapter navigation bound to one source revision. */
export function createChapterNavigation(player,index,{blocked=()=>false,coordinates}={}){
  const items=index?.items;
  if(!player?.capabilities?.seek||!Array.isArray(items)||typeof blocked!=='function'||
    coordinates!==undefined&&typeof coordinates!=='function')throw new TypeError('Expected a seek-capable player, chapters and coordinate policy');
  const chapters=createVideoChapters(items);
  const revision=player.sourceRevision;
  let disposed=false,busy=false;
  const alive=()=>!disposed&&!player.destroyed&&!player.sourceLoading&&player.sourceRevision===revision;
  // Host code can dispose this controller or switch its source synchronously.
  const current=()=>alive()&&!blocked()&&alive();
  const usable=state=>!!state&&state.live!==true&&state.loading!==true&&state.seeking!==true&&state.ended!==true&&
    Number.isFinite(state.currentTime)&&Number.isFinite(state.duration)&&state.duration>0;
  return Object.freeze({
    async getCurrent(){
      if(!current())return null;
      const mapping=resolveContentCoordinates(player,coordinates);
      if(mapping===null||!alive())return null;
      const validRead=()=>current()&&resolveContentCoordinates(player,coordinates)===mapping&&alive();
      const raw=await player.getState();
      if(mapping!==undefined&&!validRead())return null;
      const state=projectContentState(raw,mapping);
      return validRead()&&usable(state)?chapters.at(state.currentTime):null;
    },
    async seek(start){
      if(!Number.isFinite(start)||start<0)throw new RangeError('Invalid chapter start');
      if(busy||!alive()||!chapters.items.some(item=>item.start===start))return false;
      busy=true;
      try{
        if(!current())return false;
        const mapping=resolveContentCoordinates(player,coordinates);
        if(mapping===null||!alive())return false;
        const valid=()=>current()&&resolveContentCoordinates(player,coordinates)===mapping&&alive();
        const target=await planContentSeek(player,mapping,start,valid,state=>usable(state)&&start<state.duration,false,true);
        return target!==null&&valid();
      }finally{busy=false}
    },
    destroy(){disposed=true}
  });
}
