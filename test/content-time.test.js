import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {resolveContentCoordinates,projectContentState,planContentSeek} from '../src/content-time.js';
import {createVideoPlaylist} from '../src/playlist.js';
import {createVideoHistory} from '../src/history.js';
import {createVideoResume} from '../src/resume.js';
import {createVideoSegments,createSegmentSkip} from '../src/segments.js';
import {createVideoChapters,createChapterNavigation} from '../src/chapters.js';
import {createStitchedTimeline,createStitchedContentCoordinates} from '../src/ads/ssai.js';

const ads=[{id:'pre',start:0,end:5},{id:'mid',start:15,end:20},{id:'post',start:30,end:40}];
const segments=createVideoSegments([{id:'intro',kind:'intro',start:0,end:4},{id:'recap',kind:'recap',start:4,end:12}]);
const chapters=createVideoChapters([{start:0,title:'Opening'},{start:4,title:'Scene 1'},{start:12,title:'Scene 2'}]);
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function flush(){for(let i=0;i<100;i++)await Promise.resolve()}
function fixture({policy,withTimeline=true}={}){
  let state={currentTime:6,duration:40,paused:true,ended:false,live:false,seeking:false,loading:false},reader=null,rangeReader=null;
  let ranges=[[0,40]],time=0,mapping;
  const calls=[],writes=[],listeners=new Set(),values=new Map();
  const storage={getItem:key=>values.get(key)??null,setItem(key,value){values.set(key,value);writes.push(value)},removeItem(key){values.delete(key);writes.push(null)}};
  const emit=()=>{for(const fn of [...listeners])fn()};
  const player=createVideoPlayer({
    getState:()=>reader?reader():state,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    play(){calls.push('play');state={...state,paused:false};emit()},pause(){state={...state,paused:true};emit()},
    seek(value){calls.push(value);state={...state,currentTime:value};emit()},
    loadSource(){state={...state,currentTime:6,paused:true,ended:false};emit()},
    ...(withTimeline?{getTimeline:()=>rangeReader?rangeReader():{buffered:[],seekable:ranges}}:{})
  });
  const timeline=createStitchedTimeline(40,ads);
  const createMapping=()=>createStitchedContentCoordinates(player,timeline,policy===undefined?{}:{authorizeSeek:policy});
  mapping=createMapping();
  const coordinates=()=>mapping;
  const playlist=createVideoPlaylist(player,['a','b'].map(id=>({id,source:{kind:'custom',src:id}})),{initialIndex:0});
  const history=createVideoHistory(player,playlist,{key:'content',storage,now:()=>++time,coordinates});
  const resume=createVideoResume(player,{key:'content',storage,minPosition:1,endThreshold:0,coordinates});
  const skip=createSegmentSkip(player,segments,{coordinates}),nav=createChapterNavigation(player,chapters,{coordinates});
  return {player,timeline,playlist,history,resume,skip,nav,calls,writes,values,storage,coordinates,emit,
    state:()=>state,mapping:()=>mapping,replaceMapping(value){mapping=value;emit()},remap(){mapping=createMapping();emit()},
    update(patch){state={...state,...patch};emit()},reader(fn){reader=fn;emit()},timelineReader(fn){rangeReader=fn},ranges(value){ranges=value},
    destroy(){skip.destroy();nav.destroy();playlist.destroy();player.destroy()}};
}
const key=id=>'video.history.v1:'+JSON.stringify(['content',id]);

test('stitched coordinates exclude advertising and preserve exact content boundary and duration',async()=>{
  const f=fixture(),m=f.mapping();
  assert.equal(m.project(await f.player.getState()).currentTime,1);
  assert.equal(m.project(await f.player.getState()).duration,20);
  f.update({currentTime:17});assert.equal(m.project(await f.player.getState()),null);
  for(const patch of [{currentTime:6,duration:39},{duration:40,live:true},{live:false,loading:true},{loading:false,seeking:true},{seeking:false,currentTime:null},{currentTime:41}]){
    f.update(patch);assert.equal(m.project(await f.player.getState()),null);
  }
  f.update({currentTime:40,ended:true});
  const end=m.project(await f.player.getState());assert.equal(end.currentTime,20);assert.equal(end.ended,true);
  assert.equal(m.resolveSeek(12,await f.player.getState()),null);
  await f.playlist.next();assert.equal(m.project(await f.player.getState()),null);
  f.destroy();
});

