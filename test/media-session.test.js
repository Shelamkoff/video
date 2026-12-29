import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoMediaSession} from '../src/media-session.js';

function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function flush(){for(let i=0;i<80;i++)await Promise.resolve()}
function platform(unsupported=[]){
  const handlers=new Map(),history=[],position=[],metadataWrites=[],playbackWrites=[];
  let metadata=null,playback='none';
  const session={
    get metadata(){return metadata},set metadata(value){metadata=value;metadataWrites.push(value)},
    get playbackState(){return playback},set playbackState(value){playback=value;playbackWrites.push(value)},
    setActionHandler(name,fn){
      if(unsupported.includes(name))throw Object.assign(Error('unsupported'),{name:'NotSupportedError'});
      history.push([name,fn]);if(fn===null)handlers.delete(name);else handlers.set(name,fn);
    },
    setPositionState(value){position.push(value??null)}
  };
  return {session,handlers,history,position,metadataWrites,playbackWrites,
    action(name,details={}){handlers.get(name)?.(details)}};
}
function fixture({timeline=true,seek=true}={}){
  let state={currentTime:20,duration:100,paused:true,ended:false,playbackRate:1,live:false},reader=null,ranges=[[0,100]],rangeReader=null;
  const calls=[],listeners=new Set();
  const emit=()=>{for(const fn of [...listeners])fn()};
  const provider={getState:()=>reader?reader():state,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    play(){calls.push('play');state={...state,paused:false};emit()},pause(){calls.push('pause');state={...state,paused:true};emit()},
    loadSource(request){calls.push('load:'+request.src);state={...state,currentTime:0,paused:true};emit()}};
  if(seek)provider.seek=value=>{calls.push(['seek',value]);state={...state,currentTime:value};emit()};
  if(timeline)provider.getTimeline=()=>rangeReader?rangeReader():{buffered:[],seekable:ranges};
  const player=createVideoPlayer(provider);
  return {player,calls,listeners,emit,update(patch){state={...state,...patch};emit()},reader(fn){reader=fn;emit()},ranges(value){ranges=value;emit()},rangeReader(fn){rangeReader=fn}};
}
const source=src=>({kind:'native',src});
function bridge(f,p,options={}){
  return createVideoMediaSession(f.player,{session:p.session,createMetadata:value=>value,...options});
}

test('metadata, playback and position are published only for the current observation',async()=>{
  const f=fixture(),p=platform(),controller=bridge(f,p);
  const input={title:'Episode',artist:'Studio',artwork:[{src:'/poster.jpg',sizes:'640x360'}]};
  controller.setMetadata(input);input.title='changed';input.artwork[0].src='/wrong.jpg';
  assert.equal(p.session.metadata,null);
  const off=f.player.use(controller.plugin);await flush();
  assert.equal(p.session.metadata.title,'Episode');assert.equal(p.session.metadata.artwork[0].src,'/poster.jpg');
  assert.equal(p.session.playbackState,'paused');
  assert.deepEqual(p.position.at(-1),{duration:100,position:20,playbackRate:1});
  const writes=p.position.length;f.emit();await flush();assert.equal(p.position.length,writes);
  await f.player.play();f.update({currentTime:30,playbackRate:1.5});await flush();
  assert.equal(p.session.playbackState,'playing');assert.deepEqual(p.position.at(-1),{duration:100,position:30,playbackRate:1.5});
  f.update({live:true,duration:100});await flush();assert.equal(p.position.at(-1),null);
  f.update({duration:Infinity});await flush();assert.equal(p.position.at(-1),null);
  f.update({loading:true});await flush();assert.equal(p.session.playbackState,'none');
  off();assert.equal(p.handlers.size,0);assert.equal(p.session.metadata,null);assert.equal(p.session.playbackState,'none');
  assert.equal(f.listeners.size,0);assert.throws(()=>controller.setMetadata(null),/disposed/);
  f.player.destroy();
});

test('metadata follows logical content identity rather than a transport reload',async()=>{
  const f=fixture(),p=platform(),controller=bridge(f,p);
  await f.player.loadSource(source('a'));
  controller.setMetadata({title:'Episode A'});f.player.use(controller.plugin);await flush();
  await f.player.reloadSource();await flush();assert.equal(p.session.metadata.title,'Episode A');
  await f.player.loadSource(source('b'));await flush();assert.equal(p.session.metadata,null);
  controller.setMetadata({title:'Episode B'});assert.equal(p.session.metadata.title,'Episode B');
  controller.setMetadata(null);assert.equal(p.session.metadata,null);
  f.player.destroy();
});

