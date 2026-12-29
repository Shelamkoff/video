import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoResume} from '../src/resume.js';

function deferred(){let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
async function flush(){for(let i=0;i<24;i++)await Promise.resolve()}
function fixture(){
  let state={currentTime:20,duration:120,paused:false,ended:false};
  let reader=null, ranges=[[0,120]];
  const listeners=new Set(), values=new Map(), seeks=[], writes=[];
  const storage={getItem:key=>values.get(key)??null,setItem(key,value){values.set(key,value);writes.push(value)},removeItem(key){values.delete(key);writes.push(null)}};
  const emit=()=>{for(const fn of listeners)fn()};
  const player=createVideoPlayer({
    getState:()=>reader?reader():state,
    getTimeline:()=>({buffered:[],seekable:ranges}),
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    seek(time){seeks.push(time)},play(){},pause(){},
    loadSource(){}
  });
  const session=createVideoResume(player,{key:'first',storage});
  return {player,session,storage,seeks,writes,values,update(patch){state={...state,...patch};emit()},reader(fn){reader=fn;emit()},ranges(value){ranges=value},emit};
}
const key='video.resume.v1:first';

test('resume persists an independent position and restores only a valid seekable VOD position',async()=>{
  const f=fixture();
  assert.equal(await f.session.save(),20);
  assert.equal(f.values.get(key),'20');
  f.update({currentTime:0});
  assert.equal(await f.session.restore(),20);
  assert.deepEqual(f.seeks,[20]);
  f.ranges([[30,80]]);
  assert.equal(await f.session.restore(),null);
  f.update({duration:Infinity});
  assert.equal(await f.session.restore(),null);
  f.session.clear();
  assert.equal(f.values.has(key),false);
  f.player.destroy();
});
test('resume ignores corrupt and out-of-bounds storage and clears a completed video',async()=>{
  const f=fixture();
  for(const raw of ['NaN','Infinity',' 10','-1','1x','', '115']){
    f.values.set(key,raw);assert.equal(await f.session.restore(),null);
  }
  f.values.set(key,'25');
  f.update({currentTime:120,ended:true});
  assert.equal(await f.session.save(),null);
  assert.equal(f.values.has(key),false);
  assert.deepEqual(f.seeks,[]);
  f.player.destroy();
});
test('source changes invalidate old save and restore sessions, including in-flight state reads',async()=>{
  const f=fixture(), wait=deferred();
  f.reader(()=>wait.promise);
  const saving=f.session.save();
  await f.player.loadSource({kind:'custom',src:'second'});
  wait.resolve({currentTime:80,duration:120});
  assert.equal(await saving,null);
  assert.equal(await f.session.restore(),null);
  assert.deepEqual(f.writes,[]);
  f.player.destroy();
});
test('auto-save is throttled by media position and saves on pause and clears on completion',async()=>{
  const f=fixture();
  const off=f.player.use(f.session.plugin);
  f.emit();await flush();
  assert.deepEqual(f.writes,['20']);
  f.update({currentTime:22});await flush();
  assert.deepEqual(f.writes,['20']);
  f.update({currentTime:25});await flush();
  f.update({currentTime:26,paused:true});await flush();
  assert.deepEqual(f.writes,['20','25','26']);
  f.update({currentTime:120,ended:true});await flush();
  assert.equal(f.values.has(key),false);
  off();f.update({currentTime:70,ended:false});await flush();
  assert.deepEqual(f.writes,['20','25','26',null]);
  f.player.destroy();
});
test('removed resume plugin cannot persist a late state read',async()=>{
  const f=fixture(), wait=deferred();
  const off=f.player.use(f.session.plugin);
  f.reader(()=>wait.promise);
  off();
  wait.resolve({duration:120,currentTime:45,paused:false});
  await flush();
  assert.deepEqual(f.writes,[]);
  f.player.destroy();
});
test('source revision invalidates plugin and explicit operations even after failed provider load',async()=>{
  const f=fixture();
  f.player.use(f.session.plugin);
  f.emit();await flush();
  const revision=f.player.sourceRevision;
  await f.player.loadSource({kind:'custom',src:'next'});
  assert.equal(f.player.sourceRevision,revision+1);
  f.update({currentTime:80});await flush();
  assert.equal(await f.session.save(),null);
  assert.deepEqual(f.writes,['20']);
  f.player.destroy();
});

test('confirmed live stream with finite duration cannot save or restore a VOD position',async()=>{
  const f=fixture();
  f.values.set(key,'25');
  f.update({live:true,duration:120,currentTime:45});
  assert.equal(await f.session.save(),null);
  assert.equal(await f.session.restore(),null);
  assert.deepEqual(f.writes,[]);
  assert.deepEqual(f.seeks,[]);
  f.player.destroy();
});

test('out-of-order saves cannot overwrite a newer committed position or a cleared key',async()=>{
  const f=fixture(),old=deferred();
  f.reader(()=>old.promise);
  const saving=f.session.save();
  f.reader(null);f.update({currentTime:60});
  assert.equal(await f.session.save(),60);
  old.resolve({duration:120,currentTime:20,paused:false});
  assert.equal(await saving,null);
  assert.deepEqual(f.writes,['60']);
  const pending=deferred();
  f.reader(()=>pending.promise);
  const late=f.session.save();
  f.session.clear();
  pending.resolve({duration:120,currentTime:70});
  assert.equal(await late,null);
  assert.deepEqual(f.writes,['60',null]);
  assert.equal(f.values.has(key),false);
  f.player.destroy();
});

test('destroyed player and loading state cannot persist late observations',async()=>{
  const f=fixture();
  f.update({loading:true});
  assert.equal(await f.session.save(),null);
  const wait=deferred();f.reader(()=>wait.promise);
  const saving=f.session.save();
  f.player.destroy();
  assert.equal(f.player.destroyed,true);
  wait.resolve({duration:120,currentTime:70,loading:false});
  assert.equal(await saving,null);
  assert.equal(await f.session.save(),null);
  assert.deepEqual(f.writes,[]);
});

test('clear and newer restore invalidate an outstanding restore before issuing a seek',async()=>{
  const f=fixture(),wait=deferred();
  f.values.set(key,'25');
  f.reader(()=>wait.promise);
  const restore=f.session.restore();
  f.session.clear();
  wait.resolve({duration:120,currentTime:0});
  assert.equal(await restore,null);
  assert.deepEqual(f.seeks,[]);
  const pending=deferred();
  f.values.set(key,'35');
  f.reader(()=>pending.promise);
  const older=f.session.restore();
  f.reader(null);f.values.set(key,'60');
  assert.equal(await f.session.restore(),60);
  pending.resolve({duration:120,currentTime:0});
  assert.equal(await older,null);
  assert.deepEqual(f.seeks,[60]);
  f.player.destroy();
});

test('an autosave read initiated before a newer explicit save cannot overwrite its value',async()=>{
  const f=fixture(),wait=deferred();
  f.player.use(f.session.plugin);
  f.reader(()=>wait.promise);
  f.reader(null);f.update({currentTime:65});
  assert.equal(await f.session.save(),65);
  wait.resolve({duration:120,currentTime:20,paused:false});
  await flush();
  assert.ok(f.writes.every(value=>value==='65'));
  assert.equal(f.values.get(key),'65');
  f.player.destroy();
});


test('resume validates all configuration before accessing storage',()=>{
  const f=fixture();
  for(const player of [null,{}, {capabilities:{seek:false}}])assert.throws(()=>createVideoResume(player,{key:'first',storage:f.storage}),TypeError);
  for(const key of [null,1,'','  '])assert.throws(()=>createVideoResume(f.player,{key,storage:f.storage}),TypeError);
  for(const method of ['getItem','setItem','removeItem']){
    const storage={...f.storage,[method]:undefined};
    assert.throws(()=>createVideoResume(f.player,{key:'first',storage}),TypeError);
  }
  for(const name of ['minPosition','endThreshold','intervalSeconds']){
    for(const value of [NaN,Infinity,-1])assert.throws(()=>createVideoResume(f.player,{key:'first',storage:f.storage,[name]:value}),RangeError);
  }
  assert.throws(()=>createVideoResume(f.player,{key:'first',storage:f.storage,intervalSeconds:0}),RangeError);
  assert.throws(()=>createVideoResume(f.player,{key:'first',storage:f.storage,onError:null}),TypeError);
  assert.deepEqual(f.writes,[]);
  f.player.destroy();
});

test('resume checks exact position boundaries and clears near-end state before the ended event',async()=>{
  const f=fixture();
  for(const time of [null,NaN,0,4.99]){
    f.update({currentTime:time});assert.equal(await f.session.save(),null);
  }
  assert.deepEqual(f.writes,[]);
  f.update({currentTime:5});assert.equal(await f.session.save(),5);
  f.update({currentTime:110});assert.equal(await f.session.save(),null);
  assert.equal(f.values.has(key),false);
  f.values.set(key,'5');
  f.ranges([[5,10]]);
  assert.equal(await f.session.restore(),5);
  f.values.set(key,'10');assert.equal(await f.session.restore(),null);
  f.values.set(key,'2.5e1');f.ranges([[0,120]]);
  assert.equal(await f.session.restore(),25);
  f.values.set(key,25);assert.equal(await f.session.restore(),null);
  f.update({duration:0,currentTime:20});
  assert.equal(await f.session.save(),null);
  f.player.destroy();
});

test('resume without a timeline capability still validates duration and supports explicit restoration',async()=>{
  const seeks=[],f=fixture();
  const player=createVideoPlayer({getState:()=>({duration:120,currentTime:0}),subscribe:()=>()=>{},seek:time=>seeks.push(time),play(){},pause(){}});
  const session=createVideoResume(player,{key:'first',storage:f.storage});
  f.values.set(key,'25');
  assert.equal(await session.restore(),25);
  assert.deepEqual(seeks,[25]);
  assert.throws(()=>player.use(f.session.plugin),/different player/);
  await f.player.loadSource({kind:'custom',src:'next'});
  assert.throws(()=>f.player.use(f.session.plugin),/source has changed/);
  player.destroy();f.player.destroy();
});

test('resume storage errors propagate explicitly and automatic errors do not prevent recovery',async()=>{
  const f=fixture(), errors=[], failure=new Error('storage unavailable');
  let fail=true;
  const storage={...f.storage,setItem(key,value){if(fail)throw failure;f.storage.setItem(key,value)}};
  const session=createVideoResume(f.player,{key:'first',storage,onError(error){errors.push(error);throw Error('observer failure')}});
  await assert.rejects(session.save(),error=>error===failure);
  f.player.use(session.plugin);
  f.emit();await flush();
  assert.deepEqual(errors,[failure]);
  fail=false;
  f.update({currentTime:35});await flush();
  assert.equal(f.values.get(key),'35');
  assert.deepEqual(f.writes,['35']);
  f.player.destroy();
});

test('resume restores return null if the key is cleared while an accepted seek is outstanding',async()=>{
  const f=fixture(), wait=deferred(), seeks=[];
  const player=createVideoPlayer({getState:()=>({duration:120,currentTime:0}),subscribe:()=>()=>{},seek(time){seeks.push(time);return wait.promise},play(){},pause(){}});
  const session=createVideoResume(player,{key:'first',storage:f.storage});
  f.values.set(key,'25');
  const restoring=session.restore();
  await flush();assert.deepEqual(seeks,[25]);
  session.clear();wait.resolve();
  assert.equal(await restoring,null);
  assert.equal(f.values.has(key),false);
  player.destroy();f.player.destroy();
});

test('autosave crosses the completion threshold even within a throttle interval',async()=>{
  const f=fixture();
  f.player.use(f.session.plugin);
  f.update({currentTime:109});await flush();
  f.update({currentTime:110});await flush();
  assert.equal(f.values.has(key),false);
  f.update({currentTime:111});await flush();
  f.update({currentTime:109});await flush();
  assert.deepEqual(f.writes,['109',null,'109']);
  f.player.destroy();
});

test('an explicit save during a pending autosave changes which side of the threshold is stored',async()=>{
  const f=fixture(),wait=deferred();
  f.player.use(f.session.plugin);
  f.update({currentTime:110});await flush();
  let read=wait.promise;
  f.reader(()=>read);
  read={duration:120,currentTime:109,paused:false};
  assert.equal(await f.session.save(),109);
  wait.resolve(read);
  await flush();
  read={...read,currentTime:110};
  f.emit();await flush();
  assert.equal(f.values.has(key),false);
  f.player.destroy();
});

test('unmapped restore does not read a destroyed player after synchronous storage callbacks',async()=>{
  const f=fixture();
  f.storage.getItem=()=>{f.player.destroy();return '25'};
  assert.equal(await f.session.restore(),null);
  assert.deepEqual(f.seeks,[]);
});

for(const [description,paused,time] of [
  ['a short seek near the obsolete position',false,21],
  ['a pause just after the explicit save',true,91]
]){
  test('autosave uses the latest explicit write for '+description,async()=>{
    const f=fixture(),pending=deferred();
    f.player.use(f.session.plugin);
    try{
      f.emit();await flush();
      let read=pending.promise;
      f.reader(()=>read);
      read={duration:120,currentTime:90,paused:false};
      assert.equal(await f.session.save(),90);
      pending.resolve({...read,currentTime:20,paused});
      await flush();
      read={...read,currentTime:time,paused};
      f.emit();await flush();
      assert.deepEqual(f.writes,['20','90',String(time)]);
      read={...read,currentTime:time+1};
      f.emit();await flush();
      assert.deepEqual(f.writes,['20','90',String(time)]);
    }finally{f.player.destroy()}
  });
}

test('a late explicit write does not hide a pause after a newer throttled observation',async()=>{
  const f=fixture(),pending=deferred();
  let read={duration:120,currentTime:20,paused:false};
  f.reader(()=>read);
  f.player.use(f.session.plugin);
  try{
    f.emit();await flush();
    read=pending.promise;
    const saving=f.session.save();
    read={duration:120,currentTime:23,paused:false};
    f.emit();await flush();
    pending.resolve({...read,currentTime:22,paused:true});
    assert.equal(await saving,22);
    read={...read,currentTime:24,paused:true};
    f.emit();await flush();
    assert.deepEqual(f.writes,['20','22','24']);
  }finally{f.player.destroy()}
});

test('a clear requested before storage commits wins and prevents nested restoration',async()=>{
  const f=fixture(),write=f.storage.setItem;
  f.values.set(key,'43');
  let restoring;
  f.storage.setItem=(name,value)=>{
    f.storage.setItem=write;
    f.session.clear();
    restoring=f.session.restore();
    write(name,value);
  };
  try{
    assert.equal(await f.session.save(),null);
    assert.equal(await restoring,null);
    assert.deepEqual(f.seeks,[]);
    assert.equal(f.values.has(key),false);
    assert.equal(await f.session.restore(),null);
    assert.equal(await f.session.save(),20);
    assert.equal(f.values.get(key),'20');
  }finally{f.player.destroy()}
});

test('a nested clear still runs after storage writes and then throws',async()=>{
  const f=fixture(),write=f.storage.setItem,failure=Error('write reported failure');
  f.storage.setItem=(name,value)=>{
    f.storage.setItem=write;
    f.session.clear();
    write(name,value);
    throw failure;
  };
  try{
    await assert.rejects(f.session.save(),error=>error===failure);
    assert.equal(f.values.has(key),false);
    assert.equal(await f.session.save(),20);
  }finally{f.player.destroy()}
});

test('resume preserves both storage failures and allows a later successful save',async()=>{
  const f=fixture(),write=f.storage.setItem,remove=f.storage.removeItem;
  const saving=Error('write failed'),clearing=Error('removal failed');
  f.storage.setItem=()=>{f.session.clear();throw saving};
  f.storage.removeItem=()=>{throw clearing};
  try{
    await assert.rejects(f.session.save(),error=>{
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(error.errors,[saving,clearing]);
      return true;
    });
    f.storage.setItem=write;f.storage.removeItem=remove;
    assert.equal(await f.session.save(),20);
    f.session.clear();
    assert.equal(f.values.size,0);
  }finally{f.player.destroy()}
});

test('clearing inside a storage callback also invalidates a nested save',async()=>{
  const f=fixture(),write=f.storage.setItem;
  let nested;
  f.storage.setItem=(key,value)=>{
    write(key,value);
    f.storage.setItem=write;
    nested=f.session.save();
    f.session.clear();
  };
  try{
    assert.equal(await f.session.save(),null);
    assert.equal(await nested,null);
    assert.deepEqual(f.writes,['20',null]);
  }finally{f.player.destroy()}
});
