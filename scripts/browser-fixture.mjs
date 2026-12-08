import { mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
mkdirSync('.test-media', { recursive: true });
execFileSync('ffmpeg', [
  '-hide_banner', '-loglevel', 'error', '-y',
  '-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=24',
  '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
  '-t', '12', '-c:v', 'libvpx', '-b:v', '300k', '-threads', '1',
  '-c:a', 'libopus', '.test-media/fixture.webm'
], { stdio: 'inherit' });
