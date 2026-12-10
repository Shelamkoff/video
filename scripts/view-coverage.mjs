import {createHash} from 'node:crypto';
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';

export const viewCoveragePaths=Object.freeze(['src/view.js','src/collection-view.js']);
export const sourceHash=source=>createHash('sha256').update(source).digest('hex');

// V8 offsets are UTF-16 code units. A nested zero-count block overrides a
// broader executed function, so unioning all positive ranges directly is wrong.
export function executedOffsets(length,ranges){
  if(!Number.isSafeInteger(length)||length<0||!Array.isArray(ranges))throw new TypeError('Invalid coverage input');
  for(const {startOffset:start,endOffset:end,count} of ranges){
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end>length||!Number.isSafeInteger(count)||count<0)
      throw new RangeError('Invalid V8 coverage range');
  }
  const mask=new Uint8Array(length);
  const ordered=[...ranges].sort((a,b)=>(b.endOffset-b.startOffset)-(a.endOffset-a.startOffset)||b.count-a.count);
  for(const {startOffset,endOffset,count} of ordered)mask.fill(count>0?1:0,startOffset,endOffset);
  return mask;
}

export function summarizeViewCoverage(sources,records){
  const report={metric:'V8 executed UTF-16 source offsets (not line or branch coverage)',testCases:records.length,
    nonPassingCases:records.filter(record=>record.status!=='passed').length,modules:{}};
  for(const [path,source] of Object.entries(sources)){
    const hash=sourceHash(source),union=new Uint8Array(source.length);
    let observations=0,testCases=0;
    for(const record of records){
      const entries=record.entries.filter(entry=>entry.path===path);
      if(entries.length)testCases++;
      for(const entry of entries){
        if(entry.hash!==hash)throw Error('Coverage source mismatch: '+path);
        const mask=executedOffsets(source.length,entry.ranges);
        for(let i=0;i<mask.length;i++)union[i]|=mask[i];
        observations++;
      }
    }
    if(!observations)throw Error('No browser coverage collected for '+path);
    const covered=union.reduce((sum,value)=>sum+value,0),uncovered=[];
    for(let i=0;i<union.length;){
      if(union[i]){i++;continue}
      const start=i;
      while(i<union.length&&!union[i])i++;
      uncovered.push({startOffset:start,endOffset:i,startLine:source.slice(0,start).split('\n').length,
        endLine:source.slice(0,i-1).split('\n').length});
    }
    report.modules[path]={sha256:hash,observations,testCases,totalOffsets:source.length,coveredOffsets:covered,
      percent:source.length?Number((covered*100/source.length).toFixed(2)):null,uncovered};
  }
  return report;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const directory=process.argv[2];
  if(!directory)throw Error('Usage: node scripts/view-coverage.mjs <coverage directory>');
  const records=readdirSync(directory).filter(name=>name.startsWith('test-')&&name.endsWith('.json'))
    .map(name=>JSON.parse(readFileSync(join(directory,name),'utf8')));
  const sources=Object.fromEntries(viewCoveragePaths.map(path=>[path,readFileSync(new URL('../'+path,import.meta.url),'utf8')]));
  const report=summarizeViewCoverage(sources,records);
  writeFileSync(join(directory,'summary.json'),JSON.stringify(report,null,2)+'\n');
  console.log(report.metric);
  console.log('Browser cases: '+report.testCases+'; non-passing: '+report.nonPassingCases);
  for(const [path,value] of Object.entries(report.modules))console.log(path+': '+value.coveredOffsets+'/'+value.totalOffsets+' ('+value.percent+'%) across '+value.testCases+' cases');
}