test('default stitched seek policy never bypasses an inserted forward ad interval',async()=>{
  const f=fixture(),m=f.mapping(),state=await f.player.getState();
  assert.equal(m.resolveSeek(4,state),9);
  assert.equal(m.resolveSeek(10,state),15); // Earliest boundary: start of midroll.
  assert.equal(m.resolveSeek(12,state),null);
  for(const value of [-1,21,Infinity,NaN])assert.equal(m.resolveSeek(value,state),null);
  f.update({currentTime:22});
  assert.equal(m.resolveSeek(13,await f.player.getState()),23);
  assert.equal(m.resolveSeek(4,await f.player.getState()),9);
  f.destroy();
});

test('explicit host authorization receives exact immutable crossed intervals and cannot outlive its revision',async()=>{
  const contexts=[],f=fixture({policy:ctx=>{contexts.push(ctx);return true}});
  const m=f.mapping();assert.equal(m.resolveSeek(12,await f.player.getState()),22);
  assert.equal(contexts[0].from,6);assert.equal(contexts[0].to,22);assert.equal(contexts[0].contentTime,12);
  assert.deepEqual(contexts[0].crossedBreaks.map(x=>x.id),['mid']);
  assert.ok(Object.isFrozen(contexts[0]));assert.ok(Object.isFrozen(contexts[0].crossedBreaks));
  const denied=createStitchedContentCoordinates(f.player,f.timeline,{authorizeSeek:()=>false});
  assert.equal(denied.resolveSeek(4,await f.player.getState()),null);
  const malformed=createStitchedContentCoordinates(f.player,f.timeline,{authorizeSeek:()=>1});
  assert.throws(()=>malformed.resolveSeek(4,f.state()),TypeError);
  const stale=createStitchedContentCoordinates(f.player,f.timeline,{authorizeSeek(){void f.player.loadSource({kind:'custom',src:'next'});return true}});
  assert.equal(stale.resolveSeek(4,await f.player.getState()),null);
  await flush();f.destroy();
});

test('watch history persists content positions and only completes after the stitched stream ends',async()=>{
  const f=fixture();f.player.use(f.history.plugin);
  f.update({currentTime:22});assert.equal((await f.history.save()).position,12);
  assert.equal(f.history.get('a').duration,20);
  for(const currentTime of [2,17,35]){
    f.update({currentTime});assert.equal(await f.history.save(),null);
    assert.equal(f.history.get('a').completed,false);assert.equal(f.history.get('a').position,12);
  }
  f.update({currentTime:40,ended:true});
  assert.equal((await f.history.save()).completed,true);assert.equal(f.history.get('a').position,20);
  assert.equal(f.history.getContinueItem().id,'b');
  await f.playlist.next();f.update({currentTime:8});assert.equal(await f.history.save(),null);
  f.remap();assert.equal((await f.history.save()).position,3);
  assert.equal(f.history.get('b').duration,20);assert.equal(f.history.get('a').completed,true);
  f.destroy();
});

test('mapped history restore validates the raw seekable range and fresh content ownership',async()=>{
  const f=fixture({policy:()=>true});f.player.use(f.history.plugin);
  f.update({currentTime:22});await f.history.save();f.update({currentTime:6});
  f.ranges([[0,15]]);assert.equal(await f.history.restore(),null);
  f.ranges([[0,40]]);assert.equal(await f.history.restore(),12);assert.deepEqual(f.calls,[22]);
  f.update({currentTime:6});const hold=deferred();f.timelineReader(()=>hold.promise);
  const pending=f.history.restore();await flush();
  f.update({currentTime:16});hold.resolve({buffered:[],seekable:[[0,40]]});
  assert.equal(await pending,null);assert.deepEqual(f.calls,[22]);
  f.timelineReader(null);f.update({currentTime:6,paused:false});assert.equal(await f.history.restore(),null);
  f.destroy();
});

