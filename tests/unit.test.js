// Unit tests for the pure helpers in background.js and shared.js.
// background.js is a plain script that expects the WebExtension globals, so it is
// evaluated in a vm context with a stub `browser`.
const { test } = require('node:test');
const assert = require('node:assert/strict');
// Arrays created inside the vm context have a different prototype, so compare loosely
const deepEqual = require('node:assert').deepEqual;
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');

// `storage` replaces the stub storage areas (e.g. to record writes); `incognito` runs it as the
// incognito instance of Chromium's split mode
function loadBackground({ storage, incognito = false } = {}) {
  const stub = () => new Proxy(function () {}, {
    get: (target, prop) => (Object.prototype.hasOwnProperty.call(target, prop) ? target[prop] : (prop === 'then' ? undefined : stub())),
    apply: () => stub()
  });
  const browser = stub();
  browser.storage = storage || { local: { get: () => Promise.resolve({}), set: () => Promise.resolve(), remove: () => Promise.resolve() }, onChanged: stub() };
  browser.extension = { inIncognitoContext: incognito };
  browser.runtime = { id: 'test', onStartup: stub(), onMessage: stub(), onInstalled: stub(), getPlatformInfo: () => Promise.resolve({ os: 'win' }), getURL: p => p };
  browser.contextMenus = undefined;
  browser.commands = undefined;
  const context = vm.createContext({
    browser, chrome: browser, console, URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
    navigator: { userAgent: 'TestUA/1.0' }, fetch: () => Promise.reject(new Error('no network in unit tests')), btoa, atob, TextDecoder, TextEncoder, Blob, Response, DecompressionStream, crypto: globalThis.crypto, Uint8Array, ArrayBuffer
  });
  // background.js loads shared.js itself (importScripts / manifest scripts); do the same here
  vm.runInContext(fs.readFileSync(path.join(root, 'shared.js'), 'utf8'), context, { filename: 'shared.js' });
  vm.runInContext(fs.readFileSync(path.join(root, 'detect.js'), 'utf8'), context, { filename: 'detect.js' });
  vm.runInContext(fs.readFileSync(path.join(root, 'vendor', 'mvd-core.js'), 'utf8'), context, { filename: 'vendor/mvd-core.js' });
  vm.runInContext(fs.readFileSync(path.join(root, 'sites.js'), 'utf8'), context, { filename: 'sites.js' });
  vm.runInContext(fs.readFileSync(path.join(root, 'smart-naming.js'), 'utf8'), context, { filename: 'smart-naming.js' });
  vm.runInContext(fs.readFileSync(path.join(root, 'background.js'), 'utf8'), context, { filename: 'background.js' });
  return context;
}

const bg = loadBackground();
const run = code => vm.runInContext(code, bg);

const popupContext = vm.createContext({ chrome: {}, document: { addEventListener() {} } });
vm.runInContext(fs.readFileSync(path.join(root, 'shared.js'), 'utf8'), popupContext, { filename: 'shared.js' });
vm.runInContext(fs.readFileSync(path.join(root, 'popup.js'), 'utf8'), popupContext, { filename: 'popup.js' });

test('shared stream sorting prioritizes resolution, then bitrate and stream metadata', () => {
  const items = [
    { type: 'mp4', quality: '720p' },
    { type: 'm3u8', quality: '1080p', variants: [{ height: 1080, bandwidth: 2400000 }] },
    { type: 'mpd', quality: '1440p' },
    { type: 'mp4', quality: '4K' },
    { type: 'mp4', quality: '1080p', variants: [{ height: 1080, bandwidth: 5000000 }] },
    { type: 'm3u8', quality: 'Auto', duration: 120 }
  ];
  const sorted = Array.from(popupContext.StreamShared.sortStreamsByQuality(items));
  assert.deepEqual(sorted.map(item => item.quality), ['4K', '1440p', '1080p', '1080p', '720p', 'Auto']);
  assert.equal(sorted[2].variants[0].bandwidth, 5000000);

  const ties = [
    { id: 'bitrate', type: 'mp4', quality: '1080p', bitrate: 3000, size: 0 },
    { id: 'size', type: 'mp4', quality: '1080p', bitrate: 2000, size: 2000 },
    { id: 'playlist', type: 'm3u8', quality: '1080p', bitrate: 2000, size: 1000, duration: 30 },
    { id: 'direct', type: 'mp4', quality: '1080p', bitrate: 2000, size: 1000, duration: 30 },
    { id: 'duration', type: 'mp4', quality: '1080p', bitrate: 2000, size: 1000 }
  ];
  assert.deepEqual(Array.from(popupContext.StreamShared.sortStreamsByQuality(ties)).map(item => item.id),
    ['bitrate', 'size', 'playlist', 'direct', 'duration']);
});

test('shared classification separates segments and tiny media fragments from video cards', () => {
  const isSecondary = popupContext.StreamShared.isSecondaryStream;
  assert.equal(isSecondary({ type: 'ts', url: 'https://cdn.test/segment.ts' }), true);
  assert.equal(isSecondary({ type: 'video', url: 'https://cdn.test/captions.vtt' }), true);
  assert.equal(isSecondary({ type: 'mp4', url: 'https://cdn.test/a1b2c3d4e5f60718293a4b5c.mp4', title: 'Page title' }), true);
  assert.equal(isSecondary({ type: 'mp4', url: 'https://cdn.test/a1b2c3d4e5f60718293a4b5c.mp4', quality: '1080p' }), false);
  assert.equal(isSecondary({ type: 'mp4', url: 'https://cdn.test/fragment.mp4', size: 1024 }), true);
  assert.equal(isSecondary({ type: 'mp4', url: 'https://cdn.test/video.mp4' }), false);
});

test('parseM3u8: master playlist yields variants', () => {
  const text = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=854x480,CODECS="avc1.4d401e,mp4a.40.2"', 'low/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080', '/abs/hi.m3u8',
    '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=1,URI="iframe.m3u8"'
  ].join('\n');
  const p = bg.parseM3u8(text, 'https://cdn.example/v/master.m3u8');
  assert.equal(p.isMaster, true);
  assert.equal(p.variants.length, 2);
  assert.equal(p.variants[0].url, 'https://cdn.example/v/low/index.m3u8');
  assert.equal(p.variants[0].height, 480);
  assert.equal(p.variants[0].codecs, 'avc1.4d401e,mp4a.40.2');
  assert.equal(p.variants[1].url, 'https://cdn.example/abs/hi.m3u8');
  assert.equal(p.variants[1].bandwidth, 5000000);
});

test('parseM3u8: separate audio renditions and the variants that use them', () => {
  const text = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="audio/en.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="muxed",NAME="Main",DEFAULT=YES',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",URI="subs/en.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,AUDIO="aud",SUBTITLES="subs"', 'v360/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,AUDIO="muxed"', 'v720/index.m3u8'
  ].join('\n');
  const p = bg.parseM3u8(text, 'https://cdn.example/v/master.m3u8');
  assert.equal(p.isMaster, true);
  assert.equal(p.renditions.length, 2); // the one without a URI is muxed into the variants
  deepEqual({ ...p.renditions[0] }, { type: 'AUDIO', groupId: 'aud', url: 'https://cdn.example/v/audio/en.m3u8', language: 'en', name: 'English' });
  assert.equal(p.renditions[1].type, 'SUBTITLES');
  assert.equal(p.variants[0].audioGroup, 'aud');
  assert.equal(p.variants[1].audioGroup, 'muxed');
});

