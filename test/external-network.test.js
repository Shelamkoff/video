import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {collectNetworkFailures} from '../browser/external/network-evidence.mjs';

test('external SDK evidence distinguishes failed requests from HTTP responses without logging media URLs',()=>{
  const page=new EventEmitter(),failures=collectNetworkFailures(page);
  const url=()=>'https://media.example.test/some/asset?playback=private';
  for(const status of [200,206,302,403,403])page.emit('response',{url,status:()=>status});
  page.emit('requestfailed',{url,failure:()=>({errorText:'net::ERR_CONNECTION_RESET'})});
  page.emit('requestfailed',{url:()=>'data:text/plain,private',failure:()=>null});
  assert.deepEqual(failures,[
    {host:'media.example.test',status:403},
    {host:'media.example.test',error:'net::ERR_CONNECTION_RESET'}
  ]);
});

test('external SDK evidence stays bounded during manifest retries',()=>{
  const page=new EventEmitter(),failures=collectNetworkFailures(page);
  for(let i=0;i<50;i++)page.emit('response',{url:()=>'https://edge'+i+'.example.test',status:()=>503});
  assert.equal(failures.length,20);
  assert.equal(failures[0].host,'edge0.example.test');
});
