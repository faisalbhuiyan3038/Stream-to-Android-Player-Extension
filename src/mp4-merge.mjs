// Builds one playable MP4 file from fragmented-MP4 streams (HLS fMP4, DASH, or TS that Shaka's
// transmuxer turned into fMP4): an init segment + media fragments for video and, optionally, a
// separate audio stream. The result is a plain (not fragmented) MP4, like ffmpeg's
// "-c copy -movflags +faststart" writes:
//   ftyp · moov (every track with its full sample tables and real duration) · mdat
// Fragmented files (mvex/mehd/sidx/moof) need less code, but many players show a wrong duration or
// none for them and cannot seek (GitHub issue #3), so the samples listed in the moofs are put into
// normal tables (stts, ctts, stss, stsz, stsc, stco/co64).
// The media data itself is not read or changed: everything that followed a moof goes into the one
// big mdat as it was. The headers of the old mdats are in there too, as a few unused bytes that no
// table points to.
// Timestamps are shifted so the file starts at 0, and jumps (HLS discontinuities) are closed so
// the timeline is continuous.

import { flattenCues, textTrak, samplesBetween, textSamples } from './mp4-text.mjs';

// ─── reading ─────────────────────────────────────────────────────────────────

const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u64 = (b, o) => u32(b, o) * 4294967296 + u32(b, o + 4);
const type4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

export function readBoxes(b, start = 0, end = b.length) {
  const out = [];
  let p = start;
  while (p + 8 <= end) {
    let size = u32(b, p);
    let hdr = 8;
    if (size === 1) { size = u64(b, p + 8); hdr = 16; }
    else if (size === 0) size = end - p;
    if (size < hdr || p + size > end) break;
    out.push({ type: type4(b, p + 4), start: p, end: p + size, body: p + hdr });
    p += size;
  }
  return out;
}

const children = (b, box) => readBoxes(b, box.body, box.end);
const child = (b, box, type) => children(b, box).find(x => x.type === type);
const childrenOf = (b, box, type) => children(b, box).filter(x => x.type === type);

const DEFAULTS = { description: 1, duration: 0, size: 0, flags: 0 };

// The edit list of a trak: delay before the media (seconds) and the media time it starts at
function readEdits(b, trak, movieTimescale) {
  const edts = child(b, trak, 'edts');
  const elst = edts && child(b, edts, 'elst');
  let delay = 0;
  if (!elst) return { delay, mediaTime: 0 };
  const long = b[elst.body] === 1;
  const count = u32(b, elst.body + 4);
  for (let i = 0, o = elst.body + 8; i < count; i++, o += long ? 20 : 12) {
    const empty = u32(b, o + (long ? 8 : 4)) === 0xffffffff;
    if (!empty) return { delay, mediaTime: long ? u64(b, o + 8) : u32(b, o + 4) };
    delay += (long ? u64(b, o) : u32(b, o)) / movieTimescale;
  }
  return { delay, mediaTime: 0 };
}

// Init segment: tracks with their timescale, handler ('vide'/'soun'), edits and trex defaults
export function parseInit(b) {
  const moov = readBoxes(b).find(x => x.type === 'moov');
  if (!moov) throw new Error('init segment has no moov');
  const mvhd = child(b, moov, 'mvhd');
  const movieTimescale = u32(b, mvhd.body + (b[mvhd.body] === 1 ? 20 : 12)) || 1;
  const tracks = childrenOf(b, moov, 'trak').map(trak => {
    const tkhd = child(b, trak, 'tkhd');
    const mdia = child(b, trak, 'mdia');
    const mdhd = child(b, mdia, 'mdhd');
    const hdlr = child(b, mdia, 'hdlr');
    return {
      id: u32(b, tkhd.body + (b[tkhd.body] === 1 ? 20 : 12)),
      timescale: u32(b, mdhd.body + (b[mdhd.body] === 1 ? 20 : 12)),
      handler: hdlr ? type4(b, hdlr.body + 8) : '',
      bytes: b.subarray(trak.start, trak.end),
      edits: readEdits(b, trak, movieTimescale),
      defaults: DEFAULTS
    };
  });
  const mvex = child(b, moov, 'mvex');
  for (const trex of mvex ? childrenOf(b, mvex, 'trex') : []) {
    const track = tracks.find(t => t.id === u32(b, trex.body + 4));
    if (track) {
      track.defaults = {
        description: u32(b, trex.body + 8) || 1,
        duration: u32(b, trex.body + 12),
        size: u32(b, trex.body + 16),
        flags: u32(b, trex.body + 20)
      };
    }
  }
  return { mvhd: b.subarray(mvhd.start, mvhd.end), tracks };
}

