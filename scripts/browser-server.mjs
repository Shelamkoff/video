import {createServer} from 'node:http';
import {createReadStream} from 'node:fs';
import {readFile,stat} from 'node:fs/promises';
import {resolve,relative,extname,sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.mp4':'video/mp4','.m4s':'video/mp4','.webm':'video/webm','.m3u8':'application/vnd.apple.mpegurl','.mpd':'application/dash+xml','.svg':'image/svg+xml','.json':'application/json','.vtt':'text/vtt; charset=utf-8','.png':'image/png'};
const poster='<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#242536"/></svg>';

// Opt-in evidence for real media traffic, including requests that never reach
// Playwright's page-level network observers. A finished response means Node
// finished writing, not that the media engine consumed or decoded the bytes.
function traceMedia(req,res,status,headers){
  if(process.env.VIDEO_MEDIA_HTTP_TRACE!=='1'||!/^\/test-media\/(?:sintel|bunny)\/trailer\.mp4(?:\?|$)/.test(req.url))return;
  const entry={method:req.method,url:req.url,range:req.headers.range??null,status,
    contentRange:headers['content-range']??null,contentLength:headers['content-length']??null};
  res.once('close',()=>console.log('media-http '+JSON.stringify({...entry,finished:res.writableFinished})));
}

function send(req,res,status,headers,body){
  traceMedia(req,res,status,headers);
  res.writeHead(status,headers);
  res.end(req.method==='HEAD'?undefined:body);
}

async function serve(req,res){
  if(req.method!=='GET'&&req.method!=='HEAD')return send(req,res,405,{},'');
  let pathname;
  try{pathname=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname)}
  catch{return send(req,res,400,{},'Invalid URL')}
  if(pathname==='/')pathname='/index.html';
  // Test-only demo sources, served directly over HTTP to exercise real media
  // fetching and byte ranges (not Playwright request interception).
  if(/^\/test-media\/(?:sintel|bunny)\/poster\.png$/.test(pathname)){
    return send(req,res,200,{'content-type':'image/svg+xml','content-length':Buffer.byteLength(poster)},poster);
  }
  if(pathname==='/test-media/sintel/trailer.mp4')pathname='/.test-media/fixture.mp4';
  if(pathname==='/test-media/bunny/trailer.mp4')pathname='/.test-media/fixture-bunny.mp4';
  if(['/index.html','/demo.js','/extensions.html','/extensions.js'].includes(pathname)){
    const text=(await readFile(resolve(root,'.'+pathname),'utf8')).replaceAll('https://media.w3.org/2010/05/','/test-media/');
    return send(req,res,200,{'content-type':types[extname(pathname)],'content-length':Buffer.byteLength(text),'cache-control':'no-store'},text);
  }
  const file=resolve(root,'.'+pathname),rel=relative(root,file);
  // Only serve the public/test source trees and installed SDK bundles.
  if(rel.startsWith('..'+sep)||rel==='..'||!['src','browser','.test-media','node_modules'].includes(rel.split(sep)[0])&&rel!=='demo.css')return send(req,res,404,{},'Not found');
  let info;
  try{info=await stat(file)}catch{return send(req,res,404,{},'Not found')}
  if(!info.isFile())return send(req,res,404,{},'Not found');
  const headers={'content-type':types[extname(file)]??'application/octet-stream','accept-ranges':'bytes','cache-control':'no-store'};
  let start=0,end=info.size-1,status=200;
  if(req.headers.range){
    const range=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if(!range||(!range[1]&&!range[2]))return send(req,res,416,{...headers,'content-range':'bytes */'+info.size},'');
    if(range[1]){
      start=Number(range[1]);
      end=range[2]?Math.min(Number(range[2]),end):end;
    }else{
      const suffix=Number(range[2]);
      start=Math.max(0,info.size-suffix);
    }
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=info.size||end<start)return send(req,res,416,{...headers,'content-range':'bytes */'+info.size},'');
    status=206;
    headers['content-range']='bytes '+start+'-'+end+'/'+info.size;
  }
  headers['content-length']=Math.max(0,end-start+1);
  traceMedia(req,res,status,headers);
  res.writeHead(status,headers);
  if(req.method==='HEAD'||!info.size)return res.end();
  const stream=createReadStream(file,{start,end});
  stream.on('error',()=>res.destroy());
  res.on('close',()=>stream.destroy());
  stream.pipe(res);
}
createServer((req,res)=>{serve(req,res).catch(error=>{console.error(error);if(!res.headersSent)res.writeHead(500);res.end()})}).listen(4173,'127.0.0.1');
