import {spawn} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
const base='http://127.0.0.1:4173';
const fixture=await readFile(new URL('../.test-media/fixture.mp4',import.meta.url));
const other=await readFile(new URL('../.test-media/fixture-bunny.mp4',import.meta.url));
assert.notDeepEqual(fixture,other);
const cases=[
 {method:'GET',path:'/test-media/sintel/trailer.mp4?probe=primary',status:200,body:fixture},
 {method:'GET',path:'/test-media/sintel/trailer.mp4?probe=secondary',range:'bytes=0-63',status:206,body:fixture.subarray(0,64),contentRange:`bytes 0-63/${fixture.length}`},
 {method:'GET',path:'/test-media/sintel/trailer.mp4?probe=secondary',range:'bytes=-32',status:206,body:fixture.subarray(-32),contentRange:`bytes ${fixture.length-32}-${fixture.length-1}/${fixture.length}`},
 {method:'GET',path:'/test-media/bunny/trailer.mp4?probe=other-file',status:200,body:other},
 {method:'HEAD',path:'/test-media/sintel/trailer.mp4?probe=primary',status:200,body:Buffer.alloc(0),contentLength:fixture.length},
 {method:'GET',path:'/test-media/sintel/trailer.mp4?probe=invalid',range:`bytes=${fixture.length}-`,status:416,body:Buffer.alloc(0),contentRange:`bytes */${fixture.length}`}
];
async function run(trace){
 const child=spawn(process.execPath,['scripts/browser-server.mjs'],{cwd:new URL('../',import.meta.url),env:{...process.env,VIDEO_MEDIA_HTTP_TRACE:trace?'1':'0'}});
 let output='';child.stdout.on('data',data=>{output+=data});child.stderr.on('data',data=>{output+=data});
 try{
  let ready=false;for(let i=0;i<50;i++){if(child.exitCode!==null)break;try{const r=await fetch(base+'/browser/streaming.html',{signal:AbortSignal.timeout(1000)});await r.text();if(r.ok){ready=true;break}}catch{}await delay(40)}
  assert.ok(ready,output||'HTTP server did not start');
  const results=[];
  for(const c of cases){const r=await fetch(base+c.path,{method:c.method,headers:c.range?{range:c.range}:{},signal:AbortSignal.timeout(5000)});const body=Buffer.from(await r.arrayBuffer());assert.equal(r.status,c.status);assert.deepEqual(body,c.body);assert.equal(r.headers.get('content-range'),c.contentRange??null);results.push({status:r.status,headers:[...r.headers].filter(([key])=>!['date','keep-alive','connection'].includes(key)),bodyLength:body.length});}
  for(let i=0;i<20&&trace&&!output.includes('probe=invalid');i++)await delay(30);
  const entries=output.split('\n').filter(l=>l.startsWith('media-http ')).map(l=>JSON.parse(l.slice(11)));
  assert.equal(entries.length,trace?cases.length:0);
  if(trace)for(let i=0;i<cases.length;i++){const c=cases[i],r=entries[i];assert.equal(r.url,c.path);assert.equal(r.method,c.method);assert.equal(r.range,c.range??null);assert.equal(r.status,c.status);assert.equal(r.contentRange,c.contentRange??null);assert.equal(r.finished,true);if(c.contentLength!==undefined)assert.equal(r.contentLength,c.contentLength);}
  return results;
 }finally{
  if(child.exitCode===null&&child.signalCode===null){
    const exited=new Promise(resolve=>child.once('exit',resolve));
    child.kill();await exited;
  }
 }
}
assert.deepEqual(await run(false),await run(true));
console.log('HTTP trace contract: 6 cases with trace disabled and enabled; identical headers and bodies');
