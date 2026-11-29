// Tests for native-host/host.py (protocol v3). No browser needed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOST = path.resolve(__dirname, '..', 'native-host', 'host.py');
const PY = process.platform === 'win32' ? 'python' : 'python3';

// Sends framed messages to a fresh host process and returns the framed replies.
function talk(messages) {
  return new Promise((resolve, reject) => {
    const child = spawn(PY, [HOST], { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = [];
    child.stdout.on('data', d => chunks.push(d));
    child.on('error', reject);
    child.on('close', () => {
      const buf = Buffer.concat(chunks);
      const replies = [];
      let offset = 0;
      while (offset + 4 <= buf.length) {
        const len = buf.readUInt32LE(offset);
        replies.push(JSON.parse(buf.slice(offset + 4, offset + 4 + len).toString('utf8')));
        offset += 4 + len;
      }
      resolve(replies);
    });
    for (const m of messages) {
      const body = Buffer.from(JSON.stringify(m), 'utf8');
      const head = Buffer.alloc(4);
      head.writeUInt32LE(body.length);
      child.stdin.write(Buffer.concat([head, body]));
    }
    child.stdin.end();
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

test('ping reports version and tools', async () => {
  const [reply] = await talk([{ action: 'ping' }]);
  assert.equal(reply.status, 'ok');
  assert.equal(reply.version, 3);
  assert.equal(reply.ffmpegJobs, true);
  assert.equal(typeof reply.ytdlp, 'boolean');
  assert.equal(typeof reply.ffmpeg, 'boolean');
});

test('launch starts the program with the exact argv (legacy "command" key too)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-test-'));
  const marker = path.join(dir, 'marker.json');
  const script = `import json,sys; open(sys.argv[1],'w').write(json.dumps(sys.argv[2:]))`;
  const tricky = ['a b', 'x&y', '%PATH%', 'q"uote', 'semi;colon', 'ünï'];
  const replies = await talk([{ command: [PY, '-c', script, marker, ...tricky] }]);
  assert.equal(replies[0].status, 'launched', JSON.stringify(replies));
  for (let i = 0; i < 50 && !fs.existsSync(marker); i++) await sleep(100);
  assert.ok(fs.existsSync(marker), 'program never ran');
  await sleep(200);
  assert.deepEqual(JSON.parse(fs.readFileSync(marker, 'utf8')), tricky);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('rejects bad requests with an error reply instead of crashing', async () => {
  const replies = await talk([
    { action: 'nope' },
    { action: 'launch', command: [] },
    { action: 'launch', command: 'notalist' },
    { action: 'launch', command: [''] },
    { action: 'download', url: 'file:///etc/passwd' },
    { action: 'ping' }
  ]);
  assert.equal(replies.length, 6);
  for (const r of replies.slice(0, 5)) assert.equal(r.status, 'error', JSON.stringify(r));
  assert.equal(replies[5].status, 'ok', 'host must keep serving after errors');
});

test('missing executable gives an error reply', async () => {
  const [reply] = await talk([{ action: 'launch', command: ['definitely-not-a-real-player-xyz', 'http://a/b'] }]);
  assert.equal(reply.status, 'error');
});

test('bat_quote neutralises cmd.exe metacharacters (scheduler fallback)', () => {
  const code = `
import sys; sys.path.insert(0, r'${path.dirname(HOST).replace(/\\/g, '\\\\')}')
import host
print(host.build_bat_line(['C:\\\\Program Files\\\\vlc.exe', '--meta-title=a "b" & calc', 'http://x/y?a=1&b=%TEMP%', 'C:\\\\dir\\\\']), end='')`;
  const out = spawnSync(PY, ['-c', code], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  const line = out.stdout;
  assert.ok(line.startsWith('@start "" "C:\\Program Files\\vlc.exe"'), line);
  assert.ok(line.includes('"--meta-title=a \'b\' & calc"'), 'quotes must be replaced, & stays inside quotes: ' + line);
  assert.ok(line.includes('%%TEMP%%'), 'percent signs must be doubled: ' + line);
  assert.ok(line.includes('"C:\\dir\\\\"'), 'trailing backslash must be doubled: ' + line);
  assert.ok(!/\r|\n.+/.test(line.trimEnd()), 'single line only');
});

test('download builds a yt-dlp / ffmpeg command with forwarded headers', () => {
  const code = `
import sys, shutil, json; sys.path.insert(0, r'${path.dirname(HOST).replace(/\\/g, '\\\\')}')
import host, tempfile
fake = {'yt-dlp': r'C:\\\\t\\\\yt-dlp.exe'}
host.shutil.which = lambda *names: next((fake[n] for n in names if n in fake), None)
d = tempfile.mkdtemp()
cmd, tool = host.build_download_command({'url': 'https://h/p.m3u8', 'title': 'A: B/C?', 'dir': d, 'headers': {'referer': 'https://r/', 'userAgent': 'UA', 'cookie': 'k=v'}})
print(json.dumps([tool, cmd]))
fake.clear(); fake['ffmpeg'] = 'ffmpeg'
cmd2, tool2 = host.build_download_command({'url': 'https://h/p.m3u8', 'title': 't', 'dir': d, 'headers': {'referer': 'https://r/'}})
print(json.dumps([tool2, cmd2]))
fake.clear()
try:
    host.build_download_command({'url': 'https://h/p.m3u8', 'dir': d})
except RuntimeError as e:
    print(json.dumps(['none', str(e)]))`;
  const out = spawnSync(PY, ['-c', code], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  const [ytdlp, ffmpeg, none] = out.stdout.trim().split(/\r?\n/).map(l => JSON.parse(l));
  assert.equal(ytdlp[0], 'yt-dlp');
  assert.ok(ytdlp[1].includes('--referer') && ytdlp[1].includes('https://r/'));
  assert.ok(ytdlp[1].includes('Cookie:k=v'));
  assert.ok(path.basename(ytdlp[1][ytdlp[1].indexOf('-o') + 1]).startsWith('A_ B_C_'), 'title must be sanitised: ' + ytdlp[1].join(' '));
  assert.equal(ffmpeg[0], 'ffmpeg');
  assert.ok(ffmpeg[1].includes('-headers') && ffmpeg[1][ffmpeg[1].indexOf('-headers') + 1].includes('Referer: https://r/'));
  assert.equal(none[0], 'none');
  assert.match(none[1], /yt-dlp nor ffmpeg/);
});

// ── Engine C (protocol v3): ffmpeg jobs over a long-lived port ───────────────

// A directory with a fake `ffmpeg` (tests/fixtures/fake-ffmpeg.py) to put first on PATH
function fakeFfmpegDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sap-fake-ffmpeg-'));
  const script = path.resolve(__dirname, 'fixtures', 'fake-ffmpeg.py');
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(dir, 'ffmpeg.bat'), `@"${PY}" "${script}" %*\r\n`);
  } else {
    fs.writeFileSync(path.join(dir, 'ffmpeg'), `#!/bin/sh\nexec ${PY} "${script}" "$@"\n`, { mode: 0o755 });
  }
  return dir;
}

// Keeps the host's stdin open (a port) until `until(events)` is true, then closes it
function session(messages, { env = {}, until, timeout = 20000, during = null } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(PY, [HOST], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } });
    const events = [];
    let buf = Buffer.alloc(0);
    let ended = false;
    const send = (m) => {
      const body = Buffer.from(JSON.stringify(m), 'utf8');
      const head = Buffer.alloc(4);
      head.writeUInt32LE(body.length);
      child.stdin.write(Buffer.concat([head, body]));
    };
    const timer = setTimeout(() => { child.kill(); reject(new Error(`timeout; events: ${JSON.stringify(events)}`)); }, timeout);
    child.stdout.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
        const len = buf.readUInt32LE(0);
        events.push(JSON.parse(buf.slice(4, 4 + len).toString('utf8')));
        buf = buf.slice(4 + len);
        if (ended) continue;
        if (during) during(events, send);
        if (until(events)) { ended = true; child.stdin.end(); }
      }
    });
    child.on('error', reject);
    child.on('close', () => { clearTimeout(timer); resolve(events); });
    for (const m of messages) send(m);
  });
}

