import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createVideoPlayer} from '../src/index.js';
import {createRemotePlaybackPlugin} from '../src/remote-playback.js';

const turn=()=>new Promise(resolve=>setImmediate(resolve));
function boundary(){
  const listeners=new Map();
  return {
    addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn)},
    removeEventListener(name,fn){listeners.get(name)?.delete(fn)},
    emit(name){for(const fn of [...(listeners.get(name)??[])])fn()}
  };
}
async function scenario(){
  const errors=[],children=[];
  const failure=Error('route selection failed');
  let prompts=0,request=()=>Promise.reject(failure);
  const remote={...boundary(),state:'disconnected',prompt(){prompts++;return request()}};
  const document={createElement(){return {...boundary(),setAttribute(){},remove(){children.splice(children.indexOf(this),1)}}}};
  const slot={ownerDocument:document,append(button){children.push(button)}};
  const player=createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){}});
  try{
    const off=player.use(createRemotePlaybackPlugin({...boundary(),remote},slot,{async onError(error){errors.push(error);throw Error('async route observer failed')}}));
    assert.equal(children.length,1);
    const button=children[0];
    button.emit('click');await turn();
    assert.deepEqual(errors,[failure]);assert.equal(prompts,1);
    request=()=>Promise.reject(Object.assign(Error('cancelled'),{name:'AbortError'}));
    button.emit('click');await turn();
    assert.deepEqual(errors,[failure]);assert.equal(prompts,2);
    request=()=>Promise.resolve();
    button.emit('click');await turn();
    assert.equal(prompts,3);assert.deepEqual(errors,[failure]);
    let reject;
    request=()=>new Promise((_,fail)=>{reject=fail});
    button.emit('click');
    assert.equal(prompts,4);
    off();assert.equal(children.length,0);
    reject(failure);await turn();
    button.emit('click');await turn();
    assert.equal(prompts,4);assert.deepEqual(errors,[failure]);
  }finally{player.destroy()}
}

// Verify process-level rejection handling without installing global handlers.
if(process.argv[2]==='scenario'){
  await scenario();
}else{
  test('remote route picker isolates rejected error callbacks and keeps handling user actions',()=>{
    const result=spawnSync(process.execPath,['--unhandled-rejections=strict',fileURLToPath(import.meta.url),'scenario'],{
      encoding:'utf8',timeout:5000
    });
    assert.ifError(result.error);
    assert.equal(result.signal,null);
    assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
  });
}
