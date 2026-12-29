import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createMutationPlan,summarizeMutationReports} from '../scripts/mutation-audit-plan.mjs';

const a='src/a.js',b='src/b.js',c='src/ads/c.js';
const sourceFiles=[{path:a,size:90},{path:b,size:10},{path:c,size:40}];
const file=(...statuses)=>({mutants:statuses.map(status=>({status}))});
const report=files=>({files});
const plan=[{id:'01',mutate:a},{id:'02',mutate:b}];

test('mutation plan partitions every source once and is independent of input order',()=>{
  const shards=createMutationPlan(sourceFiles,2);
  assert.deepEqual(shards,createMutationPlan([...sourceFiles].reverse(),2));
  assert.deepEqual(shards.flatMap(shard=>shard.mutate.split(',')).sort(),[a,b,c].sort());
  assert.deepEqual(shards.map(shard=>shard.bytes).sort((a,b)=>a-b),[50,90]);
  assert.equal(new Set(shards.map(shard=>shard.id)).size,2);
});

test('mutation plan avoids empty shards for smaller and zero-byte inputs',()=>{
  const files=sourceFiles.map(entry=>({...entry,size:0}));
  const shards=createMutationPlan(files,12);
  assert.equal(shards.length,files.length);
  assert.deepEqual(shards.map(shard=>shard.mutate).sort(),[a,b,c].sort());
});

test('mutation plan rejects missing, duplicate and ambiguous source entries',()=>{
  assert.throws(()=>createMutationPlan([]),/No tracked/);
  assert.throws(()=>createMutationPlan(sourceFiles,0),RangeError);
  assert.throws(()=>createMutationPlan([sourceFiles[0],sourceFiles[0]]),/Duplicate/);
  for(const path of ['test/a.js','src/a,b.js','src/a.css']){
    assert.throws(()=>createMutationPlan([{path,size:1}]),TypeError);
  }
  assert.throws(()=>createMutationPlan([{path:a,size:-1}]),TypeError);
});

test('mutation summary weights outcomes globally rather than averaging shard scores',()=>{
  const summary=summarizeMutationReports(plan,{
    '01':report({[a]:file('Killed','Timeout','Survived','Ignored','RuntimeError')}),
    '02':report({[b]:file('Killed','NoCoverage','CompileError')})
  });
  assert.equal(summary.complete,true);
  assert.equal(summary.completeShards,2);
  assert.equal(summary.reportedFiles,2);
  assert.equal(summary.detected,3);
  assert.equal(summary.valid,5);
  assert.equal(summary.invalid,2);
  assert.equal(summary.score,60);
  assert.equal(summary.targetMet,false);
  assert.equal(summary.counts.Ignored,1);
});

test('complete mutation summary recognizes the threshold without counting invalid outcomes',()=>{
  const summary=summarizeMutationReports(plan,{
    '01':report({[a]:file('Killed','Killed','Killed','Killed','Killed','Killed','Killed','Killed','Killed')}),
    '02':report({[b]:file('Survived','RuntimeError')})
  });
  assert.equal(summary.score,90);
  assert.equal(summary.targetMet,true);
});

test('a rounded display score cannot pass the global target and source totals identify missed mutations',()=>{
  const killed=Array(9007).fill('Killed'),survived=Array(1000).fill('Survived');
  const summary=summarizeMutationReports(plan,{
    '01':report({[a]:file(...killed,'Timeout','CompileError')}),
    '02':report({[b]:file(...survived,'NoCoverage','Ignored')})
  });
  assert.equal(summary.complete,true);
  assert.equal(summary.score.toFixed(2),'90.00');
  assert.equal(summary.targetMet,false);
  assert.deepEqual(summary.files[a],{detected:9008,valid:9008,survived:0,uncovered:0,timeouts:1});
  assert.deepEqual(summary.files[b],{detected:0,valid:1001,survived:1000,uncovered:1,timeouts:0});
});

test('missing mutation reports and missing planned source files cannot produce a global score',()=>{
  for(const reports of [
    {'01':report({[a]:file('Killed')})},
    {'01':report({[a]:file('Killed')}),'02':report({})}
  ]){
    const summary=summarizeMutationReports(plan,reports);
    assert.equal(summary.complete,false);
    assert.equal(summary.score,null);
    assert.equal(summary.targetMet,false);
    assert.equal(summary.completeShards,1);
    assert.ok(summary.errors.length>0);
  }
});

test('unknown or unfinished mutation outcomes cannot be accepted',()=>{
  for(const status of ['Pending','Unrecognized']){
    const summary=summarizeMutationReports(plan,{
      '01':report({[a]:file('Killed')}),
      '02':report({[b]:file(status)})
    });
    assert.equal(summary.complete,false);
    assert.equal(summary.score,null);
    assert.ok(summary.errors.length>0);
  }
});

test('unexpected and duplicate source reports cannot inflate the result',()=>{
  const summary=summarizeMutationReports(plan,{
    '01':report({[a]:file('Killed'),[b]:file('Killed')}),
    '02':report({[b]:file('Survived')}),
    '03':report({[c]:file('Killed')})
  });
  assert.equal(summary.complete,false);
  assert.equal(summary.score,null);
  assert.equal(summary.counts.Killed,1);
  assert.equal(summary.counts.Survived,1);
  assert.ok(summary.errors.length>=2);
});

test('a report containing no valid outcomes is not an accepted baseline',()=>{
  const summary=summarizeMutationReports(plan,{
    '01':report({[a]:file('Ignored')}),
    '02':report({[b]:file('CompileError')})
  });
  assert.equal(summary.complete,false);
  assert.equal(summary.score,null);
});
