import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createVideoPlayer} from '../src/index.js';
import {createVideoPlaylist} from '../src/playlist.js';
import {createAutoAdvancePlugin} from '../src/plugins/auto-advance.js';

const turn=()=>new Promise(resolve=>setImmediate(resolve));
async function scenario(){
  const readFailure=Error('read failed'),playFailure=Error('play failed'),errors=[],loads=[];
  let state={ended:false,paused:false},readError=null,playError=playFailure,plays=0;
  const listeners=new Set();
  const emit=()=>{for(const listener of [...listeners])listener()};
  const player=createVideoPlayer({
    getState(){if(readError)throw readError;return state},
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    loadSource(source){loads.push(source.src);state={ended:false,paused:true}},
    play(){plays++;if(playError)throw playError},pause(){}
  });
  const playlist=createVideoPlaylist(player,['a','b','c'].map(id=>({id,source:{kind:'custom',src:id}})),{initialIndex:0});
  try{
    const off=player.use(createAutoAdvancePlugin(playlist,{async onError(error){
      errors.push(error);throw Error('async auto-advance observer failed');
    }}));
    await turn();
    readError=readFailure;emit();await turn();
    assert.deepEqual(errors,[readFailure]);
    assert.deepEqual(loads,[]);
    readError=null;emit();await turn();
    state={ended:true,paused:true};emit();await turn();
    assert.deepEqual(errors,[readFailure,playFailure]);
    assert.deepEqual(loads,['b']);
    assert.equal(plays,1);
    assert.equal(playlist.getState().currentIndex,1);
    // A failed play must not retry or skip the accepted selection.
    state={ended:true,paused:true};emit();await turn();
    assert.deepEqual(loads,['b']);
    assert.equal(plays,1);
    playError=null;state={ended:false,paused:false};emit();await turn();
    state={ended:true,paused:true};emit();await turn();
    assert.deepEqual(loads,['b','c']);
    assert.equal(plays,2);
    assert.equal(playlist.getState().currentIndex,2);
    off();readError=readFailure;emit();await turn();
    assert.deepEqual(errors,[readFailure,playFailure]);
  }finally{player.destroy();playlist.destroy()}
}

// Run with strict rejection handling without changing global test-runner state.
if(process.argv[2]==='scenario'){
  await scenario();
}else{
  test('auto-advance isolates rejected error callbacks without retrying failed playback or skipping items',()=>{
    const result=spawnSync(process.execPath,['--unhandled-rejections=strict',fileURLToPath(import.meta.url),'scenario'],{
      encoding:'utf8',timeout:5000
    });
    assert.ifError(result.error);
    assert.equal(result.signal,null);
    assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
  });
}
