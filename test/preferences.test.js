import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoPreferences} from '../src/preferences.js';

const key='video.preferences.v1:'+JSON.stringify('viewer');
function storage(){
  const values=new Map();
  return {values,getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
}
function fixture(dynamicCapabilities=false){
  const data=storage(),preferences=createVideoPreferences({key:'viewer',storage:data}),calls=[];
  let state={volume:.6,muted:false,playbackRate:1.5},reader=null;
  let audio=[{id:'audio-1',language:'en',label:'English',active:true},{id:'audio-2',language:'en',label:'Commentary',active:false}];
  let text=[{id:'text-1',language:'en',label:'English',kind:'captions',active:true}];
  let quality=[{id:'auto',label:'Auto',active:true},{id:'q1',label:'1080p',active:false}];
  let rates=[1,1.5,2],audioReader=null;
  const provider={
    getState:()=>reader?reader():state,subscribe:()=>()=>{},play(){calls.push('play')},pause(){calls.push('pause')},loadSource(){},
    setVolume:value=>calls.push(['volume',value]),setMuted:value=>calls.push(['muted',value]),setPlaybackRate:value=>calls.push(['rate',value]),
    getPlaybackRates:()=>rates,getAudioTracks:()=>audioReader?audioReader():audio,getTextTracks:()=>text,getQualities:()=>quality,
    setAudioTrack:id=>calls.push(['audio',id]),setTextTrack:id=>calls.push(['text',id]),setQuality:id=>calls.push(['quality',id])
  };
  const player=createVideoPlayer(provider,{dynamicCapabilities});
  return {data,preferences,calls,player,provider,state(value){state=value},reader(fn){reader=fn},
    audio(value){audio=value},text(value){text=value},quality(value){quality=value},rates(value){rates=value},audioReader(fn){audioReader=fn}};
}
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function flush(){for(let i=0;i<32;i++)await Promise.resolve()}

test('preferences store validates partial edits and isolates independent profile keys',()=>{
  const data=storage(),prefs=createVideoPreferences({key:'viewer',storage:data}),other=createVideoPreferences({key:'other',storage:data});
  assert.equal(prefs.get().volume,null);
  const input={language:'en',label:'English'};
  const saved=prefs.update({volume:.5,muted:false,audio:input,text:false,quality:{mode:'auto'}});
  input.label='changed';
  assert.equal(saved.audio.label,'English');assert.equal(Object.isFrozen(saved.audio),true);assert.equal(Object.isFrozen(saved),true);
  prefs.update({playbackRate:1.25,volume:null});
  assert.equal(prefs.get().volume,null);assert.equal(prefs.get().text,false);assert.equal(prefs.get().playbackRate,1.25);
  other.update({volume:1});prefs.clear();
  assert.equal(prefs.get().audio,null);assert.equal(other.get().volume,1);
});

test('invalid configuration and patches reject without partial writes; malformed storage is absent',()=>{
  const data=storage(),prefs=createVideoPreferences({key:'viewer',storage:data});
  for(const key of [null,'',' '])assert.throws(()=>createVideoPreferences({key,storage:data}),TypeError);
  assert.throws(()=>createVideoPreferences({key:'a',storage:{}}),TypeError);
  for(const patch of [null,[],{unknown:1},{muted:0},{text:true},{audio:{language:'',label:''}},{text:{language:'en',label:'English',kind:'wrong'}},{quality:{mode:'manual',label:''}}])assert.throws(()=>prefs.update(patch),TypeError);
  for(const patch of [{volume:-1},{volume:2},{volume:NaN},{playbackRate:0},{playbackRate:Infinity}])assert.throws(()=>prefs.update(patch),RangeError);
  prefs.update({volume:.4});
  assert.throws(()=>prefs.update({volume:.8,muted:'bad'}),TypeError);
  assert.equal(prefs.get().volume,.4);
  for(const raw of ['bad','null','[]','{"volume":2}','{"unknown":1}','x'.repeat(16385)]){
    data.values.set(key,raw);assert.equal(prefs.get().volume,null);
  }
  assert.throws(()=>prefs.update({audio:{language:'en',label:'a'.repeat(17000)}}),RangeError);
});

test('capture stores semantic choices and apply remaps them across source-specific IDs',async()=>{
  const f=fixture(),saved=await f.preferences.capture(f.player);
  assert.deepEqual(saved,{volume:.6,muted:false,playbackRate:1.5,audio:{language:'en',label:'English'},text:{language:'en',label:'English',kind:'captions'},quality:{mode:'auto'}});
  assert.equal(f.data.values.get(key).includes('audio-1'),false);
  await f.player.loadSource({kind:'custom',src:'next'});
  f.audio([{id:'new-audio',language:'EN',label:'English',active:false},{id:'commentary',language:'en',label:'Commentary',active:true}]);
  f.text([{id:'new-text',language:'EN',label:'English',kind:'captions',active:false}]);
  const result=await f.preferences.apply(f.player);
  assert.deepEqual(result,{applied:['volume','muted','playbackRate','audio','text','quality'],skipped:[],cancelled:false});
  assert.deepEqual(f.calls,[['volume',.6],['muted',false],['rate',1.5],['audio','new-audio'],['text','new-text'],['quality','auto']]);
  assert.equal(Object.isFrozen(result.applied),true);
  f.player.destroy();
});

test('capture preserves unavailable settings and distinguishes captions off from missing tracks',async()=>{
  const f=fixture();await f.preferences.capture(f.player);
  f.state({volume:null,muted:null,playbackRate:null});
  f.audio([]);f.text([]);f.quality([]);
  const old=await f.preferences.capture(f.player);
  assert.equal(old.volume,.6);assert.equal(old.audio.label,'English');assert.equal(old.text.kind,'captions');assert.equal(old.quality.mode,'auto');
  f.text([{id:'x',language:'en',label:'English',kind:'captions',active:false}]);
  f.quality([{id:'q-new',label:'1080p',active:true}]);
  const next=await f.preferences.capture(f.player,{fields:['text','quality']});
  assert.equal(next.text,false);assert.deepEqual(next.quality,{mode:'manual',label:'1080p'});
  f.calls.length=0;await f.preferences.apply(f.player,{fields:['quality','text']});
  assert.deepEqual(f.calls,[['text',null],['quality','q-new']]);
  f.player.destroy();
});

test('unsupported and ambiguous preferences never select an arbitrary track or rate',async()=>{
  const f=fixture();
  f.preferences.update({audio:{language:'en',label:''},text:{language:'en',label:'English',kind:'subtitles'},quality:{mode:'manual',label:'1080p'},playbackRate:3});
  f.quality([{id:'a',label:'1080p',active:false},{id:'b',label:'1080p',active:true}]);
  const result=await f.preferences.apply(f.player);
  assert.deepEqual(result.skipped,['playbackRate','audio','text','quality'].map(field=>({field,reason:'unavailable'})));
  assert.deepEqual(f.calls,[]);
  f.audio([{id:'one',language:'EN',label:'Another label',active:true}]);
  assert.deepEqual((await f.preferences.apply(f.player,{fields:['audio']})).applied,['audio']);
  assert.deepEqual(f.calls,[['audio','one']]);
  const minimal=createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){}});
  assert.deepEqual((await f.preferences.apply(minimal)).skipped,['playbackRate','audio','text','quality'].map(field=>({field,reason:'unsupported'})));
  minimal.destroy();f.player.destroy();
});

