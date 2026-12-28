import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoChapters} from '../src/chapters.js';

test('chapters are sorted, copied, immutable and half-open',()=>{
  const input=[{start:10,title:'Second'},{start:0,title:'Intro'}];
  const list=createVideoChapters(input);
  input[0].title='Changed';
  assert.equal(list.at(0).title,'Intro');
  assert.equal(list.at(9.999).title,'Intro');
  assert.equal(list.at(10).title,'Second');
  assert.equal(list.at(100000).title,'Second');
  assert.equal(list.items[0].end,10);
  assert.equal(list.items[1].end,Infinity);
  assert.equal(Object.isFrozen(list.items[0]),true);
});
test('explicit ends preserve gaps and finite terminal boundaries',()=>{
  const list=createVideoChapters([{start:1,end:3,title:'Intro'},{start:5,end:7,title:'Outro'}]);
  for(const time of [0,3,4.99,7,Infinity,NaN,-1])assert.equal(list.at(time),null);
  assert.equal(list.at(5).title,'Outro');
  assert.equal(createVideoChapters().at(0),null);
});
test('overlapping chapters, duplicates and invalid inputs reject',()=>{
  const a={start:1,title:'First'};
  assert.throws(()=>createVideoChapters([a,a]),RangeError);
  assert.throws(()=>createVideoChapters([{...a,end:4},{start:3,title:'Second'}]),RangeError);
  assert.throws(()=>createVideoChapters([{...a,end:1}]),RangeError);
  for(const input of [null,[null],[{start:NaN,title:'X'}],[{start:-1,title:'X'}],[{start:0,title:''}]])assert.throws(()=>createVideoChapters(input),TypeError);
});

test('chapter lookup uses the same snapshot that passed validation',()=>{
  let starts=0,titles=0;
  const index=createVideoChapters([{
    get start(){return ++starts===1?2:NaN;},
    get title(){return ++titles===1?'Opening':'';}
  }]);
  assert.equal(index.at(1),null);
  assert.equal(index.at(2).title,'Opening');
  assert.deepEqual([starts,titles],[1,1]);
});