// One moof → for every traf its decode time and its runs of samples:
// [{ trackId, decodeTime, runs: [{ offset, description, sizes, durations, flags, cts }] }]
// `offset`: where the run's data starts, counted from the end of the moof (= in the fragment's rest)
function parseMoof(b, { restSize, moofOffset }, tracksById) {
  const trafs = [];
  let at = 0; // end of the data described so far, counted from the start of the moof
  for (const traf of childrenOf(b, readBoxes(b)[0], 'traf')) {
    const tfhd = child(b, traf, 'tfhd');
    const has = u32(b, tfhd.body) & 0xffffff;
    const trackId = u32(b, tfhd.body + 4);
    const track = tracksById.get(trackId);
    const d = { ...(track ? track.defaults : DEFAULTS) };
    let o = tfhd.body + 8;
    let base = has & 0x020000 || !trafs.length ? 0 : at;
    if (has & 0x01) {
      // Absolute position in the original file. A segment cut out of a bigger file (byte ranges)
      // does not know its own position there; the writers that do this count from the moof.
      base = u64(b, o) - moofOffset;
      if (base < 0 || base >= b.length + restSize) base = 0;
      o += 8;
    }
    if (has & 0x02) { d.description = u32(b, o) || 1; o += 4; }
    if (has & 0x08) { d.duration = u32(b, o); o += 4; }
    if (has & 0x10) { d.size = u32(b, o); o += 4; }
    if (has & 0x20) d.flags = u32(b, o);

    const tfdt = child(b, traf, 'tfdt');
    const decodeTime = tfdt ? (b[tfdt.body] === 1 ? u64(b, tfdt.body + 4) : u32(b, tfdt.body + 4)) : null;

    const runs = [];
    at = base;
    for (const trun of childrenOf(b, traf, 'trun')) {
      const fields = u32(b, trun.body) & 0xffffff;
      const count = u32(b, trun.body + 4);
      let p = trun.body + 8;
      if (fields & 0x001) { at = base + (u32(b, p) | 0); p += 4; }
      let firstFlags = null;
      if (fields & 0x004) { firstFlags = u32(b, p); p += 4; }
      const run = { offset: at - b.length, description: d.description, sizes: [], durations: [], flags: [], cts: [] };
      for (let k = 0; k < count; k++) {
        let { duration, size, flags } = d;
        let cts = 0;
        if (k === 0 && firstFlags != null) flags = firstFlags;
        if (fields & 0x100) { duration = u32(b, p); p += 4; }
        if (fields & 0x200) { size = u32(b, p); p += 4; }
        if (fields & 0x400) { flags = u32(b, p); p += 4; }
        if (fields & 0x800) { cts = u32(b, p) | 0; p += 4; } // unsigned in version 0, but never that big
        run.durations.push(duration);
        run.sizes.push(size);
        run.flags.push(flags);
        run.cts.push(cts);
        at += size;
      }
      if (!count) continue;
      if (run.offset < 0 || at - b.length > restSize) throw new Error('A segment of the stream is incomplete or damaged');
      runs.push(run);
    }
    trafs.push({ trackId, decodeTime, runs });
  }
  return trafs;
}