test('equal history observation invalidates an older write without rewriting storage',async()=>{
  const f=fixture();f.player.use(f.history.plugin);
  f.update({currentTime:22});await f.history.save();
  const held=deferred();f.reader(()=>held.promise);
  const older=f.history.save();f.reader(null);
  const before=f.writes.length;assert.equal((await f.history.save()).position,12);assert.equal(f.writes.length,before);
  held.resolve({...f.state(),currentTime:25});assert.equal(await older,null);await flush();
  assert.equal(f.history.get('a').position,12);f.destroy();
});

test('mapping replacement and absence invalidate observations and never fall back to raw time',async()=>{
  const f=fixture();f.player.use(f.history.plugin);
  const hold=deferred();f.reader(()=>hold.promise);
  const old=f.history.save();f.replaceMapping(null);f.reader(null);f.update({currentTime:24});
  assert.equal(await f.history.save(),null);assert.equal(await f.history.restore(),null);
  assert.equal(await f.resume.save(),null);assert.equal(await f.skip.getCandidate(),null);assert.equal(await f.nav.getCurrent(),null);
  f.remap();await f.history.save();
  hold.resolve({...f.state(),currentTime:29});assert.equal(await old,null);
  assert.equal(f.history.get('a').position,14);f.destroy();
});

test('segment skip uses content endpoints, denies unapproved ad crossings and checks latest position',async()=>{
  const f=fixture();
  assert.equal((await f.skip.getCandidate()).id,'intro');assert.equal(await f.skip.skip('recap'),false);
  assert.equal(await f.skip.skip('intro'),true);assert.deepEqual(f.calls,[9]);
  f.update({currentTime:10});assert.equal(await f.skip.getCandidate(),null);assert.equal(await f.skip.skip('recap'),false);
  f.update({currentTime:21});assert.equal((await f.skip.getCandidate()).id,'recap');
  const held=deferred();f.timelineReader(()=>held.promise);
  const old=f.skip.skip('recap');await flush();f.update({currentTime:17});held.resolve({buffered:[],seekable:[[0,40]]});
  assert.equal(await old,false);assert.deepEqual(f.calls,[9]);
  f.timelineReader(null);f.update({currentTime:21});assert.equal(await f.skip.skip('recap'),true);assert.deepEqual(f.calls,[9,22]);
  f.destroy();
});

test('chapter navigation uses content time, exact chapter starts and a source-bound seek policy',async()=>{
  const f=fixture({policy:()=>true});
  assert.equal((await f.nav.getCurrent()).title,'Opening');
  assert.equal(await f.nav.seek(4),true);assert.equal((await f.nav.getCurrent()).title,'Scene 1');
  assert.equal(await f.nav.seek(12),true);assert.deepEqual(f.calls,[9,22]);
  assert.equal((await f.nav.getCurrent()).title,'Scene 2');
  assert.equal(await f.nav.seek(3),false);await assert.rejects(f.nav.seek(NaN),RangeError);
  f.update({currentTime:16});assert.equal(await f.nav.getCurrent(),null);assert.equal(await f.nav.seek(4),false);
  f.update({currentTime:22});
  const hold=deferred();f.timelineReader(()=>hold.promise);const pending=f.nav.seek(4);await flush();
  assert.equal(await f.nav.seek(0),false);
  await f.playlist.next();hold.resolve({buffered:[],seekable:[[0,40]]});
  assert.equal(await pending,false);assert.equal(await f.nav.getCurrent(),null);assert.deepEqual(f.calls,[9,22]);
  f.destroy();
});

