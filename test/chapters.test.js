import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoChapters,createChapterNavigation} from '../src/chapters.js';

test('chapters are sorted, copied, immutable and half-open',()=>{
  const input=[{start:10,title:'Second'},{start:0,title:'Intro'}];
  const list=createVideoChapters(input);
  input[0].title='Changed';
  assert.equal(list.at(0).title,'Intro');
  assert.equal(list.at(9.999).title,'Intro');
  assert.equal(list.at(10).title,'Second');
  assert.equal(list.at(100000).title,'Second');
  assert.equal(list.items[0].end,10);
  assert.equal(list.items[1].end,Infinity);
  assert.equal(Object.isFrozen(list.items[0]),true);
});
test('explicit ends preserve gaps and finite terminal boundaries',()=>{
  const list=createVideoChapters([{start:1,end:3,title:'Intro'},{start:5,end:7,title:'Outro'}]);
  for(const time of [0,3,4.99,7,Infinity,NaN,-1,'1'])assert.equal(list.at(time),null);
  assert.equal(list.at(5).title,'Outro');
  assert.equal(createVideoChapters().at(0),null);
});

test('normalized chapters round-trip with an open last chapter, touching intervals and gaps',()=>{
  const original=createVideoChapters([
    {start:12,title:'Finale'},{start:0,end:3,title:'Intro'},{start:5,title:'Main'}
  ]);
  const rebuilt=createVideoChapters([...original.items].reverse());
  assert.deepEqual(rebuilt.items,original.items);
  assert.equal(rebuilt.at(3),null);
  assert.equal(rebuilt.at(5).end,12);
  assert.equal(rebuilt.at(12).title,'Finale');
  assert.equal(rebuilt.at(Number.MAX_VALUE).end,Infinity);
  assert.equal(rebuilt.at(Infinity),null);
  assert.ok(Object.isFrozen(rebuilt.items));
});

test('only the last chapter in playback order can be open-ended explicitly',()=>{
  const overlapping=[{start:10,title:'Second'},{start:0,end:Infinity,title:'First'}];
  assert.throws(()=>createVideoChapters(overlapping),RangeError);
  assert.throws(()=>createChapterNavigation({capabilities:{seek:true}},{items:overlapping}),RangeError);
  for(const end of [NaN,-Infinity,0,-1,'10',null]){
    assert.throws(()=>createVideoChapters([{start:0,end,title:'Bad end'}]),RangeError);
  }
});

test('navigation snapshots each chapter end once and preserves its exclusive boundary',async()=>{
  let reads=0;
  const items=[{start:0,get end(){return ++reads===1?4:8},title:'Intro'},{start:10,end:Infinity,title:'Finale'}];
  let currentTime=4;
  const player={capabilities:{seek:true},sourceRevision:1,getState:()=>({currentTime,duration:20,live:false})};
  const navigation=createChapterNavigation(player,{items});
  try{
    assert.equal(await navigation.getCurrent(),null);
    currentTime=12;
    assert.equal((await navigation.getCurrent()).title,'Finale');
    assert.equal(reads,1);
  }finally{navigation.destroy()}
});
test('overlapping chapters, duplicates and invalid inputs reject',()=>{
  const a={start:1,title:'First'};
  assert.throws(()=>createVideoChapters([a,a]),RangeError);
  assert.throws(()=>createVideoChapters([{...a,end:4},{start:3,title:'Second'}]),RangeError);
  assert.throws(()=>createVideoChapters([{...a,end:1}]),RangeError);
  assert.throws(()=>createVideoChapters([{...a,title:{trim:()=> 'Intro'}}]),TypeError);
  for(const input of [null,{},'text',[null],[{start:NaN,title:'X'}],[{start:-1,title:'X'}],[{start:0,title:'  '}]])assert.throws(()=>createVideoChapters(input),TypeError);
});