test('analyzeStream: a master with separate audio hides its child playlists and marks such variants', async () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",URI="a/en.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,AUDIO="aud"', 'v360.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,AUDIO="aud"', 'v720.m3u8'
  ].join('\n');
  const media = '#EXTM3U\n#EXTINF:6,\ns0.ts\n#EXTINF:6,\ns1.ts\n#EXT-X-ENDLIST';
  const ctx = loadBackground();
  ctx.fetch = url => Promise.resolve({ ok: true, text: () => Promise.resolve(url.endsWith('master.m3u8') ? master : media) });
  const base = 'https://cdn.example/x/';
  vm.runInContext(`detectedStreams.set(7, [
    { url: '${base}v720.m3u8', type: 'm3u8' },
    { url: '${base}a/en.m3u8', type: 'm3u8' },
    { url: '${base}master.m3u8', type: 'm3u8' },
    { url: 'https://other.example/x.m3u8', type: 'm3u8' }
  ]);`, ctx);
  assert.equal(await ctx.analyzeStream(7, `${base}master.m3u8`, 'm3u8'), true);
  const list = vm.runInContext('detectedStreams.get(7)', ctx);
  deepEqual(list.map(s => s.url).slice(), [`${base}master.m3u8`, 'https://other.example/x.m3u8']);
  const stream = list[0];
  assert.equal(stream.separateAudio, true);
  assert.equal(stream.duration, 12);
  assert.equal(stream.variants[0].separateAudio, true);

  // A quality picked in the list → the master (it has the sound) + that quality as a preference
  deepEqual({ ...ctx.StreamShared.resolveActionUrl(`${base}v360.m3u8`, stream) }, { url: `${base}master.m3u8`, height: 360, bandwidth: 800000 });
  deepEqual({ ...ctx.StreamShared.resolveActionUrl(`${base}master.m3u8`, stream) }, { url: `${base}master.m3u8`, height: 0, bandwidth: 0 });
  // Muxed-audio variants keep their own URL
  const muxed = { url: 'm', variants: [{ url: 'v', height: 720, bandwidth: 1 }] };
  deepEqual({ ...ctx.StreamShared.resolveActionUrl('v', muxed) }, { url: 'v', height: 0, bandwidth: 0 });
});

test('parseM3u8: media playlist sums EXTINF and finds the segment directory', () => {
  const p = bg.parseM3u8('#EXTM3U\n#EXTINF:4.5,\nseg0.ts\n#EXTINF:5.5,\nseg1.ts\n#EXT-X-ENDLIST', 'https://a.example/x/index.m3u8');
  assert.equal(p.isMaster, false);
  assert.equal(p.duration, 10);
  assert.equal(p.segmentDir, 'https://a.example/x/');
});

test('parseMpd: highest video height and duration', () => {
  const p = bg.parseMpd('<MPD mediaPresentationDuration="PT1H2M3.5S"><Representation height="360"/><Representation height="1080"/></MPD>');
  assert.equal(p.maxHeight, 1080);
  assert.equal(p.duration, 3723.5);
});

test('heightLabel', () => {
  assert.equal(bg.heightLabel(1080), '1080p');
  assert.equal(bg.heightLabel(2160), '4K');
  assert.equal(bg.heightLabel(0), null);
});

test('isSegmentOf: kisskh-style separate hosts match on the file stem', () => {
  const playlist = { url: 'https://hls08.cdnvideo11.shop/hls08/13947/Ep1.v190_index.m3u8' };
  assert.equal(bg.isSegmentOf('https://hls08.streamingcdn5.site/13947/Ep1.v190_index0.ts', playlist), true);
  assert.equal(bg.isSegmentOf('https://hls08.streamingcdn5.site/13947/Ep1.v190_index173.ts', playlist), true);
});

test('isSegmentOf: uses the real segment directory when known', () => {
  const playlist = { url: 'https://a.example/index.m3u8', segmentDir: 'https://cdn.example/s/' };
  assert.equal(bg.isSegmentOf('https://cdn.example/s/000.ts', playlist), true);
  assert.equal(bg.isSegmentOf('https://cdn.example/other/000.ts', playlist), false);
});

test('isSegmentOf: keeps unrelated standalone .ts files', () => {
  const playlist = { url: 'https://a.example/path/show.m3u8' };
  assert.equal(bg.isSegmentOf('https://b.example/live/chunk0001.ts', playlist), false);
  // a playlist at the site root must not swallow every .ts on that host
  assert.equal(bg.isSegmentOf('https://a.example/other.ts', { url: 'https://a.example/master.m3u8' }), false);
  // same non-root directory counts as a segment
  assert.equal(bg.isSegmentOf('https://a.example/path/seg9.ts', playlist), true);
});

test('isSubtitleUrl', () => {
  assert.equal(bg.isSubtitleUrl('https://x/a.VTT?token=1', ''), true);
  assert.equal(bg.isSubtitleUrl('https://x/sub', 'text/vtt; charset=utf-8'), true);
  assert.equal(bg.isSubtitleUrl('https://x/a.mp4', 'video/mp4'), false);
});

test('fillTemplate: drops tokens with empty placeholders, repeats {sub}', () => {
  const tokens = ['--referrer={referer}', '--sub-file={sub}', '--title={title}', '{url}'];
  const vars = { url: 'http://u', referer: '', title: 'T' };
  deepEqual(bg.fillTemplate(tokens, vars, ['s1', 's2']).slice(), ['--sub-file=s1', '--sub-file=s2', '--title=T', 'http://u']);
  deepEqual(bg.fillTemplate(tokens, { ...vars, referer: 'R' }, []).slice(), ['--referrer=R', '--title=T', 'http://u']);
});

test('tokenizeTemplate: respects double quotes', () => {
  deepEqual(bg.tokenizeTemplate('--a "b c" {url}').slice(), ['--a', 'b c', '{url}']);
  deepEqual(bg.tokenizeTemplate('--opt="x y"').slice(), ['--opt=x y']);
});