test('system controls use explicit host commands and independently route ad skip',async()=>{
  const f=fixture(),p=platform(),calls=[];let blocked=false;
  const controller=bridge(f,p,{blocked:()=>blocked,onPlay:async()=>{calls.push('host-play');await f.player.play()},
    onNext:()=>{calls.push('next')},onPrevious:()=>{calls.push('previous')},onStop:()=>{calls.push('stop')},onSkipAd:()=>{calls.push('skip-ad')}});
  f.player.use(controller.plugin);await flush();
  p.action('play');await flush();assert.deepEqual(calls,['host-play']);assert.deepEqual(f.calls,['play']);
  blocked=true;controller.refresh();await flush();
  assert.equal(p.session.playbackState,'none');assert.equal(p.position.at(-1),null);
  for(const name of ['play','pause','nexttrack','previoustrack','stop','seekto'])p.action(name,{seekTime:25});
  p.action('skipad');await flush();assert.deepEqual(calls,['host-play','skip-ad']);assert.deepEqual(f.calls,['play']);
  blocked=false;controller.refresh();
  for(const name of ['nexttrack','previoustrack','stop','pause']){p.action(name);await flush()}
  assert.deepEqual(calls,['host-play','skip-ad','next','previous','stop']);assert.deepEqual(f.calls,['play','pause']);
  f.player.destroy();
});

test('seek clamps outside bounds, rejects gaps and invalid details, and uses the latest position',async()=>{
  const f=fixture(),p=platform(),controller=bridge(f,p,{seekOffset:5});
  f.player.use(controller.plugin);await flush();
  p.action('seekforward');await flush();p.action('seekbackward',{seekOffset:3});await flush();
  assert.deepEqual(f.calls,[['seek',25],['seek',22]]);
  f.ranges([[10,30],[50,80]]);
  p.action('seekto',{seekTime:40});await flush();
  p.action('seekto',{seekTime:200});await flush();
  p.action('seekbackward',{seekOffset:100});await flush();
  p.action('seekto',{seekTime:-1});await flush();p.action('seekto',{});await flush();
  assert.deepEqual(f.calls,[['seek',25],['seek',22],['seek',80],['seek',10]]);
  f.ranges([]);p.action('seekto',{seekTime:15});await flush();assert.equal(f.calls.length,4);
  f.player.destroy();
});

test('minimal and live providers expose only meaningful seek behavior',async()=>{
  for(const seek of [true,false]){
    const f=fixture({timeline:false,seek}),p=platform(),controller=bridge(f,p);
    f.player.use(controller.plugin);await flush();
    p.action('seekto',{seekTime:150});await flush();
    assert.deepEqual(f.calls,seek?[['seek',100]]:[]);
    f.update({duration:Infinity,live:true});await flush();p.action('seekto',{seekTime:40});await flush();
    assert.deepEqual(f.calls,seek?[['seek',100]]:[]);
    f.player.destroy();
  }
});

for(const timeline of [false,true]){
  test('system position and seek handling require positive confirmed VOD: timeline='+timeline,async()=>{
    const f=fixture({timeline}),p=platform(),controller=bridge(f,p);
    f.update({live:null});f.player.use(controller.plugin);await flush();
    try{
      assert.equal(p.position.at(-1),null);
      for(const name of ['seekto','seekforward','seekbackward']){p.action(name,{seekTime:25});await flush()}
      assert.deepEqual(f.calls,[]);

      f.update({live:false});await flush();
      assert.deepEqual(p.position.at(-1),{duration:100,position:20,playbackRate:1});
      p.action('seekto',{seekTime:150});await flush();
      assert.deepEqual(f.calls,[['seek',100]]);

      f.update({live:true,currentTime:40});await flush();
      assert.equal(p.position.at(-1),null);
      p.action('seekforward');await flush();
      assert.deepEqual(f.calls,[['seek',100]]);
      f.update({live:null});await flush();
      assert.equal(p.position.at(-1),null);
      p.action('seekto',{seekTime:30});await flush();
      assert.deepEqual(f.calls,[['seek',100]]);

      f.update({live:false});await flush();
      assert.deepEqual(p.position.at(-1),{duration:100,position:40,playbackRate:1});
      p.action('seekbackward',{seekOffset:5});await flush();
      assert.deepEqual(f.calls,[['seek',100],['seek',35]]);
      f.update({live:false,duration:0});await flush();
      assert.equal(p.position.at(-1),null);
      p.action('seekto',{seekTime:4});await flush();
      assert.deepEqual(f.calls,[['seek',100],['seek',35]]);
    }finally{f.player.destroy()}
  });
}

