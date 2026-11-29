// Engine B: vid-downloader's download engine (the author's other extension) — its patched
// libav.js/ffmpeg (vendor/engine-b/libav) run by its own worker (vendor/engine-b/wasm-worker.js,
// libav-entry.js), here in a module worker of the download page instead of an offscreen document
// (so it works in Firefox too). ffmpeg reads the stream itself through its jsfetch bridge (the
// tab's Referer/Origin/Cookie rule covers the worker's requests) and writes the file to the
// origin-private file system (OPFS, directory "wasm-downloads"), from where it is saved.
// The job (ffmpeg arguments, inline inputs) is built in the background by vid-downloader's own
// code (sites.js engineBJob → vendor/mvd-core.js zf/cd/mw).

const api = () => globalThis.browser || globalThis.chrome;
const OPFS_DIR = 'wasm-downloads';

export async function prepareJob({ url, inline, title, choice, tabId, engine }) {
  const r = await api().runtime.sendMessage({ type: 'engineBJob', url, inline, title, choice, tabId, engine });
  if (!r || !r.success) throw new Error((r && r.error) || 'Engine B could not prepare the download');
  return r;
}

// ffmpeg's -stats line: "frame=… size=   12345kB time=00:01:02.50 bitrate=… speed=…"
// (vid-downloader bg:7739 parses the same fields)
export function parseStats(line) {
  const out = {};
  const t = /time=\s*(-?\d+):(\d+):(\d+(?:\.\d+)?)/.exec(line);
  if (t) out.seconds = Math.max(0, Number(t[1]) * 3600 + Number(t[2]) * 60 + Number(t[3]));
  const s = /size=\s*(\d+(?:\.\d+)?)\s*(k|K|M|G)?i?B/.exec(line);
  if (s) out.bytes = Number(s[1]) * ({ k: 1024, K: 1024, M: 1048576, G: 1073741824 }[s[2]] || 1);
  if (/Opening '[^']+' for reading/.test(line)) out.opened = (line.match(/Opening '[^']+' for reading/g) || []).length;
  return out;
}

// Runs a job; onProgress({ seconds, bytes, segments }); stop() asks ffmpeg to finish ("q"),
// cancel() aborts. Resolves the worker's result ({ success, totalBytes, opfsFileName, isPartial,
// message, code, … }) plus `stderr` (the last 8 KB).
export function runJob(job, { onProgress = () => {}, onLine = () => {} } = {}) {
  const worker = new Worker(api().runtime.getURL('vendor/engine-b/wasm-worker.js'), { type: 'module', name: 'engine-b' });
  const jobId = `job-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let stderr = '';
  let segments = 0;
  let last = {};
  const done = new Promise((resolve, reject) => {
    worker.onmessage = (e) => {
      const m = e.data || {};
      if (m.jobId !== jobId) return;
      if (m.type === 'chunk') {
        const text = typeof m.chunk === 'string' ? m.chunk : '';
        stderr = (stderr + text).slice(-8192);
        for (const line of text.split(/[\r\n]+/)) {
          if (!line) continue;
          onLine(line);
          const p = parseStats(line);
          if (p.opened) segments += p.opened;
          if (p.seconds != null || p.bytes != null || p.opened) {
            last = { ...last, ...p, segments };
            onProgress(last);
          }
        }
      } else if (m.type === 'complete') {
        worker.terminate();
        resolve({ ...m, stderr });
      }
    };
    worker.onerror = (e) => { worker.terminate(); reject(new Error(e.message || 'The ffmpeg worker failed to start')); };
  });
  worker.postMessage({ type: 'execute', jobId, job });
  return {
    done,
    stop() { worker.postMessage({ type: 'interrupt', jobId, interruptedBy: 'user', force: false }); },
    cancel() { worker.postMessage({ type: 'interrupt', jobId, interruptedBy: 'user', force: true }); }
  };
}

async function outputDir() {
  return (await navigator.storage.getDirectory()).getDirectoryHandle(OPFS_DIR, { create: true });
}

// The finished file (a File backed by the disk, so saving it does not load it into RAM)
export async function outputFile(name) {
  return (await (await outputDir()).getFileHandle(name)).getFile();
}

export async function removeOutput(name) {
  try { await (await outputDir()).removeEntry(name); } catch { /* gone */ }
}

// Files a crashed or closed download page left behind (vid-downloader manager:586 sweep);
// `keep`: names in use
export async function sweepOutputs(keep = [], olderThanMs = 60 * 60 * 1000) {
  try {
    const dir = await outputDir();
    for await (const [name, handle] of dir.entries()) {
      if (keep.includes(name) || handle.kind !== 'file') continue;
      const f = await handle.getFile().catch(() => null);
      if (f && Date.now() - f.lastModified > olderThanMs) await dir.removeEntry(name).catch(() => {});
    }
  } catch { /* no OPFS */ }
}
