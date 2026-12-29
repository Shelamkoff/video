import {resolveContentCoordinates,projectContentState,planContentSeek} from './content-time.js';
import {createPositionStorage} from './position-storage.js';

function identifier(value,name){
  if(typeof value!=='string'||!value.trim())throw new TypeError(name+' must be nonempty');
  return value;
}
function validRecord(value){
  return value&&Number.isFinite(value.duration)&&value.duration>0&&Number.isFinite(value.position)&&value.position>=0&&value.position<=value.duration&&
    typeof value.completed==='boolean'&&(value.completed?value.position===value.duration:value.position>0&&value.position<value.duration)&&
    Number.isSafeInteger(value.updatedAt)&&value.updatedAt>=0;
}
function usable(state){
  return !!state&&state.live!==true&&state.loading!==true&&state.seeking!==true&&Number.isFinite(state.duration)&&state.duration>0;
}

/** Local, explicitly namespaced watch history for an immutable playlist. */
export function createVideoHistory(player,playlist,{
  key,storage,intervalSeconds=5,now=()=>Date.now(),blocked=()=>false,coordinates,
  onChange=()=>{},onError=error=>console.error(error)
}={}){
  if(!player?.capabilities?.seek||!playlist||typeof playlist.getState!=='function'||typeof playlist.subscribe!=='function')throw new TypeError('History requires a seek-capable player and playlist');
  identifier(key,'History key');
  for(const name of ['getItem','setItem','removeItem'])if(typeof storage?.[name]!=='function')throw new TypeError('History storage must implement '+name+'()');
  if(!Number.isFinite(intervalSeconds)||intervalSeconds<=0)throw new RangeError('History interval must be positive and finite');
  if([now,blocked,onChange,onError].some(fn=>typeof fn!=='function'))throw new TypeError('Expected history callbacks');
  if(coordinates!==undefined&&typeof coordinates!=='function')throw new TypeError('Expected content coordinate resolver');
  const items=playlist.getState().items,ids=new Set(items.map(item=>item.id));
  const storageKey=itemId=>'video.history.v1:'+JSON.stringify([key,itemId]);
  const positions=createPositionStorage(storage);
  let active=false,disposed=false,sequence=0,lastWrite=0,restoreSequence=0;
  let observation=null,token=null,dirty=false,previous=null;
  function checkId(itemId){if(!ids.has(itemId))throw new RangeError('Unknown history item')}
  function get(itemId){
    checkId(itemId);
    const raw=positions.getItem(storageKey(itemId));
    if(typeof raw!=='string'||raw.length>2048)return null;
    let value;
    try{value=JSON.parse(raw)}catch{return null}
    if(!validRecord(value))return null;
    const {position,duration,completed,updatedAt}=value;
    return Object.freeze({itemId,position,duration,completed,updatedAt});
  }
  function report(error){try{Promise.resolve(onError(error)).catch(()=>{})}catch{/* Observer failures do not own playback. */}}
  function changed(itemId,record){try{Promise.resolve(onChange(record,itemId)).catch(report)}catch(error){report(error)}}
  const available=()=>active&&!disposed&&!player.destroyed&&!player.sourceLoading;
  function capture(){
    // The host gate may synchronously remove the plugin or destroy the player.
    if(!available()||blocked()||!available())return null;
    const selection=playlist.getState();
    if(selection.pendingIndex!==null||!selection.current||selection.currentSourceRevision!==player.sourceRevision)return null;
    const mapping=resolveContentCoordinates(player,coordinates);
    if(mapping===null)return null;
    if(coordinates!==undefined){
      const fresh=playlist.getState();
      if(!available()||fresh.revision!==selection.revision||
        fresh.pendingIndex!==null||fresh.currentSourceRevision!==player.sourceRevision)return null;
    }
    return {itemId:selection.current.id,revision:selection.revision,sourceRevision:player.sourceRevision,mapping};
  }
  function same(a,b){
    return !!a&&!!b&&a.itemId===b.itemId&&a.revision===b.revision&&a.sourceRevision===b.sourceRevision&&a.mapping===b.mapping;
  }
  function current(binding){return same(binding,capture())}
  function persist(binding,state,ticket){
    if(!current(binding)||ticket<=lastWrite||!usable(state))return null;
    const old=get(binding.itemId);
    // Even a completed-record fast path returns an observation of this
    // binding. A storage callback can retire it before the read returns.
    if(old?.completed&&!current(binding))return null;
    if(ticket<=lastWrite)return null;
    if(old?.completed)return old;
    const completed=state.ended===true;
    const position=completed?state.duration:state.currentTime;
    if(!completed&&(!Number.isFinite(position)||position<=0||position>=state.duration))return null;
    const updatedAt=now();
    if(!Number.isSafeInteger(updatedAt)||updatedAt<0)throw new RangeError('History clock must return nonnegative integer milliseconds');
    const record=Object.freeze({itemId:binding.itemId,position,duration:state.duration,completed,updatedAt});
    // Storage and clock are synchronous trusted application boundaries.
    if(!current(binding)||ticket<=lastWrite)return null;
    if(old&&old.position===position&&old.duration===state.duration&&old.completed===completed){lastWrite=ticket;return old}
    const saved=positions.setItem(storageKey(binding.itemId),JSON.stringify({position,duration:state.duration,completed,updatedAt}));
    if(!saved)return null;
    lastWrite=ticket;
    changed(binding.itemId,record);
    return record;
  }
  async function save(){
    const binding=capture();
    if(!binding)return null;
    const ticket=++sequence,raw=await player.getState();
    if(binding.mapping!==undefined&&(!current(binding)||ticket<=lastWrite))return null;
    const state=projectContentState(raw,binding.mapping);
    return persist(binding,state,ticket);
  }
  async function restore(){
    const binding=capture();
    if(!binding)return null;
    const ticket=++restoreSequence,write=lastWrite;
    const valid=()=>current(binding)&&ticket===restoreSequence&&write===lastWrite;
    const record=get(binding.itemId);
    if(!record||record.completed)return null;
    if(binding.mapping!==undefined&&!valid())return null;
    const raw=await player.getState();
    if(binding.mapping!==undefined&&!valid())return null;
    const state=projectContentState(raw,binding.mapping);
    if(!valid()||!usable(state)||state.paused!==true||state.ended===true||record.position>=state.duration)return null;
    if(binding.mapping!==undefined){
      const target=await planContentSeek(player,binding.mapping,record.position,valid,
        fresh=>usable(fresh)&&fresh.paused===true&&fresh.ended!==true&&record.position<fresh.duration,false,true);
      if(target===null||!valid())return null;
      return valid()?record.position:null;
    }
    if(player.capabilities.timeline){
      const timeline=await player.getTimeline();
      if(!valid()||!timeline.seekable.some(([start,end])=>record.position>=start&&record.position<end))return null;
      const fresh=await player.getState();
      if(!valid()||!usable(fresh)||fresh.paused!==true||fresh.ended===true||record.position>=fresh.duration)return null;
    }
    if(!valid())return null;
    await player.seek(record.position);
    return valid()?record.position:null;
  }
  function observe(){
    if(!active)return;
    let binding;
    try{binding=capture()}catch(error){report(error);return}
    if(!same(observation,binding)){
      // Preserve the last playback observation during an ad pause; a source
      // or pending selection is still detected on the next usable binding.
      if(!binding){
        token=null;dirty=false;
        if(player.sourceLoading||player.destroyed)previous=null;
        return;
      }
      observation=binding;token=null;dirty=false;previous=null;
    }
    if(!binding)return;
    dirty=true;
    if(token)return;
    const read={};token=read;dirty=false;
    const ticket=++sequence;
    const alive=()=>active&&token===read;
    const valid=()=>alive()&&current(binding)&&alive();
    void (async()=>{
      try{
        const raw=await player.getState();
        if(binding.mapping!==undefined&&!valid())return;
        const state=projectContentState(raw,binding.mapping);
        if(!valid()||!usable(state))return;
        if(!previous)previous={armed:false,paused:null,position:null};
        if(state.ended===false&&state.paused===false)previous.armed=true;
        if(!previous.armed)return;
        const ended=state.ended===true,paused=state.paused===true;
        const due=ended||paused&&previous.paused===false||
          state.paused===false&&Number.isFinite(state.currentTime)&&(previous.position===null||Math.abs(state.currentTime-previous.position)>=intervalSeconds);
        previous.paused=paused;
        if(due){
          const result=persist(binding,state,ticket);
          if(result&&valid())previous.position=result.position;
        }
        if(ended&&valid())previous.armed=false;
      }catch(error){
        if(alive()){
          try{if(binding.mapping===undefined||valid())report(error)}catch(mappingError){if(alive())report(mappingError)}
        }
      }
      finally{if(token===read){token=null;if(dirty&&active)observe()}}
    })();
  }
  const plugin=Object.freeze({
    id:'video.history',
    setup({player:owner,onCleanup}){
      if(owner!==player)throw new TypeError('History belongs to a different player');
      if(active||disposed)throw new Error('History cannot be reinstalled');
      active=true;
      onCleanup(()=>{active=false;disposed=true;token=null;observation=null;previous=null;dirty=false;restoreSequence++});
      onCleanup(playlist.subscribe(observe));
      onCleanup(player.subscribe(observe));
      observe();
    }
  });
  function getHistory(){
    return Object.freeze(items.map(item=>get(item.id)).filter(Boolean).sort((a,b)=>b.updatedAt-a.updatedAt));
  }
  return Object.freeze({
    plugin,get,getHistory,save,restore,
    getContinueItem(){
      const history=getHistory(),latest=history[0];
      if(!latest)return items[0]??null;
      if(!latest.completed)return items.find(item=>item.id===latest.itemId)??null;
      const completed=new Set(history.filter(record=>record.completed).map(record=>record.itemId));
      return items.slice(items.findIndex(item=>item.id===latest.itemId)+1).find(item=>!completed.has(item.id))??null;
    },
    clear(itemId){
      checkId(itemId);
      // Only the current selection can still have a valid pending read.
      // Removing an unrelated episode must not cancel that save or seek.
      if(active&&playlist.getState().current?.id===itemId){
        lastWrite=++sequence;restoreSequence++;
      }
      positions.removeItem(storageKey(itemId),()=>changed(itemId,null));
    }
  });
}