const pathEnv = dir => ({ PATH: `${dir}${path.delimiter}${process.env.PATH}`, Path: `${dir}${path.delimiter}${process.env.PATH}` });
const isDone = id => events => events.some(e => e.event === 'done' && e.id === id);

test('Engine C: an ffmpeg job runs with progress; options a stock ffmpeg lacks are left out; inline manifests become files', async () => {
  const bin = fakeFfmpegDir();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sap-ffout-'));
  fs.writeFileSync(path.join(out, 'Show.mp4'), 'taken'); // the name is taken: "Show (1).mp4"
  const token = 'mvd-inline://job:0:1:abc';
  const events = await session([{ action: 'ping', probe: true, requestId: 1 }, {
    action: 'ffmpeg', id: 'j1', requestId: 2, dir: out, filename: 'Show.mp4',
    args: ['-hide_banner', '-skip_png_bytes', '1', '-allowed_extensions', 'ALL', '-reconnect_on_network_error', '1', '-headers', 'Referer: https://r/', '-i', token, '-c', 'copy'],
    inlineInputs: [{ token, format: 'hls', content: '#EXTM3U\n#EXTINF:4,\nhttps://cdn/s0.ts\n' }]
  }], { env: pathEnv(bin), until: isDone('j1') });
  const ping = events.find(e => e.requestId === 1);
  assert.equal(ping.ffmpeg, true);
  assert.equal(ping.ffmpegPatched, false);
  const started = events.find(e => e.requestId === 2);
  assert.equal(started.status, 'started', JSON.stringify(started));
  assert.equal(path.basename(started.path), 'Show (1).mp4');
  assert.deepEqual(started.dropped, ['reconnect_on_network_error', 'skip_png_bytes']);
  const progress = events.filter(e => e.event === 'progress');
  assert.ok(progress.length >= 2, JSON.stringify(events));
  assert.ok(progress[progress.length - 1].outTimeMs >= 1000 && progress[progress.length - 1].size > 0);
  const done = events.find(e => e.event === 'done');
  assert.equal(done.error, null);
  assert.equal(done.path, started.path);
  assert.ok(done.size > 0);
  // the playlist reached ffmpeg as a file; the known options and headers kept
  assert.match(fs.readFileSync(started.path, 'utf8'), /https:\/\/cdn\/s0\.ts/);
  const args = JSON.parse(fs.readFileSync(started.path + '.args.json', 'utf8'));
  assert.ok(!args.includes(token) && !args.includes('-skip_png_bytes'));
  assert.ok(args.includes('-allowed_extensions') && args.includes('-headers') && args.includes('-progress'));
  assert.equal(args[args.length - 1], started.path);
});

