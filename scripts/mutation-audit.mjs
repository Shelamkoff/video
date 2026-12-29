import {execFileSync} from 'node:child_process';
import {appendFileSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createMutationPlan,summarizeMutationReports} from './mutation-audit-plan.mjs';

const paths=execFileSync('git',['ls-files','-z','--','src'],{encoding:'utf8'}).split('\0')
  .filter(path=>path.endsWith('.js'));
const plan=createMutationPlan(paths.map(path=>({path,size:statSync(path).size})));

if(process.argv[2]==='plan'){
  console.log('matrix='+JSON.stringify({include:plan}));
}else if(process.argv[2]==='summary'){
  const directory=process.argv[3]??'mutation-results',reports={};
  for(const {id} of plan){
    try{
      reports[id]=JSON.parse(readFileSync(join(directory,'mutation-report-'+id,'mutation.json'),'utf8'));
    }catch(error){console.error('Cannot read shard '+id+': '+error.message)}
  }
  const result=summarizeMutationReports(plan,reports);
  writeFileSync('mutation-summary.json',JSON.stringify(result,null,2)+'\n');
  const byMissed=Object.entries(result.files).sort(([,a],[,b])=>
    (b.valid-b.detected)-(a.valid-a.detected));
  const markdown=[
    '## Source-wide Node mutation baseline',
    '',
    '- Complete shards: '+result.completeShards+'/'+result.expectedShards,
    '- Reported source files: '+result.reportedFiles+'/'+result.expectedFiles,
    '- Score: '+(result.score===null?'Incomplete':result.score.toFixed(2)+'%'),
    '- 90% baseline target: '+(result.targetMet?'met':result.complete?'not met':'not assessable'),
    '- Valid outcomes: '+result.valid,
    '- Invalid outcomes: '+result.invalid,
    '',
    '| Status | Count |','| --- | ---: |',
    ...Object.entries(result.counts).map(([name,count])=>'| '+name+' | '+count+' |'),
    '',
    '| Source | Detected / valid | Survived | No coverage | Timeouts |',
    '| --- | ---: | ---: | ---: | ---: |',
    ...byMissed.map(([path,file])=>
      `| \`${path}\` | ${file.detected} / ${file.valid} | ${file.survived} | ${file.uncovered} | ${file.timeouts} |`),
    '',...result.errors.map(error=>'- '+error),''
  ].join('\n');
  console.log(markdown);
  if(process.env.GITHUB_STEP_SUMMARY)appendFileSync(process.env.GITHUB_STEP_SUMMARY,markdown);
  if(!result.targetMet)process.exitCode=1;
}else{
  throw new Error('Expected plan or summary');
}