test('buildNativeCommand picks the preset from the executable name', () => {
  const ctx = { url: 'http://u/v.m3u8', referer: 'http://page/', ua: 'UA', title: 'Title', cookie: '', subtitles: [{ url: 'http://s/en.vtt' }] };
  run(`settings.externalPlayerPath = 'C:\\\\Program Files\\\\mpv\\\\mpv.exe'; settings.nativeArgsTemplate = '';`);
  const mpv = bg.buildNativeCommand(ctx);
  assert.equal(mpv[0], 'C:\\Program Files\\mpv\\mpv.exe');
  deepEqual(mpv.slice(1).slice(), ['--referrer=http://page/', '--user-agent=UA', '--force-media-title=Title', '--sub-file=http://s/en.vtt', 'http://u/v.m3u8']);
  // Origin is sent too (CDNs that check it refuse mpv otherwise); a quality picked in the list
  // on a master with separate audio arrives as the master URL + its bandwidth
  const withOrigin = bg.buildNativeCommand({ ...ctx, origin: 'http://page', bandwidth: 2500000, subtitles: [] });
  deepEqual(withOrigin.slice(1).slice(), ['--referrer=http://page/', '--user-agent=UA', '--http-header-fields-append=Origin: http://page', '--hls-bitrate=2500000', '--force-media-title=Title', 'http://u/v.m3u8']);

  run(`settings.externalPlayerPath = '"C:\\\\VLC\\\\vlc.exe"';`);
  const vlc = bg.buildNativeCommand({ ...ctx, subtitles: [] });
  assert.equal(vlc[0], 'C:\\VLC\\vlc.exe');
  assert.ok(vlc.includes('--http-referrer=http://page/'));

  run(`settings.externalPlayerPath = 'C:\\\\other\\\\player.exe';`);
  deepEqual(bg.buildNativeCommand(ctx).slice(1).slice(), ['http://u/v.m3u8']);

  run(`settings.externalPlayerPath = ''; settings.nativeArgsTemplate = '--x {url}';`);
  deepEqual(bg.buildNativeCommand(ctx).slice(), ['mpv', '--x', 'http://u/v.m3u8']);

  run(`settings.nativeArgsTemplate = '';`);
  const withCookie = bg.buildNativeCommand({ ...ctx, cookie: 'a=b' });
  // -append: one header, not split at the commas a cookie can contain
  assert.ok(withCookie.includes('--http-header-fields-append=Cookie: a=b'));
});

test('shouldSkipUrl / isStreamUrl keep .ts as a stream pattern', () => {
  assert.equal(bg.isStreamUrl('https://x.example/live/chunk0001.ts'), true);
  assert.equal(bg.shouldSkipUrl('https://x.example/live/chunk0001.ts'), false);
  assert.equal(bg.shouldSkipUrl('https://x.example/app.js'), true);
});

// ── shared.js ────────────────────────────────────────────────────────────────

const shared = (() => {
  const ctx = vm.createContext({ URL, encodeURIComponent });
  ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync(path.join(root, 'shared.js'), 'utf8'), ctx);
  return ctx.StreamShared;
})();

test('buildAndroidIntent: explicit package, title and VLC subtitle', () => {
  const url = shared.buildAndroidIntent('https://h.example/v/a.m3u8', 'My Show', 'vlc', 'https://h.example/s.vtt');
  assert.equal(url, 'intent://h.example/v/a.m3u8#Intent;scheme=https;action=android.intent.action.VIEW;type=video/*;package=org.videolan.vlc;S.title=My%20Show;S.subtitles_location=https%3A%2F%2Fh.example%2Fs.vtt;end');
});

test('buildAndroidIntent: generic chooser has no package and ignores subtitles for other players', () => {
  const auto = shared.buildAndroidIntent('http://h/a.mp4', '', 'auto', 'http://s/x.vtt');
  assert.ok(!auto.includes('package=') && !auto.includes('subtitles_location'));
  const mx = shared.buildAndroidIntent('http://h/a.mp4', 'T', 'mx', 'http://s/x.vtt');
  assert.ok(mx.includes('package=com.mxtech.videoplayer.ad;') && !mx.includes('subtitles_location'));
});

test('formatDuration', () => {
  assert.equal(shared.formatDuration(65), '1:05');
  assert.equal(shared.formatDuration(3723), '1:02:03');
  assert.equal(shared.formatDuration(0), '');
});

test('buildProtocolUrl: encoded by default, raw on request, tolerant scheme spelling', () => {
  const url = 'https://h.example/a/b.m3u8?x=1&y=2';
  assert.equal(bg.buildProtocolUrl('vlc://', url, 'encoded'), 'vlc://https%3A%2F%2Fh.example%2Fa%2Fb.m3u8%3Fx%3D1%26y%3D2');
  assert.equal(bg.buildProtocolUrl('vlc', url, undefined), 'vlc://https%3A%2F%2Fh.example%2Fa%2Fb.m3u8%3Fx%3D1%26y%3D2');
  assert.equal(bg.buildProtocolUrl('mpv:', url, 'raw'), `mpv://${url}`);
  assert.equal(bg.buildProtocolUrl('', url, 'raw'), `vlc://${url}`);
});

test('default external method is native messaging', () => {
  assert.equal(run('settings.desktopExternalMethod'), 'native');
  assert.equal(run('settings.protocolUrlFormat'), 'encoded');
});
// ── 1.6 settings migration ──────────────────────────────────────────────────

test('migration: users who had the ⬇️ (native yt-dlp) on keep the native downloader', async () => {
  const loadWith = async (stored) => {
    const ctxBg = (() => {
      const stub = () => new Proxy(function () {}, {
        get: (target, prop) => (Object.prototype.hasOwnProperty.call(target, prop) ? target[prop] : (prop === 'then' ? undefined : stub())),
        apply: () => stub()
      });
      const browser = stub();
      const saved = [];
      browser.storage = { local: { get: () => Promise.resolve({ settings: stored }), set: (v) => { saved.push(v); return Promise.resolve(); }, remove: () => Promise.resolve() }, onChanged: stub() };
      browser.runtime = { id: 'test', onStartup: stub(), onMessage: stub(), onInstalled: stub(), getPlatformInfo: () => Promise.resolve({ os: 'win' }), getURL: p => p };
      browser.contextMenus = undefined;
      browser.commands = undefined;
      const c = vm.createContext({ browser, chrome: browser, console, URL, URLSearchParams, AbortController, setTimeout, clearTimeout, navigator: { userAgent: 'T' }, fetch: () => Promise.reject(new Error('x')), btoa, atob, TextDecoder, TextEncoder });
      vm.runInContext(fs.readFileSync(path.join(root, 'shared.js'), 'utf8'), c);
      vm.runInContext(fs.readFileSync(path.join(root, 'detect.js'), 'utf8'), c);
      vm.runInContext(fs.readFileSync(path.join(root, 'vendor', 'mvd-core.js'), 'utf8'), c);
      vm.runInContext(fs.readFileSync(path.join(root, 'sites.js'), 'utf8'), c);
      vm.runInContext(fs.readFileSync(path.join(root, 'smart-naming.js'), 'utf8'), c);
      vm.runInContext(fs.readFileSync(path.join(root, 'background.js'), 'utf8'), c);
      c.__saved = saved;
      return c;
    })();
    await vm.runInContext('settingsReady', ctxBg);
    return vm.runInContext('settings.downloadMethod', ctxBg);
  };
  assert.equal(await loadWith({ showDownloadIcon: true }), 'native');
  assert.equal(await loadWith({ showDownloadIcon: false }), 'browser');
  assert.equal(await loadWith({ showDownloadIcon: true, downloadMethod: 'browser' }), 'browser');
  assert.equal(await loadWith(undefined), 'browser');
});

test('audioCorsRule: CORS header on this tab\'s media responses only, outside the other rule ids', () => {
  const rule = JSON.parse(JSON.stringify(run('audioCorsRule(7)')));
  assert.deepEqual(rule.condition, { tabIds: [7], resourceTypes: ['media'] });
  assert.deepEqual(rule.action, {
    type: 'modifyHeaders',
    responseHeaders: [{ header: 'Access-Control-Allow-Origin', operation: 'set', value: '*' }]
  });
  // player rules are tabId + 1, link rules 1001–1003, playlist-analysis rules ≥ 1 900 000 000
  assert.equal(rule.id, 1000000007);
});