test('system seek cannot outlive confirmed VOD classification during a timeline read',async()=>{
  const f=fixture(),p=platform(),hold=deferred(),controller=bridge(f,p);
  f.update({live:false});f.player.use(controller.plugin);await flush();
  try{
    f.rangeReader(()=>hold.promise);
    p.action('seekto',{seekTime:75});await flush();
    f.update({live:null});await flush();
    assert.equal(p.position.at(-1),null);
    hold.resolve({buffered:[],seekable:[[0,100]]});await flush();
    assert.deepEqual(f.calls,[]);
  }finally{hold.resolve({buffered:[],seekable:[]});f.player.destroy()}
});

test('old reads and asynchronous seek decisions cannot mutate a new source',async()=>{
  const f=fixture(),p=platform(),controller=bridge(f,p);
  f.player.use(controller.plugin);await flush();
  const held=deferred();f.rangeReader(()=>held.promise);
  p.action('seekto',{seekTime:60});await flush();
  await f.player.loadSource(source('b'));
  f.rangeReader(null);held.resolve({buffered:[],seekable:[[0,100]]});await flush();
  assert.deepEqual(f.calls,['load:b']);
  const old=deferred();f.reader(()=>old.promise);
  await f.player.loadSource(source('c'));f.reader(null);await flush();
  old.resolve({duration:999,currentTime:998,playbackRate:1,paused:false});await flush();
  assert.equal(p.position.at(-1)?.duration,100);assert.equal(p.session.playbackState,'paused');
  p.action('seekto',{seekTime:10});await flush();assert.deepEqual(f.calls,['load:b','load:c',['seek',10]]);
  f.player.destroy();
});

test('pending host commands are coalesced and invalidated on source changes and teardown',async()=>{
  const f=fixture(),p=platform(),held=deferred(),contexts=[],errors=[];
  const controller=bridge(f,p,{onPlay(context){contexts.push(context);return held.promise},onError:error=>errors.push(error)});
  f.player.use(controller.plugin);
  p.action('play');p.action('play');await flush();assert.equal(contexts.length,1);
  const obsolete=p.handlers.get('play');
  await f.player.loadSource(source('next'));assert.equal(contexts[0].signal.aborted,true);
  p.action('play');await flush();assert.equal(contexts.length,2);
  f.player.destroy();assert.equal(contexts[1].signal.aborted,true);
  obsolete({});held.reject(Error('obsolete callback'));await flush();
  assert.equal(contexts.length,2);assert.deepEqual(errors,[]);
});

for(const outcome of ['success','failure']){
  test('gate changes detach pending seek reads even when the gate reopens: '+outcome,async()=>{
    const f=fixture(),p=platform(),held=deferred(),errors=[];
    let blocked=false;
    const controller=bridge(f,p,{blocked:()=>blocked,onError:error=>errors.push(error)});
    f.player.use(controller.plugin);await flush();
    try{
      f.rangeReader(()=>held.promise);p.action('seekto',{seekTime:90});await flush();
      blocked=true;controller.refresh();blocked=false;controller.refresh();
      if(outcome==='success')held.resolve({buffered:[],seekable:[[0,100]]});
      else held.reject(Error('obsolete timeline'));
      await flush();
      assert.deepEqual(errors,[]);
      assert.deepEqual(f.calls,[]);
      f.rangeReader(null);p.action('seekto',{seekTime:30});await flush();
      assert.deepEqual(f.calls,[['seek',30]]);
    }finally{f.player.destroy()}
  });
}

test('a session has one owner; unsupported actions and unsupported browser do not affect playback',async()=>{
  const f=fixture(),other=fixture(),p=platform(['seekto','seekforward']);
  const first=bridge(f,p),second=bridge(other,p);
  f.player.use(first.plugin);await flush();
  assert.ok(first.getRegisteredActions().includes('play'));assert.equal(first.getRegisteredActions().includes('seekto'),false);
  assert.throws(()=>other.player.use(second.plugin),/already has an owner/);
  f.player.destroy();
  other.player.use(second.plugin);p.action('play');await flush();assert.deepEqual(other.calls,['play']);
  other.player.destroy();
  const minimal=fixture(),unsupported=createVideoMediaSession(minimal.player,{session:null});
  assert.equal(unsupported.supported,false);unsupported.setMetadata({title:'No browser'});
  const off=minimal.player.use(unsupported.plugin);assert.equal(minimal.listeners.size,0);
  unsupported.refresh();off();minimal.player.destroy();
});

