const fields=Object.freeze(['volume','muted','playbackRate','audio','text','quality']);
const fieldSet=new Set(fields);
const empty=()=>Object.freeze(Object.fromEntries(fields.map(field=>[field,null])));
function object(value){return value!==null&&typeof value==='object'&&!Array.isArray(value)}
function descriptor(value,withKind){
  if(!object(value)||typeof value.language!=='string'||typeof value.label!=='string'||
    (!value.language.trim()&&!value.label.trim()))throw new TypeError('Expected semantic track metadata');
  if(withKind&&value.kind!=='captions'&&value.kind!=='subtitles')throw new TypeError('Invalid text track kind');
  return Object.freeze({language:value.language,label:value.label,...(withKind?{kind:value.kind}:{})});
}
function normalize(field,value){
  if(value===null)return null;
  switch(field){
    case 'volume':
      if(!Number.isFinite(value)||value<0||value>1)throw new RangeError('Volume must be between zero and one');
      return value;
    case 'muted':
      if(typeof value!=='boolean')throw new TypeError('Muted must be boolean');
      return value;
    case 'playbackRate':
      if(!Number.isFinite(value)||value<=0)throw new RangeError('Playback rate must be positive and finite');
      return value;
    case 'audio':return descriptor(value,false);
    case 'text':return value===false?false:descriptor(value,true);
    case 'quality':
      if(object(value)&&value.mode==='auto')return Object.freeze({mode:'auto'});
      if(object(value)&&value.mode==='manual'&&typeof value.label==='string'&&value.label.trim())return Object.freeze({mode:'manual',label:value.label});
      throw new TypeError('Expected automatic or labelled manual quality');
    default:throw new TypeError('Unknown preference field');
  }
}
function patchOf(input){
  if(!object(input))throw new TypeError('Expected a preference patch');
  const result={};
  for(const field of Object.keys(input)){
    if(!fieldSet.has(field))throw new TypeError('Unknown preference field: '+field);
    result[field]=normalize(field,input[field]);
  }
  return result;
}
function selectedFields(input=fields){
  if(!Array.isArray(input)||input.some(field=>!fieldSet.has(field)))throw new TypeError('Expected known preference fields');
  const wanted=new Set(input);
  return fields.filter(field=>wanted.has(field));
}
function playerBoundary(player,blocked,signal){
  if(!player?.capabilities||typeof player.getState!=='function')throw new TypeError('Expected a video player');
  if(typeof blocked!=='function')throw new TypeError('Expected a synchronous preference gate');
  if(signal!==undefined&&typeof signal?.aborted!=='boolean')throw new TypeError('Expected an AbortSignal');
  const revision=player.sourceRevision;
  const alive=()=>!player.destroyed&&!player.sourceLoading&&player.sourceRevision===revision&&!signal?.aborted;
  return {alive,allowed:()=>alive()&&!blocked()&&alive()};
}
function activeChoice(choices){
  const active=choices.filter(choice=>choice.active===true);
  return active.length===1?active[0]:null;
}
function captureTrack(choices,text){
  const active=activeChoice(choices);
  if(active&&(active.language.trim()||active.label.trim()))return descriptor(active,text);
  if(text&&choices.length&&choices.every(choice=>choice.active===false))return false;
  return undefined;
}
function resolveTrack(choices,preference,text){
  const matching=choices.filter(choice=>choice.language.toLowerCase()===preference.language.toLowerCase()&&
    (!text||choice.kind===preference.kind)&&(!preference.label||choice.label===preference.label));
  return matching.length===1?matching[0].id:undefined;
}
function resolveQuality(choices,preference){
  const matching=choices.filter(choice=>preference.mode==='auto'?choice.id==='auto':choice.id!=='auto'&&choice.label===preference.label);
  return matching.length===1?matching[0].id:undefined;
}

function preferenceMethod(field,capabilities,preference){
  switch(field){
    case 'volume':return capabilities.volume?'setVolume':undefined;
    case 'muted':return capabilities.mute?'setMuted':undefined;
    case 'playbackRate':return capabilities.playbackRate?'setPlaybackRate':undefined;
    case 'audio':return capabilities.audioTracks&&capabilities.audioTrackSelection?'setAudioTrack':undefined;
    case 'text':return capabilities.textTrackSelection&&(preference===false||capabilities.textTracks)?'setTextTrack':undefined;
    case 'quality':return capabilities.qualities&&capabilities.qualitySelection?'setQuality':undefined;
  }
}

