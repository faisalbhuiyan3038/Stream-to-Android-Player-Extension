// Saving a finished file from an extension page.
// With the `downloads` permission (vid-downloader's way, bg:7381 va()): downloads.download with
// saveAs:false puts the file straight into the browser's download folder, without the "Save as"
// dialog even when the browser is set to ask, and tells us when the file is complete (so the
// segments can be removed at once) or broke off (they are kept for Save again). `ask: true`
// (setting "Ask where to save") shows the dialog. Firefox for Android, a browser without the API,
// or a refused call: the file is saved through an <a download> link; the browser then decides
// whether to ask.

const api = () => {
  const b = globalThis.browser || globalThis.chrome;
  return b && b.downloads && typeof b.downloads.download === 'function' ? b : null;
};

// Firefox for Android has downloads.download, but the app never answers it: GeckoView keeps the call
// waiting for a download delegate that Firefox does not set, so the promise stays pending for ever.
// (getBrowserInfo exists only in Firefox; Chromium on Android does answer.)
async function downloadsApi() {
  const b = api();
  if (!b || typeof b.runtime.getBrowserInfo !== 'function') return b;
  const { os } = await b.runtime.getPlatformInfo();
  return os === 'android' ? null : b;
}

export const canTrackDownloads = async () => !!(await downloadsApi());

// The browser rejects some names the file system would take (Chrome: leading dots, reserved
// Windows device names, trailing dots/spaces). Ported from vid-downloader bg:375 Pe().
export function downloadSafeName(name) {
  let n = String(name || 'video').replace(/[\u0000-\u001f\u007f-\u009f<>:"/\\|?*]/g, '_').replace(/\p{Cf}/gu, '');
  n = n.replace(/\s+/g, ' ').replace(/^[.~\s_-]+/, '').replace(/[.~\s]+$/, '');
  const dot = n.lastIndexOf('.');
  const stem = dot > 0 ? n.slice(0, dot) : n;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem)) n = `_${n}`;
  // 248 bytes of UTF-8 at most (file systems allow 255; room for Chrome's " (1)")
  const enc = new TextEncoder();
  if (enc.encode(n).length > 248) {
    const ext = dot > 0 ? n.slice(dot) : '';
    let base = dot > 0 ? n.slice(0, dot) : n;
    while (base && enc.encode(base + ext).length > 248) base = base.slice(0, -1);
    n = base.trimEnd() + ext;
  }
  return n || 'video';
}

function linkDownload(href, name) {
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// Saves `blob` as `name`. Returns { href, id, done }:
//   id: the browser's download id (null with the link fallback)
//   done: resolves { state: 'complete' | 'interrupted' | 'unknown', filename, error }
// ask: undefined = the "Ask where to save" setting.
export async function saveBlob(blob, name, { ask } = {}) {
  const href = URL.createObjectURL(blob);
  const b = await downloadsApi();
  (globalThis._savedNames = globalThis._savedNames || []).push(downloadSafeName(name)); // test hook
  if (b && ask === undefined) {
    try { ask = !!(((await b.storage.local.get('settings')) || {}).settings || {}).askWhereToSave; } catch { ask = false; }
  }
  if (!b) {
    linkDownload(href, name);
    return { href, id: null, done: Promise.resolve({ state: 'unknown' }) };
  }
  let id;
  const filename = downloadSafeName(name);
  // the background names it in onDeterminingFilename (Chromium)
  try { await b.runtime.sendMessage({ type: 'expectDownload', url: href, filename }); } catch { /* Firefox: the filename below is enough */ }
  try {
    id = await b.downloads.download({ url: href, filename, saveAs: !!ask, conflictAction: 'uniquify' });
  } catch (e) {
    // e.g. a name the browser refuses: the link way still works
    linkDownload(href, name);
    return { href, id: null, done: Promise.resolve({ state: 'unknown', error: e && e.message }) };
  }
  const done = new Promise((resolve) => {
    let finished = false;
    const finish = async (state, error) => {
      if (finished) return;
      finished = true;
      b.downloads.onChanged.removeListener(onChanged);
      let filename = '';
      try { const [item] = await b.downloads.search({ id }); filename = (item && item.filename) || ''; } catch { /* gone */ }
      resolve({ state, filename, error });
    };
    const onChanged = (delta) => {
      if (delta.id !== id || !delta.state) return;
      if (delta.state.current === 'complete') finish('complete');
      else if (delta.state.current === 'interrupted') finish('interrupted', delta.error && delta.error.current);
    };
    b.downloads.onChanged.addListener(onChanged);
    // already finished before the listener was in place (small files)
    b.downloads.search({ id }).then(([item]) => {
      if (item && item.state === 'complete') finish('complete');
      else if (item && item.state === 'interrupted') finish('interrupted', item.error);
    }).catch(() => {});
  });
  return { href, id, done };
}

export function showDownload(id) {
  const b = api();
  if (b && id != null && b.downloads.show) b.downloads.show(id);
}
