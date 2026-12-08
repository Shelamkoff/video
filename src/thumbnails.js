const maxCues = 50000;
const maxTextLength = 8 * 1024 * 1024;

function time(value) {
  const match = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/.exec(value);
  if (!match) throw new TypeError('Invalid WebVTT thumbnail timestamp');
  const milliseconds = ((Number(match[1] ?? 0)*60 + Number(match[2]))*60+Number(match[3]))*1000+Number(match[4]);
  if (!Number.isSafeInteger(milliseconds)) throw new RangeError('Thumbnail timestamp out of range');
  return milliseconds/1000;
}

function imageReference(reference, baseURL) {
  const url = new URL(reference,baseURL);
  if (!['http:','https:'].includes(url.protocol)||url.username||url.password) throw new TypeError('Unsupported thumbnail image URL');
  let region = null;
  if (url.hash) {
    const match = /^#xywh=(?:pixel:)?(\d+),(\d+),(\d+),(\d+)$/.exec(url.hash);
    if (!match) throw new TypeError('Only pixel xywh image fragments are supported');
    const [x,y,width,height] = match.slice(1).map(Number);
    if (![x,y,width,height,x+width,y+height].every(Number.isSafeInteger)||width<1||height<1) throw new RangeError('Invalid sprite region');
    region = Object.freeze({x,y,width,height});
    url.hash = '';
  }
  return {url:url.href,region};
}

/**
 * Parse a WebVTT image-thumbnail sidecar. Cues must contain a single image URL
 * with an optional pixel sprite fragment. Non-overlapping intervals are indexed.
 */
export function parseVideoThumbnails(text,{baseURL}={}) {
  if(typeof text !== 'string') throw new TypeError('WebVTT text is required');
  if(text.length > maxTextLength) throw new RangeError('Thumbnail WebVTT exceeds size limit');
  if(typeof baseURL !== 'string') throw new TypeError('Thumbnail WebVTT requires an absolute baseURL');
  const base = new URL(baseURL);
  if(!['http:','https:'].includes(base.protocol)||base.username||base.password) throw new TypeError('Invalid thumbnail base URL');
  const lines=text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').split('\n');
  if(!/^WEBVTT(?:[ \t][^\n]*)?$/.test(lines[0])||lines[0].includes('-->')) throw new TypeError('Missing WEBVTT header');
  let position=1;
  while(position<lines.length&&lines[position].trim()!=='') {
    if(lines[position].includes('-->')) throw new TypeError('Missing blank line after WebVTT header');
    position++;
  }
  const cues=[];
  while(position<lines.length) {
    while(position<lines.length&&!lines[position].trim()) position++;
    if(position===lines.length)break;
    const block=[];
    while(position<lines.length&&lines[position].trim()) block.push(lines[position++]);
    if(/^(?:NOTE(?:[ \t]|$)|STYLE$|REGION$)/.test(block[0]))continue;
    const timingIndex=block[0].includes('-->')?0:1;
    const match=/^(\S+)[ \t]+-->[ \t]+(\S+)(?:[ \t].*)?$/.exec(block[timingIndex]??'');
    if(!match||block.length!==timingIndex+2)throw new TypeError('Thumbnail cue must contain timing and one image reference');
    const start=time(match[1]),end=time(match[2]);
    if(end<=start)throw new RangeError('Thumbnail cue end must follow start');
    const reference=block[timingIndex+1].trim();
    if(!reference||/[\u0000-\u0020\u007f]/.test(reference))throw new TypeError('Invalid thumbnail image reference');
    cues.push(Object.freeze({start,end,...imageReference(reference,base.href)}));
    if(cues.length>maxCues)throw new RangeError('Too many thumbnail cues');
  }
  cues.sort((a,b)=>a.start-b.start);
  for(let i=1;i<cues.length;i++) if(cues[i-1].end>cues[i].start) throw new RangeError('Overlapping thumbnail cues');
  const items=Object.freeze(cues);
  return Object.freeze({items,at(seconds){
    if(!Number.isFinite(seconds)||seconds<0)return null;
    let low=0,high=items.length;
    while(low<high){
      const mid=low+Math.floor((high-low)/2);
      if(items[mid].start<=seconds)low=mid+1;else high=mid;
    }
    const cue=items[low-1];
    return cue&&seconds<cue.end?cue:null;
  }});
}