test('audioPresetList: built-ins, then the user\'s named presets (shortcut and context menu); bad entries skipped', () => {
  const list = JSON.parse(JSON.stringify(run(`audioPresetList({ preset: 'u1', presets: {
    cinema: { bass: 4 }, u1: { name: '  Late   night ', bass: 2 }, u2: { name: '' }, 'u-x': { name: 'Bad' }, u3: null } })`)));
  assert.deepEqual(list.map(([id]) => id), ['off', 'standard', 'cinema', 'dialogue', 'night', 'music', 'u1']);
  assert.deepEqual(list[6], ['u1', 'Late night']);
  assert.equal(run('audioPresetList(undefined)').length, 6);
});

// ── Phase 3: direct stream links → web player ───────────────────────────────

test('buildLinkRedirectRules: rules per setting, DASH on Shaka (or ArtPlayer), engine respected', () => {
  const page = p => `chrome-extension://id/${p}`;
  const rules = s => JSON.parse(JSON.stringify(bg.buildLinkRedirectRules(s, page)));
  assert.equal(rules({ openStreamLinks: false, openMp4Links: false }).length, 0);
  const hls = rules({ openStreamLinks: true, webPlayerEngine: 'vidstack' });
  assert.deepEqual(hls.map(r => r.id), [1001, 1002]);
  assert.equal(hls[0].action.redirect.regexSubstitution, 'chrome-extension://id/player.html#\\0');
  assert.equal(hls[1].action.redirect.regexSubstitution, 'chrome-extension://id/player-shaka.html#\\0');
  assert.deepEqual(hls[0].condition.resourceTypes, ['main_frame']);
  const shaka = rules({ openStreamLinks: true, openMp4Links: true, webPlayerEngine: 'shaka' });
  assert.deepEqual(shaka.map(r => r.id), [1001, 1002, 1003]);
  assert.ok(shaka.every(r => r.action.redirect.regexSubstitution.includes('player-shaka.html')));
  // ArtPlayer plays DASH itself
  const art = rules({ openStreamLinks: true, openMp4Links: true, webPlayerEngine: 'artplayer' });
  assert.ok(art.every(r => r.action.redirect.regexSubstitution.includes('player-art.html')));
});

test('link rule regex: only the URL path decides, query strings do not', () => {
  const [hls, dash] = bg.buildLinkRedirectRules({ openStreamLinks: true }, p => p);
  const [, , mp4] = bg.buildLinkRedirectRules({ openStreamLinks: true, openMp4Links: true }, p => p);
  const re = r => new RegExp(r.condition.regexFilter, 'i'); // RE2 and JS agree on this subset
  assert.ok(re(hls).test('https://cdn.example/v/master.m3u8'));
  assert.ok(re(hls).test('https://cdn.example/v/MASTER.M3U8?token=1#t=5'));
  assert.ok(re(dash).test('http://cdn.example/a/manifest.mpd?x=1'));
  assert.ok(re(mp4).test('https://cdn.example/clip.mp4'));
  assert.ok(!re(hls).test('https://site.example/page.html?next=a.m3u8'));
  assert.ok(!re(hls).test('https://site.example/watch#a.m3u8'));
  assert.ok(!re(hls).test('https://site.example/a.m3u8.html'));
  assert.ok(!re(hls).test('chrome-extension://id/player.html?url=https%3A%2F%2Fx%2Fa.m3u8'));
});

// ── Phase 2: subtitle language / label ──────────────────────────────────────

test('describeSubtitle: language from file name, query string or <track>, readable label', () => {
  const d = (url, label, lang) => { const r = shared.describeSubtitle(url, label, lang); return `${r.lang}|${r.label}`; };
  assert.equal(d('https://x/Show.S01E02.en.srt'), 'en|English');
  assert.equal(d('https://x/movie.pt-BR.vtt'), 'pt-BR|Portuguese (BR)');
  assert.equal(d('https://x/subs_eng.vtt'), 'en|English');
  assert.equal(d('https://x/English.srt'), 'en|English');
  assert.equal(d('https://x/en.srt'), 'en|English');
  assert.equal(d('https://x/api/sub?id=4&lang=fr'), 'fr|French');
  assert.equal(d('https://x/Ep1.v190.chi.srt'), 'zh|Chinese');
  // two-letter words inside a name are not languages
  assert.equal(d('https://x/do_it.srt'), '|do_it.srt');
  // a <track> label and srclang win
  assert.equal(d('https://x/a.vtt', 'Director commentary', 'de'), 'de|Director commentary');
  assert.equal(d('https://x/a.vtt', '', 'ja'), 'ja|Japanese');
  // unknown srclang values are kept as they are
  assert.equal(d('https://x/a.vtt', 'Custom', 'xx-custom'), 'xx-custom|Custom');
});

// ── Phase 1: domain rules ────────────────────────────────────────────────────

test('domain rules: whole-label suffix match, not substring', () => {
  assert.equal(shared.matchesDomainList('roads.com.au', ['ads.com']), false);
  assert.equal(shared.matchesDomainList('ads.com', ['ads.com']), true);
  assert.equal(shared.matchesDomainList('x.y.ads.com', ['ads.com']), true);
  assert.equal(shared.matchesDomainList('www.youtube.com', ['youtube']), true);
  assert.equal(shared.matchesDomainList('notyoutube.com', ['youtube']), false);
  assert.equal(shared.matchesDomainList('localhost', ['localhost']), true);
  // entries typed as URLs or with wildcards are normalised
  assert.equal(shared.matchesDomainList('a.example.org', ['https://example.org/path']), true);
  assert.equal(shared.matchesDomainList('a.example.org', ['*.example.org']), true);
  assert.equal(shared.matchesDomainList('', ['example.org']), false);
});

test('domain rules: exact (-), regex (~) and exception (!) prefixes', () => {
  assert.equal(shared.matchesDomainList('www.example.com', ['-example.com']), false);
  assert.equal(shared.matchesDomainList('example.com', ['-example.com']), true);
  assert.equal(shared.matchesDomainList('cdn12.site.net', ['~^cdn\\d+\\.']), true);
  assert.equal(shared.matchesDomainList('cdn.site.net', ['~^cdn\\d+\\.']), false);
  assert.equal(shared.matchesDomainList('good.example.com', ['example.com', '!good.example.com']), false);
  assert.equal(shared.matchesDomainList('bad.example.com', ['example.com', '!good.example.com']), true);
  // an invalid regex is ignored and reported, never thrown
  assert.equal(shared.matchesDomainList('a.com', ['~([']), false);
  assert.equal(shared.validateDomainList(['ok.com', '~([', '# note']).length, 1);
});

test('isDomainAllowed: whitelist beats blacklist, rules use the shared matcher', () => {
  run(`settings.whitelist = ['video.ads.com']; settings.blacklist = ['ads.com'];`);
  assert.equal(bg.isDomainAllowed('video.ads.com'), true);
  assert.equal(bg.isDomainAllowed('www.ads.com'), false);
  assert.equal(bg.isDomainAllowed('roads.com.au'), true);
  run(`settings.whitelist = []; settings.blacklist = [];`);
});

// ── Phase 1: custom patterns ─────────────────────────────────────────────────