test('Engine C: a job needing the patched ffmpeg (custom key) is refused; a failing ffmpeg reports its log', async () => {
  const bin = fakeFfmpegDir();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sap-ffout-'));
  const [refused] = await session([{ action: 'ffmpeg', id: 'k', dir: out, filename: 'a.mp4', args: ['-custom_decryption_key', '00ff', '-i', 'https://h/p.m3u8'] }],
    { env: pathEnv(bin), until: ev => ev.length >= 1 });
  assert.equal(refused.status, 'error');
  assert.match(refused.error, /vid-downloader's own ffmpeg build \(custom_decryption_key\)/);
  const events = await session([{ action: 'ffmpeg', id: 'f', dir: out, filename: 'b.mp4', args: ['-i', 'https://h/p.m3u8'] }],
    { env: { ...pathEnv(bin), FAKE_FFMPEG_FAIL: '1' }, until: isDone('f') });
  const done = events.find(e => e.event === 'done');
  assert.match(done.error, /404/);
});

test('Engine C: Stop finishes a live recording (file kept); Cancel removes the file; closing the port cancels', async () => {
  const bin = fakeFfmpegDir();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sap-ffout-'));
  const env = { ...pathEnv(bin), FAKE_FFMPEG_STEPS: '200' }; // 20 s unless stopped
  let sent = false;
  const stopEvents = await session([{ action: 'ffmpeg', id: 'live', live: true, dir: out, filename: 'Live.mkv', args: ['-i', 'https://h/live.m3u8'] }], {
    env, until: isDone('live'),
    during: (ev, send) => { if (!sent && ev.some(e => e.event === 'progress')) { sent = true; send({ action: 'ffmpegStop', id: 'live' }); } }
  });
  const stopped = stopEvents.find(e => e.event === 'done');
  assert.equal(stopped.error, null);
  assert.ok(fs.existsSync(stopped.path) && stopped.size > 0);

  sent = false;
  const cancelEvents = await session([{ action: 'ffmpeg', id: 'c', dir: out, filename: 'Cancel.mp4', args: ['-i', 'https://h/v.m3u8'] }], {
    env, until: isDone('c'),
    during: (ev, send) => { if (!sent && ev.some(e => e.event === 'progress')) { sent = true; send({ action: 'ffmpegCancel', id: 'c' }); } }
  });
  assert.equal(cancelEvents.find(e => e.event === 'done').cancelled, true);
  assert.ok(!fs.existsSync(path.join(out, 'Cancel.mp4')));

  // the page closes the port while a download runs: it is cancelled, nothing left behind
  const closed = await session([{ action: 'ffmpeg', id: 'z', dir: out, filename: 'Closed.mp4', args: ['-i', 'https://h/v.m3u8'] }],
    { env, until: ev => ev.some(e => e.event === 'progress') });
  assert.ok(closed.some(e => e.status === 'started'));
  await sleep(500);
  assert.ok(!fs.existsSync(path.join(out, 'Closed.mp4')));
});

test('Engine C: disk space of the download folder', async () => {
  const [r] = await talk([{ action: 'diskSpace', dir: path.join(os.tmpdir(), 'no-such-dir-yet', 'x') }]);
  assert.equal(r.status, 'ok');
  assert.ok(r.free > 0 && r.total >= r.free);
});