for(const added of [false,true]){
  test('apply observes '+(added?'newly offered':'withdrawn')+' capabilities between settings',async()=>{
    const f=fixture(true),hold=deferred(),setRate=f.provider.setPlaybackRate;
    f.provider.setVolume=value=>{f.calls.push(['volume',value]);return hold.promise};
    if(added)delete f.provider.setPlaybackRate;
    f.preferences.update({volume:.5,muted:true,playbackRate:1.5});
    try{
      const applying=f.preferences.apply(f.player);
      await flush();
      assert.deepEqual(f.calls,[['volume',.5]]);
      if(added)f.provider.setPlaybackRate=setRate;
      else delete f.provider.setPlaybackRate;
      hold.resolve();
      const result=await applying;
      assert.deepEqual(result,added
        ?{applied:['volume','muted','playbackRate'],skipped:[],cancelled:false}
        :{applied:['volume','muted'],skipped:[{field:'playbackRate',reason:'unsupported'}],cancelled:false});
    }finally{f.player.destroy()}
  });
}

test('apply rechecks selection capabilities after a deferred choice observation',async()=>{
  const f=fixture(true),hold=deferred();
  f.audioReader(()=>hold.promise);
  f.preferences.update({audio:{language:'en',label:'English'},quality:{mode:'auto'}});
  try{
    const applying=f.preferences.apply(f.player);
    await flush();
    delete f.provider.setAudioTrack;
    hold.resolve([{id:'audio-1',language:'en',label:'English',active:true}]);
    assert.deepEqual(await applying,{applied:['quality'],skipped:[{field:'audio',reason:'unsupported'}],cancelled:false});
    assert.deepEqual(f.calls,[['quality','auto']]);
  }finally{f.player.destroy()}
});

