import {test} from 'node:test';
import assert from 'node:assert/strict';
import {executedOffsets,sourceHash,summarizeViewCoverage} from '../scripts/view-coverage.mjs';

const range=(startOffset,endOffset,count)=>({startOffset,endOffset,count});
const covered=mask=>[...mask].flatMap((value,index)=>value?[index]:[]);

test('executed offsets exclude uncalled nested functions and zero-count blocks',()=>{
  const ranges=[range(7,10,1),range(0,20,1),range(5,15,0)];
  assert.deepEqual(covered(executedOffsets(20,ranges)),[0,1,2,3,4,7,8,9,15,16,17,18,19]);
  assert.deepEqual(covered(executedOffsets(20,[...ranges].reverse())),[0,1,2,3,4,7,8,9,15,16,17,18,19]);
});

test('identical conflicting ranges are conservatively unexecuted',()=>{
  assert.deepEqual(covered(executedOffsets(4,[range(0,4,0),range(0,4,2)])),[]);
});

test('coverage unions independent observations without double-counting or mixing source identities',()=>{
  const source='abc\ndef\n',path='src/view.js',hash=sourceHash(source);
  const record=(ranges,status='passed')=>({status,entries:[{path,hash,ranges}]});
  const records=[record([range(0,8,1),range(4,8,0)]),record([range(0,8,1),range(0,4,0),range(6,8,0)]),{status:'failed',entries:[]}];
  const report=summarizeViewCoverage({[path]:source},records);
  assert.equal(report.testCases,3);assert.equal(report.nonPassingCases,1);
  assert.deepEqual(report.modules[path],{sha256:hash,observations:2,testCases:2,totalOffsets:8,coveredOffsets:6,percent:75,
    uncovered:[{startOffset:6,endOffset:8,startLine:2,endLine:2}]});
  assert.throws(()=>summarizeViewCoverage({[path]:'different'},records),/source mismatch/);
});

test('missing coverage and invalid offsets are not accepted as a measured result',()=>{
  assert.throws(()=>summarizeViewCoverage({'src/view.js':'abc'},[]),/No browser coverage/);
  for(const invalid of [range(-1,2,1),range(1,4,1),range(2,1,1),range(0,1,-1),range(0,.5,1)])
    assert.throws(()=>executedOffsets(3,[invalid]),RangeError);
});