// ─── writing ─────────────────────────────────────────────────────────────────

const MOVIE_TIMESCALE = 1000;
const MAX32 = 0xffffffff;

function setU32(b, o, v) { b[o] = (v >>> 24) & 255; b[o + 1] = (v >>> 16) & 255; b[o + 2] = (v >>> 8) & 255; b[o + 3] = v & 255; }
function setU64(b, o, v) { setU32(b, o, Math.floor(v / 4294967296)); setU32(b, o + 4, v >>> 0); }

function concat(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function box(type, ...payloads) {
  const body = concat(payloads);
  const out = new Uint8Array(8 + body.length);
  setU32(out, 0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  return out;
}

// 32-bit values (takes a list: sample tables are too long for call arguments)
function words(values) {
  const out = new Uint8Array(values.length * 4);
  for (let i = 0; i < values.length; i++) setU32(out, i * 4, values[i]);
  return out;
}

// [a, a, b] → [2, a, 1, b] (stts, ctts)
function runLengths(values) {
  const out = [];
  for (const v of values) {
    if (out.length && out[out.length - 1] === v) out[out.length - 2]++;
    else out.push(1, v);
  }
  return out;
}

// A full box holding an entry count and rows of `width` values
const table = (type, rows, width, version = 0) => box(type, words([version << 24, rows.length / width]), words(rows));

function newTrack(id, { timescale, handler, bytes, edits }) {
  return {
    id, timescale, handler, bytes, edits,
    shift: null, // what is taken off the source's decode times
    start: 0, lastStart: 0, lastEnd: null, // decode times in the file: first sample, last sample, end
    sizes: [], durations: [], cts: [], syncs: [],
    chunks: [] // one per run: { frag, offset (in the fragment's rest), first (sample number), count, description }
  };
}

// Adds the samples of one fragment, decoded from `time` on. The last sample before it is made to
// last until then, so small gaps and overlaps between segments never add up.
function addSamples(track, frag, time, runs) {
  const before = track.sizes.length;
  if (!before) track.start = time;
  else {
    time = Math.max(time, track.lastStart + 1);
    track.durations[before - 1] = time - track.lastStart;
  }
  for (const run of runs) {
    track.chunks.push({ frag, offset: run.offset, first: track.sizes.length + 1, count: run.sizes.length, description: run.description });
    for (let i = 0; i < run.sizes.length; i++) {
      track.sizes.push(run.sizes[i]);
      track.durations.push(run.durations[i]);
      track.cts.push(run.cts[i]);
      if (!(run.flags[i] & 0x10000)) track.syncs.push(track.sizes.length); // not sample_is_non_sync_sample
      track.lastStart = time;
      time += run.durations[i];
    }
  }
  track.lastEnd = time;
}

// The sample tables, except where the chunks are
function sampleTables(track) {
  const tables = [table('stts', runLengths(track.durations), 2)];
  if (track.cts.some(v => v !== 0)) tables.push(table('ctts', runLengths(track.cts), 2, track.cts.some(v => v < 0) ? 1 : 0));
  if (track.handler === 'vide' && track.syncs.length < track.sizes.length) {
    // no keyframe marked at all: a table without entries would forbid seeking; segments start with one
    tables.push(table('stss', track.syncs.length ? track.syncs : track.chunks.map(c => c.first), 1));
  }
  const stsc = [];
  track.chunks.forEach((c, i) => {
    const n = stsc.length;
    if (!n || stsc[n - 2] !== c.count || stsc[n - 1] !== c.description) stsc.push(i + 1, c.count, c.description);
  });
  tables.push(table('stsc', stsc, 3), box('stsz', words([0, 0, track.sizes.length]), words(track.sizes)));
  return tables;
}

// A track's finished trak, as a function of its chunk offset box. The source's trak is kept except
// for the times (an init segment does not know them, or claims the first segment's), the edit list
// and the sample tables (of which only the stsd stays).
function trakWriter(track) {
  const b = track.bytes;
  const trak = readBoxes(b)[0];
  const mdia = child(b, trak, 'mdia');
  const minf = child(b, mdia, 'minf');
  const raw = x => b.subarray(x.start, x.end);
  const movieTime = seconds => Math.round(seconds * MOVIE_TIMESCALE);

  let mediaDuration = 0;
  for (const d of track.durations) mediaDuration += d;
  const mediaTime = Math.min(track.edits.mediaTime, mediaDuration);
  const delay = movieTime(track.edits.delay + track.start / track.timescale);
  const played = movieTime((mediaDuration - mediaTime) / track.timescale);

  const tkhd = child(b, trak, 'tkhd');
  const newTkhd = box('tkhd',
    words([u32(b, tkhd.body) & 0xffffff, 0, 0, track.id, 0, delay + played]),
    b.subarray(tkhd.end - 60, tkhd.end)); // layer … matrix, width, height: the same in both versions

  const edits = [];
  if (delay) edits.push(delay, -1, 0x10000);
  if (delay || mediaTime) edits.push(played, mediaTime, 0x10000);
  const edts = edits.length ? [box('edts', table('elst', edits, 3))] : [];

  const mdhd = child(b, mdia, 'mdhd');
  const newMdhd = box('mdhd',
    words(mediaDuration > MAX32
      ? [0x01000000, 0, 0, 0, 0, track.timescale, Math.floor(mediaDuration / 4294967296), mediaDuration % 4294967296]
      : [0, 0, 0, track.timescale, mediaDuration]),
    b.subarray(mdhd.end - 4, mdhd.end)); // language

  const stsd = raw(child(b, child(b, minf, 'stbl'), 'stsd'));
  const tables = sampleTables(track);
  const inMinf = offsets => children(b, minf).map(x => (x.type === 'stbl' ? box('stbl', stsd, ...tables, offsets) : raw(x)));
  const inMdia = offsets => children(b, mdia).map(x => {
    if (x.type === 'mdhd') return newMdhd;
    return x.type === 'minf' ? box('minf', ...inMinf(offsets)) : raw(x);
  });
  // tref is left out: it names other tracks by their old IDs
  const others = children(b, trak).filter(x => !['tkhd', 'edts', 'mdia', 'tref'].includes(x.type)).map(raw);
  return {
    duration: delay + played,
    write: offsets => box('trak', newTkhd, ...edts, box('mdia', ...inMdia(offsets)), ...others)
  };
}

// ─── assembly ────────────────────────────────────────────────────────────────

// Splits a media segment into fragments: each `moof` (copied, so the segment can be let go) and the
// byte range of everything after it up to the next moof (mdat …), which is never changed and can
// stay wherever the caller keeps it (memory, or a Blob in IndexedDB).
export function splitSegment(b) {
  const top = readBoxes(b);
  const out = [];
  for (let i = 0; i < top.length; i++) {
    if (top[i].type !== 'moof') continue;
    let j = i + 1;
    while (j < top.length && top[j].type !== 'moof') j++;
    out.push({ moof: b.slice(top[i].start, top[i].end), moofOffset: top[i].start, restStart: top[i].end, restEnd: top[j - 1].end });
    i = j - 1;
  }
  return out;
}

// Plans one MP4 from fMP4 sources without touching their media data.
// sources: [{ init: Uint8Array, fragments: [{ moof: Uint8Array, rest: any, restSize, moofOffset }] }]
// (`rest` is opaque: a Uint8Array or a Blob slice; it is only passed through).
// Returns { header: [ftyp, moov, mdat header], body: [rest, …] in file order, size, duration, zero, tracks }.
// text: subtitle tracks to add, [{ cues: [{start, end, text}] (seconds), language, label, base }].
// base 'output' (default): cue times count from the start of the file (sidecar subtitle files);
// 'media': times on the sources' media timeline (HLS WebVTT with X-TIMESTAMP-MAP), shifted like
// the media.
export function planMp4(sources, { text = [] } = {}) {
  if (!sources.some(s => s && s.init)) throw new Error('nothing to write');
  const usable = sources.filter(s => s && s.init && s.fragments && s.fragments.length);
  if (!usable.length) throw new Error('no media fragments found');

  // 1. Tracks, renumbered so IDs are unique across sources, and what every moof describes
  let nextId = 1;
  let mvhd = null;
  const allTracks = [];
  const frags = [];
  usable.forEach((src, srcIndex) => {
    const init = parseInit(src.init);
    if (!mvhd) mvhd = init.mvhd;
    const byId = new Map(init.tracks.map(t => [t.id, t]));
    const map = new Map(init.tracks.map(t => [t.id, newTrack(nextId++, t)]));
    allTracks.push(...map.values());
    for (const f of src.fragments) {
      const trafs = parseMoof(f.moof, f, byId).filter(t => t.runs.length);
      if (!trafs.length || trafs.some(t => !map.has(t.trackId))) continue;
      frags.push({ rest: f.rest, size: f.restSize, srcIndex, trafs: trafs.map(t => ({ ...t, out: map.get(t.trackId) })) });
    }
  });
  if (!frags.length) throw new Error('no media fragments found');

  // 2. Common zero: the earliest decode time over all tracks
  let zero = Infinity;
  for (const f of frags) for (const t of f.trafs) if (t.decodeTime != null) zero = Math.min(zero, t.decodeTime / t.out.timescale);
  if (!isFinite(zero)) zero = 0;

  // 3. Continuous decode times (shifted to the common zero; a jump of more than 1 s or backwards —
  //    an HLS discontinuity — is closed), and the samples into the tables of their track
  for (const f of frags) {
    for (const t of f.trafs) {
      const tr = t.out;
      let time = tr.lastEnd || 0;
      if (t.decodeTime != null) {
        if (tr.shift == null) tr.shift = Math.round(zero * tr.timescale);
        time = t.decodeTime - tr.shift;
        if (tr.lastEnd != null) {
          const tolerance = tr.timescale; // 1 s
          if (time < tr.lastEnd - tolerance / 10 || time > tr.lastEnd + tolerance) {
            tr.shift += time - tr.lastEnd;
            time = tr.lastEnd;
          }
        }
        if (time < 0) { tr.shift += time; time = 0; }
      }
      if (t === f.trafs[0]) f.time = time / tr.timescale;
      addSamples(tr, f, time, t.runs);
    }
  }
  const outTracks = allTracks.filter(t => t.sizes.length); // an init can announce a track that never comes
  const duration = Math.max(...outTracks.map(t => t.lastEnd / t.timescale));
  const primary = outTracks.find(t => t.handler === 'vide') || outTracks[0];

  // 4. Time order (stable: first source before later ones on ties)
  const inTimeOrder = (a, b) => a.time - b.time || a.srcIndex - b.srcIndex;
  frags.sort(inTimeOrder);

  // 5. Subtitle tracks: one piece of text right after each fragment of the primary track, covering
  //    the time up to the next one (so a player finds it next to the video it belongs to)
  const textTracks = text.filter(t => t && t.cues && t.cues.length);
  if (textTracks.length) {
    const bounds = [0]; // ms
    const boundTimes = [0]; // the primary fragment's exact time, so the text sorts right after it
    for (const f of frags) {
      if (!f.trafs.some(t => t.out === primary)) continue;
      const ms = Math.round(f.time * 1000);
      if (ms > bounds[bounds.length - 1]) { bounds.push(ms); boundTimes.push(f.time); }
    }
    const endMs = Math.round(duration * 1000);
    if (endMs > bounds[bounds.length - 1]) bounds.push(endMs);
    textTracks.forEach((t, k) => {
      const id = nextId++;
      const bytes = textTrak(id, { language: t.language, label: t.label, enabled: k === 0 });
      const track = newTrack(id, { timescale: 1000, handler: 'sbtl', bytes, edits: { delay: 0, mediaTime: 0 } });
      outTracks.push(track);
      const shift = t.base === 'media' ? zero : 0;
      const flat = flattenCues(t.cues.map(c => ({ start: c.start - shift, end: c.end - shift, text: c.text })));
      for (let i = 0; i + 1 < bounds.length; i++) {
        const { data, sizes, durations } = textSamples(samplesBetween(flat, bounds[i], bounds[i + 1]));
        const frag = { rest: data, size: data.length, time: boundTimes[i], srcIndex: 1e9 + k };
        const none = sizes.map(() => 0);
        addSamples(track, frag, bounds[i], [{ offset: 0, description: 1, sizes, durations, flags: none, cts: none }]);
        frags.push(frag);
      }
    });
    frags.sort(inTimeOrder);
  }

  // 6. Where each fragment's data goes inside the mdat
  let dataSize = 0;
  for (const f of frags) { f.at = dataSize; dataSize += f.size; }

  // 7. The headers. The chunk offsets depend on the size of the moov they are in, which does not
  //    depend on their values: written once to measure it, then with the real offsets.
  const ftyp = box('ftyp', new TextEncoder().encode('isom\0\0\x02\0isomiso2avc1mp41'));
  const traks = outTracks.map(trakWriter);
  const newMvhd = box('mvhd',
    words([0, 0, 0, MOVIE_TIMESCALE, Math.max(...traks.map(t => t.duration))]),
    mvhd.subarray(mvhd.length - 80, mvhd.length - 4), // rate, volume, matrix: the same in both versions
    words([nextId]));
  const writeMoov = (dataStart, wide) => box('moov', newMvhd, ...traks.map((trak, i) => {
    const { chunks } = outTracks[i];
    const width = wide ? 8 : 4;
    const offsets = new Uint8Array(chunks.length * width);
    chunks.forEach((c, k) => (wide ? setU64 : setU32)(offsets, k * width, dataStart + c.frag.at + c.offset));
    return trak.write(box(wide ? 'co64' : 'stco', words([0, chunks.length]), offsets));
  }));
  const MDAT = 0x6d646174;
  const mdat = dataSize + 8 > MAX32 ? words([1, MDAT, 0, 0]) : words([dataSize + 8, MDAT]);
  if (mdat.length === 16) setU64(mdat, 8, dataSize + 16);
  const around = ftyp.length + mdat.length;
  let wide = false;
  let moovSize = writeMoov(0, wide).length;
  if (around + moovSize + dataSize > MAX32) {
    wide = true;
    moovSize = writeMoov(0, wide).length;
  }
  const dataStart = around + moovSize;

  return {
    header: [ftyp, writeMoov(dataStart, wide), mdat],
    body: frags.map(f => f.rest),
    size: dataStart + dataSize,
    duration,
    zero, // media time (s) that became 0 in the file
    tracks: outTracks.map(t => ({ id: t.id, handler: t.handler, timescale: t.timescale }))
  };
}

// In-memory convenience: sources [{ init, segments: Uint8Array[] }] → { parts, size, duration, tracks }.
// `inPlace`: the media data of the result points into the segment buffers (no copy).
export function buildMp4(sources, { inPlace = false, text = [] } = {}) {
  const plan = planMp4(sources.filter(Boolean).map(s => ({
    init: s.init,
    fragments: (s.segments || []).flatMap(seg => splitSegment(seg).map(f => {
      const rest = inPlace ? seg.subarray(f.restStart, f.restEnd) : seg.slice(f.restStart, f.restEnd);
      return { moof: f.moof, rest, restSize: rest.length, moofOffset: f.moofOffset };
    }))
  })), { text });
  return { parts: [...plan.header, ...plan.body], size: plan.size, duration: plan.duration, tracks: plan.tracks };
}