test('configuration and metadata validate; observer errors do not escape browser callbacks',async()=>{
  const f=fixture(),p=platform(),errors=[];
  assert.throws(()=>createVideoMediaSession(null),TypeError);
  assert.throws(()=>createVideoMediaSession(f.player,{session:{}}),TypeError);
  assert.throws(()=>bridge(f,p,{seekOffset:0}),RangeError);
  assert.throws(()=>bridge(f,p,{onNext:null}),TypeError);
  assert.throws(()=>bridge(f,p,{createMetadata:1}),TypeError);
  const controller=bridge(f,p,{onPlay:()=>{throw Error('play failed')},onError:error=>{errors.push(error);throw Error('report failed')}});
  for(const input of [[],{title:1},{artwork:null},{artwork:[{src:''}]},{artwork:[{src:'/a',sizes:2}]}])assert.throws(()=>controller.setMetadata(input),TypeError);
  f.player.use(controller.plugin);p.action('play');await flush();
  assert.equal(errors[0].message,'play failed');f.player.destroy();
});

test('partial platform registration and cleanup failures are isolated; all owned handlers are removed',async()=>{
  const f=fixture(),p=platform(),errors=[];
  const set=p.session.setActionHandler;
  p.session.setActionHandler=(name,fn)=>{
    if(name==='seekforward'&&fn)throw Error('registration failed');
    set(name,fn);
    if(name==='play'&&fn===null)throw Error('removal failed');
  };
  const controller=bridge(f,p,{onError:error=>errors.push(error)});
  const off=f.player.use(controller.plugin);await flush();
  assert.equal(errors[0].message,'registration failed');
  assert.throws(off,AggregateError);assert.equal(p.handlers.size,0);
  assert.equal(p.session.metadata,null);assert.equal(f.listeners.size,0);
  f.player.destroy();
});


test('seekable ranges are intersected with confirmed VOD duration and live system seeks are inert',async()=>{
  const f=fixture(),p=platform(),controller=bridge(f,p);
  f.player.use(controller.plugin);await flush();
  f.ranges([[0,150]]);
  p.action('seekto',{seekTime:130});await flush();
  assert.deepEqual(f.calls,[['seek',100]]);
  f.update({duration:5});f.ranges([[10,30]]);
  p.action('seekto',{seekTime:20});await flush();
  assert.equal(f.calls.length,1);
  f.update({live:true,duration:Infinity,currentTime:60});f.ranges([[50,90]]);
  p.action('seekforward',{seekOffset:100});await flush();
  assert.deepEqual(f.calls,[['seek',100]]);
  assert.equal(p.position.at(-1),null);
  f.player.destroy();
});

test('the explicit ad skip command can proceed during a pending host play command',async()=>{
  const f=fixture(),p=platform(),hold=deferred(),calls=[];
  let blocked=false;
  const controller=bridge(f,p,{
    blocked:()=>blocked,
    onPlay(){calls.push('host-play');blocked=true;controller.refresh();return hold.promise},
    onSkipAd(){calls.push('host-skip');blocked=false;controller.refresh();hold.resolve()}
  });
  f.player.use(controller.plugin);await flush();
  p.action('play');await flush();p.action('nexttrack');p.action('seekto',{seekTime:90});
  p.action('skipad');await flush();
  assert.deepEqual(calls,['host-play','host-skip']);assert.deepEqual(f.calls,[]);
  p.action('seekto',{seekTime:50});await flush();assert.deepEqual(f.calls,[['seek',50]]);
  f.player.destroy();
});

test('dynamic provider capabilities are checked at each action rather than at installation',async()=>{
  const calls=[];
  const provider={getState:()=>({currentTime:3,duration:10,paused:true,ended:false,playbackRate:1,live:false}),
    subscribe:()=>()=>{},play(){},pause(){}};
  const player=createVideoPlayer(provider,{dynamicCapabilities:true});
  const p=platform(),controller=createVideoMediaSession(player,{session:p.session,createMetadata:value=>value});
  player.use(controller.plugin);await flush();
  p.action('seekto',{seekTime:4});await flush();assert.deepEqual(calls,[]);
  provider.seek=value=>calls.push(value);
  p.action('seekto',{seekTime:4});await flush();assert.deepEqual(calls,[4]);
  delete provider.seek;
  p.action('seekforward');await flush();assert.deepEqual(calls,[4]);
  player.destroy();
});

