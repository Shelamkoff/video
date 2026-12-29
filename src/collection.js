import {createVideoPlaylist} from './playlist.js';
import {selectPlaylistRange} from './playlist-internal.js';
import {normalizeVideoSource} from './source.js';

function identifier(value,name){
  if(typeof value!=='string'||!value.trim())throw new TypeError(name+' must be a nonempty string');
  return value;
}
function title(value){
  if(value!==undefined&&typeof value!=='string')throw new TypeError('Title must be a string');
  return value??'';
}
function normalize(input){
  if(!input||!Array.isArray(input.groups))throw new TypeError('Expected collection groups');
  const groupIds=new Set(),itemIds=new Set();
  const groups=Object.freeze(Array.from(input.groups,group=>{
    const id=identifier(group?.id,'Group id');
    if(groupIds.has(id))throw new TypeError('Duplicate group id');
    groupIds.add(id);
    if(!Array.isArray(group.items))throw new TypeError('Group items must be an array');
    const items=Object.freeze(Array.from(group.items,item=>{
      const id=identifier(item?.id,'Item id');
      if(itemIds.has(id))throw new TypeError('Duplicate item id');
      itemIds.add(id);
      if(item.poster!==undefined&&typeof item.poster!=='string')throw new TypeError('Poster must be a string');
      return Object.freeze({id,title:title(item.title),source:normalizeVideoSource(item.source),poster:item.poster??null});
    }));
    return Object.freeze({id,title:title(group.title),items});
  }));
  return Object.freeze({id:identifier(input.id,'Collection id'),title:title(input.title),groups});
}

/** An immutable two-level catalog backed by the existing flat navigation queue. */
export function createVideoCollection(player,input,{initialItemId=null,repeat=false,onListenerError}={}){
  const collection=normalize(input);
  const flat=[],itemIndices=new Map(),groups=new Map();
  for(const group of collection.groups){
    const first=flat.length;
    for(const item of group.items){
      itemIndices.set(item.id,flat.length);
      flat.push({group,item});
    }
    groups.set(group.id,{first:group.items.length?first:null,last:flat.length-1});
  }
  function itemIndex(id){
    if(!itemIndices.has(id))throw new RangeError('Unknown collection item');
    return itemIndices.get(id);
  }
  const playlist=createVideoPlaylist(player,flat.map(entry=>entry.item),{
    initialIndex:initialItemId===null?null:itemIndex(initialItemId),repeat,
    ...(onListenerError===undefined?{}:{onListenerError})
  });
  function snapshot(state){
    const current=flat[state.currentIndex],pending=flat[state.pendingIndex];
    return Object.freeze({...state,collection,currentGroup:current?.group??null,currentItem:current?.item??null,
      pendingGroup:pending?.group??null,pendingItem:pending?.item??null});
  }
  const select=async(index,options)=>snapshot(await playlist.select(index,options));
  return Object.freeze({
    getState:()=>snapshot(playlist.getState()),
    subscribe(listener){
      if(typeof listener!=='function')throw new TypeError('Listener must be a function');
      return playlist.subscribe(state=>listener(snapshot(state)));
    },
    select,
    async selectItem(id,options){return select(itemIndex(id),options)},
    async selectGroup(id,options){
      const group=groups.get(id);
      if(!group)throw new RangeError('Unknown collection group');
      if(group.first===null)throw new RangeError('Collection group is empty');
      return snapshot(await playlist[selectPlaylistRange](group.first,group.last,options));
    },
    async next(options){return snapshot(await playlist.next(options))},
    async previous(options){return snapshot(await playlist.previous(options))},
    reload:async options=>snapshot(await playlist.reload(options)),
    destroy:()=>playlist.destroy()
  });
}
