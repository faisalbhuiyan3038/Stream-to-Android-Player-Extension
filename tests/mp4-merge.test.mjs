// Unit tests for src/mp4-merge.mjs, on the real fMP4 HLS fixture (tests/e2e/fixtures/hls).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMp4, planMp4, readBoxes, parseInit } from '../src/mp4-merge.mjs';
import { flattenCues, samplesBetween, language3 } from '../src/mp4-text.mjs';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'e2e', 'fixtures', 'hls');
const read = f => new Uint8Array(fs.readFileSync(path.join(dir, f)));
const init = read('init.mp4');
const segNames = fs.readFileSync(path.join(dir, 'index.m3u8'), 'utf8').split(/\r?\n/).filter(l => l.endsWith('.m4s'));
const segs = segNames.map(read);
const join = parts => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

// ─── reading a finished (not fragmented) file back ──────────────────────────

const view = b => new DataView(b.buffer, b.byteOffset, b.byteLength);
const u32At = (b, o) => view(b).getUint32(o);
const u64At = (b, o) => Number(view(b).getBigUint64(o));
const find = (b, at, ...types) => types.reduce((p, type) => p && readBoxes(b, p.body, p.end).find(x => x.type === type), at);

// The tables of every track, and each sample's place in the file, as a player reads them
function readFile(file) {
  const moov = find(file, { body: 0, end: file.length }, 'moov');
  const mvhd = find(file, moov, 'mvhd');
  const movieScale = u32At(file, mvhd.body + 12);
  const tracks = readBoxes(file, moov.body, moov.end).filter(x => x.type === 'trak').map(trak => {
    const stbl = find(file, trak, 'mdia', 'minf', 'stbl');
    const table = type => find(file, stbl, type);
    const rows = (type, width) => {
      const b = table(type);
      return b && Array.from({ length: u32At(file, b.body + 4) }, (_, i) => Array.from({ length: width }, (_, k) => u32At(file, b.body + 8 + 4 * (i * width + k))));
    };
    const tkhd = find(file, trak, 'tkhd');
    const mdhd = find(file, trak, 'mdia', 'mdhd');
    const long = file[mdhd.body] === 1;
    const timescale = u32At(file, mdhd.body + (long ? 20 : 12));
    const durations = rows('stts', 2).flatMap(([n, d]) => Array(n).fill(d));
    const cts = rows('ctts', 2);
    const stsz = table('stsz');
    const sizes = Array.from({ length: u32At(file, stsz.body + 8) }, (_, i) => u32At(file, stsz.body + 12 + 4 * i));
    const co64 = table('co64');
    const chunks = co64
      ? Array.from({ length: u32At(file, co64.body + 4) }, (_, i) => u64At(file, co64.body + 8 + 8 * i))
      : rows('stco', 1).map(r => r[0]);
    const stsc = rows('stsc', 3);
    const offsets = [];
    chunks.forEach((at, c) => {
      const run = stsc.filter(r => r[0] <= c + 1).pop();
      for (let k = 0; k < run[1]; k++) { offsets.push(at); at += sizes[offsets.length - 1]; }
    });
    assert.equal(offsets.length, sizes.length, 'stsc does not describe every sample');
    assert.equal(durations.length, sizes.length, 'stts does not describe every sample');
    const elst = find(file, trak, 'edts', 'elst');
    return {
      id: u32At(file, tkhd.body + 12),
      tkhdSeconds: u32At(file, tkhd.body + 20) / movieScale,
      mdhdSeconds: (long ? u64At(file, mdhd.body + 24) : u32At(file, mdhd.body + 16)) / timescale,
      durations,
      cts: cts ? cts.flatMap(([n, v]) => Array(n).fill(v | 0)) : sizes.map(() => 0),
      cttsVersion: cts ? file[table('ctts').body] : null,
      sync: table('stss') ? rows('stss', 1).map(r => r[0]) : null,
      sizes,
      offsets,
      wide: !!co64,
      edits: elst ? Array.from({ length: u32At(file, elst.body + 4) }, (_, i) => [u32At(file, elst.body + 8 + 12 * i) / movieScale, u32At(file, elst.body + 12 + 12 * i) | 0]) : []
    };
  });
  return { mvhdSeconds: u32At(file, mvhd.body + 16) / movieScale, nextId: u32At(file, mvhd.body + 96), tracks };
}

const sum = list => list.reduce((n, v) => n + v, 0);
const near = (a, b, tolerance, what) => assert.ok(Math.abs(a - b) <= tolerance, `${what}: ${a}, expected ${b}`);

// ─── synthetic fragmented input ─────────────────────────────────────────────