for(const scenario of [
  {name:'available range',expected:[30]},
  {name:'no timeline capability',noTimeline:true,expected:[80]},
  {name:'capability removed while range is pending',removeTimeline:'range',expected:[80]},
  {name:'capability removed while state is rechecked',removeTimeline:'state',expected:[80]},
  {name:'retired empty range',removeTimeline:'range',ranges:[],expected:[80]},
  {name:'available empty range',ranges:[],expected:[]},
  {name:'retired failed range',removeTimeline:'range',failure:true,expected:[80]},
  {name:'current failed range',failure:true,expected:[],expectedError:true},
  {name:'seek capability removed',removeSeek:true,expected:[]},
  {name:'VOD classification lost',removeTimeline:'range',live:null,expected:[]},
  {name:'relative seek uses refreshed position without retired range',removeTimeline:'state',relative:true,expected:[45]}
]){
  test('system seek follows current timeline capability: '+scenario.name,async()=>{
    const p=platform(),range=deferred(),fresh=deferred(),calls=[],errors=[];
    const initial={currentTime:20,duration:100,paused:true,ended:false,playbackRate:1,live:false};
    const updated={...initial,currentTime:35,...('live' in scenario?{live:scenario.live}:{})};
    let rangeReads=0,stateReads=0,delayingState=false;
    const provider={
      getState(){if(delayingState){stateReads++;return fresh.promise}return initial},
      subscribe:()=>()=>{},play(){},pause(){},seek:value=>calls.push(value)
    };
    if(!scenario.noTimeline)provider.getTimeline=()=>{rangeReads++;return range.promise};
    const player=createVideoPlayer(provider,{dynamicCapabilities:true});
    const controller=createVideoMediaSession(player,{session:p.session,onError:error=>errors.push(error)});
    player.use(controller.plugin);await flush();
    const failure=Error('range unavailable');
    try{
      p.action(scenario.relative?'seekforward':'seekto',scenario.relative?{seekOffset:10}:{seekTime:80});
      await flush();
      assert.equal(rangeReads,scenario.noTimeline?0:1);
      if(!scenario.noTimeline){
        delayingState=true;
        if(scenario.removeTimeline==='range')delete provider.getTimeline;
        if(scenario.removeSeek)delete provider.seek;
        if(scenario.failure)range.reject(failure);
        else range.resolve({buffered:[],seekable:scenario.ranges??[[10,30]]});
        await flush();
        if(scenario.removeTimeline==='state'){
          assert.ok(stateReads>0,'the post-range state read must be pending');
          delete provider.getTimeline;
        }
        fresh.resolve(updated);
        await flush();
      }
      assert.deepEqual(calls,scenario.expected);
      assert.deepEqual(errors,scenario.expectedError?[failure]:[]);
      if(scenario.removeTimeline){
        // A later available timeline again constrains a new system action.
        provider.getTimeline=()=>({buffered:[],seekable:[[10,30]]});
        delayingState=false;
        p.action('seekto',{seekTime:80});await flush();
        assert.deepEqual(calls,[...scenario.expected,30]);
      }
    }finally{
      range.resolve({buffered:[],seekable:[]});fresh.resolve(initial);player.destroy();
    }
  });
}

test('partial API support does not manufacture metadata or repeatedly call unsupported position state',async()=>{
  const f=fixture(),p=platform();let count=0;
  p.session.metadata={title:'Old'};
  p.session.setPositionState=()=>{count++;throw Object.assign(Error('unsupported'),{name:'NotSupportedError'})};
  const controller=bridge(f,p,{createMetadata:null});
  controller.setMetadata({title:'Not available'});
  f.player.use(controller.plugin);await flush();
  assert.equal(p.session.metadata,null);assert.equal(count,1);
  f.update({currentTime:22});await flush();assert.equal(count,1);
  f.player.destroy();assert.equal(p.handlers.size,0);
  const other=fixture(),handlers=new Map();
  const minimal={setActionHandler(name,fn){if(fn)handlers.set(name,fn);else handlers.delete(name)}};
  const simple=createVideoMediaSession(other.player,{session:minimal});
  other.player.use(simple.plugin);await flush();
  handlers.get('play')({});await flush();assert.deepEqual(other.calls,['play']);
  other.player.destroy();assert.equal(handlers.size,0);
});

