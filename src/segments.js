import {resolveContentCoordinates,projectContentState,planContentSeek} from './content-time.js';

/** Immutable, sorted, half-open finite media intervals. */
export function createVideoSegments(input=[]){
  if(!Array.isArray(input))throw new TypeError('Expected video segments');
  const ids=new Set();
  const items=Array.from(input,segment=>{
    if(!segment||typeof segment.id!=='string'||!segment.id.trim()||ids.has(segment.id))throw new TypeError('Segment ids must be unique nonempty strings');
    if(typeof segment.kind!=='string'||!segment.kind.trim())throw new TypeError('Segment kind must be nonempty');
    if(segment.label!==undefined&&typeof segment.label!=='string')throw new TypeError('Segment label must be a string');
    const {id,kind,start,end}=segment;
    if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start)throw new RangeError('Invalid segment interval');
    ids.add(id);
    return Object.freeze({id,kind,start,end,label:segment.label??kind});
  }).sort((a,b)=>a.start-b.start);
  for(let i=1;i<items.length;i++)if(items[i-1].end>items[i].start)throw new RangeError('Video segments must not overlap');
  Object.freeze(items);
  return Object.freeze({items,at(seconds){
    if(!Number.isFinite(seconds)||seconds<0)return null;
    let low=0,high=items.length;
    while(low<high){
      const mid=low+Math.floor((high-low)/2);
      if(items[mid].start<=seconds)low=mid+1;else high=mid;
    }
    const segment=items[low-1];
    return segment&&seconds<segment.end?segment:null;
  }});
}

/** One source revision; no automatic skipping or source navigation. */
export function createSegmentSkip(player,index,{blocked=()=>false,coordinates}={}){
  if(!player?.capabilities?.seek)throw new TypeError('Segment skipping requires a seek-capable player');
  if(!index||!Array.isArray(index.items)||typeof blocked!=='function')throw new TypeError('Expected a segment index and synchronous host gate');
  if(coordinates!==undefined&&typeof coordinates!=='function')throw new TypeError('Expected content coordinate resolver');
  const segments=createVideoSegments(index.items),revision=player.sourceRevision;
  let disposed=false,busy=false;
  const alive=()=>!disposed&&!player.destroyed&&!player.sourceLoading&&player.sourceRevision===revision;
  // Host code can dispose this controller or switch its source synchronously.
  const current=()=>alive()&&!blocked()&&alive();
  function candidate(state){
    if(!state||state.live===true||state.loading===true||state.ended===true||state.seeking===true||
      !Number.isFinite(state.currentTime)||!Number.isFinite(state.duration)||state.duration<=0)return null;
    const segment=segments.at(state.currentTime);
    return segment&&segment.end<=state.duration?segment:null;
  }
  async function read(skipId){
    if(!current())return null;
    const mapping=resolveContentCoordinates(player,coordinates);
    const valid=()=>current()&&resolveContentCoordinates(player,coordinates)===mapping&&alive();
    if(mapping===null||!alive())return null;
    const raw=await player.getState();
    if(mapping!==undefined&&!valid())return null;
    const state=projectContentState(raw,mapping);
    if(!valid())return null;
    const segment=candidate(state);
    if(!segment||skipId!==undefined&&segment.id!==skipId)return null;
    if(mapping!==undefined){
      const target=await planContentSeek(player,mapping,segment.end,valid,fresh=>candidate(fresh)?.id===segment.id,true,skipId!==undefined);
      return target===null||!valid()?null:{segment,target,valid,executed:skipId!==undefined};
    }
    if(player.capabilities.timeline){
      const timeline=await player.getTimeline();
      if(!current())return null;
      // The exact end of a VOD is a permissible endpoint; other range ends
      // are not assumed seekable. Re-read state after asynchronous SDK reads.
      const fresh=await player.getState();
      if(!current()||candidate(fresh)?.id!==segment.id)return null;
      if(!timeline.seekable.some(([start,end])=>segment.end>=start&&(segment.end<end||segment.end===end&&segment.end===fresh.duration)))return null;
    }
    return current()?{segment,target:segment.end,valid}:null;
  }
  return Object.freeze({
    async getCandidate(){return busy?null:(await read())?.segment??null},
    async skip(id){
      if(typeof id!=='string'||!id.trim())throw new TypeError('Expected a segment id');
      if(busy||!alive())return false;
      busy=true;
      try{
        const result=await read(id);
        if(!result||result.segment.id!==id||!result.valid())return false;
        if(!result.executed)await player.seek(result.target);
        return result.valid();
      }finally{busy=false}
    },
    destroy(){disposed=true}
  });
}
