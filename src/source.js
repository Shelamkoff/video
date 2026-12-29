// Internal construction option for a normalized source owned by an opening session.
export const sessionSource = Symbol('sessionSource');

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