test('custom patterns: parse types, flags, comments and errors', () => {
  const text = [
    '# my sites', 'm3u8 /cdn\\.example\\.com\\/play\\/\\d+/i', 'hls /x\\/manifest/', '// c',
    'video /\\/get_file\\//g', 'bogus /a/', 'mp4 nonsense', 'mpd //', 'ts /([/'
  ].join('\n');
  const { rules, errors } = shared.parseCustomPatterns(text);
  assert.equal(rules.length, 3);
  assert.equal(rules[0].type, 'm3u8');
  assert.equal(rules[1].type, 'm3u8'); // alias
  assert.equal(rules[2].re.flags, ''); // g stripped so repeated tests are stateless
  deepEqual(errors.map(e => e.line), [6, 7, 8, 9]);
  assert.equal(shared.matchCustomPattern(text, 'https://CDN.example.com/play/42'), 'm3u8');
  assert.equal(shared.matchCustomPattern(text, 'https://a/get_file/1'), 'video');
  assert.equal(shared.matchCustomPattern(text, 'https://a/get_file/1'), 'video'); // twice: no lastIndex state
  assert.equal(shared.matchCustomPattern(text, 'https://nothing.example/'), null);
});

// ── Phase 1: classification ──────────────────────────────────────────────────

test('classifyUrl: custom patterns override the built-in filters', () => {
  run(`settings.customPatterns = 'm3u8 /cdn\\\\.example\\\\.com\\\\/play\\\\/\\\\d+/\\nsubtitle /captions\\\\/\\\\d+/';`);
  const stream = bg.classifyUrl('https://cdn.example.com/play/42/index.php', '', 'xmlhttprequest');
  assert.equal(stream.kind, 'stream');
  assert.equal(stream.type, 'm3u8');
  assert.equal(bg.classifyUrl('https://a.example/captions/7/en', '', 'xmlhttprequest').kind, 'subtitle');
  assert.equal(bg.classifyUrl('https://cdn.example.com/play/x/index.php', '', 'xmlhttprequest'), null);
  run(`settings.customPatterns = '';`);
  assert.equal(bg.classifyUrl('https://cdn.example.com/play/42/index.php', '', 'xmlhttprequest'), null);
});

test('classifyUrl: stream URL carried in a query parameter', () => {
  const proxied = 'https://proxy.example/get.php?u=' + encodeURIComponent('https://cdn.example/v/master.m3u8?t=1');
  // plain "shouldSkipUrl" rejects every .php URL; the embedded stream makes it a stream anyway
  assert.equal(bg.shouldSkipUrl(proxied), true);
  const found = bg.classifyUrl(proxied, '', 'xmlhttprequest');
  assert.equal(found.kind, 'stream');
  assert.equal(found.type, 'm3u8');
  assert.equal(bg.classifyUrl('https://proxy.example/get.php?u=' + encodeURIComponent('https://cdn.example/clip.mp4'), '', '').type, 'mp4');
  // a tracker that merely mentions a video is still a tracker
  assert.equal(bg.classifyUrl('https://analytics.example/collect.php?v=' + encodeURIComponent('https://cdn.example/clip.mp4'), '', ''), null);
  // ordinary query parameters are not mistaken for streams
  assert.equal(bg.classifyUrl('https://site.example/page.php?next=' + encodeURIComponent('https://other.example/index.html'), '', ''), null);
});

test('classifyUrl: "media" requests are streams; audio files are listed as audio (as vid-downloader does)', () => {
  assert.equal(bg.classifyUrl('https://cdn.example/get?id=42&sig=abcdef', 'video/mp4', 'media').kind, 'stream');
  assert.equal(bg.classifyUrl('https://cdn.example/get?id=42&sig=abcdef', '', 'media').kind, 'stream');
  assert.equal(bg.classifyUrl('https://cdn.example/get?id=42&sig=abcdef', 'audio/mpeg', 'media').type, 'audio');
  assert.equal(bg.classifyUrl('https://cdn.example/get?id=42&sig=abcdef', '', 'xmlhttprequest'), null);
  assert.equal(bg.classifyUrl('blob:https://cdn.example/1234', '', 'media'), null);
  assert.equal(bg.getStreamType('https://cdn.example/get?id=42', 'video/mp4'), 'mp4');
});

test('isUsableStatus: errors and empty responses are ignored', () => {
  for (const code of [404, 403, 500, 204]) assert.equal(bg.isUsableStatus(code), false);
  for (const code of [200, 206, 301, 302, 304, undefined]) assert.equal(bg.isUsableStatus(code), true);
});

// ── Phase 1: page titles ─────────────────────────────────────────────────────

test('cleanPageTitle: site name, filler and episode numbers', () => {
  const t = (title, host) => shared.cleanPageTitle(title, host).title;
  assert.equal(t('Watch Dark Matter Season 1 Episode 5 Online Free - KissKH', 'kisskh.co'), 'Dark Matter S01E05');
  assert.equal(t('Dark Matter S01E05 | Netflix', 'www.netflix.com'), 'Dark Matter S01E05');
  assert.equal(t('Dark Matter - Episode 12 - Watch Online Free', 'example.org'), 'Dark Matter E12');
  assert.equal(t('Big Buck Bunny (2008) - Example Movies', 'examplemovies.net'), 'Big Buck Bunny (2008)');
  assert.equal(t('Chapter 3: The Return', 'learn.example.edu'), 'Chapter 3: The Return');
  const info = shared.cleanPageTitle('Dark Matter Season 2 Episode 7 - Site', 'site.tv');
  assert.deepEqual([info.name, info.season, info.episode], ['Dark Matter', 2, 7]);
});

test('cleanPageTitle: real titles that look like filler survive', () => {
  const t = (title, host) => shared.cleanPageTitle(title, host).title;
  assert.equal(t('Born Free', 'example.com'), 'Born Free');
  assert.equal(t('Free Guy', 'example.com'), 'Free Guy');
  assert.equal(t('Watch Born Free Online Free', 'example.com'), 'Born Free');
  assert.equal(t('The Online Dating Show', 'example.com'), 'The Online Dating Show');
});

test('cleanPageTitle: non-Latin titles are kept, URL-like or empty titles give nothing', () => {
  const t = (title, host) => shared.cleanPageTitle(title, host).title;
  assert.equal(t('进击的巨人 第一季 - bilibili', 'www.bilibili.com'), '进击的巨人 第一季');
  assert.equal(t('Тихий Дон — серия 3 | rutube', 'rutube.ru'), 'Тихий Дон E03');
  assert.equal(t('', 'example.com'), '');
  assert.equal(t('https://example.com/watch?v=1', 'example.com'), '');
  // a title that is only the site name is no use as a name: callers fall back to the file name
  assert.equal(t('KissKH', 'kisskh.co'), '');
});

test('Chromium manifest uses split incognito mode (our pages can open in incognito tabs); Firefox has none', () => {
  const read = f => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
  assert.equal(read('manifest.chrome.json').incognito, 'split');
  assert.equal(read('manifest.firefox.json').incognito, undefined);
});

