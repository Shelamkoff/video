import {requireMediaUrl} from '../source.js';

const namespace='http://www.iab.net/videosuite/vmap';
const versions=new Set(['1.0','1.0.1']);
const trackingEvents=new Set(['breakStart','breakEnd','error']);

export class VmapFormatError extends Error {
  constructor(message){super(message);this.name='VmapFormatError'}
}
export class VmapUnsupportedError extends Error {
  constructor(message){super(message);this.name='VmapUnsupportedError'}
}
function fail(message){throw new VmapFormatError(message)}
function unsupported(message){throw new VmapUnsupportedError(message)}
function text(value,name){
  if(typeof value!=='string'||!value.trim())fail('Missing '+name);
  return value.trim();
}
function elements(node){return Array.from(node.children)}
function named(node,name){return node.namespaceURI===namespace&&node.localName===name}
function assertChildren(node,names){
  for(const child of elements(node))if(!names.some(name=>named(child,name)))fail('Unexpected VMAP element: '+child.localName);
}
function single(node,name){
  const found=elements(node).filter(child=>named(child,name));
  if(found.length>1)fail('Duplicate VMAP '+name);
  return found[0]??null;
}
function simple(node,name){
  if(elements(node).length)fail('Expected plain text for '+name);
  return text(node.textContent,name);
}
function optionalBoolean(node,name){
  const value=node.getAttribute(name);
  if(value===null)return null;
  if(value==='true'||value==='1')return true;
  if(value==='false'||value==='0')return false;
  fail('Invalid boolean '+name);
}
function milliseconds(value){
  const match=/^(\d+):([0-5]\d):([0-5]\d)(?:\.(\d{1,3}))?$/.exec(value);
  if(!match)fail('Invalid VMAP time: '+value);
  const millis=(Number(match[1])*3600+Number(match[2])*60+Number(match[3]))*1000+Number((match[4]??'').padEnd(3,'0'));
  if(!Number.isSafeInteger(millis))fail('VMAP time exceeds precise millisecond range');
  return millis;
}
// Only borrow the millisecond clock when it round-trips exactly. Host
// coordinates between ticks must retain their original precision.
function exactMillis(seconds){
  const value=Math.round(seconds*1000);
  return Number.isSafeInteger(value)&&value/1000===seconds?value:null;
}
// Number durations between millisecond ticks are exact binary fractions.
// Determine the last repeat against the mathematical percentage remainder,
// not a rounded sum of two seconds values. An integer bound also preserves
// the expansion limit when the terminal occurrence is only one ulp away.
function percentageRepeatLimit(duration,percent,repeatMillis){
  const durationMillis=exactMillis(duration);
  let numerator,denominator;
  if(durationMillis!==null){
    numerator=BigInt(durationMillis)*BigInt(100-percent);
    denominator=100n;
  }else{
    const bits=new DataView(new ArrayBuffer(8));
    bits.setFloat64(0,duration);
    const raw=bits.getBigUint64(0);
    const exponent=Number((raw>>52n)&0x7ffn);
    const mantissa=(raw&((1n<<52n)-1n))+(exponent===0?0n:1n<<52n);
    // duration * (100 - percent) * 10 is the remaining milliseconds.
    numerator=mantissa*BigInt(100-percent)*10n;
    denominator=1n;
    const power=exponent===0?-1074:exponent-1075;
    if(power>=0)numerator<<=BigInt(power);
    else denominator<<=BigInt(-power);
  }
  // n * repeatMillis must be strictly less than the remaining fraction.
  return (numerator-1n)/(denominator*BigInt(repeatMillis));
}
function resolveOffset(value,duration,resolveOpportunity){
  if(value==='start')return {time:0,clockMillis:0};
  if(value==='end')return {time:'end',clockMillis:null};
  if(/^\d+%$/.test(value)){
    const percent=Number(value.slice(0,-1));
    if(percent>100)fail('VMAP percentage exceeds 100');
    if(percent===0)return {time:0,clockMillis:0};
    if(percent===100)return {time:'end',clockMillis:null};
    if(duration===undefined)unsupported('VMAP percentage requires known content duration');
    const durationMillis=exactMillis(duration);
    if(durationMillis!==null){
      const product=durationMillis*percent;
      if(Number.isSafeInteger(product)&&product%100===0){
        const clockMillis=product/100;
        return {time:clockMillis/1000,clockMillis,percent};
      }
    }
    return {time:duration*(percent/100),clockMillis:null,percent};
  }
  if(/^#[1-9]\d*$/.test(value)){
    const index=Number(value.slice(1));
    if(!Number.isSafeInteger(index))fail('Invalid VMAP opportunity index');
    if(!resolveOpportunity)unsupported('VMAP opportunity requires an explicit resolver');
    const result=resolveOpportunity(index);
    if(result==='pre')return {time:0,clockMillis:0};
    if(result==='post')return {time:'end',clockMillis:null};
    if(!Number.isFinite(result)||result<0)fail('Invalid resolved opportunity');
    return {time:result,clockMillis:exactMillis(result)};
  }
  const clockMillis=milliseconds(value);
  return {time:clockMillis/1000,clockMillis};
}
function uri(node,name){
  const value=simple(node,name);
  // Preserve macros and relative references for the host's request policy.
  // Never perform an implicit request or evaluate a URI as markup.
  try{return requireMediaUrl(value,false)}
  catch{fail('Invalid HTTP(S) '+name)}
}
function extensions(node,serialize){
  const value=single(node,'Extensions');
  if(!value)return Object.freeze([]);
  assertChildren(value,['Extension']);
  return Object.freeze(elements(value).map(child=>serialize(child)));
}
function sourceOf(node,serialize){
  if(!node)return null;
  assertChildren(node,['VASTAdData','VASTData','AdTagURI','CustomAdData']);
  const children=elements(node);
  if(children.length!==1)fail('AdSource must contain exactly one response');
  const child=children[0];
  const common={
    id:node.getAttribute('id'),
    allowMultipleAds:optionalBoolean(node,'allowMultipleAds'),
    followRedirects:optionalBoolean(node,'followRedirects')
  };
  if(named(child,'AdTagURI'))return Object.freeze({...common,kind:'tag',templateType:text(child.getAttribute('templateType'),'templateType'),uri:uri(child,'ad tag URI')});
  if(named(child,'CustomAdData'))return Object.freeze({...common,kind:'custom',templateType:text(child.getAttribute('templateType'),'templateType'),data:simple(child,'custom ad data')});
  const vast=elements(child);
  if(vast.length!==1||vast[0].localName!=='VAST'||vast[0].namespaceURI===namespace)fail('Expected embedded VAST root');
  return Object.freeze({...common,kind:'vast',xml:serialize(vast[0])});
}
function trackingOf(node){
  if(!node)return Object.freeze([]);
  assertChildren(node,['Tracking']);
  return Object.freeze(elements(node).map(child=>{
    const event=child.getAttribute('event');
    if(!trackingEvents.has(event))fail('Invalid VMAP tracking event');
    return Object.freeze({event,uri:uri(child,'tracking URI')});
  }));
}

