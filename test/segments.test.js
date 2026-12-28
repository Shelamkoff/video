import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoSeries} from '../src/series.js';
import {createVideoSegments,createSegmentSkip} from '../src/segments.js';

const intro={id:'intro',kind:'intro',start:0,end:10,label:'Skip intro'};
const recap={id:'recap',kind:'recap',start:10,end:15};
const credits={id:'credits',kind:'credits',start:90,end:100};
function fixture(withTimeline=true){
  let state={currentTime:3,duration:100,paused:false,ended:false},reader=null,timelineReader=null,ranges=[[0,100]];
  const seeks=[];
  const provider={getState:()=>reader?reader():state,subscribe:()=>()=>{},play(){},pause(){},
    loadSource(){state={currentTime:0,duration:100,paused:true,ended:false}},
    seek(value){seeks.push(value);state={...state,currentTime:value}}};
  if(withTimeline)provider.getTimeline=()=>timelineReader?timelineReader():{buffered:[],seekable:ranges};
  const player=createVideoPlayer(provider);
  return {player,seeks,update(patch){state={...state,...patch}},reader(fn){reader=fn},timeline(fn){timelineReader=fn},ranges(value){ranges=value}};
}
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
async function flush(){for(let i=0;i<32;i++)await Promise.resolve()}

test('segment index owns immutable sorted metadata and half-open lookup',()=>{
  const data=[{...credits},{...recap},{...intro}];
  const index=createVideoSegments(data);data[2].end=90;
  assert.deepEqual(index.items.map(value=>value.id),['intro','recap','credits']);
  assert.equal(index.at(0).id,'intro');assert.equal(index.at(9.999).id,'intro');
  assert.equal(index.at(10).id,'recap');assert.equal(index.at(15),null);
  assert.equal(index.at(90).label,'credits');
  for(const time of [-1,NaN,Infinity,100])assert.equal(index.at(time),null);
  assert.equal(Object.isFrozen(index.items),true);
  assert.equal(Object.isFrozen(index.at(1)),true);
  assert.equal(createVideoSegments().at(0),null);
});

test('segment validation rejects ambiguous identities and overlapping or invalid intervals',()=>{
  for(const data of [null,[null],[{...intro,id:' '}],[{...intro,kind:1}],[{...intro,label:null}],[intro,intro]])assert.throws(()=>createVideoSegments(data),TypeError);
  for(const data of [[{...intro,end:Infinity}],[{...intro,start:-1}],[{...intro,end:0}],[intro,{...recap,start:9}],[{...intro,start:NaN}]])assert.throws(()=>createVideoSegments(data),RangeError);
});

test('skip requests the exact segment endpoint, without playing or advancing',async()=>{
  const f=fixture(),skip=createSegmentSkip(f.player,createVideoSegments([intro,recap,credits]));
  assert.equal((await skip.getCandidate()).id,'intro');
  assert.equal(await skip.skip('recap'),false);
  assert.deepEqual(f.seeks,[]);
  assert.equal(await skip.skip('intro'),true);
  assert.deepEqual(f.seeks,[10]);
  assert.equal((await skip.getCandidate()).id,'recap');
  f.update({currentTime:95});
  assert.equal(await skip.skip('credits'),true);
  assert.deepEqual(f.seeks,[10,100]);
  skip.destroy();f.player.destroy();
});

test('skip refuses unavailable ranges, unknown state, live media and ad gating',async()=>{
  const f=fixture(),index=createVideoSegments([intro]);
  let blocked=false;
  const skip=createSegmentSkip(f.player,index,{blocked:()=>blocked});
  f.ranges([[0,10]]);
  assert.equal(await skip.getCandidate(),null);assert.equal(await skip.skip('intro'),false);
  f.ranges([[0,100]]);
  blocked=true;assert.equal(await skip.getCandidate(),null);
  blocked=false;
  for(const patch of [{live:true},{live:false,loading:true},{loading:false,seeking:true},{seeking:false,ended:true},{ended:false,duration:5},{duration:null},{duration:100,currentTime:null}]){
    f.update(patch);assert.equal(await skip.getCandidate(),null);assert.equal(await skip.skip('intro'),false);
  }
  assert.deepEqual(f.seeks,[]);
  skip.destroy();f.player.destroy();
});

test('source changes and disposal invalidate outstanding segment reads',async()=>{
  const f=fixture(),wait=deferred(),skip=createSegmentSkip(f.player,createVideoSegments([intro]));
  f.reader(()=>wait.promise);
  const old=skip.skip('intro');
  await f.player.loadSource({kind:'custom',src:'new'});
  f.reader(null);wait.resolve({currentTime:3,duration:100});
  assert.equal(await old,false);
  assert.equal(await skip.getCandidate(),null);
  const next=createSegmentSkip(f.player,createVideoSegments([intro]));
  const timeline=deferred();f.timeline(()=>timeline.promise);
  const reading=next.skip('intro');await flush();next.destroy();
  timeline.resolve({buffered:[],seekable:[[0,100]]});
  assert.equal(await reading,false);assert.deepEqual(f.seeks,[]);
  f.player.destroy();
});

test('a concurrent position change during timeline read prevents skipping the old candidate',async()=>{
  const f=fixture(),held=deferred(),skip=createSegmentSkip(f.player,createVideoSegments([intro,recap]));
  f.timeline(()=>held.promise);
  const first=skip.skip('intro');await flush();
  assert.equal(await skip.skip('intro'),false);assert.equal(await skip.getCandidate(),null);
  f.update({currentTime:12});
  held.resolve({buffered:[],seekable:[[0,100]]});
  assert.equal(await first,false);assert.deepEqual(f.seeks,[]);
  f.timeline(null);
  assert.equal(await skip.skip('recap'),true);assert.deepEqual(f.seeks,[15]);
  skip.destroy();f.player.destroy();
});

test('minimal seek-capable providers can skip without optional timeline support',async()=>{
  const f=fixture(false),skip=createSegmentSkip(f.player,createVideoSegments([intro]));
  assert.equal(await skip.skip('intro'),true);
  assert.deepEqual(f.seeks,[10]);
  await assert.rejects(skip.skip(''),TypeError);
  skip.destroy();f.player.destroy();
});

test('series supplies independent immutable indexes for each episode',()=>{
  const f=fixture(),input=[{...intro}];
  const series=createVideoSeries(f.player,{id:'show',seasons:[{id:'one',number:1,episodes:[
    {id:'a',number:1,source:{kind:'custom',src:'a'},segments:input},
    {id:'b',number:2,source:{kind:'custom',src:'b'}}
  ]}]},{initialItemId:'a'});
  input[0].end=50;
  assert.equal(series.getCurrentEpisode().segments.at(9).end,10);
  assert.equal(series.getState().series.seasons[0].episodes[1].segments.items.length,0);
  series.destroy();f.player.destroy();
});

test('the validated segment id and labels are captured once before indexing',()=>{
  let ids=0,kinds=0,labels=0;
  const index=createVideoSegments([intro,{
    get id(){return ++ids===1?'recap':'intro';},
    get kind(){return ++kinds===1?'recap':'';},
    get label(){return ++labels===1?'Skip recap':null;},
    start:10,end:15
  }]);
  assert.deepEqual(index.at(10),{...recap,label:'Skip recap'});
  assert.deepEqual([ids,kinds,labels],[1,1,1]);
});
