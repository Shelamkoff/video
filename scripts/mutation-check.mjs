import {cpSync,copyFileSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// A deterministic set of deliberately selected contract violations. This is
// not an exhaustive source-wide mutation score.
const mutants=[
  [
    "source load lock",
    "src/index.js",
    "if(loadingSource)throw new SourceLoadInProgressError();",
    "if(loadingSource)return;",
    "test/source.test.js"
  ],
  [
    "source descriptor ownership",
    "src/source.js",
    "return Object.freeze({kind,src:src.trim()});",
    "return {kind,src:src.trim()};",
    "test/source.test.js"
  ],
  [
    "boolean state normalization",
    "src/index.js",
    "function observedBoolean(value){return typeof value===\"boolean\"?value:null}",
    "function observedBoolean(value){return value}",
    "test/state.test.js"
  ],
  [
    "live duration preservation",
    "src/index.js",
    "duration:observedNumber(state.duration,0,Infinity,true),",
    "duration:observedNumber(state.duration,0),",
    "test/state.test.js"
  ],
  [
    "playlist conditional navigation",
    "src/playlist.js",
    "if (job.expectedRevision !== undefined && job.expectedRevision !== revision) return snapshot();",
    "if (false && job.expectedRevision !== undefined && job.expectedRevision !== revision) return snapshot();",
    "test/playlist.test.js"
  ],
  [
    "playlist repeat boundary",
    "src/playlist.js",
    "return repeat && items.length > 1 ?",
    "return false && items.length > 1 ?",
    "test/playlist.test.js"
  ],
  [
    "resume source isolation",
    "src/resume.js",
    "const current = () => player.sourceRevision === revision;",
    "const current = () => true;",
    "test/resume.test.js"
  ],
  [
    "resume seekable range validation",
    "src/resume.js",
    "time>=start&&time<end",
    "true",
    "test/resume.test.js"
  ],
  [
    "chapter exclusive end",
    "src/chapters.js",
    "seconds < chapter.end",
    "seconds <= chapter.end",
    "test/chapters.test.js"
  ],
  [
    "thumbnail contiguous intervals",
    "src/thumbnails.js",
    "cues[i-1].end>cues[i].start",
    "cues[i-1].end>=cues[i].start",
    "test/thumbnails.test.js"
  ],
  [
    "thumbnail URL protocol",
    "src/thumbnails.js",
    "if (!['http:','https:'].includes(url.protocol)||url.username||url.password)",
    "if (url.username||url.password)",
    "test/thumbnails.test.js"
  ],
  [
    "automatic navigation revision",
    "src/plugins/auto-advance.js",
    "await playlist.next({ play, expectedRevision: selection.revision });",
    "await playlist.next({ play });",
    "test/auto-advance.test.js"
  ],
  [
    "late remote watch cancellation",
    "src/remote-playback.js",
    "if(current.active)current.id=id;else cancelWatch(id);",
    "if(current.active)current.id=id;",
    "test/remote-playback.test.js"
  ],
  [
    "Cast autoplay default",
    "src/cast.js",
    "request.autoplay=false;",
    "request.autoplay=true;",
    "test/cast.test.js"
  ],
  [
    "factory own-property lookup",
    "src/browser.js",
    "Object.hasOwn(factories,source.kind) ? factories[source.kind] : undefined",
    "factories[source.kind]",
    "test/browser-source.test.js"
  ]
];
const root=fileURLToPath(new URL('../',import.meta.url));
const work=mkdtempSync(join(tmpdir(),'video-mutations-'));
function execute(args){
  const result=spawnSync(process.execPath,args,{cwd:work,encoding:'utf8',timeout:20000,maxBuffer:4*1024*1024});
  if(result.error||result.signal)throw new Error('Mutation runner failed: '+(result.error??result.signal));
  return {status:result.status,output:result.stdout+'\n'+result.stderr};
}
try{
  cpSync(join(root,'src'),join(work,'src'),{recursive:true});
  cpSync(join(root,'test'),join(work,'test'),{recursive:true});
  copyFileSync(join(root,'package.json'),join(work,'package.json'));
  const tests=[...new Set(mutants.map(mutant=>mutant[4]))];
  const baseline=execute(['--test','--test-reporter=tap',...tests]);
  if(baseline.status!==0)throw new Error('Unmutated baseline failed:\n'+baseline.output);
  let killed=0;
  const survivors=[];
  for(const [name,file,needle,replacement,test] of mutants){
    const path=join(work,file),original=readFileSync(path,'utf8');
    if(original.split(needle).length!==2)throw new Error('Nonunique mutation anchor: '+name);
    try{
      writeFileSync(path,original.replace(needle,replacement));
      const syntax=execute(['--check',file]);
      if(syntax.status!==0)throw new Error('Invalid mutant: '+name+'\n'+syntax.output);
      const result=execute(['--test','--test-reporter=tap',test]);
      if(result.status===0){survivors.push(name);console.log('SURVIVED '+name);continue}
      // A test body must actually fail. Missing modules, runner errors and
      // process timeouts are infrastructure failures, not killed mutants.
      if(result.status!==1||!/^not ok \d+ - /m.test(result.output)||! /failureType: 'testCodeFailure'/.test(result.output)||/ERR_MODULE_NOT_FOUND|SyntaxError/.test(result.output))throw new Error('Invalid mutation execution: '+name+'\n'+result.output);
      killed++;console.log('KILLED '+name);
    }finally{writeFileSync(path,original)}
  }
  console.log('Targeted mutation score: '+killed+'/'+mutants.length);
  if(survivors.length){console.error('Survivors: '+survivors.join(', '));process.exitCode=1}
}finally{rmSync(work,{recursive:true,force:true})}