test('single-source resume stores and restores content coordinates, excluding ad intervals',async()=>{
  const f=fixture({policy:()=>true});f.update({currentTime:22});
  assert.equal(await f.resume.save(),12);assert.equal(f.values.get('video.resume.v1:content'),'12');
  f.update({currentTime:16});assert.equal(await f.resume.save(),null);assert.equal(await f.resume.restore(),null);
  f.update({currentTime:6,paused:false});assert.equal(await f.resume.restore(),null);
  f.update({paused:true});assert.equal(await f.resume.restore(),12);assert.deepEqual(f.calls,[22]);
  f.update({currentTime:40,ended:true});await f.resume.save();assert.equal(f.values.has('video.resume.v1:content'),false);
  f.destroy();
});

test('coordinate consumers reject foreign/invalid mappings and work without optional timeline',async()=>{
  const f=fixture({withTimeline:false}),other=fixture();
  f.replaceMapping(other.mapping());await assert.rejects(f.nav.getCurrent(),TypeError);
  f.replaceMapping({player:f.player,sourceRevision:f.player.sourceRevision});await assert.rejects(f.skip.getCandidate(),TypeError);
  f.replaceMapping({player:f.player,sourceRevision:999,project:state=>state,resolveSeek:time=>time});
  assert.equal(await f.nav.getCurrent(),null);
  f.remap();assert.equal(await f.nav.seek(4),true);
  assert.equal(f.calls[0],9);
  assert.throws(()=>createStitchedContentCoordinates(null,f.timeline),TypeError);
  assert.throws(()=>createStitchedContentCoordinates(f.player,{}),TypeError);
  assert.throws(()=>createStitchedContentCoordinates(f.player,f.timeline,{authorizeSeek:null}),TypeError);
  assert.throws(()=>createChapterNavigation(f.player,chapters,{coordinates:null}),TypeError);
  assert.throws(()=>createSegmentSkip(f.player,segments,{coordinates:null}),TypeError);
  assert.throws(()=>createVideoResume(f.player,{key:'x',storage:f.storage,coordinates:null}),TypeError);
  assert.throws(()=>createVideoHistory(f.player,f.playlist,{key:'x',storage:f.storage,coordinates:null}),TypeError);
  f.destroy();other.destroy();
});


test('seek planning rejects invalid mapping targets and exact nonterminal range ends',async()=>{
  const f=fixture();
  const raw=await f.player.getState();
  const mapped={player:f.player,sourceRevision:f.player.sourceRevision,project:state=>state,resolveSeek:()=>null};
  const valid=()=>true,accept=()=>true;
  for(const target of [null,-1,NaN,Infinity,41]){
    mapped.resolveSeek=()=>target;
    assert.equal(await planContentSeek(f.player,mapped,1,valid,accept),null);
  }
  f.ranges([[0,10]]);
  mapped.resolveSeek=()=>10;
  assert.equal(await planContentSeek(f.player,mapped,1,valid,accept,true),null);
  f.ranges([[0,40]]);mapped.resolveSeek=()=>40;
  assert.equal(await planContentSeek(f.player,mapped,1,valid,accept),null);
  assert.equal(await planContentSeek(f.player,mapped,1,valid,accept,true),40);
  assert.deepEqual(f.calls,[]);
  assert.equal(projectContentState(raw,null),null);
  assert.equal(await planContentSeek(f.player,null,1,valid,accept),null);
  f.destroy();
});

test('planning detaches after range, state or policy observations become obsolete',async()=>{
  for(const phase of ['initial','timeline','state','policy','accepted']){
    const hold=deferred(),calls=[];
    let active=phase!=='initial';
    const raw={duration:40,currentTime:8,paused:true,ended:false};
    const player=createVideoPlayer({
      getState:()=>phase==='state'?hold.promise:raw,
      getTimeline:()=>phase==='timeline'?hold.promise:{buffered:[],seekable:[[0,40]]},
      subscribe:()=>()=>{},play(){},pause(){},
      seek(time){calls.push(time);return hold.promise}
    });
    const map={player,sourceRevision:player.sourceRevision,project:state=>state,
      resolveSeek(){if(phase==='policy')active=false;return 12}};
    const pending=planContentSeek(player,map,7,()=>active,()=>true,false,true);
    await flush();
    if(phase==='accepted')assert.deepEqual(calls,[12]);else assert.deepEqual(calls,[]);
    active=false;
    hold.resolve(phase==='timeline'?{buffered:[],seekable:[[0,40]]}:raw);
    assert.equal(await pending,null);player.destroy();
  }
});