test('newer edits and captures invalidate late writes while disjoint captures merge',async()=>{
  const f=fixture(),old=deferred();
  f.reader(()=>old.promise);
  const slow=f.preferences.capture(f.player,{fields:['volume','muted']});
  f.reader(null);f.state({volume:.9,muted:true});await f.preferences.capture(f.player,{fields:['volume']});
  f.preferences.update({muted:false});
  old.resolve({volume:.1,muted:true});await slow;
  assert.equal(f.preferences.get().volume,.9);assert.equal(f.preferences.get().muted,false);
  const held=deferred();f.audioReader(()=>held.promise);
  const audio=f.preferences.capture(f.player,{fields:['audio']});
  await f.preferences.capture(f.player,{fields:['muted']});
  held.resolve([{id:'x',language:'fr',label:'French',active:true}]);await audio;
  assert.equal(f.preferences.get().muted,true);assert.equal(f.preferences.get().audio.language,'fr');
  const wait=deferred();f.reader(()=>wait.promise);
  const clearing=f.preferences.capture(f.player,{fields:['volume']});f.preferences.clear();
  wait.resolve({volume:.2});await clearing;
  assert.equal(f.preferences.get().volume,null);
  f.player.destroy();
});

test('source changes, abort and blocked host prevent stale capture and application',async()=>{
  const f=fixture(),hold=deferred();
  f.reader(()=>hold.promise);
  const capture=f.preferences.capture(f.player,{fields:['volume']});
  await f.player.loadSource({kind:'custom',src:'new'});
  hold.resolve({volume:.2});assert.equal(await capture,null);
  f.reader(null);
  f.preferences.update({audio:{language:'en',label:'English'},quality:{mode:'auto'}});
  const wait=deferred();f.audioReader(()=>wait.promise);
  const applying=f.preferences.apply(f.player);
  await flush();
  await assert.rejects(f.preferences.apply(f.player),/already pending/);
  const controller=new AbortController();controller.abort();
  assert.equal(await f.preferences.capture(f.player,{signal:controller.signal}),null);
  await f.player.loadSource({kind:'custom',src:'other'});
  wait.resolve([{id:'x',language:'en',label:'English',active:true}]);
  assert.equal((await applying).cancelled,true);assert.deepEqual(f.calls,[]);
  assert.equal((await f.preferences.apply(f.player,{blocked:()=>true})).cancelled,true);
  f.player.destroy();
});

test('a concurrent preference edit stops remaining commands; accepted commands are not rolled back',async()=>{
  const f=fixture(),hold=deferred();
  f.provider.setVolume=value=>{f.calls.push(['volume',value]);return hold.promise};
  f.preferences.update({volume:.3,muted:true});
  const applying=f.preferences.apply(f.player);await flush();
  f.preferences.update({muted:false});
  hold.resolve();
  assert.deepEqual(await applying,{applied:['volume'],skipped:[],cancelled:true});
  assert.deepEqual(f.calls,[['volume',.3]]);
  await f.preferences.apply(f.player);
  assert.deepEqual(f.calls,[['volume',.3],['volume',.3],['muted',false]]);
  f.player.destroy();
});

test('command failures propagate and release the application reservation',async()=>{
  const f=fixture(),failure=Error('command failed');
  f.preferences.update({volume:.2,muted:true});
  f.provider.setVolume=()=>{throw failure};
  await assert.rejects(f.preferences.apply(f.player),error=>error===failure);
  f.provider.setVolume=value=>f.calls.push(['volume',value]);
  assert.equal((await f.preferences.apply(f.player)).cancelled,false);
  assert.deepEqual(f.calls,[['volume',.2],['muted',true]]);
  f.data.getItem=()=>{throw Error('storage failed')};
  assert.throws(()=>f.preferences.get(),/storage failed/);
  f.player.destroy();
});

test('preference application reserves before reading storage or invoking host admission policy',async()=>{
  for(const phase of ['storage','gate']){
    const f=fixture();f.preferences.update({volume:.3,muted:true});
    let entered=false,nested;
    const reenter=()=>{
      if(entered)return;
      entered=true;
      nested=f.preferences.apply(f.player).then(value=>({value}),error=>({error}));
    };
    const get=f.data.getItem;
    if(phase==='storage')f.data.getItem=key=>{reenter();return get(key)};
    const result=await f.preferences.apply(f.player,{blocked(){if(phase==='gate')reenter();return false}});
    assert.equal(entered,true);
    assert.match((await nested).error?.message??'',/already pending/);
    assert.deepEqual(result,{applied:['volume','muted'],skipped:[],cancelled:false});
    assert.deepEqual(f.calls,[['volume',.3],['muted',true]]);
    f.player.destroy();
  }
});

