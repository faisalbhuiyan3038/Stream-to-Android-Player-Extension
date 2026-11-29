// Unit tests for the helpers of src/downloader.mjs (the full flow runs in tests/e2e/chromium.test.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sniffSegment, sequenceIv, runPool, safeFileName, describeManifest, uriOf, initSegmentOf, aesKeyOf, fetchBytes, downloadManifest, downloadFile } from '../src/downloader.mjs';
import { MemoryStore } from '../src/segment-store.mjs';

test('sniffSegment: TS, fMP4, ADTS/AAC (with ID3), MP3, unknown', () => {
  const ts = new Uint8Array(376); ts[0] = 0x47; ts[188] = 0x47;
  assert.equal(sniffSegment(ts), 'ts');
  const moof = Uint8Array.from([0, 0, 0, 16, 0x6d, 0x6f, 0x6f, 0x66, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(sniffSegment(moof), 'fmp4');
  const styp = Uint8Array.from([0, 0, 0, 16, 0x73, 0x74, 0x79, 0x70, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(sniffSegment(styp), 'fmp4');
  assert.equal(sniffSegment(Uint8Array.from([0xff, 0xf1, 0x50, 0x80])), 'aac');
  const id3 = new Uint8Array(20); id3.set([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]); id3.set([0xff, 0xf9], 10);
  assert.equal(sniffSegment(id3), 'aac');
  assert.equal(sniffSegment(Uint8Array.from([0xff, 0xfb, 0x90, 0x64])), 'mp3');
  assert.equal(sniffSegment(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8])), 'unknown');
  assert.equal(sniffSegment(null), 'unknown');
});

test('sequenceIv: big-endian media sequence number in the last bytes', () => {
  assert.deepEqual([...sequenceIv(0)], new Array(16).fill(0));
  assert.deepEqual([...sequenceIv(258)].slice(12), [0, 0, 1, 2]);
});

test('runPool: keeps order, respects the limit, fails fast', async () => {
  let active = 0;
  let max = 0;
  const tasks = Array.from({ length: 10 }, (_, i) => async () => {
    active++; max = Math.max(max, active);
    await new Promise(r => setTimeout(r, 5 + (i % 3) * 5));
    active--;
    return i * 2;
  });
  const done = [];
  assert.deepEqual(await runPool(tasks, 3, i => done.push(i)), [0, 2, 4, 6, 8, 10, 12, 14, 16, 18]);
  assert.ok(max <= 3 && max >= 2, `max ${max}`);
  assert.equal(done.length, 10);
  await assert.rejects(runPool([async () => 1, async () => { throw new Error('boom'); }], 2), /boom/);
});

test('fetchBytes: range header, retries, gives up on a 404 after two more tries, at once on a 400', async () => {
  const calls = [];
  const responses = [{ ok: false, status: 500 }, { ok: true, status: 206, arrayBuffer: async () => new ArrayBuffer(4) }];
  const fetchFn = async (url, init) => { calls.push(init.headers.Range); return responses.shift(); };
  const data = await fetchBytes('https://x/s.mp4', { start: 100, end: 199, fetchFn, delay: async () => {} });
  assert.equal(data.length, 4);
  assert.deepEqual(calls, ['bytes=100-199', 'bytes=100-199']);
  let n = 0;
  await assert.rejects(fetchBytes('https://x/gone', { fetchFn: async () => { n++; return { ok: false, status: 404 }; }, delay: async () => {} }), /HTTP 404/);
  assert.equal(n, 3, 'a 404 is tried twice more (CDN edges answer 404 for a moment)');
  n = 0;
  await assert.rejects(fetchBytes('https://x/bad', { fetchFn: async () => { n++; return { ok: false, status: 400 }; }, delay: async () => {} }), e => e.status === 400);
  assert.equal(n, 1, 'a 400 is not retried');
});

test('safeFileName: strips characters file systems reject', () => {
  assert.equal(safeFileName('Show: Part 1/2 "Final"?', 'mp4'), 'Show Part 1 2 Final.mp4');
  assert.equal(safeFileName('', 'webm'), 'video.webm');
  assert.equal(safeFileName('进击的巨人 E05', 'mp4'), '进击的巨人 E05.mp4');
  // vid-downloader's rules (bg:375 Pe)
  assert.equal(safeFileName('CON', 'mp4'), '_CON.mp4');
  assert.equal(safeFileName('...hidden​ name', 'mp4'), 'hidden name.mp4');
  const long = safeFileName('字'.repeat(200), 'mp4'); // 3 bytes each
  assert.ok(new TextEncoder().encode(long).length <= 248 && long.endsWith('.mp4'));
});

test('describeManifest: unique qualities (best first), audio languages, DRM and live flags', () => {
  const v = (id, height, bandwidth) => ({ id, height, width: height * 16 / 9, bandwidth, codecs: 'avc1' });
  const a = (id, language, bandwidth) => ({ id, language, bandwidth, channelsCount: 2 });
  const manifest = {
    variants: [
      { video: v(1, 480, 1e6), audio: a(10, 'en', 128e3) },
      { video: v(2, 1080, 5e6), audio: a(10, 'en', 128e3) },
      { video: v(2, 1080, 5e6), audio: a(11, 'fr', 96e3) }
    ],
    presentationTimeline: { getDuration: () => 600, isLive: () => false }
  };
  const d = describeManifest(manifest);
  assert.deepEqual(d.videos.map(x => x.height), [1080, 480]);
  assert.deepEqual(d.audios.map(x => x.language), ['en', 'fr']);
  assert.equal(d.duration, 600);
  assert.equal(d.drm, false);
  manifest.variants[0].video.drmInfos = [{ keySystem: 'com.widevine.alpha' }];
  assert.equal(describeManifest(manifest).drm, true);
});

test('Shaka reference helpers work with minified field names', () => {
  class InitSegmentReference { constructor(uris) { this.a = uris; this.b = 0; } }
  const shaka = { media: { InitSegmentReference } };
  const init = new InitSegmentReference(() => ['https://cdn/init.mp4']);
  const key = { blockCipherMode: 'CBC', firstMediaSequenceNumber: 5, iv: null };
  const ref = { x: init, y: key, getUris: () => ['https://cdn/seg1.m4s'] };
  assert.equal(initSegmentOf(shaka, ref), init);
  assert.equal(uriOf(init), 'https://cdn/init.mp4');
  assert.equal(uriOf(ref), 'https://cdn/seg1.m4s');
  assert.equal(aesKeyOf(ref), key);
  assert.equal(aesKeyOf({ getUris: () => [] }), null);
  assert.equal(initSegmentOf(shaka, { getUris: () => [] }), null);
});

// ─── segments already in a player's cache ────────────────────────────────────
// A player's Save hands its cache to the download page. Unencrypted cached segments must be used
// as they are (the MP4 made of slices of them), not copied into the page's own store: a second
// copy of a long video on disk is what can fill it.
{
  const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'e2e', 'fixtures', 'hls');
  const read = f => new Uint8Array(fs.readFileSync(path.join(fixtures, f)));
  const segNames = fs.readFileSync(path.join(fixtures, 'index.m3u8'), 'utf8').split(/\r?\n/).filter(l => l.endsWith('.m4s'));
  const files = new Map([['init.mp4', read('init.mp4')], ...segNames.map(n => [n, read(n)])]);

  // the shape of Shaka's manifest the downloader reads; `encrypted`: segment index → AES key
  const manifestOf = (encrypted = new Map()) => {
    const initRef = { getUris: () => ['init.mp4'], startByte: 0, endByte: null };
    const refs = segNames.map((n, i) => ({
      getUris: () => [n], getStartTime: () => i * 2, getEndTime: () => i * 2 + 2,
      startByte: 0, endByte: null, initSegmentReference: initRef, aesKey: encrypted.get(i) || null
    }));
    const video = { id: 1, codecs: 'avc1.42e01e', createSegmentIndex: async () => {}, segmentIndex: refs };
    return { variants: [{ video }] };
  };
  const counted = (bytesOf) => {
    const asked = [];
    const fetchFn = async (u) => { asked.push(u); return new Response(bytesOf(u)); };
    return { asked, fetchFn };
  };
  const bytesOfBlob = async b => new Uint8Array(await b.arrayBuffer());

  test('downloadManifest: cached segments are used in place, not copied into the store', async () => {
    const plain = counted(u => files.get(u));
    const fromNetwork = await downloadManifest({ shaka: {}, manifest: manifestOf(), choice: { videoId: 1 }, fetchFn: plain.fetchFn, store: new MemoryStore() });
    assert.equal(fromNetwork.stored, segNames.length);

    const net = counted(u => files.get(u));
    const store = new MemoryStore();
    const asked = [];
    const cachedBlob = async (u, range) => { asked.push([u, range]); return new Blob([files.get(u)]); };
    const fromCache = await downloadManifest({ shaka: {}, manifest: manifestOf(), choice: { videoId: 1 }, fetchFn: net.fetchFn, store, cachedBlob });
    assert.equal(fromCache.stored, 0, 'nothing copied');
    assert.deepEqual(await store.keys(), []);
    assert.deepEqual(net.asked, ['init.mp4'], 'only the init segment from the network');
    assert.deepEqual(asked[0], [segNames[0], { start: 0, end: null }]);
    assert.deepEqual(await bytesOfBlob(fromCache.blob), await bytesOfBlob(fromNetwork.blob), 'the same file');
  });

  test('downloadManifest: a cache miss is fetched and stored; an encrypted segment is never taken from the cache as it is', async () => {
    const raw = crypto.getRandomValues(new Uint8Array(16));
    const cryptoKey = await crypto.subtle.importKey('raw', raw, 'AES-CBC', false, ['encrypt', 'decrypt']);
    const iv = new Uint8Array(16);
    const aesKey = { cryptoKey, iv, blockCipherMode: 'CBC', firstMediaSequenceNumber: 0 };
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, cryptoKey, files.get(segNames[1])));
    const bytesOf = u => (u === segNames[1] ? cipher : files.get(u));
    const reference = await downloadManifest({ shaka: {}, manifest: manifestOf(), choice: { videoId: 1 }, fetchFn: counted(u => files.get(u)).fetchFn });

    const net = counted(bytesOf);
    const asked = [];
    const cachedBlob = async (u) => { asked.push(u); return u === segNames[2] ? null : new Blob([bytesOf(u)]); };
    const out = await downloadManifest({ shaka: {}, manifest: manifestOf(new Map([[1, aesKey]])), choice: { videoId: 1 }, fetchFn: net.fetchFn, store: new MemoryStore(), cachedBlob });
    assert.ok(!asked.includes(segNames[1]), 'the encrypted segment goes through fetch + decrypt');
    assert.deepEqual(net.asked.sort(), ['init.mp4', segNames[1], segNames[2]].sort());
    assert.equal(out.stored, 2, 'the decrypted segment and the cache miss');
    assert.deepEqual(await bytesOfBlob(out.blob), await bytesOfBlob(reference.blob));
  });
  // MPEG-TS: each converted segment is stored and its fragments are sliced from the stored copy
  // only at the end, so a folder store is not made to close a file per segment (segment-store.mjs)
  test('downloadManifest: converted TS segments are not read back one by one; same MP4', async () => {
    const reference = await downloadManifest({ shaka: {}, manifest: manifestOf(), choice: { videoId: 1 }, fetchFn: counted(u => files.get(u)).fetchFn });
    const tsOf = u => Uint8Array.from([0x47, segNames.indexOf(u), 0, 0, 0, 0]);
    class TsTransmuxer {
      async transmux(raw) { return { data: files.get(segNames[raw[1]]), init: files.get('init.mp4') }; }
      destroy() {}
    }
    const manifest = manifestOf();
    manifest.variants[0].video.segmentIndex.forEach(r => { r.initSegmentReference = null; });
    const inner = new MemoryStore();
    const log = [];
    const store = {
      kind: 'test',
      put: (k, v) => { log.push(`put ${k}`); return inner.put(k, v); },
      get: k => { log.push(`get ${k}`); return inner.get(k); },
      delete: k => { log.push(`delete ${k}`); return inner.delete(k); },
      keys: () => inner.keys()
    };
    const phases = [];
    const out = await downloadManifest({
      shaka: { transmuxer: { TsTransmuxer } }, manifest, choice: { videoId: 1 }, store,
      fetchFn: counted(u => (u === 'init.mp4' ? files.get(u) : tsOf(u))).fetchFn,
      onProgress: p => { if (p.phase) phases.push(`${p.phase} ${p.done}/${p.total}`); }
    });
    const lastPut = log.findLastIndex(l => l.startsWith('put frag/'));
    const firstFragGet = log.findIndex(l => l.startsWith('get frag/'));
    assert.ok(firstFragGet > lastPut, 'a converted segment was read back before all were converted');
    assert.equal(log.filter(l => l.startsWith('get frag/')).length, segNames.length, 'one read per stored segment');
    assert.deepEqual(phases.at(-1), `convert ${segNames.length}/${segNames.length}`);
    assert.deepEqual(await bytesOfBlob(out.blob), await bytesOfBlob(reference.blob));
  });
}

