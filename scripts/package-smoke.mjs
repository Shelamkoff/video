import assert from 'node:assert/strict';
import {copyFileSync,mkdtempSync,mkdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

const root=fileURLToPath(new URL('../',import.meta.url));
const npm=process.env.npm_execpath;
if(!npm)throw Error('Run through npm run test:package');
const manifest=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
const temp=mkdtempSync(join(tmpdir(),'video-package-'));
const consumer=join(temp,'consumer');
const run=(file,args,cwd=root)=>execFileSync(process.execPath,[file,...args],{cwd,encoding:'utf8',timeout:60000,maxBuffer:4*1024*1024});
try{
  const packed=JSON.parse(run(npm,['pack','--json','--ignore-scripts','--pack-destination',temp]));
  assert.equal(packed.length,1);
  const artifact=packed[0];
  const files=new Set(artifact.files.map(file=>file.path));
  assert.ok(files.has('README.md')&&files.has('LICENSE')&&files.has('package.json'));
  for(const name of files){
    assert.ok(name==='README.md'||name==='LICENSE'||name==='package.json'||name.startsWith('src/')||name.startsWith('types/'),'Unexpected packed file: '+name);
  }
  for(const [subpath,entry] of Object.entries(manifest.exports)){
    assert.equal(Object.keys(entry)[0],'types','Types condition must precede runtime conditions: '+subpath);
    assert.ok(files.has(entry.types.slice(2)),'Missing declarations: '+subpath);
    assert.ok(files.has((entry.import??entry.default).slice(2)),'Missing runtime file: '+subpath);
  }

  mkdirSync(consumer);
  writeFileSync(join(consumer,'package.json'),JSON.stringify({name:'video-packed-consumer',private:true,type:'module'}));
  // Local archive only. Do not fetch dependencies or execute install scripts.
  run(npm,['install','--offline','--ignore-scripts','--no-package-lock','--no-audit','--no-fund',join(temp,artifact.filename)],consumer);
  const installed=join(consumer,'node_modules',manifest.name);
  const actual=JSON.parse(readFileSync(join(installed,'package.json'),'utf8'));
  assert.equal(actual.version,manifest.version);
  assert.deepEqual(actual.exports,manifest.exports);
  assert.deepEqual(Object.keys(actual.dependencies??{}),[]);
  assert.deepEqual(Object.keys(actual.optionalDependencies??{}),[]);
  const names=Object.keys(actual.exports).map(key=>key==='.'?actual.name:actual.name+key.slice(1));
  const runtime=names.filter(name=>!name.endsWith('.css'));
  const smoke=[
    "import assert from 'node:assert/strict';",
    "import {readFileSync} from 'node:fs';",
    'const names='+JSON.stringify(runtime)+';',
    'for(const name of names){const module=await import(name);assert.ok(Object.keys(module).length>0,name)}',
    'const css=readFileSync(new URL(import.meta.resolve('+JSON.stringify(actual.name+'/styles.css')+')),"utf8");',
    'assert.ok(css.includes(".vp-player"));',
    'const {createVideoPlayer}=await import('+JSON.stringify(actual.name)+');',
    'const player=createVideoPlayer({getState:()=>({paused:true}),subscribe:()=>()=>{},play(){},pause(){}});',
    'assert.equal((await player.getState()).paused,true);',
    'player.destroy();assert.equal(player.destroyed,true);',
    'console.log("Packed runtime exports: "+names.length+"; CSS resolved");'
  ].join('\n');
  writeFileSync(join(consumer,'smoke.mjs'),smoke);
  console.log(run(join(consumer,'smoke.mjs'),[],consumer).trim());
  // Compile the actual public consumer examples against installed declarations.
  copyFileSync(join(root,'checks','public-api.ts'),join(consumer,'public-api.ts'));
  const imports=names.map((name,index)=>name.endsWith('.css')?'import '+JSON.stringify(name)+';':'import * as api'+index+' from '+JSON.stringify(name)+';');
  writeFileSync(join(consumer,'all-exports.ts'),imports.join('\n')+'\n');
  const config=JSON.parse(readFileSync(join(root,'tsconfig.json'),'utf8'));
  writeFileSync(join(consumer,'tsconfig.json'),JSON.stringify({
    compilerOptions:{...config.compilerOptions,noUncheckedSideEffectImports:true},
    include:['*.ts']
  }));
  run(join(root,'node_modules/typescript/bin/tsc'),['-p','tsconfig.json'],consumer);
  console.log('Packed declaration checks: '+names.length+' export paths, strict consumer compile passed');
  console.log('Package smoke: '+artifact.entryCount+' files, '+statSync(join(temp,artifact.filename)).size+' bytes');
}finally{
  rmSync(temp,{recursive:true,force:true});
}