/** Explicit, portable settings; never persist transient provider identifiers. */
export function createVideoPreferences({key,storage}={}){
  if(typeof key!=='string'||!key.trim())throw new TypeError('Preference key must be nonempty');
  for(const name of ['getItem','setItem','removeItem'])if(typeof storage?.[name]!=='function')throw new TypeError('Preference storage must implement '+name+'()');
  const storageKey='video.preferences.v1:'+JSON.stringify(key);
  let generation=0,applying=false,lastWrite,writeContext=null;
  const tickets=new Map();
  function get(){
    if(writeContext)return writeContext.record;
    const raw=storage.getItem(storageKey);
    if(typeof raw!=='string'||raw.length>16384)return empty();
    try{return Object.freeze({...empty(),...patchOf(JSON.parse(raw))})}
    catch{return empty()}
  }
  function invalidate(names){
    const ticket=++generation;
    for(const field of names)tickets.set(field,ticket);
    return ticket;
  }
  function write(record,encoded){
    // A synchronous storage notification can reenter update()/clear() before
    // the outer adapter operation writes its value. Merge into the pending
    // logical record and drain the newest write only after that operation ends.
    if(writeContext){
      Object.assign(writeContext,{record,encoded,pending:true});
      return record;
    }
    const context={record,encoded,pending:true};
    writeContext=context;
    try{
      while(context.pending){
        context.pending=false;
        const {record,encoded}=context;
        if(encoded===null)storage.removeItem(storageKey);
        else storage.setItem(storageKey,encoded);
        lastWrite=record;
        // An identical reentrant edit needs no extra storage operation.
        if(context.encoded===encoded){
          context.pending=false;
          lastWrite=context.record;
        }
      }
      return context.record;
    }finally{writeContext=null}
  }
  function persist(patch,ticket,current){
    // A synchronous host read may return a snapshot taken before a nested
    // edit. Use that edit's committed record, not another host read/retry.
    const previousWrite=lastWrite,sampled=get();
    if(current&&!current())return null;
    const before=lastWrite===previousWrite?sampled:lastWrite;
    const accepted=Object.fromEntries(Object.entries(patch).filter(([field])=>tickets.get(field)===ticket));
    if(current&&Object.keys(accepted).length)generation++;
    const after=Object.freeze({...before,...accepted});
    if(JSON.stringify(before)!==JSON.stringify(after)){
      const encoded=JSON.stringify(after);
      if(encoded.length>16384)throw new RangeError('Preference record exceeds size limit');
      return write(after,encoded);
    }
    return after;
  }
  async function capture(player,{fields:requested,signal,blocked=()=>false}={}){
    const names=selectedFields(requested),{allowed:current}=playerBoundary(player,blocked,signal);
    if(!current())return null;
    const ticket=invalidate(names),patch={};
    const scalar=names.filter(field=>field==='volume'||field==='muted'||field==='playbackRate');
    if(scalar.length){
      const state=await player.getState();
      if(!current())return null;
      if(state.loading!==true)for(const field of scalar){
        if(state[field]!==null&&state[field]!==undefined)patch[field]=normalize(field,state[field]);
      }
    }
    for(const field of names){
      if(!current())return null;
      const c=player.capabilities;
      if(field==='audio'&&c.audioTracks){
        const value=captureTrack(await player.getAudioTracks(),false);
        if(value!==undefined)patch.audio=value;
      }else if(field==='text'&&c.textTracks){
        const value=captureTrack(await player.getTextTracks(),true);
        if(value!==undefined)patch.text=value;
      }else if(field==='quality'&&c.qualities){
        const choice=activeChoice(await player.getQualities());
        if(choice?.id==='auto')patch.quality=Object.freeze({mode:'auto'});
        else if(choice?.label.trim())patch.quality=Object.freeze({mode:'manual',label:choice.label});
      }
    }
    if(!current())return null;
    return persist(patch,ticket,current);
  }
  async function apply(player,{fields:requested,signal,blocked=()=>false}={}){
    const names=selectedFields(requested),{allowed:bound,alive}=playerBoundary(player,blocked,signal);
    if(applying)throw new Error('A preference application is already pending');
    // Storage and admission policies are application code. Reserve before
    // either callback and bind the version before reading stored settings.
    applying=true;
    try{
      const version=generation,preferences=get();
      const current=()=>bound()&&generation===version;
      const applied=[],skipped=[];
      const skip=(field,reason)=>skipped.push(Object.freeze({field,reason}));
      const result=()=>Object.freeze({applied:Object.freeze(applied),skipped:Object.freeze(skipped),cancelled:!current()});
      if(!current())return result();
      for(const field of names){
        if(!current())break;
        const preference=preferences[field];
        if(preference===null)continue;
        // A preceding command can add or withdraw same-source capabilities.
        const c=player.capabilities,method=preferenceMethod(field,c,preference);
        let value=preference;
        if(method)switch(field){
          case 'playbackRate':
            if(c.playbackRates&&!(await player.getPlaybackRates()).includes(preference))value=undefined;
            break;
          case 'audio':value=resolveTrack(await player.getAudioTracks(),preference,false);break;
          case 'text':value=preference===false?null:resolveTrack(await player.getTextTracks(),preference,true);break;
          case 'quality':value=resolveQuality(await player.getQualities(),preference);break;
        }
        // Both choice discovery and the host gate can withdraw a setter.
        if(!current())break;
        const supported=method&&preferenceMethod(field,player.capabilities,preference);
        // Dynamic capability discovery may itself retire the source or edit
        // preferences. Recheck ownership without calling the host gate twice.
        if(!alive()||generation!==version)break;
        if(!supported){skip(field,'unsupported');continue}
        if(value===undefined){skip(field,'unavailable');continue}
        await player[method](value);
        // An acknowledged command may already have taken effect; do not
        // claim rollback or issue further commands after invalidation.
        applied.push(field);
      }
      return result();
    }finally{applying=false}
  }
  return Object.freeze({
    get,capture,apply,
    update(input){
      const patch=patchOf(input);return persist(patch,invalidate(Object.keys(patch)));
    },
    clear(){invalidate(fields);write(empty(),null)}
  });
}