/**
 * Compile a linear VMAP document to the library's existing scheduling contract.
 * No XML is fetched, no tracking URI is requested, and VAST execution remains
 * the responsibility of an explicitly configured provider.
 */
export function createVmapPlan(xml,{
  duration,maxBreaks=1000,resolveOpportunity,
  parseXml=typeof globalThis.DOMParser==='function'?value=>new globalThis.DOMParser().parseFromString(value,'application/xml'):null,
  serializeXml=typeof globalThis.XMLSerializer==='function'?node=>new globalThis.XMLSerializer().serializeToString(node):null
}={}){
  if(typeof xml!=='string'||!xml.trim())fail('Expected VMAP XML');
  if(/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml))fail('VMAP DTDs and entity declarations are not supported');
  if(typeof parseXml!=='function'||typeof serializeXml!=='function')throw new TypeError('Expected XML parser and serializer');
  if(resolveOpportunity!==undefined&&typeof resolveOpportunity!=='function')throw new TypeError('Expected opportunity resolver');
  if(duration!==undefined&&(!Number.isFinite(duration)||duration<=0))throw new RangeError('Content duration must be positive and finite');
  if(!Number.isSafeInteger(maxBreaks)||maxBreaks<=0)throw new RangeError('maxBreaks must be a positive safe integer');
  const document=parseXml(xml),root=document?.documentElement;
  if(!root||document.doctype||document.getElementsByTagNameNS('*','parsererror').length||!named(root,'VMAP'))fail('Invalid VMAP document');
  const version=root.getAttribute('version');
  if(!versions.has(version))unsupported('Unsupported VMAP version');
  assertChildren(root,['AdBreak','Extensions']);
  const rootExtensions=extensions(root,serializeXml);
  const descriptors=[];
  const append=(entry,time,occurrence)=>{
    if(descriptors.length>=maxBreaks)throw new RangeError('VMAP expanded schedule exceeds maxBreaks');
    const position=time==='end'||duration!==undefined&&time===duration?'post':time===0?'pre':time;
    if(typeof position==='number'&&(position<=0||duration!==undefined&&position>duration))fail('Ad break outside content duration');
    const id=JSON.stringify(['vmap',entry.index,occurrence]);
    descriptors.push(Object.freeze({...entry,id,position,occurrence}));
  };
  let index=0;
  for(const node of elements(root)){
    if(!named(node,'AdBreak'))continue;
    assertChildren(node,['AdSource','TrackingEvents','Extensions']);
    const breakType=text(node.getAttribute('breakType'),'breakType');
    if(breakType!=='linear')unsupported('Only linear VMAP ad breaks are scheduled by this controller');
    const timeOffset=text(node.getAttribute('timeOffset'),'timeOffset');
    const {time,clockMillis,percent}=resolveOffset(timeOffset,duration,resolveOpportunity);
    const rawRepeat=node.getAttribute('repeatAfter');
    const repeatMillis=rawRepeat===null?null:milliseconds(rawRepeat);
    const repeatAfter=repeatMillis===null?null:repeatMillis/1000;
    if(repeatAfter!==null){
      if(repeatAfter<=0)fail('repeatAfter must be positive');
      if(duration===undefined)unsupported('VMAP repeatAfter requires known content duration');
      if(time==='end'||time===duration)unsupported('Repeating a post-roll is not supported');
    }
    const entry=Object.freeze({
      index:index++,breakId:node.getAttribute('breakId'),timeOffset,repeatAfter,
      source:sourceOf(single(node,'AdSource'),serializeXml),
      tracking:trackingOf(single(node,'TrackingEvents')),
      extensions:extensions(node,serializeXml)
    });
    append(entry,time,0);
    if(repeatAfter!==null){
      let previous=time;
      const limit=percent===undefined?null:percentageRepeatLimit(duration,percent,repeatMillis);
      for(let n=1;;n++){
        if(limit!==null&&BigInt(n)>limit)break;
        // Clock offsets and repeat intervals are specified in milliseconds.
        // Add these integers before conversion to seconds, avoiding a
        // rounded-down occurrence exactly at the content end.
        const combined=clockMillis===null?null:clockMillis+n*repeatMillis;
        const next=Number.isSafeInteger(combined)?combined/1000:time+n*repeatAfter;
        if(!Number.isFinite(next)||next>=duration)break;
        if(next<=previous)fail('Unrepresentable repeated VMAP offset');
        append(entry,next,n);
        previous=next;
      }
    }
  }
  // Sort on the content timeline; ties preserve document/occurrence order.
  const order=value=>value.position==='pre'?-Infinity:value.position==='post'?Infinity:value.position;
  descriptors.sort((a,b)=>order(a)-order(b)||a.index-b.index||a.occurrence-b.occurrence);
  const breaks=Object.freeze(descriptors);
  const schedule=Object.freeze(breaks.map(({id,position})=>Object.freeze({id,position})));
  const byId=new Map(breaks.map(entry=>[entry.id,entry]));
  return Object.freeze({
    version,breaks,schedule,extensions:rootExtensions,
    getBreak(id){return byId.get(id)??null}
  });
}

