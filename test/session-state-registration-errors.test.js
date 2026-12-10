import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoSessionManager} from '../src/session.js';

const source=src=>({kind:'native',src});

for(const prepared of [false,true]){
  for(const fatal of [true,false]){
    test('source state registration '+(fatal?'rejects fatal':'accepts nonfatal')+' errors ('+(prepared?'prepared':'cold')+')',async()=>{
      const entries=[],closed=[],forwarded=[],observed=[];
      const failure={provider:'test',code:'network',message:'candidate state registration error',fatal};
      function open(request){
        const states=new Set(),errors=new Set();
        const player=createVideoPlayer({
          getState:()=>({duration:100,paused:true}),play(){},pause(){},
          subscribe(fn){
            states.add(fn);
            if(request.src==='candidate')for(const notify of [...errors])notify(failure);
            return()=>states.delete(fn);
          },
          subscribeErrors(fn){errors.add(fn);return()=>errors.delete(fn)}
        });
        entries.push({player,states,errors});
        return {source:request,player,activate(){},async destroy(){
          player.destroy();closed.push(request.src);
        }};
      }
      const manager=createVideoSessionManager({openSource:open,prepareSource:open});
      manager.player.subscribe(()=>observed.push(manager.source?.src??null));
      manager.player.subscribeErrors(error=>forwarded.push(error));
      try{
        await manager.open(source('first'));
        if(prepared)await manager.prepare(source('candidate'));
        if(fatal){
          await assert.rejects(manager.open(source('candidate')),error=>{
            assert.equal(error.message,failure.message);
            assert.deepEqual(error.cause,failure);
            return true;
          });
          assert.equal(manager.source,null);
          assert.equal(entries[1].player.destroyed,true);
          assert.equal(entries[1].states.size+entries[1].errors.size,0);
          assert.deepEqual(closed,['first','candidate']);
          assert.equal(observed.includes('candidate'),false);
          assert.deepEqual(forwarded,[]);
          await manager.open(source('replacement'));
          assert.equal(manager.source?.src,'replacement');
        }else{
          await manager.open(source('candidate'));
          assert.equal(manager.source?.src,'candidate');
          assert.equal(entries[1].player.destroyed,false);
          assert.equal(entries[1].errors.size,1);
          assert.deepEqual(forwarded,[]);
          const runtime={...failure,message:'runtime failure',fatal:true};
          for(const notify of [...entries[1].errors])notify(runtime);
          assert.deepEqual(forwarded,[runtime]);
        }
        assert.equal(manager.preparationReserved,false);
      }finally{await manager.destroy()}
      assert.equal(entries.every(entry=>entry.player.destroyed&&entry.states.size===0&&entry.errors.size===0),true);
    });
  }
}