test('coordinate resolver reentry cannot return a mapping for an obsolete source revision',async()=>{
  const f=fixture(),mapping=f.mapping();
  let switching;
  const resolved=resolveContentCoordinates(f.player,()=>{
    switching=f.player.loadSource({kind:'custom',src:'replacement'});
    return mapping;
  });
  assert.equal(resolved,null);await switching;
  assert.equal(await f.skip.getCandidate(),null);f.destroy();
});

test('mapped resume autosave uses content time and does not persist old metadata after remapping',async()=>{
  const f=fixture();f.player.use(f.resume.plugin);
  f.update({currentTime:8,paused:false});await flush();
  assert.equal(f.values.get('video.resume.v1:content'),'3');
  f.update({currentTime:17});await flush();
  assert.equal(f.values.get('video.resume.v1:content'),'3');
  const held=deferred();f.reader(()=>held.promise);
  f.replaceMapping(null);f.reader(null);f.remap();
  f.update({currentTime:23});await flush();
  held.resolve({...f.state(),currentTime:29});await flush();
  assert.equal(f.values.get('video.resume.v1:content'),'13');f.destroy();
});

test('chapter navigation without a mapping retains ordinary media coordinates and honors its host gate',async()=>{
  const f=fixture({withTimeline:false});
  let blocked=false;
  const nav=createChapterNavigation(f.player,chapters,{blocked:()=>blocked});
  assert.equal((await nav.getCurrent()).title,'Scene 1');
  blocked=true;assert.equal(await nav.getCurrent(),null);assert.equal(await nav.seek(4),false);
  blocked=false;assert.equal(await nav.seek(4),true);assert.deepEqual(f.calls,[4]);
  nav.destroy();assert.equal(await nav.getCurrent(),null);assert.equal(await nav.seek(0),false);
  f.destroy();
});

test('mapped resume autosave detaches a stalled observation when metadata is removed or replaced',async()=>{
  for(const unavailable of [false,true]){
    const f=fixture(),old=deferred();
    const off=f.player.use(f.resume.plugin);
    f.update({currentTime:8,paused:false});await flush();
    assert.equal(f.values.get('video.resume.v1:content'),'3');
    let reads=0;
    f.reader(()=>{reads++;return old.promise});await flush();
    f.emit();f.emit();await flush();assert.equal(reads,1);
    if(unavailable){f.replaceMapping(null);await flush()}
    f.reader(null);f.update({currentTime:22});f.remap();await flush();
    // The new content observation is committed before the old read settles.
    assert.equal(f.values.get('video.resume.v1:content'),'12');
    const before=f.writes.slice();
    old.resolve({...f.state(),currentTime:29});await flush();
    assert.deepEqual(f.writes,before);
    assert.equal(f.values.get('video.resume.v1:content'),'12');
    off();f.destroy();
  }
});

test('mapped resume reports current read errors but suppresses obsolete failures and releases subscriptions',async()=>{
  const f=fixture(),old=deferred(),fresh=deferred(),errors=[];
  const resume=createVideoResume(f.player,{key:'errors',storage:f.storage,minPosition:1,endThreshold:0,
    coordinates:f.coordinates,onError:error=>errors.push(error)});
  const off=f.player.use(resume.plugin);
  f.reader(()=>old.promise);await flush();
  f.reader(()=>fresh.promise);f.remap();await flush();
  old.reject(Error('obsolete state'));await flush();assert.deepEqual(errors,[]);
  const failure=Error('current state');
  fresh.reject(failure);await flush();assert.deepEqual(errors,[failure]);
  f.reader(null);f.update({currentTime:22});await flush();
  assert.equal(f.values.get('video.resume.v1:errors'),'12');
  const held=deferred();f.reader(()=>held.promise);await flush();off();
  const before=f.writes.slice();
  held.resolve({...f.state(),currentTime:29});await flush();
  assert.deepEqual(f.writes,before);f.destroy();
});

