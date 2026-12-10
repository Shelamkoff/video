import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoSessionManager} from '../src/session.js';
import {createVideoPlaylist} from '../src/playlist.js';
import {createPlaylistPreload} from '../src/plugins/preload.js';

function deferred(){let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
async function flush(){for(let i=0;i<120;i++)await Promise.resolve()}

for(const action of ['cancel','remove']){
  for(const legacy of [false,true]){
    test('reentrant preload '+action+' releases a reservation created inside prepare ('+(legacy?'legacy':'identified')+' manager)',async()=>{
      const hold=deferred(),calls=[],reports=[],prepared=[],releases=[];
      let notify,signal,preload,remove,cancellation;
      let state={duration:100,currentTime:0,paused:false,ended:false,live:false};
      function session(source,staged){
        const player=createVideoPlayer({
          getState:()=>state,subscribe(fn){if(!staged)notify=fn;return()=>{}},
          play(){},pause(){}
        });
        return {source,player,activate(){},destroy(){
          player.destroy();calls.push('close:'+source.src);
        }};
      }
      const actual=createVideoSessionManager({
        openSource:source=>session(source,false),
        async prepareSource(source,abortSignal){
          calls.push('prepare:'+source.src);
          signal=abortSignal;
          await hold.promise;
          return session(source,true);
        }
      });
      // Exercise the documented structural manager boundary with the real
      // manager, playlist and player. Only the admission callback reenters.
      const manager={
        player:actual.player,
        get preparationReserved(){return actual.preparationReserved},
        get preparedSource(){return actual.preparedSource},
        prepare(source){
          const pending=actual.prepare(source);
          if(action==='remove')remove();
          cancellation=preload.cancel();
          return pending;
        },
        clearPrepared(id){releases.push(id);return actual.clearPrepared(id)}
      };
      if(!legacy)Object.defineProperty(manager,'preparationId',{get:()=>actual.preparationId});
      const playlist=createVideoPlaylist(actual.player,['a','b'].map(id=>({id,source:{kind:'native',src:id}})));
      preload=createPlaylistPreload(manager,playlist,{leadSeconds:10,shouldPrepare:()=>true,
        onError:error=>reports.push(error),onPrepared:context=>prepared.push(context)});
      remove=actual.player.use(preload.plugin);
      try{
        await playlist.next();await flush();
        state={...state,currentTime:95};notify();await flush();
        assert.ok(cancellation);
        const id=actual.preparationId;
        let settled=false;
        cancellation.then(()=>{settled=true});
        await flush();
        if(signal){
          assert.equal(signal.aborted,true);
          assert.equal(settled,false);
        }
        hold.resolve();await cancellation;await flush();
        assert.equal(actual.preparationReserved,false);
        assert.equal(actual.preparedSource,null);
        assert.equal(preload.getState().phase,action==='remove'?'disposed':'idle');
        assert.deepEqual(releases,[legacy?undefined:id]);
        assert.deepEqual(prepared,[]);
        assert.deepEqual(reports,[]);
        if(signal)assert.deepEqual(calls,['prepare:b','close:b']);
        state={...state,currentTime:98};notify();await flush();
        assert.equal(actual.preparationReserved,false);
      }finally{
        hold.resolve();playlist.destroy();await actual.destroy();
      }
    });
  }
}

for(const action of ['cancel','remove']){
  for(const legacy of [false,true]){
    test('reentrant preload '+action+' after refresh during prepare releases the same reservation ('+(legacy?'legacy':'identified')+' manager)',async()=>{
      const hold=deferred(),calls=[],reports=[],prepared=[],releases=[],phases=[];
      let notify,signal,preload,remove,cancellation;
      let state={duration:100,currentTime:0,paused:false,ended:false,live:false};
      function session(source,staged){
        const player=createVideoPlayer({
          getState:()=>state,subscribe(fn){if(!staged)notify=fn;return()=>{}},
          play(){},pause(){}
        });
        return {source,player,activate(){},destroy(){
          player.destroy();calls.push('close:'+source.src);
        }};
      }
      const actual=createVideoSessionManager({
        openSource:source=>session(source,false),
        async prepareSource(source,abortSignal){
          calls.push('prepare:'+source.src);
          signal=abortSignal;
          await hold.promise;
          return session(source,true);
        }
      });
      // Exercise the documented structural manager boundary with the real
      // manager, playlist and player. Only the admission callback reenters.
      const manager={
        player:actual.player,
        get preparationReserved(){return actual.preparationReserved},
        get preparedSource(){return actual.preparedSource},
        prepare(source){
          const pending=actual.prepare(source);
          phases.push(preload.getState().phase);
          preload.refresh();
          phases.push(preload.getState().phase);
          if(action==='remove')remove();
          cancellation=preload.cancel();
          return pending;
        },
        clearPrepared(id){releases.push(id);return actual.clearPrepared(id)}
      };
      if(!legacy)Object.defineProperty(manager,'preparationId',{get:()=>actual.preparationId});
      const playlist=createVideoPlaylist(actual.player,['a','b'].map(id=>({id,source:{kind:'native',src:id}})));
      preload=createPlaylistPreload(manager,playlist,{leadSeconds:10,shouldPrepare:()=>true,
        onError:error=>reports.push(error),onPrepared:context=>prepared.push(context)});
      remove=actual.player.use(preload.plugin);
      try{
        await playlist.next();await flush();
        state={...state,currentTime:95};notify();await flush();
        assert.ok(cancellation);
        const id=actual.preparationId;
        let settled=false;
        cancellation.then(()=>{settled=true});
        await flush();
        if(signal){
          assert.equal(signal.aborted,true);
          assert.equal(settled,false);
        }
        hold.resolve();await cancellation;await flush();
        assert.equal(actual.preparationReserved,false);
        assert.equal(actual.preparedSource,null);
        assert.equal(preload.getState().phase,action==='remove'?'disposed':'idle');
        assert.deepEqual(releases,[legacy?undefined:id]);
        assert.deepEqual(phases,['preparing','preparing']);
        assert.deepEqual(prepared,[]);
        assert.deepEqual(reports,[]);
        if(signal)assert.deepEqual(calls,['prepare:b','close:b']);
        state={...state,currentTime:98};notify();await flush();
        assert.equal(actual.preparationReserved,false);
      }finally{
        hold.resolve();playlist.destroy();await actual.destroy();
      }
    });
  }
}
