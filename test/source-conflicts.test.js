import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer,SourceLoadInProgressError,SourceCommandInProgressError,UnsupportedOperationError} from '../src/index.js';

function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
const operations=[['play'],['seek',12],['goLive'],['setPlaybackRate',1.5],['setQuality','auto'],['setAudioTrack','audio'],['setTextTrack',null]];
function fixture(extra={}){
  const calls=[];
  const provider={getState:()=>({}),subscribe:()=>()=>{},loadSource(source){calls.push(['loadSource',source.src])}};
  for(const name of [...operations.map(([name])=>name),'pause','setVolume','setMuted','requestFullscreen','exitFullscreen','requestPictureInPicture','exitPictureInPicture'])provider[name]=(...args)=>{calls.push([name,...args])};
  return {player:createVideoPlayer({...provider,...extra}),calls};
}

test('source-scoped commands reject during pending load without touching the provider',async()=>{
  const wait=deferred();
  const {player,calls}=fixture({loadSource:()=>wait.promise});
  const load=player.loadSource({kind:'custom',src:'next'});
  for(const [name,...args] of operations)await assert.rejects(player[name](...args),SourceLoadInProgressError);
  assert.deepEqual(calls,[]);
  await player.pause();await player.setVolume(.5);await player.setMuted(true);await player.requestFullscreen();await player.exitPictureInPicture();
  assert.deepEqual(calls,[['pause'],['setVolume',.5],['setMuted',true],['requestFullscreen'],['exitPictureInPicture']]);
  wait.resolve();await load;
  await player.seek(12);await player.play();
  assert.deepEqual(calls.slice(-2),[['seek',12],['play']]);
  player.destroy();
});

test('each unsettled source mutation blocks a new load without advancing revision',async()=>{
  for(const [name,...args] of operations){
    const wait=deferred();
    const {player,calls}=fixture({[name]:()=>wait.promise});
    let notifications=0;player.subscribe(()=>notifications++);
    const command=player[name](...args);
    await assert.rejects(player.loadSource({kind:'custom',src:'next'}),error=>error instanceof SourceCommandInProgressError&&Object.isFrozen(error.operations)&&error.operations.length===1&&error.operations[0]===name);
    assert.equal(player.sourceRevision,0);assert.equal(player.sourceLoading,false);
    assert.equal(notifications,0);assert.deepEqual(calls,[]);
    wait.resolve();await command;
    await player.loadSource({kind:'custom',src:'next'});
    assert.deepEqual(calls,[['loadSource','next']]);
    assert.equal(player.sourceRevision,1);assert.equal(notifications,2);
    player.destroy();
  }
});

test('concurrent commands of the same kind and provider rejection retain the barrier until all settle',async()=>{
  const first=deferred(),second=deferred(),third=deferred();
  let seeks=0;
  const {player}=fixture({seek:()=>++seeks===1?first.promise:second.promise,setQuality:()=>third.promise});
  const a=player.seek(5),b=player.seek(10),c=player.setQuality('auto');
  const attempt=()=>player.loadSource({kind:'custom',src:'next'});
  await assert.rejects(attempt(),error=>error instanceof SourceCommandInProgressError&&JSON.stringify(error.operations)===JSON.stringify(['seek','setQuality']));
  first.resolve();await a;
  await assert.rejects(attempt(),error=>error instanceof SourceCommandInProgressError&&error.operations.includes('seek'));
  const failure=Error('seek failed');const rejected=assert.rejects(b,error=>error===failure);
  second.reject(failure);await rejected;
  await assert.rejects(attempt(),error=>error instanceof SourceCommandInProgressError&&JSON.stringify(error.operations)===JSON.stringify(['setQuality']));
  third.resolve();await c;
  await attempt();assert.equal(player.sourceRevision,1);
  player.destroy();
});

test('unsupported and invalid commands do not acquire a source mutation lock',async()=>{
  const {player}=fixture({goLive:undefined});
  await assert.rejects(player.goLive(),UnsupportedOperationError);
  await assert.rejects(player.seek(-1),RangeError);
  await assert.rejects(player.setQuality(' '),TypeError);
  await player.loadSource({kind:'custom',src:'next'});
  assert.equal(player.sourceRevision,1);
  player.destroy();
});
