// Download an HLS / DASH stream (or a plain file) inside the browser and turn it into one MP4.
// Shaka Player does the parsing (HLS media/master playlists incl. alternate audio, DASH
// templates/timelines/lists/byte ranges, AES-128 key info) and, for MPEG-TS, the transmuxing;
// this module fetches the segments in parallel, decrypts AES-128, and hands fMP4 to
// src/mp4-merge.mjs. Idea and scope from FastStream's save feature (hls2mp4 / dash2mp4).

import { planMp4, splitSegment } from './mp4-merge.mjs';
import { MemoryStore } from './segment-store.mjs';
import { decodeSubtitleBytes, toWebVtt, parseVttCues, vttTimestampOffset } from './subtitles.mjs';
import { referencesOf, initSegmentOf, aesKeyOf, uriOf, startOf, endOf, byteRange } from './shaka-refs.mjs';
import { fetchBytes, HttpError, createRateGate } from './fetch-robust.mjs';
import { addMissingQuery } from './url-query.mjs';
import { unwrapSegment } from './segment-fix.mjs';
import { downloadSafeName } from './save-file.mjs';

export { initSegmentOf, aesKeyOf, uriOf };

const AUDIO_CODEC = /mp4a|ac-3|ec-3|mp3|opus|flac/i;

// ─── network ─────────────────────────────────────────────────────────────────

// Retries, Retry-After, resume, Range checks, stall watchdog: src/fetch-robust.mjs
export { fetchBytes, HttpError, createRateGate, addMissingQuery };

// Runs `tasks` (functions returning promises) with at most `n` at a time; results in task order.
export async function runPool(tasks, n, onDone = () => {}) {
  const results = new Array(tasks.length);
  let next = 0;
  let failed = null;
  async function worker() {
    while (next < tasks.length && !failed) {
      const i = next++;
      try {
        results[i] = await tasks[i]();
        onDone(i, results[i]);
      } catch (e) {
        failed = failed || e;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, tasks.length)) }, worker));
  if (failed) throw failed;
  return results;
}

// ─── AES-128 (HLS) ───────────────────────────────────────────────────────────

// IV from the media sequence number when the playlist gives none (HLS spec 5.2)
export function sequenceIv(sequence) {
  const iv = new Uint8Array(16);
  let n = sequence;
  for (let i = 15; i >= 12 && n > 0; i--) { iv[i] = n & 255; n = Math.floor(n / 256); }
  return iv;
}

async function decryptAes128(data, aesKey, sequence) {
  if (!aesKey.cryptoKey && aesKey.fetchKey) await aesKey.fetchKey();
  if (!aesKey.cryptoKey) throw new Error('Could not get the AES-128 key');
  const iv = aesKey.iv || sequenceIv(sequence);
  const plain = await globalThis.crypto.subtle.decrypt({ name: 'AES-CBC', iv }, aesKey.cryptoKey, data);
  return new Uint8Array(plain);
}

// ─── manifest ────────────────────────────────────────────────────────────────

// What the user can choose: video qualities and audio languages of a loaded Shaka manifest
export function describeManifest(manifest) {
  const variants = manifest.variants || [];
  const videos = [];
  const audios = [];
  const seenV = new Set();
  const seenA = new Set();
  for (const v of variants) {
    if (v.video && !seenV.has(v.video.id)) {
      seenV.add(v.video.id);
      videos.push({ id: v.video.id, height: v.video.height || 0, width: v.video.width || 0, bandwidth: v.video.bandwidth || v.bandwidth || 0, codecs: v.video.codecs || '' });
    }
    if (v.audio && !seenA.has(v.audio.id)) {
      seenA.add(v.audio.id);
      audios.push({ id: v.audio.id, language: v.audio.language || 'und', label: v.audio.label || v.audio.originalLanguage || '', bandwidth: v.audio.bandwidth || 0, channels: v.audio.channelsCount || 0 });
    }
  }
  videos.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
  audios.sort((a, b) => b.bandwidth - a.bandwidth);
  const drm = variants.some(v => (v.video && v.video.drmInfos && v.video.drmInfos.length) || (v.audio && v.audio.drmInfos && v.audio.drmInfos.length));
  return { videos, audios, drm, duration: manifest.presentationTimeline ? manifest.presentationTimeline.getDuration() : 0, live: manifest.presentationTimeline ? manifest.presentationTimeline.isLive() : false };
}

