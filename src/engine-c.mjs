// Engine C: the desktop's own ffmpeg through the native host (native-host/host.py, protocol 3).
// vid-downloader's CoApp equivalent. The background builds the job with vid-downloader's own
// "coapp" builder (sites.js engineBJob, engine 'c'); this page hands it to the host over a
// long-lived port (runtime.connectNative) and follows its progress. ffmpeg writes the file
// straight into the download folder, so nothing passes through the browser.

const HOST = 'stream_player_host'; // background.js NATIVE_HOST
const api = () => globalThis.browser || globalThis.chrome;

// A port that matches replies to requests (requestId) and passes job events on
function openPort() {
  const port = api().runtime.connectNative(HOST);
  const waiting = new Map();
  const listeners = new Set();
  let next = 1;
  let closedError = null;
  port.onMessage.addListener((m) => {
    if (m && m.requestId != null && waiting.has(m.requestId)) {
      const w = waiting.get(m.requestId);
      waiting.delete(m.requestId);
      w.resolve(m);
      return;
    }
    for (const l of listeners) l(m);
  });
  port.onDisconnect.addListener(() => {
    const le = api().runtime.lastError;
    closedError = new Error((le && le.message) || 'The native host closed');
    for (const w of waiting.values()) w.reject(closedError);
    waiting.clear();
    for (const l of listeners) l({ event: 'disconnect', error: closedError.message });
  });
  return {
    request(msg) {
      if (closedError) return Promise.reject(closedError);
      const requestId = next++;
      return new Promise((resolve, reject) => {
        waiting.set(requestId, { resolve, reject });
        try { port.postMessage({ ...msg, requestId }); } catch (e) { waiting.delete(requestId); reject(e); }
      });
    },
    onEvent(l) { listeners.add(l); },
    close() { try { port.disconnect(); } catch { /* already closed */ } }
  };
}

// { ffmpeg, version, patched } when the host can run ffmpeg jobs; null otherwise (no
// permission, host missing or older than protocol 3, no ffmpeg). Never asks for permission.
export async function hostInfo({ timeout = 4000 } = {}) {
  const b = api();
  if (!b || !b.runtime || typeof b.runtime.connectNative !== 'function') return null;
  try {
    if (!(await b.permissions.contains({ permissions: ['nativeMessaging'] }))) return null;
  } catch { return null; }
  let port;
  try {
    port = openPort();
    const r = await Promise.race([port.request({ action: 'ping', probe: true }), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), timeout))]);
    if (!r || r.status !== 'ok' || !(r.version >= 3) || !r.ffmpegJobs || !r.ffmpeg) return null;
    return { ffmpeg: true, version: r.version, patched: r.ffmpegPatched === true, os: r.os };
  } catch {
    return null;
  } finally {
    if (port) port.close();
  }
}

// job: what sites.js engineBJob returned for engine 'c' ({ argsBeforeOutput, inlineInputs }).
// Returns { started (→ {path, dropped}), done (→ {path, size, error, cancelled}), stop(), cancel() }.
export function runHostJob(job, { filename, live = false, onProgress = () => {} } = {}) {
  const port = openPort();
  const id = `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  let resolveDone;
  const done = new Promise((r) => { resolveDone = r; });
  port.onEvent((m) => {
    if (!m) return;
    if (m.event === 'progress' && m.id === id) onProgress({ seconds: (m.outTimeMs || 0) / 1000, bytes: m.size || 0, speed: m.speed || '' });
    if (m.event === 'done' && m.id === id) { resolveDone(m); port.close(); }
    if (m.event === 'disconnect') resolveDone({ error: m.error || 'The native host closed' });
  });
  const started = port.request({
    action: 'ffmpeg', id, live, filename,
    args: job.argsBeforeOutput || [], inlineInputs: job.inlineInputs || []
  }).then((r) => {
    if (!r || r.status !== 'started') { port.close(); throw new Error((r && r.error) || 'The native host did not start ffmpeg'); }
    return r;
  });
  return {
    started,
    done,
    stop: () => port.request({ action: 'ffmpegStop', id }).catch(() => {}),
    cancel: () => port.request({ action: 'ffmpegCancel', id }).catch(() => {})
  };
}

// Shows the saved file in the system's file manager (the host's launch action)
export async function revealFile(path, os = '') {
  const cmd = /win/i.test(os) && !/darwin/i.test(os) ? ['explorer', `/select,${path}`]
    : /darwin/i.test(os) ? ['open', '-R', path]
      : ['xdg-open', path.replace(/[\\/][^\\/]*$/, '') || '.'];
  try { await api().runtime.sendNativeMessage(HOST, { action: 'launch', command: cmd }); } catch { /* best effort */ }
}
