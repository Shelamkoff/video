import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';

test('1000 independent controllers preserve state and teardown all subscriptions',async()=>{
  const count=1000,instances=[];
  for(let i=0;i<count;i++){
    const listeners=new Set();
    let time=i,paused=true,notifications=0,disposals=0;
    const emit=()=>{for(const listener of listeners)listener()};
    const provider={getState:()=>({currentTime:time,paused}),subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
      play(){paused=false;emit()},pause(){paused=true;emit()},seek(value){time=value;emit()}};
    const player=createVideoPlayer(provider);
    player.use({id:'counter',setup({player,onCleanup}){onCleanup(player.subscribe(()=>notifications++));onCleanup(()=>disposals++)}});
    instances.push({player,listeners,notifications:()=>notifications,disposals:()=>disposals});
  }
  await Promise.all(instances.map((f,i)=>f.player.seek(i*2)));
  await Promise.all(instances.filter((_,i)=>i%2===0).map(f=>f.player.play()));
  const snapshots=await Promise.all(instances.map(f=>f.player.getState()));
  for(let i=0;i<count;i++){
    assert.equal(snapshots[i].currentTime,i*2);assert.equal(snapshots[i].paused,i%2!==0);
    assert.equal(instances[i].notifications(),i%2===0?2:1);
  }
  for(const f of instances){f.player.destroy();f.player.destroy();assert.equal(f.listeners.size,0);assert.equal(f.disposals(),1)}
});
