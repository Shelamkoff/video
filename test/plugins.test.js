import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createVideoPlayer } from '../src/index.js';

function fixture(){
  const listeners=new Set();
  return {getState:()=>({paused:true}),subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},play(){for(const fn of listeners)fn()},pause(){},destroy(){listeners.clear()}};
}

function equal(actual,expected){if(!Object.is(actual,expected))throw Error(`Expected ${String(expected)}, got ${String(actual)}`)}

function throws(action,pattern){try{action()}catch(e){if(pattern.test(String(e)))return e;throw e}throw Error("Expected failure")}

test("plugin installs using the public player and is removed independently", () => (async make=>{const p=make(fixture());let notifications=0;const remove=p.use({id:"metrics",setup({player,onCleanup}){onCleanup(player.subscribe(()=>notifications++))}});await p.play();equal(notifications,1);remove();remove();await p.play();equal(notifications,1);p.destroy()})(createVideoPlayer));

test("duplicate ids reject without running setup, and removed ids can be reused", () => (async make=>{const p=make(fixture());const remove=p.use({id:"test",setup(){}});let calls=0;throws(()=>p.use({id:"test",setup(){calls++}}),/already installed/);equal(calls,0);remove();p.use({id:"test",setup(){calls++}});equal(calls,1);p.destroy()})(createVideoPlayer));

test("failed setup rolls back owned resources and leaves the id available", () => (async make=>{const p=make(fixture());let order="";throws(()=>p.use({id:"failed",setup({onCleanup}){onCleanup(()=>order+="a");onCleanup(()=>order+="b");throw Error("setup failed")}}),/setup failed/);equal(order,"ba");p.use({id:"failed",setup(){}});p.destroy()})(createVideoPlayer));

test("destruction disposes plugins in reverse order even when cleanup fails", () => (async make=>{const provider=fixture();let order="";provider.destroy=()=>order+="p";const p=make(provider);p.use({id:"a",setup({onCleanup}){onCleanup(()=>order+="a")}});p.use({id:"b",setup({onCleanup}){onCleanup(()=>order+="b");onCleanup(()=>{order+="c";throw Error("failure")})}});throws(()=>p.destroy(),/cleanup failed/);equal(order,"cbap");p.destroy();equal(order,"cbap");throws(()=>p.use({id:"c",setup(){}}),/destroyed/)})(createVideoPlayer));

test("setup cannot mutate the plugin registry or register cleanup after returning", () => (async make=>{const p=make(fixture());let late;p.use({id:"a",setup({player,onCleanup}){late=onCleanup;throws(()=>player.use({id:"b",setup(){}}),/during plugin setup/);throws(()=>player.destroy(),/during plugin setup/)}});throws(()=>late(()=>{}),/during setup/);p.destroy()})(createVideoPlayer));

test("asynchronous setup is rejected and synchronously acquired resources are rolled back", () => (async make=>{const p=make(fixture());let count=0;throws(()=>p.use({id:"async",async setup({onCleanup}){onCleanup(()=>count++)}}),/synchronous/);equal(count,1);p.use({id:"async",setup(){}});p.destroy()})(createVideoPlayer));

test('failed provider registration silences a retained callback and invalid unsubscribe contract fails immediately',()=>{
  let notify,calls=0;
  const provider=fixture();
  provider.subscribe=fn=>{notify=fn;throw Error('registration failed')};
  const p=createVideoPlayer(provider);
  throws(()=>p.subscribe(()=>calls++),/registration failed/);
  notify();
  equal(calls,0);
  provider.subscribe=fn=>{notify=fn;return null};
  throws(()=>p.subscribe(()=>calls++),/unsubscribe function/);
  notify();
  equal(calls,0);
  p.destroy();
});

test('state notifications do not leak provider arguments to callers',()=>{
  const provider=fixture();
  let notify, count=-1;
  provider.subscribe=fn=>{notify=fn;return()=>{}};
  const p=createVideoPlayer(provider);
  p.subscribe((...args)=>{count=args.length});
  notify({internal:true});
  equal(count,0);
  p.destroy();
});

