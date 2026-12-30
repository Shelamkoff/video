import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoPlaylist} from '../src/playlist.js';
import {createVideoHistory} from '../src/history.js';
import {createStitchedTimeline,createStitchedContentCoordinates} from '../src/ads/ssai.js';

function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function flush(){for(let i=0;i<80;i++)await Promise.resolve()}
function fixture(options={}){
  let state={currentTime:0,duration:100,paused:true,ended:false},reader=null,ranges=[[0,100]],timelineRead=null,time=0;
  const values=new Map(),listeners=new Set(),writes=[],seeks=[],changes=[],errors=[];
  const storage={getItem:key=>values.get(key)??null,setItem(key,value){values.set(key,value);writes.push(key)},removeItem(key){values.delete(key);writes.push(key)}};
  const emit=()=>{for(const listener of [...listeners])listener()};
  const player=createVideoPlayer({
    getState:()=>reader?reader():state,getTimeline:()=>timelineRead?timelineRead():{buffered:[],seekable:ranges},
    subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener)},
    play(){state={...state,paused:false,ended:false};emit()},pause(){state={...state,paused:true};emit()},
    seek(value){seeks.push(value);state={...state,currentTime:value};emit()},
    loadSource(){state={currentTime:0,duration:100,paused:true,ended:false};emit()}
  });
  const playlist=createVideoPlaylist(player,['a','b','c'].map(id=>({id,source:{kind:'custom',src:id}})),{initialIndex:0});
  const history=createVideoHistory(player,playlist,{key:'show',storage,now:()=>++time,onChange:(record,id)=>changes.push([record,id]),onError:error=>errors.push(error),...options});
  const off=player.use(history.plugin);
  return {player,playlist,history,off,storage,values,writes,seeks,changes,errors,emit,
    update(patch){state={...state,...patch};emit()},reader(fn){reader=fn;emit()},ranges(value){ranges=value},timeline(fn){timelineRead=fn},
    destroy(){off();playlist.destroy();player.destroy()}};
}
const key=id=>'video.history.v1:'+JSON.stringify(['show',id]);

test('history saves only after playback, throttles position changes and records pause and completion',async()=>{
  const f=fixture();f.update({currentTime:10});await flush();
  assert.equal(f.history.get('a'),null);
  await f.player.play();await flush();
  assert.equal(f.history.get('a').position,10);
  f.update({currentTime:12});await flush();assert.equal(f.history.get('a').position,10);
  f.update({currentTime:15});await flush();assert.equal(f.history.get('a').position,15);
  f.update({currentTime:16,paused:true});await flush();assert.equal(f.history.get('a').position,16);
  f.update({ended:true,currentTime:100});await flush();
  const record=f.history.get('a');assert.equal(record.completed,true);assert.equal(record.position,100);
  assert.equal(Object.isFrozen(record),true);assert.equal(Object.isFrozen(f.history.getHistory()),true);
  assert.equal(f.history.getContinueItem().id,'b');
  f.update({ended:false,currentTime:30,paused:false});await flush();
  assert.equal(f.history.get('a').completed,true);
  f.destroy();
});

test('each episode retains its own position; continue returns latest unfinished or the next uncompleted item',async()=>{
  const f=fixture();assert.equal(f.history.getContinueItem().id,'a');
  f.update({currentTime:25});await f.history.save();
  await f.playlist.next();f.update({currentTime:42});await f.history.save();
  assert.deepEqual(f.history.getHistory().map(record=>record.itemId),['b','a']);
  assert.equal(f.history.getContinueItem().id,'b');
  f.update({ended:true,currentTime:100});await f.history.save();
  assert.equal(f.history.getContinueItem().id,'c');
  await f.playlist.next();f.update({ended:true,currentTime:100});await f.history.save();
  assert.equal(f.history.getContinueItem(),null);
  assert.equal(f.history.get('a').position,25);
  f.destroy();
});

test('restore is explicit, paused, source-bound and limited to the current seek range',async()=>{
  const f=fixture();f.update({currentTime:25});await f.history.save();
  f.update({currentTime:0});await flush();assert.deepEqual(f.seeks,[]);
  f.ranges([[30,80]]);assert.equal(await f.history.restore(),null);
  f.ranges([[0,100]]);assert.equal(await f.history.restore(),25);
  assert.deepEqual(f.seeks,[25]);
  await f.player.play();assert.equal(await f.history.restore(),null);
  await f.playlist.next();assert.equal(await f.history.restore(),null);
  f.destroy();
});