test('split mode: the incognito instance keeps detected streams in storage.session under its own keys', async () => {
  const area = () => {
    const writes = [];
    return { writes, get: () => Promise.resolve({}), set: (o) => { writes.push(Object.keys(o)); return Promise.resolve(); }, remove: () => Promise.resolve() };
  };
  const save = async (incognito) => {
    const local = area();
    const session = area();
    const onChanged = { addListener() {} };
    const ctx = loadBackground({ incognito, storage: { local, session, onChanged } });
    await new Promise(r => setTimeout(r, 0));
    local.writes.length = 0;
    session.writes.length = 0;
    vm.runInContext('detectedStreams.set(5, [{ url: "https://cdn.example/a.m3u8" }]); saveStreams();', ctx);
    return { local: local.writes.flat(), session: session.writes.flat() };
  };
  const incog = await save(true);
  assert.deepEqual(incog.local, [], 'incognito streams written to storage.local (disk, shared with the normal instance)');
  assert.deepEqual(incog.session.sort(), ['detectedStreams:incognito', 'detectedSubtitles:incognito']);
  const normal = await save(false);
  assert.deepEqual(normal.local.sort(), ['detectedStreams', 'detectedSubtitles']);
  assert.deepEqual(normal.session, []);
});

test('addMissingQuery: the master token is added to a child link that lacks it', () => {
  assert.equal(shared.addMissingQuery('https://cdn/v/720.m3u8', 'https://cdn/master.m3u8?token=abc&exp=9'), 'https://cdn/v/720.m3u8?token=abc&exp=9');
  assert.equal(shared.addMissingQuery('https://cdn/v/720.m3u8?token=own', 'https://cdn/master.m3u8?token=abc'), '');
  assert.equal(shared.addMissingQuery('https://cdn/v/720.m3u8', 'https://cdn/master.m3u8'), '');
  assert.equal(shared.addMissingQuery('https://cdn/v/720.m3u8', ''), '');
});

// ── detect.js (ported from vid-downloader) ───────────────────────────────────

const rules = vm.runInContext('DetectRules', bg);

test('classifyUrl: what the response says beats the extension skip list', () => {
  assert.deepEqual({ ...bg.classifyUrl('https://cdn.example/get.php?id=7', 'application/vnd.apple.mpegURL', 'xmlhttprequest', {}) }, { kind: 'stream', type: 'm3u8' });
  assert.deepEqual({ ...bg.classifyUrl('https://cdn.example/manifest.php', 'application/dash+xml', 'xmlhttprequest', {}) }, { kind: 'stream', type: 'mpd' });
  assert.equal(bg.classifyUrl('https://cdn.example/a/seg-12.m4s', 'video/iso.segment', 'xmlhttprequest', {}), null);
  assert.equal(bg.classifyUrl('https://cdn.example/a/init.mp4', 'video/mp4', 'xmlhttprequest', {}), null);
  assert.equal(bg.classifyUrl('https://cdn.example/a/clip.mp4?range=0-100', 'video/mp4', 'media', {}).kind, 'stream', 'a media file with a range query is still a file');
  assert.equal(bg.classifyUrl('https://cdn.example/stream?segment=4', 'video/mp4', 'xmlhttprequest', {}), null);
});

test('classifyUrl: small direct files are left out (minFileSizeKB), playlists never', () => {
  assert.equal(bg.classifyUrl('https://cdn.example/preview.mp4', 'video/mp4', 'media', { effectiveSize: 50 * 1024 }), null);
  assert.equal(bg.classifyUrl('https://cdn.example/movie.mp4', 'video/mp4', 'media', { effectiveSize: 50e6 }).type, 'mp4');
  assert.equal(bg.classifyUrl('https://cdn.example/tiny.m3u8', '', 'xmlhttprequest', { effectiveSize: 300 }).type, 'm3u8');
  assert.equal(bg.classifyUrl('https://cdn.example/movie.webm', 'video/webm', 'media', {}).type, 'video');
});

test('classifyUrl: generic answers and manifest-like names are sniffed (network only)', () => {
  assert.equal(bg.classifyUrl('https://cdn.example/play/abc', 'application/octet-stream', 'xmlhttprequest', { method: 'GET' }).kind, 'sniff');
  assert.equal(bg.classifyUrl('https://cdn.example/hls/abc/playlist.txt', 'text/plain', 'xmlhttprequest', { method: 'GET' }).kind, 'sniff');
  assert.equal(bg.classifyUrl('https://cdn.example/hls/abc/playlist.txt', '', '', null), null, 'no sniffing for DOM sources');
});

test('DetectRules.sniff: playlists, manifests, subtitles and media by their first bytes', () => {
  const enc = t => new TextEncoder().encode(t);
  assert.equal(rules.sniff(enc('#EXTM3U\n#EXT-X-VERSION:3')).type, 'hls');
  assert.equal(rules.sniff(enc('﻿<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011">')).type, 'dash');
  assert.equal(rules.sniff(enc('WEBVTT\n\n00:00.000 --> 00:01.000\nHi')).ext, 'vtt');
  assert.equal(rules.sniff(enc('1\r\n00:00:01,000 --> 00:00:02,000\r\nHi')).ext, 'srt');
  assert.equal(rules.sniff(Uint8Array.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])).ext, 'mp4');
  assert.equal(rules.sniff(Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 1, 0, 0, 0])).ext, 'webm');
  // UTF-16 playlist with a byte order mark
  const u16 = new Uint8Array(2 + 14); u16.set([0xff, 0xfe]); [...'#EXTM3U'].forEach((c, i) => { u16[2 + i * 2] = c.charCodeAt(0); });
  assert.equal(rules.sniff(u16).type, 'hls');
  assert.equal(rules.sniff(enc('<html><body>nope</body></html>')), null);
});

test('DetectRules: response metadata, URL normalisation, replayed headers, DRM', () => {
  const m = rules.responseMeta([
    { name: 'Content-Type', value: 'Video/MP4; charset=binary' }, { name: 'Content-Range', value: 'bytes 0-1/73400320' },
    { name: 'Content-Disposition', value: 'attachment; filename="My%20Movie.mp4"' }, { name: 'Accept-Ranges', value: 'bytes' }
  ]);
  assert.equal(m.contentType, 'video/mp4');
  assert.equal(m.effectiveSize, 73400320);
  assert.equal(m.filename, 'My Movie.mp4');
  assert.equal(m.supportsRanges, true);
  assert.equal(rules.normalizeUrl('https://a/x.m3u8?utm_source=t&id=1&_HLS_msn=4#t'), 'https://a/x.m3u8?id=1');
  const h = [{ name: 'Authorization', value: 'Bearer x' }, { name: 'X-Playback-Session-Id', value: 's1' }, { name: 'X-Requested-With', value: 'XMLHttpRequest' }, { name: 'Referer', value: 'r' }, { name: 'Sec-Fetch-Mode', value: 'cors' }];
  assert.deepEqual({ ...rules.extraHeaders(h) }, { 'x-requested-with': 'XMLHttpRequest' });
  assert.deepEqual({ ...rules.extraHeaders(h, { credentials: true }) }, { authorization: 'Bearer x', 'x-playback-session-id': 's1', 'x-requested-with': 'XMLHttpRequest' });
  const fp = rules.hlsEncryption('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://k",KEYFORMAT="com.apple.streamingkeydelivery"');
  assert.equal(fp.isDrm, true);
  const aes = rules.hlsEncryption('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k.bin"', 'https://cdn/a/x.m3u8');
  assert.deepEqual([aes.isEncrypted, aes.isDrm, aes.encryptionType, aes.keyUrl], [true, false, 'aes-128', 'https://cdn/a/k.bin']);
  assert.equal(rules.mpdProtection('<MPD><ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/></MPD>').encryptionType, 'widevine');
  assert.equal(rules.mpdProtection('<MPD></MPD>').isEncrypted, false);
});