test('a concurrent edit during storage read invalidates the sampled preference record',async()=>{
  const f=fixture();
  f.preferences.update({volume:.3,muted:true});
  const get=f.data.getItem;
  let changed=false;
  f.data.getItem=key=>{
    const sampled=get(key);
    if(!changed){
      changed=true;
      f.preferences.update({volume:.8,muted:false});
    }
    return sampled;
  };
  assert.deepEqual(await f.preferences.apply(f.player),{applied:[],skipped:[],cancelled:true});
  assert.deepEqual(f.calls,[]);
  assert.equal(f.preferences.get().volume,.8);
  assert.deepEqual(await f.preferences.apply(f.player),{applied:['volume','muted'],skipped:[],cancelled:false});
  assert.deepEqual(f.calls,[['volume',.8],['muted',false]]);
  f.player.destroy();
});

for(const [edit,expectedVolume,expectedMuted] of [['volume',.8,false],['muted',.6,true],['clear',null,null]]){
  test('capture preserves a newer '+edit+' edit during its final storage read',async()=>{
    const f=fixture(),get=f.data.getItem;
    f.preferences.update({volume:.2,muted:false});
    f.data.getItem=key=>{
      const sampled=get(key);
      f.data.getItem=get;
      if(edit==='clear')f.preferences.clear();
      else f.preferences.update(edit==='volume'?{volume:.8}:{muted:true});
      return sampled;
    };
    try{
      const saved=await f.preferences.capture(f.player,{fields:['volume']});
      assert.deepEqual(saved,f.preferences.get());
      assert.equal(saved.volume,expectedVolume);
      assert.equal(saved.muted,expectedMuted);
      if(edit==='clear')assert.equal(f.data.values.size,0);
    }finally{f.player.destroy()}
  });
}

for(const [edit,expectedVolume,expectedMuted] of [['volume',.8,false],['muted',.6,true],['clear',null,null]]){
  test('capture preserves the newer '+edit+' edit during its final storage write',async()=>{
    const f=fixture(),set=f.data.setItem;
    f.preferences.update({volume:.2,muted:false});
    let entered=false;
    f.data.setItem=(key,value)=>{
      if(!entered){
        entered=true;
        if(edit==='clear')f.preferences.clear();
        else f.preferences.update(edit==='volume'?{volume:.8}:{muted:true});
      }
      set(key,value);
    };
    try{
      const saved=await f.preferences.capture(f.player,{fields:['volume']});
      assert.equal(entered,true);
      assert.deepEqual(saved,f.preferences.get());
      assert.equal(saved.volume,expectedVolume);
      assert.equal(saved.muted,expectedMuted);
      if(edit==='clear')assert.equal(f.data.values.size,0);
    }finally{f.player.destroy()}
  });
}

test('clear preserves an edit made during its storage removal',()=>{
  const f=fixture(),remove=f.data.removeItem;
  f.preferences.update({volume:.2,muted:true});
  f.data.removeItem=key=>{
    f.data.removeItem=remove;
    f.preferences.update({volume:.8});
    remove(key);
  };
  try{
    f.preferences.clear();
    assert.equal(f.preferences.get().volume,.8);
    assert.equal(f.preferences.get().muted,null);
  }finally{f.player.destroy()}
});

test('storage write and removal errors propagate and release the pending record',async()=>{
  const f=fixture(),set=f.data.setItem,remove=f.data.removeItem,failure=Error('storage write failed');
  f.preferences.update({volume:.2,muted:true});
  try{
    f.data.setItem=()=>{throw failure};
    await assert.rejects(f.preferences.capture(f.player,{fields:['volume']}),error=>error===failure);
    assert.equal(f.preferences.get().volume,.2);
    f.data.setItem=set;
    assert.equal(f.preferences.update({volume:.4}).volume,.4);
    f.data.removeItem=()=>{throw failure};
    assert.throws(()=>f.preferences.clear(),error=>error===failure);
    assert.equal(f.preferences.get().volume,.4);
    f.data.removeItem=remove;
    f.preferences.clear();assert.equal(f.preferences.get().volume,null);
  }finally{f.player.destroy()}
});

