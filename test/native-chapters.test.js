
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chaptersFromCues,observeNativeChapters} from '../src/chapters.js';

function boundary(){
  const listeners=new Map();
  return {addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn)},
    removeEventListener(name,fn){listeners.get(name)?.delete(fn)},
    emit(name){for(const fn of [...(listeners.get(name)??[])])fn()},
    count(){return [...listeners.values()].reduce((sum,set)=>sum+set.size,0)}};
}
function track(language,kind='chapters'){
  return {...boundary(),kind,language,mode:'disabled',cues:null};
}
test('native cue conversion preserves exact intervals and treats cue markup as text',()=>{
  assert.deepEqual(chaptersFromCues(null).items,[]);
  assert.equal(chaptersFromCues([{startTime:0,endTime:2,text:'  Intro  '}]).at(0).title,'Intro');
  const index=chaptersFromCues([{startTime:0,endTime:2,text:'First'},{startTime:3,endTime:4,text:'<b>Second</b>',getCueAsHTML:()=>({textContent:'Second'})}]);
  assert.equal(index.at(0).title,'First');
  assert.equal(index.at(2),null);
  assert.equal(index.at(3).title,'Second');
  assert.equal(index.at(4),null);
  assert.throws(()=>chaptersFromCues([{startTime:0,endTime:3,text:'A'},{startTime:1,endTime:2,text:'B'}]),RangeError);
});
test('native track events clear stale chapters, reload cues and publish an empty list on bad data',()=>{
  const en=track('EN');
  const list=Object.assign([track(undefined)],boundary()),video={...boundary(),textTracks:list};
  const snapshots=[],errors=[];
  const off=observeNativeChapters(video,index=>snapshots.push(index.at(0)?.title),{language:'en',onError:e=>errors.push(e)});
  try{
    en.cues=[{startTime:0,endTime:4,text:'First'}];
    list.push(en);list.emit('addtrack');
    video.emit('loadstart');
    en.cues=[{startTime:0,endTime:8,text:'Second'}];
    video.emit('loadedmetadata');
    en.cues=[{startTime:0,endTime:0,text:'Invalid'}];
    video.emit('error');
    assert.deepEqual(snapshots,[undefined,'First',undefined,'Second',undefined]);
    assert.equal(errors.length,1);
    assert.ok(errors[0] instanceof RangeError);
    assert.equal(list[0].mode,'disabled');
  }finally{off()}
});

test('a synchronous cue change while enabling a track is coalesced without reattaching it',()=>{
  const en=track('en');
  const list=Object.assign([en],boundary()),video={...boundary(),textTracks:list};
  let mode='disabled',registrations=0,setting=false;
  const add=en.addEventListener;
  en.addEventListener=(...args)=>{registrations++;add(...args)};
  Object.defineProperty(en,'mode',{get:()=>mode,set(value){
    mode=value;
    if(en.cues!==null)return;
    setting=true;
    en.cues=[{startTime:0,endTime:2,text:'Start'}];
    list.emit('change');setting=false;
  }});
  const events=[];
  const off=observeNativeChapters(video,index=>events.push([setting,index.at(0)?.title]));
  try{
    assert.deepEqual(events,[[false,'Start']]);
    assert.equal(registrations,1);
  }finally{off()}
});

test('disposal during chapter track replacement cannot claim the new track',()=>{
  for(const phase of ['detach','attach']){
    const first=track('en'),next=track('fr');
    const list=Object.assign([first],boundary()),video={...boundary(),textTracks:list};
    const off=observeNativeChapters(video,()=>{});
    const target=phase==='detach'?first:next;
    const method=phase==='detach'?'removeEventListener':'addEventListener';
    const original=target[method];
    target[method]=(...args)=>{original(...args);off()};
    list.splice(0,1,next);list.emit('change');
    assert.equal(first.mode,'disabled');
    assert.equal(next.mode,'disabled',phase);
    assert.equal(list.count()+video.count()+first.count()+next.count(),0,phase);
  }
});
test('disposing while a replacement is registering cannot leave a late cue listener',()=>{
  const first=track('en'),next=track('fr');
  const list=Object.assign([first],boundary()),video={...boundary(),textTracks:list};
  const off=observeNativeChapters(video,()=>{});
  const add=next.addEventListener;
  next.addEventListener=(...args)=>{off();add(...args)};
  list.splice(0,1,next);list.emit('change');
  assert.equal(next.mode,'disabled');
  assert.equal(list.count()+video.count()+first.count()+next.count(),0);
});

test('disposal while reading a replacement mode cannot enable the track',()=>{
  const first=track('en'),next=track('en');
  const list=Object.assign([first],boundary()),video={...boundary(),textTracks:list};
  const off=observeNativeChapters(video,()=>{},{language:'en'});
  const writes=[];
  Object.defineProperty(next,'mode',{
    get(){off();return 'disabled'},
    set(value){writes.push(value)}
  });
  list.splice(0,1,next);list.emit('change');
  assert.deepEqual(writes,[]);
  assert.equal(list.count()+video.count()+first.count()+next.count(),0);
});