test("playerHeaderRuleHeaders: the page's other request headers are replayed too", () => {
  const hs = bg.playerHeaderRuleHeaders({ referer: 'https://p/', origin: 'https://p', extra: { 'x-requested-with': 'XMLHttpRequest', 'bad name': 'x' } });
  assert.deepEqual([...hs.map(h => h.header)], ['Referer', 'Origin', 'x-requested-with']);
});

// ── sites.js (site handlers ported from vid-downloader) ──────────────────────

const sites = vm.runInContext('SiteHandlers', bg);
const plain = x => JSON.parse(JSON.stringify(x));

test('sites: Vimeo player config → HLS (default CDN, avc first), .mpd DASH only, text tracks', () => {
  const cfg = {
    video: { id: 42, title: 'Clip', duration: 61 },
    request: {
      files: {
        hls: { default_cdn: 'akfire', cdns: { akfire: { url: 'https://a/hls.m3u8', avc_url: 'https://a/avc.m3u8' }, fastly: { url: 'https://f/hls.m3u8' } } },
        dash: { cdns: { x: { url: 'https://d/playlist.json' } } }
      },
      text_tracks: [{ url: 'https://t/en.vtt', lang: 'en', label: 'English' }]
    }
  };
  const out = plain(sites.vimeoCandidates(cfg, { referer: 'https://player.vimeo.com/video/42' }));
  assert.deepEqual(out.map(c => [c.type, c.url]), [['hls', 'https://a/avc.m3u8'], ['direct', 'https://t/en.vtt']]);
  assert.equal(out[0].pageTitle, 'Clip');
  assert.equal(out[0].duration, 61);
  assert.equal(out[1].mediaType, 'subs');
});

test('sites: Bilibili play info → one synthesised MPD (SegmentBase index ranges, video + audio)', () => {
  const data = {
    timelength: 120000,
    dash: {
      duration: 120,
      video: [{ id: 80, baseUrl: 'https://upos/v.m4s?a=1&b=2', bandwidth: 2000000, mimeType: 'video/mp4', codecs: 'avc1.640032', width: 1920, height: 1080, frameRate: '30', SegmentBase: { Initialization: '0-999', indexRange: '1000-1999' } }],
      audio: [{ id: 30280, base_url: 'https://upos/a.m4s', bandwidth: 128000, mime_type: 'audio/mp4', codecs: 'mp4a.40.2', segment_base: { initialization: '0-799', index_range: '800-1199' } }]
    }
  };
  const c = plain(sites.bilibiliCandidate(data, 'https://www.bilibili.com/video/BV1x'));
  assert.equal(c.type, 'dash');
  assert.match(c.url, /^https:\/\/www\.bilibili\.com\/__sap_inline\/.+\.mpd$/);
  assert.equal(c.isDrm, false);
  assert.match(c.manifestContent, /<BaseURL>https:\/\/upos\/v\.m4s\?a=1&amp;b=2<\/BaseURL><SegmentBase indexRange="1000-1999"><Initialization range="0-999"\/>/);
  assert.match(c.manifestContent, /contentType="audio"/);
  assert.match(c.manifestContent, /mediaPresentationDuration="PT120\.000S"/);
  assert.equal(sites.bilibiliCandidate({ dash: { video: [{ baseUrl: 'https://x' }] } }, 'https://www.bilibili.com/'), null, 'no index ranges, nothing Shaka could read');
});

test('sites: iQIYI player data → its m3u8 text as an inline playlist, subtitles against dstl', () => {
  const raw = { __dash: { data: { dstl: 'https://meta.video.iqiyi.com/', program: { video: [{ m3u8: '#EXTM3U\n#EXTINF:5,\nhttps://cdn/a.ts\n#EXT-X-ENDLIST' }], stl: [{ _name: 'English', srt: '/subs/en.srt' }] } } } };
  const out = plain(sites.iqiyiCandidates(raw, 'https://www.iq.com/play/abc'));
  assert.equal(out[0].type, 'hls');
  assert.match(out[0].url, /^https:\/\/www\.iq\.com\/__sap_inline\/iq-.+\.m3u8$/);
  assert.match(out[0].manifestContent, /^#EXTM3U/);
  assert.deepEqual([out[1].url, out[1].label], ['https://meta.video.iqiyi.com/subs/en.srt', 'English']);
});

test('sites: yasyadong envelope → the key goes with the playlist (checks: host, id, key path, 16 bytes)', () => {
  const id = 'ABCDEF0123456789ABCDEF0123456789';
  const manifest = `#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="https://yasyadong12.tv/__k/${id.toLowerCase()}"\n#EXTINF:4,\nseg0.ts\n#EXT-X-ENDLIST`;
  const key = Buffer.from('0123456789abcdef').toString('base64');
  const c = plain(sites.yasyadongCandidate({ id, manifest, key }, 'https://yasyadong12.tv/watch/1'));
  assert.equal(c.url, `https://yasyadong12.tv/hls/${id}.m3u8`);
  assert.equal(c.customDecryptionKey, Buffer.from('0123456789abcdef').toString('hex'));
  assert.equal(sites.yasyadongCandidate({ id, manifest, key }, 'https://evil.example/watch/1'), null);
  assert.equal(sites.yasyadongCandidate({ id, manifest, key: Buffer.from('short').toString('base64') }, 'https://yasyadong12.tv/w'), null);
});

test('sites: an m3u8 hidden in a PNG chunk (roUd) is read; a normal PNG is not', async () => {
  const crc = Buffer.alloc(4);
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); return Buffer.concat([len, Buffer.from(type), data, crc]); };
  const text = '#EXTM3U\n#EXTINF:4,\nseg.ts\n';
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', Buffer.alloc(13)), chunk('roUd', Buffer.concat([Buffer.from([0]), Buffer.from(text)])), chunk('IEND', Buffer.alloc(0))]);
  assert.equal(await sites.playlistFromPng(new Uint8Array(png)), text);
  const normal = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', Buffer.alloc(13)), chunk('IEND', Buffer.alloc(0))]);
  assert.equal(await sites.playlistFromPng(new Uint8Array(normal)), null);
});

test('sites: mp4-proxy wrapper and VK player params', () => {
  const p = plain(sites.unwrapMp4Proxy(`https://h/mp4-proxy?url=${encodeURIComponent('https://cdn/v.mp4')}&headers=${encodeURIComponent('{"referer":"https://site/"}')}`));
  assert.deepEqual(p, { url: 'https://cdn/v.mp4', headers: { referer: 'https://site/' } });
  assert.equal(sites.unwrapMp4Proxy('https://h/other?url=x'), null);
  const vkOut = plain(sites.vkFind({ payload: [{ player: { params: [{ hls: 'https://vk/v.m3u8', dash_sep: 'https://vk/v.mpd' }] } }] }));
  assert.deepEqual(vkOut.map(x => x.type).sort(), ['dash', 'hls']);
});