test('late reads from obsolete selections and unmanaged source loads cannot write history',async()=>{
  const f=fixture(),held=deferred();
  f.reader(()=>held.promise);
  const saving=f.history.save();
  await f.playlist.next();f.reader(null);
  f.update({currentTime:40});await f.history.save();
  held.resolve({duration:100,currentTime:95,paused:false,ended:false});
  assert.equal(await saving,null);await flush();
  assert.equal(f.history.get('a'),null);assert.equal(f.history.get('b').position,40);
  await f.player.loadSource({kind:'custom',src:'external'});
  f.update({currentTime:80,paused:false});await flush();
  assert.equal(await f.history.save(),null);assert.equal(f.history.get('b').position,40);
  await f.playlist.next();f.update({currentTime:10});await f.history.save();
  assert.equal(f.history.get('c').position,10);
  f.destroy();
});

test('clear and newer writes invalidate late save and restore work',async()=>{
  const f=fixture(),old=deferred();
  f.reader(()=>old.promise);const saving=f.history.save();
  f.reader(null);f.update({currentTime:60});await f.history.save();
  old.resolve({duration:100,currentTime:20,paused:true});assert.equal(await saving,null);
  assert.equal(f.history.get('a').position,60);
  const pending=deferred();f.timeline(()=>pending.promise);
  const restoring=f.history.restore();await flush();f.history.clear('a');
  pending.resolve({buffered:[],seekable:[[0,100]]});
  assert.equal(await restoring,null);assert.deepEqual(f.seeks,[]);
  assert.equal(f.history.get('a'),null);
  f.destroy();
});

test('ad gating, unknown/invalid media and disposal prevent history mutation',async()=>{
  let blocked=false;
  const f=fixture({blocked:()=>blocked});
  f.update({currentTime:10});await f.history.save();
  blocked=true;f.update({currentTime:50,paused:false});await flush();
  assert.equal(await f.history.save(),null);assert.equal(await f.history.restore(),null);
  assert.equal(f.history.get('a').position,10);
  blocked=false;
  for(const patch of [{live:true},{live:false,loading:true},{loading:false,seeking:true},{seeking:false,duration:Infinity}]){
    f.update(patch);assert.equal(await f.history.save(),null);
  }
  f.update({duration:100,paused:true});await flush();
  const hold=deferred();f.reader(()=>hold.promise);const saving=f.history.save();
  f.off();hold.resolve({duration:100,currentTime:90,paused:true});
  assert.equal(await saving,null);
  assert.equal(f.history.get('a').position,10);
  assert.throws(()=>f.player.use(f.history.plugin),/cannot be reinstalled/);
  f.destroy();
});

test('invalid persisted values, unknown item IDs and storage exceptions remain distinct',async()=>{
  const f=fixture();
  for(const raw of ['bad','null','{}',JSON.stringify({position:101,duration:100,completed:false,updatedAt:1}),JSON.stringify({position:10,duration:100,completed:true,updatedAt:1})]){
    f.values.set(key('a'),raw);assert.equal(f.history.get('a'),null);
  }
  assert.throws(()=>f.history.get('missing'),RangeError);
  assert.throws(()=>f.history.clear('missing'),RangeError);
  f.storage.setItem=()=>{throw Error('quota')};
  f.update({currentTime:30});await assert.rejects(f.history.save(),/quota/);
  await f.player.play();await flush();assert.equal(f.errors[0].message,'quota');
  f.destroy();
});

test('playlist snapshots preserve the source identity across successful and refused transitions',async()=>{
  const f=fixture(),hold=deferred();
  assert.equal(f.playlist.getState().currentSourceRevision,0);
  await f.playlist.next();
  assert.equal(f.playlist.getState().currentSourceRevision,1);
  // A raw source load is not an accepted playlist selection.
  await f.player.loadSource({kind:'custom',src:'unmanaged'});
  assert.equal(f.playlist.getState().currentSourceRevision,1);
  await f.playlist.next();
  assert.equal(f.playlist.getState().currentSourceRevision,3);
  hold.resolve();f.destroy();
});