test('queued media events cannot republish or enable a chapter track after disposal',()=>{
  const list=Object.assign([],boundary()),video={...boundary(),textTracks:list};
  const snapshots=[],queued=new Map();
  const add=video.addEventListener;
  video.addEventListener=(name,fn)=>{queued.set(name,fn);add(name,fn)};
  const off=observeNativeChapters(video,index=>snapshots.push(index.at(0)?.title));
  const next=track('en');
  next.cues=[{startTime:0,endTime:5,text:'Intro'}];
  list.push(next);list.emit('addtrack');
  off();
  queued.get('emptied')();
  queued.get('loadedmetadata')();
  assert.deepEqual(snapshots,[undefined,'Intro']);
  assert.equal(next.mode,'disabled');
  assert.equal(list.count()+video.count()+next.count(),0);
});

test('native chapter observer loads selected language, reacts to cue and track changes and restores owned mode',()=>{
  const en=track('en'),fr=track('fr'),captions=track('en','captions');
  const list=Object.assign([en,fr,captions],boundary());
  const video={...boundary(),textTracks:list};
  const snapshots=[];
  const off=observeNativeChapters(video,index=>snapshots.push(index),{language:'FR'});
  assert.equal(fr.mode,'hidden');assert.equal(en.mode,'disabled');assert.equal(captions.mode,'disabled');
  fr.cues=[{startTime:0,endTime:5,text:'Intro'}];video.emit('load');
  assert.equal(snapshots.at(-1).at(1).title,'Intro');
  fr.cues.push({startTime:5,endTime:8,text:'Finale'});fr.emit('cuechange');
  assert.equal(snapshots.at(-1).at(5).title,'Finale');
  list.splice(1,1);list.emit('removetrack');
  assert.equal(fr.mode,'disabled');assert.equal(snapshots.at(-1).items.length,0);
  off();off();assert.equal(list.count()+video.count()+fr.count(),0);
});
test('chapter observation clears on media load and reports malformed cues without touching captions',()=>{
  const chapters=track('en'),caption=track('en','captions');
  chapters.mode='showing';caption.mode='showing';
  chapters.cues=[{startTime:0,endTime:2,text:'Old'}];
  const video={...boundary(),textTracks:Object.assign([caption,chapters],boundary())};
  const snapshots=[],errors=[];
  const off=observeNativeChapters(video,index=>snapshots.push(index),{onError:e=>errors.push(e)});
  video.emit('emptied');assert.equal(snapshots.at(-1).items.length,0);
  chapters.cues=[{startTime:0,endTime:5,text:'A'},{startTime:1,endTime:2,text:'B'}];
  video.emit('load');assert.equal(errors.length,1);assert.equal(snapshots.at(-1).items.length,0);
  off();assert.equal(chapters.mode,'showing');assert.equal(caption.mode,'showing');
});


test('chapter observation validates callbacks and gracefully reports absent native track support',()=>{
  assert.throws(()=>observeNativeChapters(null,null),TypeError);
  assert.throws(()=>observeNativeChapters(null,()=>{},{onError:null}),TypeError);
  assert.throws(()=>observeNativeChapters(null,()=>{},{language:3}),TypeError);
  for(const video of [null,{}, {textTracks:[]}]){
    const snapshots=[];
    const off=observeNativeChapters(video,index=>snapshots.push(index));
    assert.equal(snapshots.length,1);
    assert.deepEqual(snapshots[0].items,[]);
    off();
  }
});

test('native chapters prefer an enabled track, preserve external mode changes and suppress duplicate snapshots',()=>{
  const first=track('en'),second=track('fr');
  second.mode='hidden';
  first.cues=[{startTime:0,endTime:5,text:'First'}];
  second.cues=[{startTime:0,endTime:5,text:'Second'}];
  const list=Object.assign([first,second],boundary()),video={...boundary(),textTracks:list};
  const snapshots=[];
  const off=observeNativeChapters(video,index=>snapshots.push(index));
  assert.equal(snapshots[0].at(0).title,'Second');
  assert.equal(first.mode,'disabled');
  list.emit('change');second.emit('cuechange');
  assert.equal(snapshots.length,1);
  list.splice(1,1);list.emit('removetrack');
  assert.equal(first.mode,'hidden');
  assert.equal(second.mode,'hidden');
  assert.equal(snapshots[1].at(0).title,'First');
  first.mode='showing';
  off();
  assert.equal(first.mode,'showing');
  assert.equal(list.count()+video.count()+first.count()+second.count(),0);
});

test('native chapter listeners cannot prevent cleanup when an observer or its reporter throws',()=>{
  const chapters=track('en');
  chapters.cues=[{startTime:0,endTime:5,text:'First'}];
  const video={...boundary(),textTracks:Object.assign([chapters],boundary())};
  const failure=new Error('listener failure'),errors=[];
  const off=observeNativeChapters(video,()=>{throw failure},{onError(error){errors.push(error);throw Error('report failure')}});
  assert.deepEqual(errors,[failure]);
  assert.equal(chapters.mode,'hidden');
  off();
  assert.equal(chapters.mode,'disabled');
  assert.equal(video.count()+video.textTracks.count()+chapters.count(),0);
});

