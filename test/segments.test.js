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
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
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

function dynamicSegment({live=false,range=[[60,100]],hold='state'}={}){
  const raw={currentTime:3,duration:100,live,paused:false,ended:false};
  const started=deferred(),finished=deferred(),calls=[],seeks=[];
  let reads=0;
  const provider={
    play(){},pause(){},subscribe:()=>()=>{},
    getState(){
      calls.push('state');
      if(++reads===2&&hold==='state'){started.resolve();return finished.promise}
      return raw;
    },
    seek(value){seeks.push(value)}
  };
  if(range)provider.getTimeline=()=>{
    calls.push('timeline');
    if(hold==='range'){started.resolve();return finished.promise}
    return {buffered:[],seekable:range};
  };
  const player=createVideoPlayer(provider,{dynamicCapabilities:true});
  const skip=createSegmentSkip(player,createVideoSegments([intro]));
  return {player,provider,skip,raw,started,finished,calls,seeks,
    destroy(){skip.destroy();player.destroy()}};
}

for(const method of ['getCandidate','skip']){
  test('raw segment '+method+' discards a withdrawn range only for confirmed VOD',async()=>{
    for(const live of [false,null]){
      const f=dynamicSegment({live,range:live===false?[[60,100]]:[[0,100]]});
      try{
        const pending=f.skip[method]('intro');
        assert.equal(await Promise.race([f.started.promise.then(()=>true),pending.then(()=>false)]),true);
        delete f.provider.getTimeline;
        f.finished.resolve(f.raw);
        const result=await pending;
        assert.equal(method==='getCandidate'?result?.id??null:result,live===false?(method==='getCandidate'?'intro':true):(method==='getCandidate'?null:false));
        assert.deepEqual(f.seeks,live===false&&method==='skip'?[10]:[]);
        assert.deepEqual(f.calls,['state','timeline','state']);
      }finally{f.destroy()}
    }
  });

  test('raw segment '+method+' requalifies a newly available range before authorization',async()=>{
    for(const allowed of [false,true]){
      const f=dynamicSegment({range:null});
      try{
        const pending=f.skip[method]('intro');
        assert.equal(await Promise.race([f.started.promise.then(()=>true),pending.then(()=>false)]),true);
        f.provider.getTimeline=()=>{f.calls.push('timeline');return {buffered:[],seekable:allowed?[[0,100]]:[[60,100]]}};
        f.finished.resolve(f.raw);
        const result=await pending;
        assert.equal(method==='getCandidate'?result?.id??null:result,allowed?(method==='getCandidate'?'intro':true):(method==='getCandidate'?null:false));
        assert.deepEqual(f.seeks,allowed&&method==='skip'?[10]:[]);
        assert.deepEqual(f.calls,['state','state','timeline','state']);
      }finally{f.destroy()}
    }
  });
}

test('retired raw segment range errors do not own the result but current range errors propagate',async()=>{
  for(const retire of [false,true]){
    const f=dynamicSegment({hold:'range'}),failure=Error('range observation failed');
    try{
      f.provider.getTimeline=()=>{f.calls.push('timeline');f.started.resolve();return f.finished.promise};
      const pending=f.skip.skip('intro');
      assert.equal(await Promise.race([f.started.promise.then(()=>true),pending.then(()=>false)]),true);
      if(retire)delete f.provider.getTimeline;
      f.finished.reject(failure);
      if(retire)assert.equal(await pending,true);
      else await assert.rejects(pending,error=>error===failure);
      assert.deepEqual(f.seeks,retire?[10]:[]);
    }finally{f.destroy()}
  }
});

test('a range capability admitted by the host gate cannot authorize an unchecked raw segment seek',async()=>{
  for(const allowed of [false,true]){
    const raw={currentTime:3,duration:100,live:false,paused:false};
    const seeks=[],calls=[];
    let inspected=false,admitted=false;
    const provider={
      getState(){calls.push('state');return raw},
      subscribe:()=>()=>{},play(){},pause(){},seek:value=>seeks.push(value),
      get getTimeline(){
        inspected=true;
        return admitted?()=>{calls.push('timeline');return {buffered:[],seekable:allowed?[[0,100]]:[[60,100]]}}:undefined;
      }
    };
    const player=createVideoPlayer(provider,{dynamicCapabilities:true});
    const skip=createSegmentSkip(player,createVideoSegments([intro]),{blocked(){if(inspected)admitted=true;return false}});
    inspected=false;
    try{
      assert.equal(await skip.skip('intro'),allowed);
      assert.deepEqual(seeks,allowed?[10]:[]);
      assert.equal(admitted,true);
      assert.equal(calls.filter(call=>call==='timeline').length,1);
    }finally{skip.destroy();player.destroy()}
  }
});
