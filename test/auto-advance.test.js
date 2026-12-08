import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVideoPlayer } from '../src/index.js';
import { createVideoPlaylist } from '../src/playlist.js';
import { createAutoAdvancePlugin } from '../src/plugins/auto-advance.js';

function deferred() {
  let resolve;
  const promise=new Promise(r=>{resolve=r});
  return {promise,resolve};
}
async function flush() { for(let i=0;i<32;i++) await Promise.resolve(); }
function fixture(initialEnded=false) {
  let ended=initialEnded;
  let reader=null;
  let plays=0;
  const calls=[];
  const listeners=new Set();
  const emit=()=>{for(const listener of listeners)listener()};
  const player=createVideoPlayer({
    getState(){return reader?reader():{ended}},
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    play(){plays++},pause(){},
    loadSource(source){calls.push(source.src);ended=false;emit()}
  });
  const playlist=createVideoPlaylist(player,['a','b','c'].map(id=>({id,source:{kind:'custom',src:id}})),{initialIndex:0});
  return {player,playlist,calls,plays:()=>plays,setEnded(value){ended=value;emit()},reader(fn){reader=fn;emit()},emit};
}

test('auto-advance moves once on end and starts the next item',async()=>{
  const f=fixture();
  const remove=f.player.use(createAutoAdvancePlugin(f.playlist));
  await flush();
  f.setEnded(true);f.emit();f.emit();
  await flush();
  assert.deepEqual(f.calls,['b']);
  assert.equal(f.playlist.getState().currentIndex,1);
  assert.equal(f.plays(),1);
  f.setEnded(true);
  await flush();
  assert.deepEqual(f.calls,['b','c']);
  f.setEnded(true);
  await flush();
  assert.deepEqual(f.calls,['b','c']);
  remove();f.playlist.destroy();f.player.destroy();
});

test('already ended item is not advanced until an actual non-ended observation',async()=>{
  const f=fixture(true);
  f.player.use(createAutoAdvancePlugin(f.playlist,{play:false}));
  await flush();
  f.emit();await flush();
  assert.deepEqual(f.calls,[]);
  f.setEnded(false);await flush();
  f.setEnded(true);await flush();
  assert.deepEqual(f.calls,['b']);
  assert.equal(f.plays(),0);
  f.playlist.destroy();f.player.destroy();
});

test('late ended read from the previous source cannot skip the newly selected item',async()=>{
  const f=fixture();
  f.player.use(createAutoAdvancePlugin(f.playlist));
  await flush();
  const wait=deferred();
  f.reader(()=>wait.promise);
  await f.playlist.select(1);
  f.reader(null);
  wait.resolve({ended:true});
  await flush();
  assert.deepEqual(f.calls,['b']);
  assert.equal(f.playlist.getState().currentIndex,1);
  f.setEnded(true);await flush();
  assert.deepEqual(f.calls,['b','c']);
  f.playlist.destroy();f.player.destroy();
});

test('removed plugin does not act on pending provider observations',async()=>{
  const f=fixture();
  const remove=f.player.use(createAutoAdvancePlugin(f.playlist));
  await flush();
  const wait=deferred();
  f.reader(()=>wait.promise);
  remove();
  wait.resolve({ended:true});
  await flush();
  assert.deepEqual(f.calls,[]);
  f.reader(null);f.setEnded(true);await flush();
  assert.deepEqual(f.calls,[]);
  f.playlist.destroy();f.player.destroy();
});