test('history options and invalid clock are rejected without persisting malformed records',async()=>{
  const f=fixture();
  const options={key:'new',storage:f.storage};
  assert.throws(()=>createVideoHistory(null,f.playlist,options),TypeError);
  assert.throws(()=>createVideoHistory(f.player,null,options),TypeError);
  for(const key of [null,'','  '])assert.throws(()=>createVideoHistory(f.player,f.playlist,{...options,key}),TypeError);
  for(const storage of [null,{}, {getItem(){},setItem(){}}])assert.throws(()=>createVideoHistory(f.player,f.playlist,{...options,storage}),TypeError);
  for(const intervalSeconds of [0,-1,Infinity,NaN])assert.throws(()=>createVideoHistory(f.player,f.playlist,{...options,intervalSeconds}),RangeError);
  for(const name of ['now','blocked','onChange','onError'])assert.throws(()=>createVideoHistory(f.player,f.playlist,{...options,[name]:null}),TypeError);
  const history=createVideoHistory(f.player,f.playlist,{...options,now:()=>NaN});
  assert.equal(await history.save(),null);
  const other=fixture();other.off();
  assert.throws(()=>other.player.use(history.plugin),/different player/);
  f.off();const off=f.player.use(history.plugin);
  f.update({currentTime:20});
  await assert.rejects(history.save(),RangeError);
  assert.equal(history.get('a'),null);
  off();other.destroy();f.destroy();
});

test('same-position saves do not rewrite storage and oversized or invalid records are ignored',async()=>{
  const f=fixture();
  f.update({currentTime:25});const first=await f.history.save();
  assert.deepEqual(await f.history.save(),first);assert.equal(f.writes.length,1);
  for(const raw of ['x'.repeat(2049),JSON.stringify({position:0,duration:100,completed:false,updatedAt:1}),JSON.stringify({position:10,duration:100,completed:false,updatedAt:-1})]){
    f.values.set(key('b'),raw);assert.equal(f.history.get('b'),null);
  }
  f.update({currentTime:100,ended:false});assert.equal(await f.history.save(),null);
  f.destroy();
});

test('history observer rejection cannot prevent successful writes',async()=>{
  const failure=Error('observer failed'),errors=[];
  const f=fixture({onChange:()=>Promise.reject(failure),onError:error=>{errors.push(error);throw Error('report failed')}});
  f.update({currentTime:25});assert.equal((await f.history.save()).position,25);
  await flush();assert.deepEqual(errors,[failure]);
  assert.equal(f.history.get('a').position,25);
  f.destroy();
});

test('history can restore with a minimal provider, and empty playlists have no continuation',async()=>{
  const values=new Map(),seeks=[];
  const storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
  const player=createVideoPlayer({getState:()=>({duration:100,currentTime:20,paused:true}),subscribe:()=>()=>{},play(){},pause(){},seek:value=>seeks.push(value),loadSource(){}});
  const empty=createVideoPlaylist(player,[]);
  const emptyHistory=createVideoHistory(player,empty,{key:'show',storage});
  assert.equal(emptyHistory.getContinueItem(),null);empty.destroy();
  const list=createVideoPlaylist(player,[{id:'a',source:{kind:'custom',src:'a'}}],{initialIndex:0});
  const history=createVideoHistory(player,list,{key:'show',storage});
  const off=player.use(history.plugin);await history.save();
  assert.equal(await history.restore(),20);assert.deepEqual(seeks,[20]);
  off();list.destroy();player.destroy();
});


test('starting playback while restoration awaits the timeline prevents a late seek',async()=>{
  const f=fixture(),hold=deferred();
  f.update({currentTime:25});await f.history.save();
  f.update({currentTime:0});f.timeline(()=>hold.promise);
  const restoring=f.history.restore();await flush();
  await f.player.play();
  hold.resolve({buffered:[],seekable:[[0,100]]});
  assert.equal(await restoring,null);assert.deepEqual(f.seeks,[]);
  f.destroy();
});

for(const when of ['before','after'])test('a history clear '+when+' the underlying write suppresses stale notifications',async()=>{
  const f=fixture(),write=f.storage.setItem;
  try{
    f.update({currentTime:12});
    await f.history.save();
    f.changes.length=0;
    f.storage.setItem=(name,value)=>{
      f.storage.setItem=write;
      if(when==='after')write(name,value);
      f.history.clear('a');
      assert.equal(f.history.get('a'),null);
      if(when==='before')write(name,value);
    };
    f.update({currentTime:31});
    assert.equal(await f.history.save(),null);
    assert.equal(f.history.get('a'),null);
    assert.equal(f.values.has(key('a')),false);
    assert.deepEqual(f.changes,[[null,'a']]);
    assert.equal((await f.history.save()).position,31);
  }finally{f.destroy()}
});