test('chapter observation rolls back earlier listeners on registration failure',()=>{
  const list=Object.assign([],boundary()),video={...boundary(),textTracks:list};
  const failure=new Error('registration failed');
  video.addEventListener=()=>{throw failure};
  assert.throws(()=>observeNativeChapters(video,()=>{}),error=>error===failure);
  assert.equal(list.count()+video.count(),0);
});

function sharedChapterFixture(initialMode='disabled'){
  const chapter=track('en');
  const list=Object.assign([chapter],boundary()),video={...boundary(),textTracks:list};
  let mode=initialMode,cues=[{startTime:0,endTime:5,text:'Opening'}];
  const transitions=[];
  Object.defineProperties(chapter,{
    mode:{get:()=>mode,set(value){mode=value;transitions.push(value);list.emit('change')}},
    cues:{get:()=>mode==='disabled'?null:cues}
  });
  const subscribe=()=>{
    const snapshots=[],errors=[];
    const off=observeNativeChapters(video,index=>snapshots.push(index.items.map(item=>item.title)),{onError:error=>errors.push(error)});
    return {off,snapshots,errors};
  };
  return {chapter,list,video,transitions,subscribe,
    changeCues(title){cues=[{startTime:0,endTime:5,text:title}];chapter.emit('cuechange')},
    count:()=>video.count()+list.count()+chapter.count()};
}

for(const ownerFirst of [true,false])test(`shared native chapter mode survives ${ownerFirst?'initial owner':'later observer'} disposal until the last consumer leaves`,()=>{
  const f=sharedChapterFixture(),first=f.subscribe(),second=f.subscribe();
  const [leaving,remaining]=ownerFirst?[first,second]:[second,first];
  try{
    assert.deepEqual(first.snapshots,[['Opening']]);
    assert.deepEqual(second.snapshots,[['Opening']]);
    assert.equal(f.chapter.mode,'hidden');
    leaving.off();leaving.off();
    assert.equal(f.chapter.mode,'hidden');
    assert.deepEqual(f.transitions,['hidden']);
    assert.deepEqual(remaining.snapshots,[['Opening']]);
    f.changeCues('New chapter');
    assert.deepEqual(leaving.snapshots,[['Opening']]);
    assert.deepEqual(remaining.snapshots,[['Opening'],['New chapter']]);
    remaining.off();remaining.off();
    assert.equal(f.chapter.mode,'disabled');
    assert.deepEqual(f.transitions,['hidden','disabled']);
    assert.equal(f.count(),0);
    assert.deepEqual([...first.errors,...second.errors],[]);
  }finally{first.off();second.off()}
});

for(const initialMode of ['hidden','showing'])test(`shared native chapter observers retain the host's pre-enabled ${initialMode} mode`,()=>{
  const f=sharedChapterFixture(initialMode),first=f.subscribe(),second=f.subscribe();
  first.off();second.off();
  assert.equal(f.chapter.mode,initialMode);
  assert.deepEqual(f.transitions,[]);
  assert.equal(f.count(),0);
});

test('all shared native chapter owners respect a host mode change to showing',()=>{
  const f=sharedChapterFixture(),a=f.subscribe(),b=f.subscribe();
  f.chapter.mode='showing';
  a.off();b.off();
  assert.equal(f.chapter.mode,'showing');
  assert.deepEqual(f.transitions,['hidden','showing']);
  assert.equal(f.count(),0);
});

test('a retired mode lease cannot disable a newly admitted observer after an external disable',()=>{
  const f=sharedChapterFixture(),old=f.subscribe();
  f.chapter.mode='disabled';
  const newer=f.subscribe();
  try{
    assert.equal(f.chapter.mode,'hidden');
    old.off();
    assert.equal(f.chapter.mode,'hidden');
    assert.deepEqual(newer.snapshots,[['Opening']]);
    newer.off();
    assert.equal(f.chapter.mode,'disabled');
    assert.deepEqual(f.transitions,['hidden','disabled','hidden','disabled']);
    assert.equal(f.count(),0);
  }finally{old.off();newer.off()}
});

test('a chapter observer admitted during the initial owner cleanup retains the existing hidden mode',()=>{
  const f=sharedChapterFixture(),first=f.subscribe();
  const remove=f.chapter.removeEventListener;
  let successor;
  f.chapter.removeEventListener=(...args)=>{remove(...args);successor??=f.subscribe()};
  try{
    first.off();
    assert.ok(successor);
    assert.equal(f.chapter.mode,'hidden');
    assert.deepEqual(successor.snapshots,[['Opening']]);
    f.changeCues('Successor chapter');
    assert.deepEqual(successor.snapshots,[['Opening'],['Successor chapter']]);
    successor.off();
    assert.equal(f.chapter.mode,'disabled');
    assert.equal(f.count(),0);
  }finally{first.off();successor?.off()}
});