const be = (...v) => v.flatMap(x => [(x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255]);
const be64 = v => be(Math.floor(v / 4294967296), v % 4294967296);
const chars = s => [...s].map(c => c.charCodeAt(0));
const mk = (type, ...p) => { const body = p.flat(); return [...be(body.length + 8), ...chars(type), ...body]; };
const zeros = n => Array(n).fill(0);

// Version 1 headers as Shaka's transmuxer writes them: every duration is the first segment's
function makeInit({ timescale = 90000, claim = 3, handler = 'vide', trex = [1, 0, 0, 0], elst = null } = {}) {
  const d = be64(claim * timescale);
  return Uint8Array.from(mk('moov',
    mk('mvhd', be(0x01000000), zeros(16), be(timescale), d, zeros(76), be(2)),
    mk('trak',
      mk('tkhd', be(0x01000007), zeros(16), be(1, 0), d, zeros(60)),
      elst ? mk('edts', mk('elst', be(0, elst.length), elst.flatMap(([a, b]) => be(a, b, 0x10000)))) : [],
      mk('mdia',
        mk('mdhd', be(0x01000000), zeros(16), be(timescale), d, zeros(4)),
        mk('hdlr', zeros(8), chars(handler), zeros(13)),
        mk('minf', mk('stbl', mk('stsd', be(0, 1), mk('test', zeros(8))), mk('stts', be(0, 0)))))),
    mk('mvex', mk('trex', be(0, 1, ...trex)))));
}

// One moof+mdat with the boxes Shaka writes. samples: [{ duration, size, flags, cts, fill }]
function makeSegment(time, samples) {
  const build = offset => mk('moof', mk('mfhd', be(0, 1)), mk('traf',
    mk('tfhd', be(0x020000, 1)),
    mk('tfdt', be(0x01000000), be64(time)),
    mk('trun', be(0x01000f01, samples.length, offset), samples.flatMap(s => be(s.duration, s.size ?? 4, s.flags ?? 0, s.cts ?? 0))),
    mk('sdtp', zeros(4 + samples.length))));
  const data = samples.flatMap(s => Array(s.size ?? 4).fill(s.fill ?? 0));
  return Uint8Array.from([...build(build(0).length + 8), ...mk('mdat', data)]);
}

function built(sources, options) {
  const out = buildMp4(sources, options);
  const file = join(out.parts);
  assert.equal(file.length, out.size);
  return { out, file, ...readFile(file) };
}

// ─── tests ───────────────────────────────────────────────────────────────────

test('issue #3: headers that claim the first segment\'s length get the whole duration', () => {
  const segments = Array.from({ length: 59 }, (_, i) => makeSegment(i * 270000, [{ duration: 135000 }, { duration: 135000, flags: 0x10000 }]));
  const { out, mvhdSeconds, tracks: [t] } = built([{ init: makeInit(), segments }]);
  assert.equal(out.duration, 177);
  assert.equal(mvhdSeconds, 177);
  assert.equal(t.tkhdSeconds, 177);
  assert.equal(t.mdhdSeconds, 177);
  assert.equal(sum(t.durations), 177 * 90000);
});

test('the real fMP4 fixture becomes a plain MP4: ftyp, moov, mdat, every sample in the tables', () => {
  const { file, out, tracks: [t], mvhdSeconds } = built([{ init, segments: segs }]);
  assert.deepEqual(readBoxes(file).map(b => b.type), ['ftyp', 'moov', 'mdat']);
  assert.equal(find(file, readBoxes(file)[1], 'mvex'), undefined, 'mvex marks a file as fragmented');
  near(out.duration, 24, 1.5, 'duration');
  near(mvhdSeconds, out.duration, 0.002, 'mvhd');
  near(t.mdhdSeconds, out.duration, 0.002, 'mdhd');
  assert.deepEqual(out.tracks.map(x => x.handler), ['vide']);
  // H.264 samples are length-prefixed NAL units that fill the sample exactly
  assert.ok(t.sizes.length > segs.length);
  t.offsets.forEach((at, i) => {
    let p = at;
    while (p < at + t.sizes[i]) p += 4 + u32At(file, p);
    assert.equal(p, at + t.sizes[i], `sample ${i} is not where the tables say`);
  });
});

test('sample bytes, keyframes and composition offsets are carried over', () => {
  const samples = k => [{ duration: 3000, size: 5, fill: k, cts: 6000 }, { duration: 3000, size: 7, fill: k + 1, flags: 0x10000 }, { duration: 3000, size: 2, fill: k + 2, flags: 0x10000, cts: -3000 }];
  const { file, tracks: [t] } = built([{ init: makeInit(), segments: [makeSegment(0, samples(10)), makeSegment(9000, samples(20))] }]);
  assert.deepEqual(t.sizes, [5, 7, 2, 5, 7, 2]);
  assert.deepEqual(t.cts, [6000, 0, -3000, 6000, 0, -3000]);
  assert.equal(t.cttsVersion, 1);
  assert.deepEqual(t.sync, [1, 4]);
  [10, 11, 12, 20, 21, 22].forEach((fill, i) => assert.deepEqual([...file.subarray(t.offsets[i], t.offsets[i] + t.sizes[i])], Array(t.sizes[i]).fill(fill)));
});

test('no ctts or stss when they would say nothing', () => {
  const { tracks: [t] } = built([{ init: makeInit({ handler: 'soun' }), segments: [makeSegment(0, [{ duration: 1024 }, { duration: 1024 }])] }]);
  assert.equal(t.cttsVersion, null);
  assert.equal(t.sync, null);
});

test('a timestamp jump (HLS discontinuity) is closed', () => {
  const at = i => i * 270000 + (i >= 3 ? 9000000 : 0);
  const { out, tracks: [t] } = built([{ init: makeInit(), segments: [0, 1, 2, 3, 4, 5].map(i => makeSegment(at(i), [{ duration: 270000 }])) }]);
  assert.equal(out.duration, 18);
  assert.deepEqual(t.durations, Array(6).fill(270000));
});

test('small gaps and overlaps between segments do not add up', () => {
  for (const wrong of [-900, 900]) {
    const segments = Array.from({ length: 100 }, (_, i) => makeSegment(i * 270000, [{ duration: 135000 }, { duration: 135000 + wrong }]));
    const { tracks: [t] } = built([{ init: makeInit(), segments }]);
    assert.equal(sum(t.durations.slice(0, 198)), 99 * 270000);
  }
});

test('a track that starts later keeps its delay (empty edit); a source edit keeps its media time', () => {
  const video = { init: makeInit(), segments: [makeSegment(0, [{ duration: 270000 }])] };
  const late = { init: makeInit({ timescale: 48000, handler: 'soun' }), segments: [makeSegment(24000, [{ duration: 48000 }])] };
  const { tracks } = built([video, late]);
  assert.deepEqual(tracks[0].edits, []);
  assert.deepEqual(tracks[1].edits, [[0.5, -1], [1, 0]]);
  assert.equal(tracks[1].tkhdSeconds, 1.5);
  assert.equal(tracks[1].mdhdSeconds, 1);
  const primed = { init: makeInit({ timescale: 48000, handler: 'soun', elst: [[0, 4800]] }), segments: [makeSegment(0, [{ duration: 48000 }])] };
  assert.deepEqual(built([primed]).tracks[0].edits, [[0.9, 4800]]);
});

test('tfhd and trex defaults; a run without an offset follows the one before', () => {
  const build = offset => mk('moof', mk('mfhd', be(0, 1)), mk('traf',
    mk('tfhd', be(0x020010, 1, 3)), // default size 3; duration and flags come from trex
    mk('tfdt', be(0, 0)),
    mk('trun', be(0x000005, 2, offset, 0)), // first_sample_flags: a keyframe
    mk('trun', be(0x000000, 1))));
  const segment = Uint8Array.from([...build(build(0).length + 8), ...mk('mdat', [1, 1, 1, 2, 2, 2, 3, 3, 3])]);
  const { file, tracks: [t] } = built([{ init: makeInit({ trex: [1, 45000, 99, 0x10000] }), segments: [segment] }]);
  assert.deepEqual(t.durations, [45000, 45000, 45000]);
  assert.deepEqual(t.sync, [1]);
  assert.deepEqual(t.offsets.map(o => [...file.subarray(o, o + 3)]), [[1, 1, 1], [2, 2, 2], [3, 3, 3]]);
});

test('the absolute base-data-offset of a byte-range segment is understood', () => {
  const build = offset => mk('moof', mk('mfhd', be(0, 1)), mk('traf',
    mk('tfhd', be(1, 1), be64(5000000)), mk('tfdt', be(0, 0)), mk('trun', be(0x000301, 1, offset, 90000, 4))));
  const segment = Uint8Array.from([...build(build(0).length + 8), ...mk('mdat', [9, 8, 7, 6])]);
  const { file, tracks: [t] } = built([{ init: makeInit(), segments: [segment] }]);
  assert.deepEqual([...file.subarray(t.offsets[0], t.offsets[0] + 4)], [9, 8, 7, 6]);
});

test('a duration that does not fit 32 bits of the track\'s timescale', () => {
  const ts = 10000000;
  const segments = Array.from({ length: 100 }, (_, i) => makeSegment(i * 10 * ts, [{ duration: 10 * ts }]));
  const { mvhdSeconds, tracks: [t] } = built([{ init: makeInit({ timescale: ts }), segments }]);
  assert.equal(t.mdhdSeconds, 1000);
  assert.equal(mvhdSeconds, 1000);
});

test('a file over 4 GiB gets 64-bit offsets and a 64-bit mdat', () => {
  const big = 3 * 1024 ** 3;
  const fragments = [0, 1].map(i => {
    const s = makeSegment(i * 270000, [{ duration: 270000 }]);
    return { moof: s.slice(0, readBoxes(s)[0].end), rest: `data ${i}`, restSize: big, moofOffset: 0 };
  });
  const plan = planMp4([{ init: makeInit(), fragments }]);
  const header = join(plan.header);
  const { tracks: [t] } = readFile(header);
  assert.equal(t.wide, true);
  assert.deepEqual(t.offsets, [header.length + 8, header.length + big + 8]);
  assert.equal(plan.size, header.length + 2 * big);
  assert.equal(u32At(header, header.length - 16), 1);
  assert.equal(u64At(header, header.length - 8), 2 * big + 16);
  assert.deepEqual(plan.body, ['data 0', 'data 1']);
});

test('two sources: unique track IDs, both traks, data interleaved by time', () => {
  const { out, tracks, nextId } = built([{ init, segments: segs }, { init, segments: segs.slice(0, 6) }]);
  assert.deepEqual(out.tracks.map(t => t.id), [1, 2]);
  assert.deepEqual(tracks.map(t => t.id), [1, 2]);
  assert.equal(nextId, 3);
  // the second track's start lies between the first track's start and end
  assert.ok(tracks[0].offsets[0] < tracks[1].offsets[0]);
  assert.ok(tracks[1].offsets.at(-1) < tracks[0].offsets.at(-1));
});

test('rejects input without media, and data that is cut off', () => {
  assert.throws(() => buildMp4([]), /nothing to write/);
  assert.throws(() => buildMp4([{ init, segments: [new Uint8Array(16)] }]), /no media fragments/);
  assert.throws(() => buildMp4([{ init: new Uint8Array(16), segments: segs }]), /no moov/);
  assert.throws(() => buildMp4([{ init: makeInit(), segments: [makeSegment(0, [{ duration: 1, size: 9 }]).slice(0, -4)] }]), /incomplete/);
});

test('subtitle tracks: tx3g samples next to their video, covering the whole timeline', () => {
  const cues = [{ start: 1, end: 3, text: 'Hello' }, { start: 10, end: 12, text: 'Café' }];
  const { file, out, tracks } = built([{ init, segments: segs }], { text: [{ cues, language: 'en', label: 'English' }, { cues: [{ start: 0.5, end: 1, text: 'x' }], language: 'fr' }] });
  assert.deepEqual(out.tracks.map(t => t.handler), ['vide', 'sbtl', 'sbtl']);
  const info = parseInit(file.subarray(0, readBoxes(file)[1].end));
  assert.deepEqual(info.tracks.map(t => [t.id, t.handler, t.timescale]), [[1, 'vide', 30000], [2, 'sbtl', 1000], [3, 'sbtl', 1000]]);
  for (const t of tracks.slice(1)) near(t.mdhdSeconds, out.duration, 0.002, 'subtitle track');
  const texts = [];
  let ms = 0;
  tracks[1].offsets.forEach((at, i) => {
    const text = new TextDecoder().decode(file.subarray(at + 2, at + tracks[1].sizes[i]));
    if (text) texts.push([ms, text]);
    ms += tracks[1].durations[i];
  });
  assert.deepEqual(texts[0], [1000, 'Hello']);
  assert.deepEqual(texts.find(([, s]) => s !== 'Hello'), [10000, 'Café']);
  // spread over the file, not all at its start
  assert.ok(tracks[1].offsets.at(-1) > tracks[0].offsets[Math.floor(tracks[0].offsets.length / 2)]);
});

test('flattenCues: overlaps become stacked texts, touching equal texts merge', () => {
  assert.deepEqual(flattenCues([
    { start: 1, end: 4, text: 'A' }, { start: 3, end: 6, text: 'B' }, { start: 6, end: 7, text: 'B' }, { start: 9, end: 8, text: 'bad' }
  ]), [
    { start: 1000, end: 3000, text: 'A' }, { start: 3000, end: 4000, text: 'A\nB' }, { start: 4000, end: 7000, text: 'B' }
  ]);
});

test('samplesBetween covers the range exactly, with empty samples in the gaps', () => {
  const flat = [{ start: 1000, end: 3000, text: 'A' }, { start: 5000, end: 9000, text: 'B' }];
  assert.deepEqual(samplesBetween(flat, 0, 6000), [
    { duration: 1000, text: '' }, { duration: 2000, text: 'A' }, { duration: 2000, text: '' }, { duration: 1000, text: 'B' }
  ]);
  assert.deepEqual(samplesBetween(flat, 6000, 8000), [{ duration: 2000, text: 'B' }]);
  assert.deepEqual(samplesBetween(flat, 9000, 9500), [{ duration: 500, text: '' }]);
  assert.equal(language3('en'), 'eng');
  assert.equal(language3('pt-BR'), 'por');
  assert.equal(language3('xx'), 'und');
});