test('history clears deduplicate same-key removal callbacks without blocking a different episode',async()=>{
  const f=fixture(),remove=f.storage.removeItem;
  try{
    f.update({currentTime:12});
    await f.history.save();
    f.changes.length=0;f.writes.length=0;
    f.storage.removeItem=name=>{
      f.storage.removeItem=remove;
      f.history.clear('a');
      f.history.clear('b');
      remove(name);
    };
    f.history.clear('a');
    assert.deepEqual(f.writes,[key('b'),key('a')]);
    assert.deepEqual(f.changes,[[null,'b'],[null,'a']]);
  }finally{f.destroy()}
});

test('a completed history read cleared inside getItem cannot become the result of a new save',async()=>{
  const f=fixture(),read=f.storage.getItem;
  try{
    f.update({currentTime:100,ended:true});
    assert.equal((await f.history.save()).completed,true);
    f.storage.getItem=name=>{
      f.storage.getItem=read;
      const stale=read(name);
      f.history.clear('a');
      return stale;
    };
    assert.equal(await f.history.save(),null);
    assert.equal(f.history.get('a'),null);
  }finally{f.destroy()}
});

test('a failed deferred history removal does not announce a clear or block later edits',async()=>{
  const f=fixture(),write=f.storage.setItem,remove=f.storage.removeItem;
  const failure=Error('removal failed');
  try{
    f.storage.setItem=(name,value)=>{f.history.clear('a');write(name,value)};
    f.storage.removeItem=()=>{throw failure};
    f.update({currentTime:18});
    await assert.rejects(f.history.save(),error=>error===failure);
    assert.deepEqual(f.changes,[]);
    f.storage.setItem=write;f.storage.removeItem=remove;
    assert.equal(f.history.get('a').position,18);
    f.history.clear('a');
    assert.equal(f.history.get('a'),null);
    assert.deepEqual(f.changes,[[null,'a']]);
  }finally{f.destroy()}
});

test('clearing another episode preserves an in-flight save of the current episode',async()=>{
  const f=fixture(),pending=deferred();
  try{
    f.reader(()=>pending.promise);
    const saving=f.history.save();
    f.history.clear('b');
    pending.resolve({duration:100,currentTime:41,paused:true,ended:false});
    assert.equal((await saving)?.position,41);
    assert.equal(f.history.get('a')?.position,41);
    assert.equal(f.history.get('b'),null);
  }finally{f.destroy()}
});

test('clearing another episode preserves a restore awaiting the current seek range',async()=>{
  const f=fixture(),pending=deferred();
  try{
    f.update({currentTime:37});await f.history.save();
    f.update({currentTime:0});f.timeline(()=>pending.promise);
    const restoring=f.history.restore();await flush();
    f.history.clear('c');
    pending.resolve({buffered:[],seekable:[[0,100]]});
    assert.equal(await restoring,37);
    assert.deepEqual(f.seeks,[37]);
  }finally{f.destroy()}
});


for(const kind of ['uninstall','source','blocked','mapping','control'])test('completed history read rechecks '+kind+' ownership before returning',async()=>{
  let blocked=false,mapping=null,navigation;
  const f=fixture({blocked:()=>blocked,...(kind==='mapping'?{coordinates:()=>mapping}:{})});
  const read=f.storage.getItem;
  try{
    if(kind==='mapping')mapping=createStitchedContentCoordinates(f.player,createStitchedTimeline(100,[]));
    f.update({currentTime:100,ended:true,live:false});
    const completed=await f.history.save();
    assert.equal(completed.completed,true);
    await flush();
    f.writes.length=0;f.changes.length=0;
    f.storage.getItem=name=>{
      f.storage.getItem=read;
      const record=read(name);
      if(kind==='uninstall')f.off();
      if(kind==='source')navigation=f.playlist.next();
      if(kind==='blocked')blocked=true;
      if(kind==='mapping')mapping=null;
      return record;
    };
    const result=await f.history.save();
    if(navigation){await navigation;assert.equal(f.playlist.getState().current.id,'b')}
    assert.deepEqual(result,kind==='control'?completed:null);
    assert.deepEqual(f.history.get('a'),completed);
    assert.deepEqual(f.writes,[]);
    assert.deepEqual(f.changes,[]);
    assert.deepEqual(f.errors,[]);
  }finally{f.destroy()}
});