test('metadata factory cannot publish a stale value after a nested update, source switch or removal',async()=>{
  for(const action of ['update','source','remove']){
    const f=fixture(),p=platform();
    let armed=false,triggered=false,off,replacement;
    const controller=bridge(f,p,{createMetadata(value){
      if(armed&&!triggered){
        triggered=true;
        if(action==='update')controller.setMetadata({title:'Replacement'});
        else if(action==='source')replacement=f.player.loadSource(source('b'));
        else off();
      }
      return value;
    }});
    off=f.player.use(controller.plugin);await flush();
    controller.setMetadata({title:'Initial'});
    assert.equal(p.session.metadata.title,'Initial');
    const before=p.metadataWrites.length;
    armed=true;
    controller.setMetadata({title:'Obsolete'});
    if(replacement)await replacement;
    await flush();
    assert.equal(triggered,true);
    assert.deepEqual(p.metadataWrites.slice(before).map(value=>value?.title??null),
      action==='update'?['Replacement']:[null]);
    assert.equal(p.session.metadata?.title??null,action==='update'?'Replacement':null);
    if(action==='remove'){
      assert.equal(p.handlers.size,0);
      assert.equal(f.listeners.size,0);
    }
    f.player.destroy();
  }
});

test('partially registered system actions are rolled back without disabling successful actions',async()=>{
  for(const failsRollback of [false,true]){
    const f=fixture(),p=platform(),errors=[];
    const register=p.session.setActionHandler;
    const failure=Error('partial registration failed'),cleanup=Error('rollback failed');
    let retained,removalAttempts=0;
    p.session.setActionHandler=(name,fn)=>{
      if(name==='seekforward'){
        if(fn!==null){
          register(name,fn);retained=fn;throw failure;
        }
        removalAttempts++;
        if(failsRollback&&removalAttempts===1)throw cleanup;
      }
      register(name,fn);
    };
    const controller=bridge(f,p,{onError:error=>errors.push(error)});
    const off=f.player.use(controller.plugin);await flush();
    assert.equal(controller.getRegisteredActions().includes('seekforward'),false);
    assert.equal(controller.getRegisteredActions().includes('play'),true);
    assert.equal(removalAttempts,1);
    assert.equal(p.handlers.has('seekforward'),failsRollback);
    assert.equal(errors.length,1);
    if(failsRollback){
      assert.ok(errors[0] instanceof AggregateError);
      assert.deepEqual(errors[0].errors,[failure,cleanup]);
    }else assert.equal(errors[0],failure);
    retained({seekOffset:10});p.action('seekforward',{seekOffset:10});await flush();
    assert.deepEqual(f.calls,[]);
    p.action('play');await flush();assert.deepEqual(f.calls,['play']);
    off();
    assert.equal(removalAttempts,failsRollback?2:1);
    assert.equal(p.handlers.size,0);assert.equal(f.listeners.size,0);
    retained({seekOffset:10});await flush();assert.deepEqual(f.calls,['play']);
    f.player.destroy();
  }
});

test('system play cannot invoke host playback after a gate invalidates its action',async()=>{
  for(const action of ['source','remove']){
    const f=fixture(),p=platform(),calls=[];
    let armed=false,checks=0,off,replacement;
    const controller=bridge(f,p,{
      blocked(){
        if(armed&&++checks===2){
          if(action==='source')replacement=f.player.loadSource(source('b'));
          else off();
        }
        return false;
      },
      onPlay(){calls.push('host-play')}
    });
    off=f.player.use(controller.plugin);await flush();
    armed=true;p.action('play');
    if(replacement)await replacement;
    await flush();
    assert.ok(checks>=2);
    assert.deepEqual(calls,[]);
    assert.deepEqual(f.calls,action==='source'?['load:b']:[]);
    if(action==='remove'){
      assert.equal(p.handlers.size,0);assert.equal(f.listeners.size,0);
    }
    f.player.destroy();
  }
});