// ─── separate audio, expiring segment links, flaky and missing segments ──────
// Reported: an HLS video with a separate audio playlist failed with HTTP 404 at 40–60 %. The
// video segments were all fetched first, the audio ones after them, by which time their signed
// links had expired. vid-downloader (ffmpeg) reads both tracks side by side and survived.
{
  const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'e2e', 'fixtures', 'hls');
  const read = f => new Uint8Array(fs.readFileSync(path.join(fixtures, f)));
  const segNames = fs.readFileSync(path.join(fixtures, 'index.m3u8'), 'utf8').split(/\r?\n/).filter(l => l.endsWith('.m4s'));
  const files = new Map([['init.mp4', read('init.mp4')], ...segNames.map(n => [n, read(n)])]);
  const nameOf = u => u.replace(/^[av]\//, '').split('?')[0];

  // A video and an "audio" stream (the same fMP4 clip; only the request pattern matters here).
  // Segment links carry the token generation `t`.
  const manifestOf = (t = 0) => {
    const streamOf = (id, dir) => {
      const initRef = { getUris: () => [`${dir}/init.mp4?t=${t}`], startByte: 0, endByte: null };
      const refs = segNames.map((n, i) => ({
        getUris: () => [`${dir}/${n}?t=${t}`], getStartTime: () => i * 2, getEndTime: () => i * 2 + 2,
        startByte: 0, endByte: null, initSegmentReference: initRef, aesKey: null
      }));
      return { id, codecs: 'avc1.42e01e', bandwidth: 1e6, height: 360, createSegmentIndex: async () => {}, segmentIndex: refs };
    };
    return { variants: [{ video: streamOf(1, 'v'), audio: streamOf(2, 'a') }] };
  };
  const tokenOf = u => Number((/[?&]t=(\d+)/.exec(u) || [, '0'])[1]);
  const noDelay = async () => {};
  const both = { videoId: 1, audioId: 2 };

  test('downloadManifest: video and audio segments are fetched side by side, not one track after the other', async () => {
    const asked = [];
    const fetchFn = async (u) => { asked.push(u); return new Response(files.get(nameOf(u))); };
    await downloadManifest({ shaka: {}, manifest: manifestOf(), choice: both, fetchFn, parallel: 1 });
    const media = asked.filter(u => !u.includes('init.mp4'));
    const firstHalf = media.slice(0, media.length / 2);
    assert.ok(firstHalf.some(u => u.startsWith('a/')), `audio waited for the video: ${firstHalf.join(' ')}`);
    assert.ok(asked.indexOf('a/init.mp4?t=0') < 2, 'both init segments come first');
  });

  test('downloadManifest: expired segment links are renewed by reading the playlist again', async () => {
    let current = 0;
    let served = 0;
    // a link works for 8 requests after its playlist was read, then the CDN answers 404
    const fetchFn = async (u) => {
      served++;
      if (tokenOf(u) !== current) return new Response('gone', { status: 404 });
      if (served > 8) { current++; return new Response('gone', { status: 404 }); }
      return new Response(files.get(nameOf(u)));
    };
    let refreshes = 0;
    const out = await downloadManifest({
      shaka: {}, manifest: manifestOf(0), choice: both, fetchFn, parallel: 2, delay: noDelay,
      refresh: async () => { refreshes++; served = 0; return manifestOf(current); }
    });
    assert.ok(refreshes >= 1, 'the playlist was read again');
    assert.equal(out.missing, undefined);
    assert.ok(out.blob.size > 0);
  });

  test('downloadManifest: a segment that fails once (404) is tried again', async () => {
    const failedOnce = new Set();
    const fetchFn = async (u) => {
      if (u.startsWith('a/') && !u.includes('init') && !failedOnce.has(u) && failedOnce.size < 3) { failedOnce.add(u); return new Response('', { status: 404 }); }
      return new Response(files.get(nameOf(u)));
    };
    const out = await downloadManifest({ shaka: {}, manifest: manifestOf(), choice: both, fetchFn, delay: noDelay });
    assert.equal(failedOnce.size, 3);
    assert.ok(out.blob.size > 0);
  });

  test('downloadManifest: a segment that never loads is reported; Save anyway drops that stretch from every track', async () => {
    const bad = `a/${segNames[5]}`;
    const fetchFn = async (u) => (u.startsWith(bad) ? new Response('', { status: 404 }) : new Response(files.get(nameOf(u))));
    const full = await downloadManifest({ shaka: {}, manifest: manifestOf(), choice: both, fetchFn: async u => new Response(files.get(nameOf(u))) });
    // without a handler the download fails, as before
    await assert.rejects(downloadManifest({ shaka: {}, manifest: manifestOf(), choice: both, fetchFn, delay: noDelay }), /404/);
    let asked = null;
    const out = await downloadManifest({
      shaka: {}, manifest: manifestOf(), choice: both, fetchFn, delay: noDelay,
      onMissing: async (m) => { asked = m; return 'save'; }
    });
    assert.equal(asked.count, 1);
    assert.equal(asked.total, segNames.length * 2);
    assert.equal(asked.seconds, 2);
    assert.equal(out.missing.count, 1);
    assert.ok(out.blob.size < full.blob.size, 'the stretch is left out');
    assert.ok(out.blob.size > full.blob.size * 0.8);
  });

  test('downloadManifest: Retry failed pieces tries them again', async () => {
    const bad = `a/${segNames[3]}`;
    let broken = true;
    const fetchFn = async (u) => (broken && u.startsWith(bad) ? new Response('', { status: 503 }) : new Response(files.get(nameOf(u))));
    let calls = 0;
    const out = await downloadManifest({
      shaka: {}, manifest: manifestOf(), choice: both, fetchFn, delay: noDelay,
      onMissing: async () => { calls++; broken = false; return 'retry'; }
    });
    assert.equal(calls, 1);
    assert.equal(out.missing, undefined);
  });

  test('fetchBytes: honours Retry-After, resumes a cut-off body, slices when Range is ignored', async () => {
    const waits = [];
    const delay = async ms => { waits.push(ms); };
    let n = 0;
    const r1 = await fetchBytes('https://x/a', {
      delay,
      fetchFn: async () => (n++ === 0 ? new Response('', { status: 429, headers: { 'Retry-After': '3' } }) : new Response(new Uint8Array([1, 2])))
    });
    assert.deepEqual([...r1], [1, 2]);
    assert.equal(waits[0], 3000);
    // Range ignored: a 200 with the whole file → the asked part
    const whole = new Uint8Array(100).map((_, i) => i);
    const r2 = await fetchBytes('https://x/b', { start: 10, end: 19, delay, fetchFn: async () => new Response(whole) });
    assert.deepEqual([...r2], [...whole.slice(10, 20)]);
    // a body cut off half way: the rest is asked for from where it stopped
    const ranges = [];
    let first = true;
    const r3 = await fetchBytes('https://x/c', {
      delay,
      fetchFn: async (u, init) => {
        ranges.push(init.headers.Range || '');
        if (first) {
          first = false;
          let sent = false;
          const body = new ReadableStream({ pull(c) { if (!sent) { sent = true; c.enqueue(whole.slice(0, 40)); } else c.error(new TypeError('network error')); } });
          return new Response(body, { status: 200, headers: { 'Content-Length': '100', 'Accept-Ranges': 'bytes' } });
        }
        return new Response(whole.slice(40), { status: 206, headers: { 'Content-Range': 'bytes 40-99/100' } });
      }
    });
    assert.deepEqual([...r3], [...whole]);
    assert.deepEqual(ranges, ['', 'bytes=40-']);
  });
}

