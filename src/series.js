import {createVideoCollection} from './collection.js';
import {createVideoSegments} from './segments.js';

function number(value,min,name){
  if(!Number.isSafeInteger(value)||value<min)throw new RangeError('Invalid '+name+' number');
  return value;
}

/** Seasons and episodes are metadata projections over one collection queue. */
export function createVideoSeries(player,input,options){
  if(!input||!Array.isArray(input.seasons))throw new TypeError('Expected series seasons');
  const seasonNumbers=new Set();
  const catalog=input.seasons.map(season=>{
    const n=number(season?.number,0,'season');
    if(seasonNumbers.has(n))throw new TypeError('Duplicate season number');
    seasonNumbers.add(n);
    if(!Array.isArray(season.episodes))throw new TypeError('Expected season episodes');
    const episodeNumbers=new Set();
    const episodes=season.episodes.map(episode=>{
      const n=number(episode?.number,1,'episode');
      if(episodeNumbers.has(n))throw new TypeError('Duplicate episode number');
      episodeNumbers.add(n);
      return {id:episode.id,title:episode.title,source:episode.source,poster:episode.poster,number:n,segments:createVideoSegments(episode.segments)};
    });
    return {id:season.id,title:season.title,number:n,items:episodes};
  });
  const collection=createVideoCollection(player,{id:input.id,title:input.title,groups:catalog},options);
  const normalized=collection.getState().collection;
  const seasons=Object.freeze(normalized.groups.map((group,index)=>Object.freeze({
    id:group.id,title:group.title,number:catalog[index].number,
    episodes:Object.freeze(group.items.map((item,itemIndex)=>Object.freeze({...item,number:catalog[index].items[itemIndex].number,segments:catalog[index].items[itemIndex].segments})))
  })));
  const series=Object.freeze({id:normalized.id,title:normalized.title,seasons});
  const bySeason=new Map(seasons.map(season=>[season.id,season]));
  const byEpisode=new Map(seasons.flatMap(season=>season.episodes.map(episode=>[episode.id,episode])));
  function snapshot(state){
    return Object.freeze({...state,series,
      currentSeason:bySeason.get(state.currentGroup?.id)??null,currentEpisode:byEpisode.get(state.currentItem?.id)??null,
      pendingSeason:bySeason.get(state.pendingGroup?.id)??null,pendingEpisode:byEpisode.get(state.pendingItem?.id)??null});
  }
  const selectGroup=async(id,options)=>snapshot(await collection.selectGroup(id,options));
  const selectItem=async(id,options)=>snapshot(await collection.selectItem(id,options));
  const next=async options=>snapshot(await collection.next(options));
  const previous=async options=>snapshot(await collection.previous(options));
  return Object.freeze({
    getState:()=>snapshot(collection.getState()),
    subscribe(listener){
      if(typeof listener!=='function')throw new TypeError('Listener must be a function');
      return collection.subscribe(state=>listener(snapshot(state)));
    },
    select:async(index,options)=>snapshot(await collection.select(index,options)),
    selectGroup,selectItem,next,previous,
    selectSeason:selectGroup,selectEpisode:selectItem,nextEpisode:next,previousEpisode:previous,
    getCurrentSeason:()=>snapshot(collection.getState()).currentSeason,
    getCurrentEpisode:()=>snapshot(collection.getState()).currentEpisode,
    reload:async options=>snapshot(await collection.reload(options)),
    destroy:()=>collection.destroy()
  });
}