test('chapter navigation validates the player, index and policy before any commands',async()=>{
  const index=createVideoChapters([{start:0,title:'Intro'}]);
  const player={capabilities:{seek:true}};
  for(const invalid of [null,{}, {capabilities:{seek:false}}]){
    assert.throws(()=>createChapterNavigation(invalid,index),TypeError);
  }
  assert.throws(()=>createChapterNavigation(player,null),TypeError);
  assert.throws(()=>createChapterNavigation(player,{}),TypeError);
  assert.throws(()=>createChapterNavigation(player,index,{blocked:false}),TypeError);
  assert.throws(()=>createChapterNavigation(player,index,{coordinates:true}),TypeError);
  const navigation=createChapterNavigation(player,index);
  try{
    for(const start of [-1,NaN,Infinity,'0'])await assert.rejects(navigation.seek(start),RangeError);
    assert.equal(await navigation.seek(3),false);
  }finally{navigation.destroy()}
});

test('chapter navigation only reads and seeks usable, current VOD chapters',async()=>{
  const index=createVideoChapters([{start:0,title:'Intro'},{start:10,title:'Next'}]);
  const seeks=[],base={currentTime:3,duration:20,live:false};
  let state=base,reads=0;
  const player={capabilities:{seek:true},sourceRevision:1,getState(){reads++;return state},seek:time=>seeks.push(time)};
  const nav=createChapterNavigation(player,index);
  try{
    for(const patch of [{live:true},{loading:true},{seeking:true},{ended:true},{currentTime:NaN},{duration:Infinity},{duration:0}]){
      state={...base,...patch};
      assert.equal(await nav.getCurrent(),null);
      assert.equal(await nav.seek(0),false);
    }
    state={...base,duration:10};
    assert.equal(await nav.seek(10),false);
    assert.deepEqual(seeks,[]);
    state=base;
    assert.equal(await nav.seek(10),true);
    const before=reads;
    for(const flag of ['sourceLoading','destroyed']){
      player[flag]=true;
      assert.equal(await nav.getCurrent(),null);
      assert.equal(await nav.seek(0),false);
      player[flag]=false;
    }
    player.sourceRevision++;
    assert.equal(await nav.getCurrent(),null);
    assert.equal(await nav.seek(0),false);
    assert.equal(reads,before);
    assert.deepEqual(seeks,[10]);
  }finally{nav.destroy()}
});

test('a blocked or unmapped chapter cannot fall back to raw media time',async()=>{
  const index=createVideoChapters([{start:0,title:'Intro'}]);
  const player={capabilities:{seek:true},getState(){assert.fail('unexpected media read')},seek(){assert.fail('unexpected seek')}};
  for(const policy of [{blocked:()=>true,coordinates:()=>assert.fail('unexpected mapping')},{coordinates:()=>null}]){
    const nav=createChapterNavigation(player,index,policy);
    try{
      assert.equal(await nav.getCurrent(),null);
      assert.equal(await nav.seek(0),false);
    }finally{nav.destroy()}
  }
});

test('chapter navigation rejects the content end even when media continues with a post-roll',async()=>{
  const index=createVideoChapters([{start:0,title:'Intro'},{start:10,title:'Past the end'}]);
  const player={sourceRevision:1,capabilities:{seek:true},getState:()=>({currentTime:3,duration:20})};
  const mapping={player,sourceRevision:1,project:raw=>({...raw,duration:10}),
    resolveSeek(){assert.fail('the post-roll boundary must not be submitted for a content seek')}};
  const nav=createChapterNavigation(player,index,{coordinates:()=>mapping});
  try{assert.equal(await nav.seek(10),false)}
  finally{nav.destroy()}
});

test('chapter lookup uses the same snapshot that passed validation',()=>{
  let starts=0,titles=0;
  const index=createVideoChapters([{
    get start(){return ++starts===1?2:NaN;},
    get title(){return ++titles===1?'Opening':'';}
  }]);
  assert.equal(index.at(1),null);
  assert.equal(index.at(2).title,'Opening');
  assert.deepEqual([starts,titles],[1,1]);
});