test('plugin setup preserves the receiver for method implementations',()=>{
  const p=createVideoPlayer(fixture());
  let initialized=false;
  const plugin={id:'method-plugin',initialize(){initialized=true},setup(){this.initialize()}};
  p.use(plugin);
  equal(initialized,true);
  p.destroy();
});

test("plugin descriptor getters cannot destroy or recursively install during installation",()=>{
  const provider={getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){}};
  const p=createVideoPlayer(provider);
  let installed=0,blocked=0;
  p.use({
    get id(){
      try{p.destroy()}catch(error){if(!/during plugin setup/.test(error.message))throw error;blocked++}
      return "outer";
    },
    get setup(){
      try{p.use({id:"nested",setup(){installed++}})}catch(error){if(!/during plugin setup/.test(error.message))throw error;blocked++}
      return ()=>{installed++};
    }
  });
  assert.equal(blocked,2);
  assert.equal(installed,1);
  p.use({id:"nested",setup(){installed++}});
  assert.equal(installed,2);
  p.destroy();
});

test("rejected async cleanup is observed and remaining synchronous cleanup still runs",async()=>{
  const order=[];
  const p=createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},destroy(){order.push("provider")}});
  p.use({id:"cleanup",setup({onCleanup}){
    onCleanup(()=>{order.push("first")});
    onCleanup(async()=>{order.push("async");throw Error("foreign rejection")});
    onCleanup(()=>{order.push("last")});
  }});
  assert.throws(()=>p.destroy(),error=>error instanceof AggregateError&&/cleanup must be synchronous/.test(String(error.errors[0]?.errors[0])));
  await Promise.resolve();
  assert.deepEqual(order,["last","async","first","provider"]);
  p.destroy();
});

test("asynchronous provider teardown and unsubscription reject without leaking foreign rejection",async()=>{
  const order=[];
  const p=createVideoPlayer({getState:()=>({}),subscribe:()=>async()=>{order.push("unsubscribe");throw Error("foreign unsubscribe")},play(){},pause(){},async destroy(){order.push("destroy");throw Error("foreign destroy")}});
  const off=p.subscribe(()=>{});
  assert.throws(off,/Provider unsubscribe must be synchronous/);
  off();
  assert.throws(()=>p.destroy(),error=>error instanceof AggregateError&&/Provider destroy must be synchronous/.test(String(error.errors[0])));
  await Promise.resolve();
  assert.deepEqual(order,["unsubscribe","destroy"]);
});

test("rejected promise returned by subscription registration is observed before contract error",async()=>{
  const p=createVideoPlayer({getState:()=>({}),subscribe:async()=>{throw Error("foreign registration")},play(){},pause(){}});
  assert.throws(()=>p.subscribe(()=>{}),/unsubscribe function/);
  await Promise.resolve();
  p.destroy();
});

test("provider-originated state and error notifications isolate failing observers",async()=>{
  const stateListeners=new Set(),errorListeners=new Set(),failures=[],received=[];
  const player=createVideoPlayer({
    getState:()=>({}),subscribe(fn){stateListeners.add(fn);return()=>stateListeners.delete(fn)},
    subscribeErrors(fn){errorListeners.add(fn);return()=>errorListeners.delete(fn)},
    play(){for(const fn of stateListeners)fn()},
    pause(){}
  },{onListenerError:error=>{failures.push(error.message)}});
  player.subscribe(()=>{throw Error("state observer")});
  player.subscribe(()=>received.push("state"));
  player.subscribeErrors(()=>{throw Error("error observer")});
  player.subscribeErrors(error=>received.push(error.code));
  await player.play();
  for(const fn of errorListeners)fn({provider:"fixture",code:"E",message:"error",fatal:false});
  assert.deepEqual(received,["state","E"]);
  assert.deepEqual(failures,["state observer","error observer"]);
  player.destroy();
  assert.equal(stateListeners.size+errorListeners.size,0);
});
