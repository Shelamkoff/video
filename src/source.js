// Internal construction option for a normalized source owned by an opening session.
export const sessionSource = Symbol('sessionSource');

const youtubeHosts=new Set(['youtube.com','www.youtube.com','m.youtube.com','music.youtube.com','youtube-nocookie.com','www.youtube-nocookie.com','youtu.be']);

// Source selection and SDK cue confirmation must recognize the same URLs.
export function youtubeIdFromUrl(url){
  if(!youtubeHosts.has(url.hostname)||!['http:','https:'].includes(url.protocol))return null;
  if(url.port)throw new TypeError('Unsupported YouTube URL port');
  if(url.username||url.password)throw new TypeError('Media URLs must not contain credentials');
  let id;
  if(url.hostname==='youtu.be')id=/^\/([^/]+)\/?$/.exec(url.pathname)?.[1];
  else if(url.pathname==='/watch')id=url.searchParams.get('v');
  else id=/^\/(?:embed|shorts|live)\/([^/]+)\/?$/.exec(url.pathname)?.[1];
  if(!/^[A-Za-z0-9_-]{11}$/.test(id??''))throw new TypeError('URL does not identify a YouTube video');
  return id;
}

export function normalizeVideoSource(source){
  if(source===null||typeof source!=="object")throw new TypeError("Video source must be an object");
  const {kind,src}=source;
  if(typeof kind!=="string"||!kind.trim()||typeof src!=="string"||!src.trim()||/[\u0000-\u001f\u007f]/.test(src))throw new TypeError("Video source requires a kind and a nonempty src");
  return Object.freeze({kind,src:src.trim()});
}

export function requireSourceKind(source,kind){
  const normalized=normalizeVideoSource(source);
  if(normalized.kind!==kind)throw new TypeError(`Expected ${kind} video source`);
  return normalized.src;
}

export function requireMediaUrl(src,allowBlob){
  const url=new URL(src,"https://media.invalid/");
  if(url.protocol!=="http:"&&url.protocol!=="https:"&&!(allowBlob&&url.protocol==="blob:"))throw new TypeError("Unsupported media URL scheme");
  if(url.username||url.password)throw new TypeError("Media URLs must not contain credentials");
  return src;
}