test('a failed queued storage write is reported by the outer operation without stranding later edits',async()=>{
  const f=fixture(),set=f.data.setItem,failure=Error('newer storage write failed');
  f.preferences.update({volume:.2});
  let writes=0;
  f.data.setItem=(key,value)=>{
    if(++writes===1){
      assert.equal(f.preferences.update({volume:.8}).volume,.8);
      assert.equal(f.preferences.get().volume,.8);
      set(key,value);
    }else throw failure;
  };
  try{
    await assert.rejects(f.preferences.capture(f.player,{fields:['volume']}),error=>error===failure);
    assert.equal(writes,2);
    assert.equal(f.preferences.get().volume,.6);
    f.data.setItem=set;
    assert.equal(f.preferences.update({volume:.9}).volume,.9);
    assert.equal(f.preferences.get().volume,.9);
  }finally{f.player.destroy()}
});

test('preference capture rechecks source identity and cancellation after the final host gate',async()=>{
  for(const action of ['source','abort','destroy']){
    const f=fixture(),controller=new AbortController();
    f.preferences.update({volume:.2});
    let checks=0,replacement;
    const result=await f.preferences.capture(f.player,{fields:['volume'],signal:controller.signal,blocked(){
      if(++checks===4){
        if(action==='source')replacement=f.player.loadSource({kind:'custom',src:'replacement'});
        else if(action==='abort')controller.abort();
        else f.player.destroy();
      }
      return false;
    }});
    if(replacement)await replacement;
    assert.equal(checks,4);
    assert.equal(result,null);assert.equal(f.preferences.get().volume,.2);
    f.player.destroy();
  }
});

test('preference application refuses a command when its final host gate cancels ownership',async()=>{
  for(const action of ['source','abort','destroy']){
    const f=fixture(),controller=new AbortController();
    f.preferences.update({volume:.3,muted:true});
    let checks=0,replacement;
    const result=await f.preferences.apply(f.player,{signal:controller.signal,blocked(){
      if(++checks===3){
        if(action==='source')replacement=f.player.loadSource({kind:'custom',src:'replacement'});
        else if(action==='abort')controller.abort();
        else f.player.destroy();
      }
      return false;
    }});
    if(replacement)await replacement;
    assert.deepEqual(result,{applied:[],skipped:[],cancelled:true});
    assert.deepEqual(f.calls,[]);
    f.player.destroy();
  }
});

test('apply skips a setter withdrawn by the host gate after observing choices and continues',async()=>{
  const f=fixture(true);
  let observed=false;
  f.audioReader(()=>{observed=true;return [{id:'audio-1',language:'en',label:'English',active:false}]});
  f.preferences.update({audio:{language:'en',label:'English'},quality:{mode:'auto'}});
  try{
    const result=await f.preferences.apply(f.player,{blocked(){
      if(observed)delete f.provider.setAudioTrack;
      return false;
    }});
    assert.deepEqual(result,{applied:['quality'],skipped:[{field:'audio',reason:'unsupported'}],cancelled:false});
    assert.deepEqual(f.calls,[['quality','auto']]);
  }finally{f.player.destroy()}
});

for(const reason of ['edited','aborted']){
  test('a preference apply '+reason+' during final capability discovery does not dispatch the obsolete command',async()=>{
    const f=fixture(true),audio=f.provider.setAudioTrack,abort=new AbortController();
    let observed=false,gatePassed=false,retired=false;
    f.audioReader(()=>{observed=true;return [{id:'audio-1',language:'en',label:'English',active:false}]});
    Object.defineProperty(f.provider,'setAudioTrack',{get(){
      if(gatePassed&&!retired){
        retired=true;
        if(reason==='aborted')abort.abort();
        else f.preferences.update({audio:{language:'fr',label:'French'}});
      }
      return audio;
    }});
    f.preferences.update({audio:{language:'en',label:'English'},quality:{mode:'auto'}});
    try{
      const result=await f.preferences.apply(f.player,{signal:abort.signal,blocked(){if(observed)gatePassed=true;return false}});
      assert.equal(retired,true);
      assert.deepEqual(result,{applied:[],skipped:[],cancelled:true});
      assert.deepEqual(f.calls,[]);
    }finally{f.player.destroy()}
  });
}

test('capture cancelled by its admission gate does not start a retired provider read',async()=>{
  const f=fixture(),abort=new AbortController();
  f.reader(()=>{throw Error('capture should not read a retired player')});
  try{
    const result=await f.preferences.capture(f.player,{
      fields:['volume'],signal:abort.signal,blocked(){abort.abort();return false}
    });
    assert.equal(result,null);
    assert.equal(f.preferences.get().volume,null);
  }finally{f.player.destroy()}
});
