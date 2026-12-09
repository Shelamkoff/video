import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoSessionManager} from '../src/session.js';

const descriptor=src=>({kind:'custom',src});
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
function fixture(key,calls,gate){
  return createVideoSessionManager({
    async openSource(source){
      if(source.src==='held')await gate.promise;
      const full=source.src==='full'||source.src==='held';
      const player=createVideoPlayer({
        getState:()=>({duration:20,currentTime:0,paused:true}),subscribe:()=>()=>{},
        play(){calls.push([key,source.src,'play'])},pause(){},
        ...(full?{
          seek(value){calls.push([key,source.src,'seek',value])},
          getPlaybackRates:()=>key==='a'?[1,2]:[.5,1],
          getTimeline:()=>({buffered:[],seekable:[[0,key==='a'?20:10]]})
        }:{})
      });
      return {source,player,destroy(){player.destroy();calls.push([key,source.src,'close'])}};
    }
  });
}

test('independent managers route dynamic optional operations through only their own active session',async()=>{
  const calls=[],gate=deferred();
  const a=fixture('a',calls,gate),b=fixture('b',calls,gate);
  let switching;
  try{
    assert.equal(a.player.capabilities.seek,false);
    assert.equal(b.player.capabilities.seek,false);
    await a.open(descriptor('full'));
    await b.open(descriptor('minimal'));
    assert.equal(a.player.capabilities.seek,true);
    assert.equal(b.player.capabilities.seek,false);
    await a.player.seek(5);
    await assert.rejects(b.player.seek(1),{name:'UnsupportedOperationError'});
    assert.deepEqual(await a.player.getPlaybackRates(),[1,2]);
    assert.deepEqual(await a.player.getTimeline(),{buffered:[],seekable:[[0,20]]});
    switching=b.open(descriptor('held'));
    assert.equal(b.player.sourceLoading,true);
    assert.equal(b.player.capabilities.seek,false);
    assert.equal(a.player.capabilities.seek,true);
    await a.player.seek(6);
    gate.resolve();
    await switching;
    assert.equal(b.player.capabilities.seek,true);
    assert.deepEqual(await b.player.getPlaybackRates(),[.5,1]);
    assert.deepEqual(await b.player.getTimeline(),{buffered:[],seekable:[[0,10]]});
    await b.player.seek(9);
    await a.open(descriptor('minimal'));
    assert.equal(a.player.capabilities.seek,false);
    assert.equal(b.player.capabilities.seek,true);
    await a.destroy();
    assert.equal(a.player.capabilities.seek,false);
    assert.equal(b.player.capabilities.seek,true);
    await b.player.seek(10);
    assert.deepEqual(calls,[
      ['a','full','seek',5],
      ['a','full','seek',6],
      ['b','minimal','close'],
      ['b','held','seek',9],
      ['a','full','close'],
      ['a','minimal','close'],
      ['b','held','seek',10]
    ]);
  }finally{gate.resolve();await switching;await a.destroy();await b.destroy()}
});
