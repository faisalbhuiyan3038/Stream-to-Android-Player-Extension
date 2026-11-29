// Check (not part of npm test): the download page saves straight into the browser's download
// folder under the title it was given (downloads API, saveAs:false), with no "Save as" dialog.
// Playwright normally takes over downloads (GUID names, never a dialog), so download handling is
// given back to the browser's own settings over CDP.
// Run: node tests/e2e/real-download-check.js   (exit code 0 = passed)
// PROMPT=1 sets Chromium's own "Ask where to save each file" preference: Chromium then still
// shows its dialog for extension downloads too (measured 2026-11-30; vid-downloader makes the same
// call, so it would too). Vivaldi's ask-setting does not apply to extension downloads (seen
// 2026-11-28 in normal windows; private windows ask for everything).
const { chromium } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer, ORIGIN } = require('./server');
const { stageExtension } = require('./stage');

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const site = await startServer();
  const ext = stageExtension('chrome');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sap-real-'));
  const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'sap-real-dl-'));
  fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
  fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify({
    download: { prompt_for_download: process.env.PROMPT === '1', default_directory: downloads, directory_upgrade: true },
    savefile: { default_directory: downloads }
  }));
  let ok = false;
  let failure = null;
  let ctx = null;
  try {
    ctx = await chromium.launchPersistentContext(profile, {
      executablePath: process.env.CHROMIUM_BIN || undefined,
      headless: false,
      acceptDownloads: true,
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`]
    });
    const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 20000 });
    const extId = sw.url().split('/')[2];
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' });
    await page.goto(`chrome-extension://${extId}/download.html?url=${encodeURIComponent(`${ORIGIN}/hls-real/index.m3u8`)}&title=${encodeURIComponent('Real Check S01E01')}`);
    let state = null;
    for (let i = 0; i < 80; i++) {
      state = await page.evaluate(() => window._download);
      if (state && ['ready', 'error'].includes(state.state)) break;
      await sleep(250);
    }
    if (!state || state.state !== 'ready') throw new Error(`download page not ready: ${JSON.stringify(state)}`);
    await page.evaluate(() => document.getElementById('start').click());
    for (let i = 0; i < 80; i++) {
      state = await page.evaluate(() => window._download);
      if (['complete', 'interrupted'].includes(state.saveState) || state.state === 'error') break;
      await sleep(250);
    }
    const files = fs.readdirSync(downloads);
    console.log(JSON.stringify({ state: state.state, error: state.error, saveState: state.saveState, savedFile: state.savedFile, files }, null, 2));
    ok = state.saveState === 'complete' && files.includes('Real Check S01E01.mp4');
  } catch (e) {
    failure = e;
  } finally {
    if (ctx) await ctx.close().catch(() => {});
    site.server.close();
    await sleep(1000);
    for (const d of [profile, downloads, ext]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* still locked */ } }
  }
  if (failure) console.error(failure);
  console.log(ok ? 'PASS: saved straight to the download folder, named, no dialog' : 'FAIL');
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