// Subtitle tracks listed in the manifest (HLS EXT-X-MEDIA TYPE=SUBTITLES, DASH text
// AdaptationSets). Only text formats (WebVTT, TTML, SRT) can be read; subtitles inside fMP4
// segments (wvtt/stpp) are skipped.
export function textStreamsOf(manifest) {
  return (manifest.textStreams || [])
    // fMP4 subtitles and CEA-608/708 captions (carried inside the video) cannot be read here
    .filter(t => !/mp4|cea-[67]/i.test(t.mimeType || '') && !/^(wvtt|stpp)/i.test(t.codecs || ''))
    .map(t => ({ id: t.id, language: t.language || 'und', label: t.label || t.originalLanguage || t.language || 'Subtitles', stream: t }));
}

// Segment addresses of a stream (to recognise subtitle segments the page fetched one by one)
export async function segmentUrisOf(stream) {
  return (await referencesOf(stream)).map(r => uriOf(r));
}

// Downloads every segment of a manifest text stream and returns
// { cues, base } for planMp4 (base 'media' when the segments carry an X-TIMESTAMP-MAP).
export async function loadTextStream(stream, { signal, fetchFn, parallel = 4 } = {}) {
  const refs = await referencesOf(stream);
  const texts = await runPool(refs.map(ref => async () => {
    const bytes = await fetchBytes(uriOf(ref), { ...byteRange(ref), signal, fetchFn, retries: 2 });
    return decodeSubtitleBytes(bytes);
  }), parallel);
  const cues = [];
  const seen = new Set();
  let base = 'output';
  for (const raw of texts) {
    if (!raw || !raw.trim()) continue;
    const { vtt } = toWebVtt(raw, { contentType: stream.mimeType || '' });
    const offset = vttTimestampOffset(raw);
    if (offset != null) base = 'media';
    for (const c of parseVttCues(vtt)) {
      const cue = offset != null ? { start: c.start + offset, end: c.end + offset, text: c.text } : c;
      // a cue that spans two segments is repeated in both
      const key = `${cue.start.toFixed(3)}|${cue.end.toFixed(3)}|${cue.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      cues.push(cue);
    }
  }
  return { cues, base };
}

function findStream(manifest, kind, id) {
  for (const v of manifest.variants || []) {
    if (v[kind] && v[kind].id === id) return v[kind];
  }
  return null;
}

// What a downloaded segment is, from its first bytes. (Shaka labels TS variants "video/mp4"
// because it plans to transmux them, so the MIME type cannot be trusted.)
export function sniffSegment(b) {
  if (!b || b.length < 4) return 'unknown';
  if (b[0] === 0x47 && (b.length < 189 || b[188] === 0x47)) return 'ts';
  let o = 0;
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33 && b.length > 10) {
    // ID3 tag before raw audio
    o = 10 + ((b[6] & 0x7f) << 21 | (b[7] & 0x7f) << 14 | (b[8] & 0x7f) << 7 | (b[9] & 0x7f));
  }
  if (b[o] === 0xff && (b[o + 1] & 0xf6) === 0xf0) return 'aac';
  if (b[o] === 0xff && (b[o + 1] & 0xe0) === 0xe0) return 'mp3';
  if (b.length >= 8) {
    const t = String.fromCharCode(b[4], b[5], b[6], b[7]);
    if (['ftyp', 'styp', 'moof', 'sidx', 'emsg', 'prft', 'moov', 'free'].includes(t)) return 'fmp4';
  }
  return 'unknown';
}

// ─── download ────────────────────────────────────────────────────────────────

// What the downloader itself holds in RAM at a time (segments in flight, the one being
// converted or scanned). Reported as `peakHeld`; the browser tests check it stays flat.
function heldCounter() {
  const c = { now: 0, peak: 0 };
  c.add = n => { c.now += n; if (c.now > c.peak) c.peak = c.now; };
  c.sub = n => { c.now -= n; };
  return c;
}

// A stored segment as fragments: the moofs in memory (small), the media data as slices of the
// stored Blob (on disk with IndexedDB). Only one segment is read into RAM at a time.
async function fragmentsOf(blob, held) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  held.add(buf.length);
  const frags = splitSegment(buf).map(f => ({
    moof: f.moof,
    rest: blob.slice(f.restStart, f.restEnd),
    restSize: f.restEnd - f.restStart,
    moofOffset: f.moofOffset
  }));
  held.sub(buf.length);
  return frags;
}

// shaka: the Shaka namespace (for transmuxers). manifest: player.getManifest().
// choice: { videoId, audioId }. store: where segments wait (segment-store.mjs; IndexedDB in the
// download page). text: subtitle tracks for the file (see planMp4).
// Returns { blob, size, duration, tracks, peakHeld, storage, stored } (stored: segments copied into `store`).
// keep(uri, range): only segments it accepts are downloaded (a partial save of what a player has
// already loaded; gaps are closed by the merger like discontinuities).
// cachedBlob(uri, range) → Blob | null: segments already stored elsewhere (a player's cache). An
// unencrypted one is used as it is, not copied into `store`: the file is made of slices of it,
// so a save from a player needs no second copy of the video on disk.
// refresh() → a newly read manifest (same URL): expired segment links are replaced by the fresh
// ones (signed CDN links that time out during a long download). masterUrl: its query string is
// added to a failing link that lacks it (tokens only on the master; vid-downloader Co()/dn()).
// onMissing({ count, total, seconds, error }) → 'save' | 'retry' | 'cancel': asked when pieces
// still fail after every retry; 'save' leaves that stretch out of every track (kept in sync).
// Without it, a failing piece fails the download as before.
export async function downloadManifest({ shaka, manifest, choice, parallel = 4, signal, onProgress = () => {}, fetchFn, store = new MemoryStore(), text = [], keep = null, cachedBlob = null, refresh = null, masterUrl = '', onMissing = null, delay }) {
  const video = choice.videoId != null ? findStream(manifest, 'video', choice.videoId) : null;
  const audio = choice.audioId != null ? findStream(manifest, 'audio', choice.audioId) : null;
  if (!video && !audio) throw new Error('Nothing selected to download');
  if ([video, audio].some(s => s && s.drmInfos && s.drmInfos.length)) {
    throw new Error('This stream is DRM-protected and cannot be downloaded.');
  }

  // Jobs: one per stream. Muxed MPEG-TS (one stream carrying video and audio) is transmuxed
  // twice from the same bytes: once for the video track, once for the audio track.
  const jobs = [];
  if (video) {
    jobs.push({ stream: video, contentType: 'video' });
    // Possibly muxed audio (kept only if the segments turn out to be TS; an fMP4 init already
    // describes both tracks)
    if (!audio && AUDIO_CODEC.test(video.codecs || '')) jobs.push({ stream: video, contentType: 'audio', sameBytesAs: 0 });
  }
  if (audio) jobs.push({ stream: audio, contentType: 'audio', manifestKind: 'audio' });
  jobs.forEach((job, n) => { job.index = n; job.skip = new Set(); });
  const fetching = jobs.filter(j => j.sameBytesAs == null);

  for (const job of fetching) {
    job.refs = await referencesOf(job.stream);
    if (!job.refs.length) throw new Error('The playlist has no segments');
    job.playlistLength = job.refs.length;
    // position in the playlist of each ref (the AES-128 IV comes from it)
    job.nums = job.refs.map((r, n) => n);
    if (keep) {
      const kept = job.refs.map((ref, n) => [ref, n]).filter(([ref]) => keep(uriOf(ref), byteRange(ref)));
      job.refs = kept.map(([ref]) => ref);
      job.nums = kept.map(([, n]) => n);
      if (!job.refs.length) throw new Error('Nothing of this stream has been loaded yet');
    }
    // the address the player's cache knows a segment by (a renewed link has another one)
    job.cacheUris = job.refs.map(r => uriOf(r));
    job.gen = 0;
  }
  const total = fetching.reduce((n, j) => n + j.refs.length, 0);
  let done = 0;
  let bytes = 0;
  const started = Date.now();
  const held = heldCounter();
  const report = () => onProgress({ done, total, bytes, seconds: (Date.now() - started) / 1000 });
  const rawKey = (job, i) => `raw/${job.index}/${i}`;
  let stored = 0;
  // a segment's bytes: the cached Blob, else the stored copy
  const segmentBlob = (job, i) => job.blobs[i] || store.get(rawKey(job, i));
  const gate = createRateGate(delay);
  const net = (u, range) => fetchBytes(u, { ...range, signal, fetchFn, gate, ...(delay ? { delay } : {}) });

  // Expired links: read the manifest again and take the fresh links (one refresh at a time,
  // shared by every failing request; at most 10 per download).
  let refreshing = null;
  let refreshes = 0;
  const renew = async () => {
    if (!refresh || refreshes >= 10) return false;
    if (!refreshing) {
      refreshes++;
      refreshing = (async () => {
        const fresh = await refresh();
        for (const job of fetching) {
          const stream = sameStream(fresh, job.manifestKind || 'video', job.stream);
          if (!stream) continue;
          const refs = await referencesOf(stream);
          job.refs = job.refs.map((old, i) => (refs.length === job.playlistLength
            ? refs[job.nums[i]] || old
            : closestByTime(refs, startOf(old)) || old));
          job.gen++;
        }
      })().finally(() => { refreshing = null; });
    }
    try { await refreshing; return true; } catch { return false; }
  };

  // One segment, with every way of getting it: retries (fetch-robust), renewed links, the
  // master's query string.
  const getSegment = async (job, i) => {
    let renewed = 0;
    let triedMasterQuery = false;
    for (;;) {
      const ref = job.refs[i];
      const gen = job.gen;
      try {
        return await net(uriOf(ref), byteRange(ref));
      } catch (e) {
        if (!(e instanceof HttpError) || ![401, 403, 404, 410].includes(e.status)) throw e;
        if (job.gen !== gen) continue; // another request renewed the links meanwhile
        if (renewed < 2 && await renew()) { renewed++; continue; }
        const withQuery = !triedMasterQuery && addMissingQuery(uriOf(ref), masterUrl);
        triedMasterQuery = true;
        if (withQuery) {
          try { return await net(withQuery, byteRange(ref)); } catch { /* the original error counts */ }
        }
        throw e;
      }
    }
  };

  // 1. Init segments of every track first, then every segment of every track in time order,
  //    several at a time: video and audio side by side, as a player or ffmpeg reads them (a
  //    track left until the other is done can find its links expired). Each goes to the store
  //    at once.
  for (const job of fetching) {
    job.blobs = [];
    const initRef = initSegmentOf(shaka, job.refs[0]);
    job.init = initRef ? await net(uriOf(initRef), byteRange(initRef)) : null;
    // an EXT-X-KEY before the EXT-X-MAP encrypts the init segment too
    const initKey = initRef && aesKeyOf(initRef);
    if (job.init && initKey) job.init = await decryptAes128(job.init, initKey, initKey.firstMediaSequenceNumber);
  }
  const fetchOne = async (job, i) => {
    const cached = !aesKeyOf(job.refs[i]) && cachedBlob ? await cachedBlob(job.cacheUris[i], byteRange(job.refs[i])) : null;
    if (cached) {
      if (i === 0 || job.kind === undefined) job.kind = sniffSegment(new Uint8Array(await cached.arrayBuffer()));
      job.blobs[i] = cached;
      return cached.size;
    }
    let data = await getSegment(job, i);
    held.add(data.length);
    const key = aesKeyOf(job.refs[i]); // after a renewal: the renewed key link
    if (key) {
      const plain = await decryptAes128(data, key, key.firstMediaSequenceNumber + job.nums[i]);
      held.add(plain.length);
      held.sub(data.length);
      data = plain;
    }
    data = unwrapSegment(data); // image-wrapped or XOR-disguised MPEG-TS (src/segment-fix.mjs)
    if (i === 0 || job.kind === undefined) job.kind = sniffSegment(data);
    await store.put(rawKey(job, i), data);
    stored++;
    held.sub(data.length);
    return data.length;
  };
  const order = [];
  for (const job of fetching) job.refs.forEach((ref, i) => order.push({ job, i, t: startOf(ref) || 0 }));
  order.sort((a, b) => a.t - b.t || a.job.index - b.job.index);
  let pending = order;
  let missing;
  for (;;) {
    const failed = [];
    await runPool(pending.map(p => async () => {
      try {
        const n = await fetchOne(p.job, p.i);
        done++;
        bytes += n;
        report();
      } catch (e) {
        if (!onMissing || (signal && signal.aborted) || e.message === 'Cancelled') throw e;
        failed.push({ ...p, error: e });
      }
    }), parallel);
    if (!failed.length) break;
    const windows = mergeWindows(failed.map(f => [startOf(f.job.refs[f.i]) || 0, endOf(f.job.refs[f.i]) || 0]));
    const seconds = windows.reduce((n, [a, b]) => n + (b - a), 0);
    const answer = await onMissing({ count: failed.length, total, seconds, error: failed[0].error });
    if (answer === 'retry') { pending = failed; continue; }
    if (answer !== 'save') throw new Error('Cancelled');
    // leave the stretch out of every track, so audio and video stay together
    for (const job of fetching) {
      job.refs.forEach((ref, i) => {
        const a = startOf(ref) || 0;
        const b = endOf(ref) || 0;
        if (windows.some(([x, y]) => Math.min(b, y) - Math.max(a, x) > 0.01)) job.skip.add(i);
      });
    }
    missing = { count: failed.length, seconds };
    break;
  }
  for (const job of fetching) {
    if (job.kind === undefined) throw new Error('No segment of the stream could be loaded');
  }

  // 2. Fragments per output stream. fMP4: straight from the store. MPEG-TS / raw AAC / MP3:
  //    converted one segment at a time (Shaka's transmuxers), the result stored again.
  const sources = [];
  for (const job of jobs) {
    if (job.sameBytesAs != null) continue; // handled with its source below
    const sharing = jobs.filter(j => j === job || j.sameBytesAs === job.index);
    if (job.kind === 'fmp4' || job.kind === 'unknown') {
      if (!job.init) throw new Error(job.kind === 'unknown' ? 'Unsupported segment format' : 'fMP4 stream without an initialization segment');
      const fragments = [];
      for (let i = 0; i < job.refs.length; i++) {
        if (signal && signal.aborted) throw new Error('Cancelled');
        if (job.skip.has(i)) continue;
        fragments.push(...await fragmentsOf(await segmentBlob(job, i), held));
        onProgress({ phase: 'assemble', done: i + 1, total: job.refs.length });
      }
      sources[job.index] = { init: job.init, fragments };
      continue; // a muxed-audio sibling has nothing to add: the fMP4 init already has both tracks
    }
    const codecs = job.stream.codecs ? `; codecs="${job.stream.codecs}"` : '';
    const Transmuxer = job.kind === 'ts' ? shaka.transmuxer.TsTransmuxer
      : job.kind === 'mp3' ? shaka.transmuxer.Mp3Transmuxer : shaka.transmuxer.AacTransmuxer;
    const mime = job.kind === 'ts' ? `video/mp2t${codecs}` : job.kind === 'mp3' ? 'audio/mpeg' : 'audio/aac';
    const outs = sharing.map(j => ({ job: j, tx: new Transmuxer(mime), init: null, fragments: [] }));
    for (let i = 0; i < job.refs.length; i++) {
      if (signal && signal.aborted) throw new Error('Cancelled');
      if (job.skip.has(i)) continue;
      const ref = job.refs[i];
      const raw = new Uint8Array(await (await segmentBlob(job, i)).arrayBuffer());
      held.add(raw.length);
      for (const o of outs) {
        const out = await o.tx.transmux(raw, o.job.stream, ref, endOf(ref) - startOf(ref), o.job.contentType);
        const data = out && out.data ? out.data : out;
        if (out && out.init && !o.init) o.init = out.init;
        if (!data || !data.length) continue;
        held.add(data.length);
        const key = `frag/${o.job.index}/${i}`;
        await store.put(key, data);
        // boundaries from the bytes in hand; the stored copy is sliced in step 3 (reading it back
        // here would make a folder store close a file per segment, see segment-store.mjs)
        o.fragments.push(...splitSegment(data).map(f => ({
          moof: f.moof,
          key,
          restStart: f.restStart,
          restEnd: f.restEnd,
          restSize: f.restEnd - f.restStart,
          moofOffset: f.moofOffset
        })));
        held.sub(data.length);
      }
      held.sub(raw.length);
      onProgress({ phase: 'convert', done: i + 1, total: job.refs.length });
      if (job.blobs[i]) job.blobs[i] = null; // the cache's copy stays where it is
      else await store.delete(rawKey(job, i));
    }
    for (const o of outs) {
      o.tx.destroy();
      if (!o.init || !o.fragments.length) {
        if (o.job.sameBytesAs != null) continue; // no audio in the TS after all
        throw new Error(`Could not convert the ${o.job.contentType} stream`);
      }
      sources[o.job.index] = { init: o.init, fragments: o.fragments };
    }
  }

  // 3. One MP4: the small rewritten headers + slices of the stored media data
  const storedBlobs = new Map();
  for (const source of sources) {
    for (const f of source ? source.fragments : []) {
      if (!f.key) continue;
      if (!storedBlobs.has(f.key)) storedBlobs.set(f.key, await store.get(f.key));
      f.rest = storedBlobs.get(f.key).slice(f.restStart, f.restEnd);
    }
  }
  const plan = planMp4(sources.filter(Boolean), { text });
  const blob = new Blob([...plan.header, ...plan.body.flatMap(f => [f.moof, f.rest])], { type: 'video/mp4' });
  if (blob.size !== plan.size) throw new Error(`Assembled ${blob.size} bytes, expected ${plan.size}`);
  const result = { blob, size: plan.size, duration: plan.duration, zero: plan.zero, tracks: plan.tracks, peakHeld: held.peak, storage: store.kind || 'memory', stored };
  if (missing) result.missing = missing;
  return result;
}

// The same stream in a manifest read again: same id (Shaka numbers streams in playlist order),
// checked against what it is; else the closest by height, bandwidth and language.
function sameStream(manifest, kind, old) {
  const all = [];
  for (const v of manifest.variants || []) if (v[kind] && !all.includes(v[kind])) all.push(v[kind]);
  const like = s => (s.height || 0) === (old.height || 0) && (s.language || '') === (old.language || '');
  const byId = all.find(s => s.id === old.id);
  if (byId && like(byId)) return byId;
  const candidates = all.filter(like);
  candidates.sort((a, b) => Math.abs((a.bandwidth || 0) - (old.bandwidth || 0)) - Math.abs((b.bandwidth || 0) - (old.bandwidth || 0)));
  return candidates[0] || byId || null;
}

function closestByTime(refs, t) {
  let best = null;
  for (const r of refs) if (!best || Math.abs(startOf(r) - t) < Math.abs(startOf(best) - t)) best = r;
  return best && Math.abs(startOf(best) - t) < 1 ? best : null;
}

// [start, end] windows → sorted, overlapping ones joined
function mergeWindows(list) {
  const out = [];
  for (const [a, b] of list.slice().sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 0.01) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

// A plain media file (mp4, webm, …): streamed into the store in chunks of up to 4 MB.
// A connection that breaks off is resumed from the byte it stopped at (Range), as
// vid-downloader's jsfetch does; 429/5xx and network errors are retried with backoff.
export async function downloadFile(url, { signal, onProgress = () => {}, fetchFn = globalThis.fetch, store = new MemoryStore(), chunkBytes = 4 * 1024 * 1024, retries = 8, delay = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const started = Date.now();
  const held = heldCounter();
  const keys = [];
  let pending = [];
  let pendingBytes = 0;
  let bytes = 0;
  let total = 0;
  let type = 'application/octet-stream';
  const flush = async () => {
    if (!pendingBytes) return;
    const key = `file/${keys.length}`;
    await store.put(key, new Blob(pending));
    keys.push(key);
    held.sub(pendingBytes);
    pending = [];
    pendingBytes = 0;
  };
  const take = async (chunk) => {
    pending.push(chunk);
    pendingBytes += chunk.length;
    bytes += chunk.length;
    held.add(chunk.length);
    onProgress({ done: total ? bytes : 0, total, bytes, seconds: (Date.now() - started) / 1000 });
    if (pendingBytes >= chunkBytes) await flush();
  };
  let failures = 0;
  let canResume = false;
  let credentials = 'include'; // "omit" once the browser refuses a credentialed request (CORS)
  for (;;) {
    if (signal && signal.aborted) throw new Error('Cancelled');
    const headers = bytes > 0 ? { Range: `bytes=${bytes}-` } : {};
    let res;
    let error = null;
    const before = bytes;
    try {
      res = await fetchFn(url, { credentials, headers, signal });
    } catch (e) {
      if (signal && signal.aborted) throw new Error('Cancelled');
      error = e;
      if (e instanceof TypeError && credentials === 'include') { credentials = 'omit'; continue; }
    }
    if (res) {
      if (bytes > 0 && res.status === 416) break; // the file ended where we stopped
      if (!res.ok) {
        error = new HttpError(res.status, url);
        if (!(res.status === 408 || res.status === 429 || res.status >= 500)) throw error;
      } else if (bytes > 0 && res.status !== 206) {
        throw new Error('The connection broke off and the server cannot continue a download');
      } else {
        if (bytes === 0) {
          total = Number(res.headers.get('content-length')) || 0;
          type = res.headers.get('content-type') || type;
          canResume = /bytes/i.test(res.headers.get('accept-ranges') || '') || res.status === 206;
        }
        try {
          if (!res.body || !res.body.getReader) {
            await take(new Uint8Array(await res.arrayBuffer()));
          } else {
            const reader = res.body.getReader();
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              await take(value);
            }
          }
          if (!total || bytes >= total) break;
          error = new Error('The connection closed early');
        } catch (e) {
          if (signal && signal.aborted) throw new Error('Cancelled');
          error = e;
        }
        if (!canResume) throw error;
      }
    }
    failures = bytes > before ? 0 : failures + 1;
    if (failures > retries) throw error;
    await delay(Math.min(500 * Math.pow(2, failures), 15000));
  }
  await flush();
  const blob = new Blob(await Promise.all(keys.map(k => store.get(k))), { type });
  return { blob, size: blob.size, type, peakHeld: held.peak, storage: store.kind || 'memory' };
}

// "Show Name S01E02" → "Show Name S01E02.mp4", without characters file systems reject.
// Rejected characters become spaces here (readable names in the name box); the rest of
// vid-downloader's rules (bg:375 Pe: invisible format characters, leading dots, reserved
// Windows names, a 248-byte cap) come from downloadSafeName.
export function safeFileName(title, ext) {
  const base = String(title || 'video').replace(/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim() || 'video';
  return downloadSafeName(`${base}.${ext}`);
}
