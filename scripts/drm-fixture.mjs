import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

// Only synthetic media and disposable test keys. No production key or license service.
const directory=fileURLToPath(new URL('../.test-media/drm/',import.meta.url));
const work=mkdtempSync(join(tmpdir(),'video-clearkey-'));
const input=join(work,'source.mp4');
const packager=process.env.SHAKA_PACKAGER??'packager';
try{
  // Fail before generating media if the required tool is unavailable.
  execFileSync(packager,['--version'],{stdio:'inherit'});
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y',
    '-f','lavfi','-i','testsrc2=size=480x270:rate=24',
    '-f','lavfi','-i','sine=frequency=440:sample_rate=48000',
    '-t','12','-c:v','libx264','-preset','ultrafast','-profile:v','baseline',
    '-pix_fmt','yuv420p','-g','48','-keyint_min','48','-sc_threshold','0','-threads','1',
    '-c:a','aac','-b:a','64k','-movflags','+faststart',input],{stdio:'inherit'});
  rmSync(directory,{recursive:true,force:true});
  mkdirSync(directory,{recursive:true});
  const keys=['AUDIO','VIDEO'].map(label=>({label,id:randomBytes(16).toString('hex'),key:randomBytes(16).toString('hex')}));
  execFileSync(packager,[
    `in=${input},stream=audio,init_segment=audio-init.mp4,segment_template=audio-$Number$.m4s,drm_label=AUDIO`,
    `in=${input},stream=video,init_segment=video-init.mp4,segment_template=video-$Number$.m4s,drm_label=VIDEO`,
    '--enable_raw_key_encryption','--keys',keys.map(({label,id,key})=>`label=${label}:key_id=${id}:key=${key}`).join(','),
    '--protection_scheme','cenc','--clear_lead','0','--segment_duration','2',
    '--generate_static_live_mpd','--mpd_output','index.mpd'
  ],{cwd:directory,stdio:'inherit'});
  const manifest=readFileSync(join(directory,'index.mpd'),'utf8');
  if(!/\btype="static"/.test(manifest)||!/urn:mpeg:dash:mp4protection:2011/.test(manifest))throw Error('Expected protected static DASH fixture');
  const ids=[...manifest.matchAll(/\bdefault_KID="([0-9a-f-]+)"/gi)].map(match=>match[1].replaceAll('-','').toLowerCase());
  if(!keys.every(({id})=>ids.includes(id)))throw Error('Protected fixture does not declare both generated key IDs');
  writeFileSync(join(directory,'keys.json'),JSON.stringify(Object.fromEntries(keys.map(({id,key})=>[id,key]))));
  // Explicit unencrypted control for testing element reuse, never an automatic fallback.
  copyFileSync(input,join(directory,'clear-control.mp4'));
  console.log('Generated synthetic CENC DASH fixture with two disposable ClearKey keys');
}finally{rmSync(work,{recursive:true,force:true})}
