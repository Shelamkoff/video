import { mkdirSync, writeFileSync } from 'node:fs';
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
ffmpeg(['-i','.test-media/fixture.mp4','-c','copy','-f','hls','-hls_time','2','-hls_playlist_type','vod','-hls_segment_type','fmp4','.test-media/hls/index.m3u8']);
ffmpeg(['-i','.test-media/fixture.mp4','-c','copy','-f','dash','-seg_duration','2','-use_template','1','-use_timeline','1','-adaptation_sets','id=0,streams=v id=1,streams=a','.test-media/dash/index.mpd']);

mkdirSync('.test-media/hls/low', {recursive:true});
ffmpeg(['-i','.test-media/fixture.mp4','-vf','scale=320:180','-c:v','libx264','-preset','ultrafast','-profile:v','baseline','-pix_fmt','yuv420p','-g','48','-keyint_min','48','-sc_threshold','0','-threads','1','-c:a','copy','.test-media/hls/low/source.mp4']);
ffmpeg(['-i','.test-media/hls/low/source.mp4','-c','copy','-f','hls','-hls_time','2','-hls_playlist_type','vod','-hls_segment_type','fmp4','.test-media/hls/low/index.m3u8']);
writeFileSync('.test-media/hls/master.m3u8', [
  '#EXTM3U','#EXT-X-VERSION:7',
  '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=480x270','index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=320x180','low/index.m3u8',''
].join('\n'));