test('inline manifests: relative addresses made absolute, a custom key put in as a data: URI', () => {
  const abs = bg.absolutizeManifest('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k.bin"\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4,\nseg0.m4s', 'https://cdn/a/b/index.m3u8', 'm3u8');
  assert.match(abs, /URI="https:\/\/cdn\/a\/b\/k\.bin"/);
  assert.match(abs, /\nhttps:\/\/cdn\/a\/b\/seg0\.m4s$/);
  assert.match(bg.absolutizeManifest('<?xml version="1.0"?><MPD type="static"><Period/></MPD>', 'https://cdn/x/m.mpd', 'mpd'), /<MPD type="static"><BaseURL>https:\/\/cdn\/x\/<\/BaseURL>/);
  const keyed = bg.keyIntoPlaylist('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="https://k/1"\n#EXTINF:4,\ns.ts', '000102030405060708090a0b0c0d0e0f', '');
  assert.match(keyed, /URI="data:application\/octet-stream;base64,AAECAwQFBgcICQoLDA0ODw=="/);
});

test('SmartNaming (vid-downloader bg:4735): rules, variables, transforms', () => {
  const SN = bg.SmartNaming;
  const cfg = SN.normalizeConfig({ version: 8, rules: [
    { urls: ['cook.example/'], template: '{course} - {lesson}', vars: { course: [{ type: 'static', value: 'Cooking' }], lesson: [{ type: 'selector', value: 'h1' }, { type: 'query', source: 'pageUrl', value: 'ep' }], junk: [{ type: 'nope' }] } },
    { urls: ['cook.example/lessons/'], template: 'L {pageSlug} {mediaSlug}', transforms: { caseMode: 'uppercase', substitutions: [{ find: '.m3u8', replace: '' }] } },
    { urls: ['off.example'], template: 'x', disabled: true }
  ] });
  assert.equal(cfg.rules[0].vars.junk, undefined); // unknown source types dropped
  // the longest matching address wins
  const lessons = SN.pickRule(cfg, 'https://cook.example/lessons/bread?ep=3');
  assert.equal(lessons.template, 'L {pageSlug} {mediaSlug}');
  assert.equal(SN.buildName({ values: {} }, { url: 'https://cdn/x/master.m3u8', pageUrl: 'https://cook.example/lessons/bread' }, lessons), 'L BREAD MASTER');
  // selector first, then the query parameter when the selector found nothing
  const r = SN.pickRule(cfg, 'https://cook.example/watch?ep=3');
  assert.ok(r.matched);
  const stream = { url: 'https://cdn/v.m3u8', pageUrl: 'https://cook.example/watch?ep=3', pageTitle: 'Watch' };
  assert.equal(SN.buildName({ values: { lesson: ['Sourdough'] } }, stream, r), 'Cooking - Sourdough');
  assert.equal(SN.buildName({ values: { lesson: [null] } }, stream, r), 'Cooking - 3');
  assert.ok(SN.hasSelectors(r.vars));
  // no rule and the default rule untouched: the extension's own title stays
  assert.equal(SN.applies(cfg, 'https://other.example/'), false);
  assert.equal(SN.applies(cfg, 'https://off.example/'), false); // disabled rule
  const custom = SN.normalizeConfig({ defaultRule: { template: '{dateToday} {pageTitle}' } });
  assert.equal(SN.applies(custom, 'https://other.example/'), true);
  assert.match(SN.buildName({ values: {} }, { pageTitle: 'T', pageUrl: 'https://o/' }, SN.pickRule(custom, 'https://o/')), /^\d{4}-\d{2}-\d{2} T$/);
  // transforms: plain text is escaped, regex and title case, at most 3 substitutions
  assert.equal(SN.applyTransforms('a.b a.b', { substitutions: [{ find: '.', replace: '-' }] }), 'a-b a-b');
  assert.equal(SN.applyTransforms('ep 01 of show', { caseMode: 'titlecase', substitutions: [{ find: '\\d+', replace: 'N', regex: true }] }), 'Ep N Of Show');
  assert.equal(SN.normalizeTransforms({ substitutions: [1, 2, 3, 4].map(n => ({ find: String(n) })) }).substitutions.length, 3);
  // maxLength in characters
  assert.equal(SN.buildName({ values: {} }, { pageTitle: 'abcdefgh' }, { template: '{pageTitle}', maxLength: 3, vars: {}, transforms: {} }), 'abc');
});

test('SmartNaming: collectValues reads the page (selector, attribute, document.title)', () => {
  const doc = { title: ' Page T ', querySelector: (sel) => sel === 'h1' ? { innerText: ' Head ' } : sel === 'meta' ? { getAttribute: () => 'Attr' } : null };
  const ctx = vm.createContext({ document: doc });
  vm.runInContext(fs.readFileSync(path.join(root, 'smart-naming.js'), 'utf8'), ctx);
  const out = vm.runInContext('SmartNaming.collectValues', ctx)({ a: [{ type: 'selector', value: 'h1' }, { type: 'selector', value: 'missing' }], b: [{ type: 'selector', value: 'meta', mode: 'attr', attrName: 'content' }, { type: 'selector', value: 'document.title' }, { type: 'static', value: 's' }] });
  assert.deepEqual(JSON.parse(JSON.stringify(out)), { values: { a: ['Head', null], b: ['Attr', 'Page T', null] } });
});

test('engineBJob: Engine B (wasm) and Engine C (vid-downloader CoApp builder) jobs from an inline playlist', async () => {
  const media = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:4,\nhttps://cdn.example/v/s0.ts\n#EXTINF:4,\nhttps://cdn.example/v/s1.ts\n#EXT-X-ENDLIST\n';
  run(`inlineManifests.set('tc', { url: 'https://cdn.example/v/index.m3u8', text: ${JSON.stringify(media)}, mime: 'application/vnd.apple.mpegurl', at: Date.now() })`);
  const ask = engine => run(`SiteHandlers.engineBJob({ url: 'https://cdn.example/v/index.m3u8', inline: 'tc', title: 'Show', choice: { mode: 'download' }, headers: { referer: 'https://site.example/' }${engine ? `, engine: '${engine}'` : ''} })`);
  const c = await ask('c');
  assert.ok(Array.isArray(c.job.argsBeforeOutput), JSON.stringify(c));
  const args = c.job.argsBeforeOutput;
  assert.ok(args.includes('-progress') && args.includes('-i'), args.join(' '));
  assert.ok(!args.some(a => /^jsfetch:/.test(a)), 'CoApp inputs are plain URLs or inline tokens');
  const input = args[args.indexOf('-i') + 1];
  const inline = c.job.inlineInputs.find(x => x.token === input);
  assert.ok(inline ? /s0\.ts/.test(inline.content) : /^https:\/\/cdn\.example\//.test(input), `input ${input}`);
  assert.ok(args.includes('-headers'), 'headers passed to native ffmpeg');
  const b = await ask('');
  assert.ok(b.job && !Array.isArray(b.job), 'Engine B still gets its wasm job');
  assert.ok(JSON.stringify(b.job).includes('jsfetch:') || JSON.stringify(b.job).includes('inline'), 'wasm job reads through jsfetch / inline');
});
