// Unit tests for src/save-file.mjs: which way a finished file is saved. The real saving is covered by
// the browser tests (tests/e2e/chromium.test.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveBlob, canTrackDownloads } from '../src/save-file.mjs';

// A browser with the downloads API; `download` is what downloads.download does.
function setup({ os, firefox, download }) {
  const calls = { api: [], links: [] };
  globalThis.document = {
    body: { appendChild() {} },
    createElement: () => ({ click() { calls.links.push(this.download); }, remove() {} })
  };
  globalThis.browser = {
    runtime: {
      getPlatformInfo: async () => ({ os }),
      sendMessage: async () => ({ ok: true }),
      ...(firefox ? { getBrowserInfo: async () => ({ name: 'Firefox' }) } : {})
    },
    storage: { local: { get: async () => ({}) } },
    downloads: {
      download: (o) => { calls.api.push(o.filename); return download(); },
      search: async () => [{ state: 'complete', filename: '/d/clip.mp4' }],
      onChanged: { addListener() {}, removeListener() {} }
    }
  };
  return calls;
}
const blob = new Blob(['x'], { type: 'video/mp4' });
const orHang = (p) => {
  let timer;
  return Promise.race([p, new Promise((r) => { timer = setTimeout(r, 500, 'hangs'); })]).finally(() => clearTimeout(timer));
};

test('Firefox for Android: saved through a link, because downloads.download never answers there', async () => {
  const calls = setup({ os: 'android', firefox: true, download: () => new Promise(() => {}) });
  const saved = await orHang(saveBlob(blob, 'clip.mp4'));
  assert.notEqual(saved, 'hangs');
  assert.equal(saved.id, null);
  assert.deepEqual(calls, { api: [], links: ['clip.mp4'] });
  assert.equal(await canTrackDownloads(), false);
});

for (const [name, os, firefox] of [['Firefox on a desktop', 'win', true], ['Chromium on Android', 'android', false]]) {
  test(`${name}: saved through the downloads API`, async () => {
    const calls = setup({ os, firefox, download: async () => 7 });
    const saved = await saveBlob(blob, 'clip.mp4');
    assert.equal(saved.id, 7);
    assert.equal((await saved.done).state, 'complete');
    assert.deepEqual(calls, { api: ['clip.mp4'], links: [] });
    assert.equal(await canTrackDownloads(), true);
  });
}

test('a refused downloads.download falls back to a link', async () => {
  const calls = setup({ os: 'win', firefox: true, download: async () => { throw new Error('refused'); } });
  assert.equal((await saveBlob(blob, 'clip.mp4')).id, null);
  assert.deepEqual(calls.links, ['clip.mp4']);
});