test('mapping replacement resets resume autosave throttling for the new content timeline',async()=>{
  const f=fixture();
  f.player.use(f.resume.plugin);f.update({currentTime:22,paused:false});await flush();
  assert.equal(f.values.get('video.resume.v1:content'),'12');
  const replacement=createStitchedContentCoordinates(f.player,createStitchedTimeline(40,[
    {id:'pre',start:0,end:5},{id:'mid',start:15,end:18},{id:'post',start:30,end:40}
  ]));
  f.replaceMapping(replacement);await flush();
  assert.equal(f.values.get('video.resume.v1:content'),'14');
  f.destroy();
});

test('content seek planning preserves the terminal-position boundary without a timeline capability',async()=>{
  const f=fixture({withTimeline:false});
  const mapping={player:f.player,sourceRevision:f.player.sourceRevision,project:state=>state,resolveSeek:()=>40};
  assert.equal(f.player.capabilities.timeline,false);
  assert.equal(await planContentSeek(f.player,mapping,4,()=>true,()=>true,false,true),null);
  assert.deepEqual(f.calls,[]);
  assert.equal(await planContentSeek(f.player,mapping,40,()=>true,()=>true,true,true),40);
  assert.deepEqual(f.calls,[40]);
  f.destroy();
});

test('chapter navigation and resume never seek to the stream end as an interior content position',async()=>{
  const f=fixture({withTimeline:false});
  const original=f.mapping();
  f.replaceMapping({...original,resolveSeek:()=>40});
  f.update({currentTime:22});
  assert.equal(await f.resume.save(),12);
  f.update({currentTime:6});
  assert.equal(await f.resume.restore(),null);
  assert.equal(await f.nav.seek(4),false);
  assert.deepEqual(f.calls,[]);
  assert.equal(f.values.get('video.resume.v1:content'),'12');
  f.destroy();
});

test('chapter and segment commands reserve before invoking a reentrant host gate',async()=>{
  for(const kind of ['chapter','segment']){
    for(const mapped of [false,true]){
      const f=fixture(),options={};
      let navigation,nested,reentered=false;
      const command=()=>kind==='chapter'?navigation.seek(4):navigation.skip(mapped?'intro':'recap');
      options.blocked=()=>{
        if(!reentered){reentered=true;nested=command()}
        return false;
      };
      if(mapped)options.coordinates=f.coordinates;
      navigation=kind==='chapter'?createChapterNavigation(f.player,chapters,options):createSegmentSkip(f.player,segments,options);
      assert.equal(await command(),true,kind+' mapped='+mapped);
      assert.equal(await nested,false);
      assert.deepEqual(f.calls,[kind==='chapter'?(mapped?9:4):(mapped?9:12)]);
      navigation.destroy();f.destroy();
    }
  }
});

test('host disposal at mapped seek admission never issues an obsolete chapter or segment command',async()=>{
  for(const kind of ['chapter','segment']){
    for(const callback of ['gate','resolver']){
      let armed=false,navigation;
      const f=fixture({policy(){armed=true;return true}});
      const options={
        blocked(){if(armed&&callback==='gate')navigation.destroy();return false},
        coordinates(){if(armed&&callback==='resolver')navigation.destroy();return f.mapping()}
      };
      navigation=kind==='chapter'?createChapterNavigation(f.player,chapters,options):createSegmentSkip(f.player,segments,options);
      const result=await (kind==='chapter'?navigation.seek(4):navigation.skip('intro'));
      assert.equal(armed,true,kind+' '+callback);
      assert.equal(result,false);
      assert.deepEqual(f.calls,[],kind+' '+callback);
      assert.equal(await (kind==='chapter'?navigation.getCurrent():navigation.getCandidate()),null);
      f.destroy();
    }
  }
});