/**
 * Build a fresh IMA request for one VAST response from an explicitly resolved
 * plan. Do not silently drop VMAP-level tracking or unsupported ad policies.
 */
export function createVmapImaRequestFactory({getPlan,createRequest}={}){
  if(typeof getPlan!=='function'||typeof createRequest!=='function')throw new TypeError('Expected VMAP plan resolver and IMA request factory');
  return async context=>{
    if(context.signal.aborted)throw context.signal.reason;
    const plan=getPlan(context);
    if(context.signal.aborted)throw context.signal.reason;
    const entry=plan?.getBreak(context.break.id);
    // Resolving a plan and its break may execute application code. Do not
    // allocate an IMA request, or return no-fill, after it cancels playback.
    if(context.signal.aborted)throw context.signal.reason;
    if(!entry||entry.position!==context.break.position)throw new VmapFormatError('Ad break does not belong to the current VMAP plan');
    if(plan.extensions.length||entry.extensions.length||entry.tracking.length)unsupported('VMAP extensions/tracking require a host-aware provider');
    const source=entry.source;
    if(!source)return null;
    if(source.allowMultipleAds===false||source.followRedirects===false)unsupported('VMAP ad source policy requires a host-aware provider');
    if(source.kind==='custom'||source.kind==='tag'&&!/^vast(?:[1-4])?$/i.test(source.templateType))unsupported('Unsupported VAST request template');
    const request=await createRequest(context,entry);
    if(context.signal.aborted)throw context.signal.reason;
    if(!request||typeof request!=='object')throw new TypeError('Expected a fresh IMA AdsRequest');
    // Require a fresh request, including when its preconfigured source has
    // the same kind as the VMAP source. Empty SDK defaults remain valid.
    if(request.adsResponse)throw new TypeError('IMA request already contains an inline response');
    if(request.adTagUrl)throw new TypeError('IMA request already contains an ad tag URL');
    if(source.kind==='tag')request.adTagUrl=source.uri;
    else request.adsResponse=source.xml;
    return request;
  };
}
