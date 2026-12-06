import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLocalMode, splitFiles, baseName, memoryKeyOf, playableMime } from '../src/local-file.mjs';
import { videoKey } from '../src/player-memory.mjs';

const file = (name, type = '', size = 10) => ({ name, type, size });

test('isLocalMode: only ?local=1', () => {
  assert.equal(isLocalMode({ search: '?local=1' }), true);
  assert.equal(isLocalMode({ search: '?url=x' }), false);
  assert.equal(isLocalMode({ search: '' }), false);
});

test('splitFiles: first media file + subtitle files, the rest ignored', () => {
  const r = splitFiles([file('notes.txt', 'text/plain'), file('Show.en.srt'), file('Show.mkv'), file('b.mp4', 'video/mp4'), file('Show.ass')]);
  assert.equal(r.media.name, 'Show.mkv'); // no MIME type (Windows/Android often give none for .mkv)
  assert.deepEqual(r.subtitles.map(f => f.name), ['Show.en.srt', 'Show.ass']);
  assert.equal(splitFiles([file('a.srt')]).media, null);
  assert.equal(splitFiles([file('song', 'audio/mpeg')]).media.name, 'song');
  assert.equal(splitFiles([file('x.vtt', 'text/vtt')]).media, null); // a subtitle is never the video
});

test('baseName, memory key per name + size (parsed by videoKey)', () => {
  assert.equal(baseName('My Show S01E02.mkv'), 'My Show S01E02');
  assert.equal(baseName('noext'), 'noext');
  const k1 = videoKey(memoryKeyOf(file('a b.mp4', '', 100)));
  assert.equal(k1, videoKey(memoryKeyOf(file('a b.mp4', '', 100))));
  assert.notEqual(k1, videoKey(memoryKeyOf(file('a b.mp4', '', 101))));
  assert.notEqual(k1, videoKey(memoryKeyOf(file('c.mp4', '', 100))));
});

test('playableMime: the file type when playable, else video/mp4', () => {
  assert.equal(playableMime(file('a.webm', 'video/webm'), () => 'maybe'), 'video/webm');
  assert.equal(playableMime(file('a.mkv', 'video/x-matroska'), () => ''), 'video/mp4');
  assert.equal(playableMime(file('a.mkv', ''), () => 'probably'), 'video/mp4');
});
