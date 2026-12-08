import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseVideoThumbnails} from '../src/thumbnails.js';
const options={baseURL:'https://cdn.example/preview/index.vtt'};
const parse=text=>parseVideoThumbnails('WEBVTT\n\n'+text,options);
test('parses relative and absolute images, sprite fragments and half-open lookup',()=>{
  const index=parse('00:10.000 --> 00:20.000\nsprite.jpg#xywh=160,0,160,90\n\nfirst\n00:00.000 --> 00:10.000\nsprite.jpg#xywh=pixel:0,0,160,90\n\n00:30.000 --> 00:40.000\nhttps://images.example/frame.png');
  assert.equal(index.at(0).region.x,0);
  assert.deepEqual(index.at(10),{start:10,end:20,url:'https://cdn.example/preview/sprite.jpg',region:{x:160,y:0,width:160,height:90}});
  assert.equal(index.at(20),null);assert.equal(index.at(40),null);
  assert.equal(index.at(31).region,null);
  assert.equal(Object.isFrozen(index.items[1].region),true);
  assert.equal(Object.isFrozen(index.items),true);
});
test('accepts BOM, CRLF, header metadata, notes and hour timestamps',()=>{
  const index=parseVideoThumbnails('\uFEFFWEBVTT thumbnails\r\nKind: metadata\r\n\r\nNOTE test\r\nignored\r\n\r\n01:00:00.000 --> 01:00:05.000 align:start\r\nframe.png\r\n',options);
  assert.equal(index.at(3600).url,'https://cdn.example/preview/frame.png');
  assert.equal(index.at(3599.999),null);
  assert.equal(index.at(Infinity),null);
});
test('rejects invalid headers, unsafe URLs, unsupported fragments and invalid timing',()=>{
  assert.throws(()=>parseVideoThumbnails('bad',options),TypeError);
  assert.throws(()=>parseVideoThumbnails('WEBVTT\n00:00.000 --> 00:01.000\nframe.png',options),TypeError);
  for(const image of ['javascript:alert(1)','data:image/svg+xml,test','https://a:b@example.com/a.png','a.png#xywh=percent:0,0,10,10','a.png#unknown','a.png#xywh=0,0,0,10']){
    assert.throws(()=>parse('00:00.000 --> 00:01.000\n'+image));
  }
  assert.throws(()=>parse('00:60.000 --> 01:00.000\nimage.jpg'),TypeError);
  assert.throws(()=>parse('00:01.000 --> 00:01.000\nimage.jpg'),RangeError);
  assert.throws(()=>parse('00:00.000 --> 00:02.000\na.jpg\n\n00:01.000 --> 00:03.000\nb.jpg'),RangeError);
  assert.throws(()=>parse('00:00.000 --> 00:01.000\na.jpg\nb.jpg'),TypeError);
});


test('thumbnail parser rejects invalid input, base URLs and unsafe numeric boundaries',()=>{
  assert.throws(()=>parseVideoThumbnails(null,options),TypeError);
  assert.throws(()=>parseVideoThumbnails('WEBVTT'),TypeError);
  assert.throws(()=>parseVideoThumbnails('WEBVTT',{baseURL:'relative.vtt'}),TypeError);
  for(const baseURL of ['ftp://cdn.example/a.vtt','https://user@cdn.example/a.vtt','https://:secret@cdn.example/a.vtt']){
    assert.throws(()=>parseVideoThumbnails('WEBVTT',{baseURL}),TypeError);
  }
  assert.throws(()=>parseVideoThumbnails('x'.repeat(8*1024*1024+1),options),RangeError);
  assert.throws(()=>parseVideoThumbnails('WEBVTT --> bad',options),TypeError);
  assert.throws(()=>parse('9999999999999:00:00.000 --> 9999999999999:00:01.000\nframe.png'),RangeError);
  assert.throws(()=>parse('00:00.000 --> 00:01.000\na b.jpg'),TypeError);
  for(const region of ['9007199254740991,0,1,1','0,9007199254740991,1,1','0,0,1,0']){
    assert.throws(()=>parse('00:00.000 --> 00:01.000\na.png#xywh='+region),RangeError);
  }
});

test('thumbnail parser accepts empty indexes and ignores non-cue blocks',()=>{
  const index=parse('STYLE\n::cue { color: red }\n\nREGION\nid: thumbnails\n\nNOTE sample\nignored\n\n');
  assert.deepEqual(index.items,[]);
  assert.equal(index.at(0),null);
  assert.equal(index.at(-1),null);
  assert.equal(index.at(NaN),null);
});