test('downloadFile: a connection that breaks off is resumed from where it stopped', async () => {
  const whole = new Uint8Array(1000).map((_, i) => i % 251);
  const asked = [];
  let first = true;
  const fetchFn = async (u, init) => {
    asked.push(init.headers.Range || '');
    if (first) {
      first = false;
      let sent = false;
      const body = new ReadableStream({ pull(c) { if (!sent) { sent = true; c.enqueue(whole.slice(0, 300)); } else c.error(new TypeError('reset')); } });
      return new Response(body, { headers: { 'Content-Length': '1000', 'Accept-Ranges': 'bytes', 'Content-Type': 'video/mp4' } });
    }
    return new Response(whole.slice(300), { status: 206, headers: { 'Content-Range': 'bytes 300-999/1000' } });
  };
  const out = await downloadFile('https://x/v.mp4', { fetchFn, delay: async () => {} });
  assert.deepEqual(asked, ['', 'bytes=300-']);
  assert.deepEqual(new Uint8Array(await out.blob.arrayBuffer()), whole);
  assert.equal(out.type, 'video/mp4');
});

test('unwrapSegment: PNG-wrapped and XOR-disguised MPEG-TS are put right; real segments pass unchanged', async () => {
  const { unwrapSegment } = await import('../src/segment-fix.mjs');
  const ts = new Uint8Array(188 * 6);
  for (let p = 0; p < 6; p++) { ts[p * 188] = 0x47; ts[p * 188 + 1] = p; }
  assert.equal(unwrapSegment(ts), ts, 'plain TS untouched');
  const png = new Uint8Array(100 + ts.length);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  png.set(ts, 100);
  assert.deepEqual([...unwrapSegment(png)], [...ts]);
  const xored = ts.map(b => b ^ 0xff);
  assert.deepEqual([...unwrapSegment(xored)], [...ts]);
  const mp4 = Uint8Array.from({ length: 2000 }, (_, i) => (i * 7) & 0xff);
  assert.equal(unwrapSegment(mp4), mp4);
});