test('content actions reserved before a gate closes and reopens cannot reach host commands',async()=>{
  for(const name of ['play','pause','nexttrack','previoustrack','stop']){
    const f=fixture(),p=platform(),calls=[];
    let armed=false,checks=0,blocked=false,crossed=false;
    const controller=bridge(f,p,{
      blocked(){
        if(armed&&++checks===2){
          // The policy changes after admission but before the host command.
          // Reentrant refresh observes both transitions on the same source.
          armed=false;crossed=true;blocked=true;controller.refresh();
          blocked=false;controller.refresh();
        }
        return blocked;
      },
      onPlay:()=>calls.push('play'),onPause:()=>calls.push('pause'),
      onNext:()=>calls.push('nexttrack'),onPrevious:()=>calls.push('previoustrack'),
      onStop:()=>calls.push('stop')
    });
    f.player.use(controller.plugin);await flush();
    try{
      const revision=f.player.sourceRevision;
      armed=true;p.action(name);await flush();
      assert.equal(crossed,true,'the gate must close and reopen during admission');
      assert.equal(f.player.sourceRevision,revision);
      assert.deepEqual(calls,[],'the obsolete content action cannot cross the new gate epoch');

      p.action(name);await flush();
      assert.deepEqual(calls,[name],'a newly admitted command remains available');
    }finally{f.player.destroy()}
  }
});

test('system seek rechecks ownership after the final host gate',async()=>{
  const f=fixture(),p=platform();let armed=false,off,removed=false;
  const controller=bridge(f,p,{blocked(){
    if(armed&&!removed){removed=true;off()}
    return false;
  }});
  off=f.player.use(controller.plugin);await flush();
  p.action('seekto',{get seekTime(){armed=true;return 75}});
  await flush();
  assert.equal(removed,true);
  assert.deepEqual(f.calls,[]);
  assert.equal(p.handlers.size,0);assert.equal(f.listeners.size,0);
  assert.equal(f.player.destroyed,false);
  f.player.destroy();
});

test('a gate-triggered source switch cannot publish a playback observation for the old source',async()=>{
  const f=fixture(),p=platform();
  let armed=false,triggered=false,replacement;
  const controller=bridge(f,p,{blocked(){
    if(armed&&!triggered){
      triggered=true;
      replacement=f.player.loadSource(source('b'));
    }
    return false;
  }});
  f.player.use(controller.plugin);await flush();
  const before=p.playbackWrites.length;
  f.reader(()=>{
    if(triggered)return {currentTime:0,duration:100,paused:true,ended:false,playbackRate:1,live:false};
    armed=true;return {currentTime:42,duration:100,paused:false,ended:false,playbackRate:1,live:false};
  });
  await flush();await replacement;await flush();
  assert.equal(triggered,true);
  assert.equal(p.session.playbackState,'paused');
  assert.deepEqual(p.position.at(-1),{duration:100,position:0,playbackRate:1});
  assert.equal(p.playbackWrites.slice(before).includes('playing'),false);
  assert.equal(p.position.some(value=>value?.position===42),false);
  f.player.destroy();
});

test('a failed position publication can be retried on the next equivalent observation',async()=>{
  const f=fixture(),p=platform(),errors=[];
  const controller=bridge(f,p,{onError:error=>errors.push(error)});
  f.player.use(controller.plugin);await flush();
  const publish=p.session.setPositionState.bind(p.session);
  const failure=Error('temporary platform failure');
  let fail=true;
  p.session.setPositionState=value=>{
    if(fail){fail=false;throw failure}
    publish(value);
  };
  try{
    f.update({currentTime:42});await flush();
    assert.deepEqual(errors,[failure]);
    assert.deepEqual(p.position.at(-1),{duration:100,position:20,playbackRate:1});
    controller.refresh();await flush();
    assert.deepEqual(p.position.at(-1),{duration:100,position:42,playbackRate:1});
    const writes=p.position.length;
    controller.refresh();await flush();
    assert.equal(p.position.length,writes);
  }finally{f.player.destroy()}
});

test('a failed position clear is retried while the content gate remains blocked',async()=>{
  const f=fixture(),p=platform(),errors=[];let blocked=false;
  const controller=bridge(f,p,{blocked:()=>blocked,onError:error=>errors.push(error)});
  f.player.use(controller.plugin);await flush();
  const publish=p.session.setPositionState.bind(p.session);
  const failure=Error('temporary clear failure');
  let fail=true;
  p.session.setPositionState=value=>{
    if(value===undefined&&fail){fail=false;throw failure}
    publish(value);
  };
  try{
    blocked=true;controller.refresh();await flush();
    assert.deepEqual(errors,[failure]);
    controller.refresh();await flush();
    assert.equal(p.position.at(-1),null);
    const writes=p.position.length;
    controller.refresh();await flush();
    assert.equal(p.position.length,writes);
  }finally{f.player.destroy()}
});

