import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
mkdirSync('.test-media', { recursive: true });
execFileSync('ffmpeg', [
  '-hide_banner', '-loglevel', 'error', '-y',
  '-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=24',
  '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
  '-t', '12', '-c:v', 'libvpx', '-b:v', '300k', '-threads', '1',
  '-c:a', 'libopus', '.test-media/fixture.webm'
], { stdio: 'inherit' });

mkdirSync('.test-media/hls', { recursive: true });
mkdirSync('.test-media/dash', { recursive: true });
const ffmpeg = args => execFileSync('ffmpeg', ['-hide_banner','-loglevel','error','-y',...args], {stdio:'inherit'});
// Encode independent progressive clips directly, rather than inheriting
// timestamps or edit-list offsets from a prior Opus/WebM transcode.
function progressive(file,pattern,frequency){
  ffmpeg(['-f','lavfi','-i',pattern+'=size=480x270:rate=24','-f','lavfi','-i','sine=frequency='+frequency+':sample_rate=48000',
    '-t','12','-c:v','libx264','-preset','ultrafast','-profile:v','baseline','-pix_fmt','yuv420p','-g','48','-keyint_min','48','-sc_threshold','0','-threads','1',
    '-c:a','aac','-b:a','64k','-movflags','+faststart',file]);
  const duration=Number(execFileSync('ffprobe',['-v','error','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',file],{encoding:'utf8'}).trim());
  if(!(duration>11.9&&duration<12.1))throw Error('Invalid test clip duration: '+duration);
  console.log('Progressive fixture',file,duration);
}
progressive('.test-media/fixture.mp4','testsrc2',440);
progressive('.test-media/fixture-bunny.mp4','smptebars',660);
// A short silent synthetic clip isolates preview layout from audio/playback.
ffmpeg(['-f','lavfi','-i','color=c=green:size=160x90:rate=12','-t','4','-an','-c:v','libx264','-preset','ultrafast','-profile:v','baseline','-pix_fmt','yuv420p','-threads','1','-movflags','+faststart','.test-media/preview-fit.mp4']);
ffmpeg(['-i','.test-media/fixture.mp4','-c','copy','-f','hls','-hls_time','2','-hls_playlist_type','vod','-hls_segment_type','fmp4','.test-media/hls/index.m3u8']);
ffmpeg(['-i','.test-media/fixture.mp4','-c','copy','-f','dash','-seg_duration','2','-use_template','1','-use_timeline','1','-adaptation_sets','id=0,streams=v id=1,streams=a','.test-media/dash/index.mpd']);

// Silent DASH variants carry explicit absent-audio descriptors in Shaka.
// Separate encodes give the native decoder genuine alternate dimensions.
mkdirSync('.test-media/dash-silent-ladder',{recursive:true});
ffmpeg(['-f','lavfi','-i','testsrc2=size=480x270:rate=24:duration=12','-filter_complex_threads','1',
  '-filter_complex','[0:v]split=2[a][b];[a]scale=320:180[lo];[b]scale=480:270[hi]',
  '-map','[lo]','-map','[hi]','-an','-c:v','libx264','-threads','1','-preset','ultrafast','-profile:v','baseline','-pix_fmt','yuv420p',
  '-g','48','-keyint_min','48','-sc_threshold','0','-b:v:0','250k','-b:v:1','600k','-f','dash','-seg_duration','2',
  '-adaptation_sets','id=0,streams=v','.test-media/dash-silent-ladder/index.mpd']);

mkdirSync('.test-media/hls/low', {recursive:true});
ffmpeg(['-i','.test-media/fixture.mp4','-vf','scale=320:180','-c:v','libx264','-preset','ultrafast','-profile:v','baseline','-pix_fmt','yuv420p','-g','48','-keyint_min','48','-sc_threshold','0','-threads','1','-c:a','copy','.test-media/hls/low/source.mp4']);
ffmpeg(['-i','.test-media/hls/low/source.mp4','-c','copy','-f','hls','-hls_time','2','-hls_playlist_type','vod','-hls_segment_type','fmp4','.test-media/hls/low/index.m3u8']);
writeFileSync('.test-media/hls/master.m3u8', [
  '#EXTM3U','#EXT-X-VERSION:7',
  '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=YES,FORCED=NO,URI="subs/en.m3u8"',
  '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="French",LANGUAGE="fr",DEFAULT=NO,AUTOSELECT=YES,FORCED=NO,URI="subs/fr.m3u8"',
  '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=480x270,SUBTITLES="subs"','index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=320x180,SUBTITLES="subs"','low/index.m3u8',''
].join('\n'));

mkdirSync('.test-media/hls/subs',{recursive:true});
for(const [language,label] of [['en','English sample'],['fr','Exemple français']]){
  writeFileSync('.test-media/hls/subs/'+language+'.m3u8',[
    '#EXTM3U','#EXT-X-VERSION:3','#EXT-X-TARGETDURATION:12','#EXT-X-MEDIA-SEQUENCE:0',
    '#EXTINF:12.0,',language+'.vtt','#EXT-X-ENDLIST',''
  ].join('\n'));
  writeFileSync('.test-media/hls/subs/'+language+'.vtt','WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:0\n\n00:00.000 --> 00:11.900\n'+label+'\n');
}
writeFileSync('.test-media/native-chapters.vtt','WEBVTT\n\n00:00.000 --> 00:06.000\nOpening\n\n00:06.000 --> 00:12.000\nFinale\n');
writeFileSync('.test-media/dash/captions.vtt','WEBVTT\n\n00:00.000 --> 00:11.900\nDASH sample captions\n');

const livePlaylist=readFileSync('.test-media/hls/index.m3u8','utf8')
  .split('\n').filter(line=>!line.startsWith('#EXT-X-PLAYLIST-TYPE:')&&line!=='#EXT-X-ENDLIST').join('\n');
writeFileSync('.test-media/hls/live.m3u8',livePlaylist);
