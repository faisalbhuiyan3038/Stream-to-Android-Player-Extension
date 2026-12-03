// Removes the remote script URLs that Shaka UI (Cast) and Vidstack (hls.js CDN default) carry in
// their code. Neither is ever loaded here, but the Chrome Web Store rejects the reference
// ("Blue Argon", remotely hosted code).   node scripts/strip-remote.mjs <bundle>
// Fails when a URL is not there (the library changed) or one is left after the replacement.
import fs from 'node:fs';
import path from 'node:path';

const REPLACEMENTS = {
  'player-shaka.bundle.js': [['https://www.gstatic.com/cv/js/sender/v1/cast_sender.js', '']], // empty: Shaka skips the loader
  'player.bundle.js': [
    ['https://cdn.jsdelivr.net/npm/vidstack@0.6.12/empty.vtt', 'data:text/vtt,WEBVTT'],
    ['https://cdn.jsdelivr.net', ''] // src/player.js sets provider.library to the bundled hls.js
  ]
};

const file = process.argv[2];
const list = REPLACEMENTS[path.basename(file)];
let code = fs.readFileSync(file, 'utf8');
for (const [url, value] of list) {
  if (!code.includes(url)) throw new Error(`${file}: ${url} not found; check the library update`);
  code = code.replaceAll(url, value);
}
const left = code.match(/[\w.-]*(gstatic\.com|jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com)[^"'`]{0,60}|cast_sender\.js/);
if (left) throw new Error(`${file}: remote URL left in the bundle: ${left[0]}`);
fs.writeFileSync(file, code);
