import {test} from 'node:test';
import assert from 'node:assert/strict';
import {subscribeEvents} from '../src/media-events.js';

test('registration failure rolls back the partially installed event and silences retained handlers',()=>{
  const retained=new Map(),removed=[];
  let calls=0;
  const add=(event,handler)=>{retained.set(event,handler);if(event==='second')throw Error('registration failed')};
  const remove=(event)=>{removed.push(event);if(event==='second')throw Error('removal failed');retained.delete(event)};
  assert.throws(()=>subscribeEvents(['first','second','third'],add,remove,()=>calls++),AggregateError);
  assert.deepEqual(removed,['first','second']);
  retained.get('second')();
  assert.equal(calls,0);
});

test('unsubscribe disables delivery even when a foreign event target rejects cleanup',()=>{
  let retained,calls=0,removals=0;
  const off=subscribeEvents(['event'],(_name,fn)=>{retained=fn},()=>{removals++;throw Error('cannot remove')},()=>calls++);
  retained();assert.equal(calls,1);
  assert.throws(off,AggregateError);
  off();retained();
  assert.equal(removals,1);
  assert.equal(calls,1);
});