test('coordinate resolution that disposes a navigation controller does not read media or return a candidate',async()=>{
  for(const kind of ['chapter','segment']){
    const f=fixture();let reads=0,navigation;
    f.reader(()=>{reads++;return f.state()});
    const options={coordinates(){navigation.destroy();return f.mapping()}};
    navigation=kind==='chapter'?createChapterNavigation(f.player,chapters,options):createSegmentSkip(f.player,segments,options);
    assert.equal(await (kind==='chapter'?navigation.getCurrent():navigation.getCandidate()),null);
    assert.equal(reads,0);
    assert.deepEqual(f.calls,[]);
    f.destroy();
  }
});

test('raw chapter and segment reads do not touch media after a host gate destroys their controller',async()=>{
  for(const kind of ['chapter','segment']){
    const f=fixture();let reads=0,navigation;
    f.reader(()=>{reads++;return f.state()});
    const options={blocked(){navigation.destroy();return false}};
    navigation=kind==='chapter'?createChapterNavigation(f.player,chapters,options):createSegmentSkip(f.player,segments,options);
    assert.equal(await (kind==='chapter'?navigation.getCurrent():navigation.getCandidate()),null);
    assert.equal(reads,0);
    f.destroy();
  }
});


test('stitched coordinate projection cannot outlive a synchronous source change inside the timeline',async()=>{
  const f=fixture(),state=await f.player.getState();
  let replacement;
  const timeline={...f.timeline,project(time){
    const value=f.timeline.project(time);
    replacement=f.player.loadSource({kind:'custom',src:'replacement'});
    return value;
  }};
  const mapping=createStitchedContentCoordinates(f.player,timeline);
  assert.equal(mapping.project(state),null);
  await replacement;
  f.destroy();
});

test('stitched coordinate seek stops before policy dispatch after synchronous source replacement',async()=>{
  for(const authorize of [false,true]){
    const f=fixture(),state=await f.player.getState();
    let replacement,decisions=0;
    const timeline={...f.timeline,toStreamTime(time){
      const value=f.timeline.toStreamTime(time);
      replacement=f.player.loadSource({kind:'custom',src:'replacement'});
      return value;
    }};
    const mapping=createStitchedContentCoordinates(f.player,timeline,authorize?{authorizeSeek(){decisions++;return true}}:{});
    assert.equal(mapping.resolveSeek(4,state),null);
    assert.equal(decisions,0);
    await replacement;
    assert.deepEqual(f.calls,[]);
    f.destroy();
  }
});

test('mapping replacement inside a storage write keeps its independent autosave baseline',async()=>{
  const f=fixture();
  const write=f.storage.setItem;
  f.storage.setItem=(key,value)=>{
    write(key,value);
    f.storage.setItem=write;
    f.remap();
  };
  try{
    f.player.use(f.resume.plugin);
    f.update({currentTime:22,paused:false});await flush();
    assert.deepEqual(f.writes,['12','12']);
  }finally{f.destroy()}
});

test('the first observation of an unchanged mapping respects the explicit save interval',async()=>{
  const f=fixture();
  try{
    f.player.use(f.resume.plugin);
    assert.equal(await f.resume.save(),1);
    f.update({currentTime:7});await flush();
    assert.deepEqual(f.writes,['1']);
    f.remap();await flush();
    assert.deepEqual(f.writes,['1','2']);
  }finally{f.destroy()}
});

test('saving with new coordinates detaches a stalled autosave on the next notification',async()=>{
  const f=fixture(),old=deferred();
  let mapping=f.mapping(),read=old.promise;
  const session=createVideoResume(f.player,{key:'next',storage:f.storage,minPosition:1,endThreshold:0,coordinates:()=>mapping});
  try{
    f.player.use(session.plugin);
    f.reader(()=>read);await flush();
    mapping=createStitchedContentCoordinates(f.player,f.timeline);
    read={...f.state(),currentTime:7};
    assert.equal(await session.save(),2);
    read={...read,currentTime:8};
    f.emit();await flush();
    assert.deepEqual(f.writes,['2']);
    read={...read,currentTime:27};
    f.emit();await flush();
    assert.deepEqual(f.writes,['2','17']);
    old.resolve(f.state());await flush();
    assert.deepEqual(f.writes,['2','17']);
  }finally{f.destroy()}
});
