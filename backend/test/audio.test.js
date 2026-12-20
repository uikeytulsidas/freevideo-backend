const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ensureAudio } = require('../src/services/ytdlp.service');
const ffmpeg = require('@ffmpeg-installer/ffmpeg').path;
const ffprobe = require('@ffprobe-installer/ffprobe').path;

test('MP4 delivery rejects silent files and converts MP3 audio to AAC', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'freevideo-sound-'));
  const file = path.join(dir, 'clip.mp4');
  t.after(() => {
    fs.rmSync(file, { force: true });
    fs.rmdirSync(dir);
  });
  const source = ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=size=64x64:duration=1'];
  execFileSync(ffmpeg, [...source, '-an', '-c:v', 'mpeg4', file]);
  await assert.rejects(ensureAudio(file), { code: 'AUDIO_MISSING' });
  execFileSync(ffmpeg, [...source, '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-c:v', 'mpeg4', '-c:a', 'libmp3lame', file]);
  await ensureAudio(file);
  const codec = execFileSync(ffprobe, ['-v', 'error', '-select_streams', 'a:0',
    '-show_entries', 'stream=codec_name', '-of', 'default=nw=1:nk=1', file], { encoding: 'utf8' });
  assert.equal(codec.trim(), 'aac');
  const converted = fs.readFileSync(file);
  await ensureAudio(file);
  assert.deepEqual(fs.readFileSync(file), converted);
});