test('a completed history storage read failure still rejects the explicit save',async()=>{
  const f=fixture(),read=f.storage.getItem,failure=Error('read failed');
  try{
    f.update({currentTime:100,ended:true});
    const completed=await f.history.save();
    assert.equal(completed.completed,true);
    await flush();f.writes.length=0;f.changes.length=0;
    f.storage.getItem=()=>{throw failure};
    await assert.rejects(f.history.save(),error=>error===failure);
    f.storage.getItem=read;
    assert.deepEqual(f.history.get('a'),completed);
    assert.deepEqual(f.writes,[]);assert.deepEqual(f.changes,[]);
  }finally{f.destroy()}
});


test('completed history ownership recheck preserves a clear invalidating that read',async()=>{
  let clearOnCapture=false;
  const f=fixture({blocked(){
    if(clearOnCapture){clearOnCapture=false;f.history.clear('a')}
    return false;
  }}),read=f.storage.getItem;
  try{
    f.update({currentTime:100,ended:true});
    assert.equal((await f.history.save()).completed,true);
    await flush();f.changes.length=0;f.writes.length=0;
    f.storage.getItem=name=>{
      f.storage.getItem=read;
      const record=read(name);clearOnCapture=true;return record;
    };
    assert.equal(await f.history.save(),null);
    assert.equal(f.history.get('a'),null);
    assert.deepEqual(f.writes,[key('a')]);
    assert.deepEqual(f.changes,[[null,'a']]);
  }finally{f.destroy()}
});

test('raw history restore checks a seek range gained through the host gate before seeking',async()=>{
  for(const allowed of [false,true]){
    const record={position:25,duration:100,completed:false,updatedAt:1},seeks=[];
    let inspected=false,admitted=false,armed=false,rangeReads=0;
    const provider={
      getState:()=>({currentTime:0,duration:100,paused:true,ended:false,live:false}),
      subscribe:()=>()=>{},play(){},pause(){},loadSource(){},seek:value=>seeks.push(value),
      get getTimeline(){
        if(armed)inspected=true;
        return admitted?()=>{rangeReads++;return {buffered:[],seekable:allowed?[[0,100]]:[[60,100]]}}:undefined;
      }
    };
    const storage={getItem:()=>JSON.stringify(record),setItem(){},removeItem(){}};
    const player=createVideoPlayer(provider,{dynamicCapabilities:true});
    const list=createVideoPlaylist(player,[{id:'a',source:{kind:'custom',src:'a'}}],{initialIndex:0});
    const history=createVideoHistory(player,list,{key:'show',storage,blocked(){
      if(armed&&inspected)admitted=true;
      return false;
    }});
    const off=player.use(history.plugin);
    try{
      await flush();
      armed=true;
      assert.equal(await history.restore(),allowed?25:null);
      assert.deepEqual(seeks,allowed?[25]:[]);
      assert.equal(admitted,true);
      assert.equal(rangeReads,1);
      assert.deepEqual(history.get('a'),{itemId:'a',...record});
    }finally{off();list.destroy();player.destroy()}
  }
});

test('restore abandons the record when its storage read retires the player',async()=>{
  const f=fixture(),getItem=f.storage.getItem;
  try{
    f.update({currentTime:25});await f.history.save();await flush();
    f.storage.getItem=name=>{
      const value=getItem(name);
      f.player.destroy();
      return value;
    };
    assert.equal(await f.history.restore(),null);
    assert.deepEqual(f.seeks,[]);
  }finally{f.destroy()}
});

for(const retirement of ['uninstall','clear']){
  test('restore does not ask a retired provider for state after '+retirement+' during storage read',async()=>{
    const f=fixture(),getItem=f.storage.getItem;
    let reads=0;
    try{
      f.update({currentTime:25});await f.history.save();
      f.reader(()=>{reads++;return {currentTime:0,duration:100,paused:true,ended:false}});
      await flush();
      const before=reads;
      f.storage.getItem=name=>{
        const value=getItem(name);
        if(retirement==='uninstall')f.off();
        else f.history.clear('a');
        return value;
      };
      assert.equal(await f.history.restore(),null);
      assert.equal(reads,before);
      assert.deepEqual(f.seeks,[]);
    }finally{f.destroy()}
  });
}

test('restore propagates a genuine storage failure',async()=>{
  const f=fixture(),failure=Error('storage unavailable');
  try{
    f.storage.getItem=()=>{throw failure};
    await assert.rejects(f.history.restore(),error=>error===failure);
    assert.deepEqual(f.seeks,[]);
  }finally{f.destroy()}
});