test('media session retries metadata after the browser rejects a publication',async()=>{
  const f=fixture(),p=platform(),errors=[];
  const controller=bridge(f,p,{onError:error=>errors.push(error)});
  f.player.use(controller.plugin);await flush();
  const property=Object.getOwnPropertyDescriptor(p.session,'metadata');
  const failure=Error('temporary metadata publication failure');
  let fail=true;
  Object.defineProperty(p.session,'metadata',{...property,set(value){
    if(fail){fail=false;throw failure}
    property.set.call(this,value);
  }});
  try{
    controller.setMetadata({title:'Episode B'});
    assert.deepEqual(errors,[failure]);
    assert.equal(p.session.metadata,null);
    controller.refresh();await flush();
    assert.equal(p.session.metadata?.title,'Episode B');
    const writes=p.metadataWrites.length;
    controller.refresh();await flush();
    assert.equal(p.metadataWrites.length,writes);
  }finally{f.player.destroy()}
});

test('media session retries metadata construction after a transient factory error',async()=>{
  const f=fixture(),p=platform(),errors=[];
  const failure=Error('temporary metadata factory failure');
  let fail=true;
  const controller=bridge(f,p,{createMetadata(value){
    if(fail){fail=false;throw failure}
    return value;
  },onError:error=>errors.push(error)});
  f.player.use(controller.plugin);await flush();
  try{
    controller.setMetadata({title:'Episode A'});
    assert.deepEqual(errors,[failure]);
    assert.equal(p.session.metadata,null);
    f.emit();await flush();
    assert.equal(p.session.metadata?.title,'Episode A');
  }finally{f.player.destroy()}
});

test('a failed metadata publication does not invalidate a successful replacement from its error observer',async()=>{
  const f=fixture(),p=platform(),errors=[];
  const property=Object.getOwnPropertyDescriptor(p.session,'metadata');
  const failure=Error('old metadata publication failed');
  const controller=bridge(f,p,{onError(error){
    errors.push(error);
    controller.setMetadata({title:'Replacement'});
  }});
  f.player.use(controller.plugin);await flush();
  Object.defineProperty(p.session,'metadata',{...property,set(value){
    if(value?.title==='Obsolete')throw failure;
    property.set.call(this,value);
  }});
  try{
    controller.setMetadata({title:'Obsolete'});
    assert.deepEqual(errors,[failure]);
    assert.equal(p.session.metadata?.title,'Replacement');
    const writes=p.metadataWrites.length;
    controller.refresh();await flush();
    assert.equal(p.metadataWrites.length,writes);
  }finally{f.player.destroy()}
});

test('media session retries playback state after the browser rejects a publication',async()=>{
  const f=fixture(),p=platform(),errors=[];
  const controller=bridge(f,p,{onError:error=>errors.push(error)});
  f.player.use(controller.plugin);await flush();
  const property=Object.getOwnPropertyDescriptor(p.session,'playbackState');
  const failure=Error('temporary playback publication failure');
  let fail=true;
  Object.defineProperty(p.session,'playbackState',{...property,set(value){
    if(fail){fail=false;throw failure}
    property.set.call(this,value);
  }});
  try{
    f.update({paused:false});await flush();
    assert.deepEqual(errors,[failure]);
    assert.equal(p.session.playbackState,'paused');
    controller.refresh();await flush();
    assert.equal(p.session.playbackState,'playing');
    const writes=p.playbackWrites.length;
    controller.refresh();await flush();
    assert.equal(p.playbackWrites.length,writes);
  }finally{f.player.destroy()}
});

test('media session retries clearing playback state while the host gate remains blocked',async()=>{
  const f=fixture(),p=platform(),errors=[];
  let blocked=false,fail=true;
  const controller=bridge(f,p,{blocked:()=>blocked,onError:error=>errors.push(error)});
  f.player.use(controller.plugin);await flush();
  const property=Object.getOwnPropertyDescriptor(p.session,'playbackState');
  const failure=Error('temporary playback clear failure');
  Object.defineProperty(p.session,'playbackState',{...property,set(value){
    if(value==='none'&&fail){fail=false;throw failure}
    property.set.call(this,value);
  }});
  try{
    blocked=true;controller.refresh();await flush();
    assert.deepEqual(errors,[failure]);
    controller.refresh();await flush();
    assert.equal(p.session.playbackState,'none');
    const writes=p.playbackWrites.length;
    controller.refresh();await flush();
    assert.equal(p.playbackWrites.length,writes);
  }finally{f.player.destroy()}
});
