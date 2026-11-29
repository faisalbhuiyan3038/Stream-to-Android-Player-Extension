// Download queue (vid-downloader's maxConcurrentDownloads, default 3).
// Every download page shares the extension's origin, so the Web Locks API is one queue across
// all of them: `limit` locks named "sap-download-slot-<n>"; a page holds one while it downloads.
// The browser frees the lock when the page closes or crashes, so no slot is ever lost, and
// nothing has to live in the background (which Chromium may stop at any time).

const PREFIX = 'sap-download-slot-';

const locks = () => (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function' ? navigator.locks : null);

// How many slots are taken and how many pages wait (for the status line)
export async function queueState() {
  const l = locks();
  if (!l || typeof l.query !== 'function') return { running: 0, waiting: 0 };
  const q = await l.query();
  const ours = list => (list || []).filter(x => x.name && x.name.startsWith(PREFIX));
  // a waiting page asks for every slot at once: count pages (clientId), not requests
  const waiting = new Set(ours(q.pending).map(x => x.clientId || x.name)).size;
  return { running: ours(q.held).length, waiting };
}

// Resolves with a release function once a slot is ours, or with a no-op release when there is
// no limit / no Web Locks API / the wait was skipped (signal `skip`). Rejects with
// AbortError when `signal` aborts first.
export function acquireSlot(limit, { signal, skip, onWait } = {}) {
  const l = locks();
  const n = Math.floor(Number(limit) || 0);
  if (!l || n <= 0) return Promise.resolve(() => {});
  return new Promise((resolve, reject) => {
    let release;
    const held = new Promise(r => { release = r; });
    let won = false;
    const waiters = new AbortController();
    const finish = (fn) => { if (won) return false; won = true; waiters.abort(); fn(); return true; };
    const take = (lock) => {
      if (!lock) return null; // ifAvailable and taken
      if (!finish(() => resolve(() => release()))) return null; // another slot was faster: give this one back
      return held;
    };
    const onAbort = () => finish(() => reject(new DOMException('Cancelled', 'AbortError')));
    const onSkip = () => finish(() => resolve(() => {}));
    if (signal) { if (signal.aborted) return onAbort(); signal.addEventListener('abort', onAbort, { once: true }); }
    if (skip) { if (skip.aborted) return onSkip(); skip.addEventListener('abort', onSkip, { once: true }); }

    // a free slot right away?
    (async () => {
      for (let i = 0; i < n && !won; i++) {
        await l.request(PREFIX + i, { ifAvailable: true }, take);
      }
      if (won) return;
      if (onWait) onWait();
      // wait for whichever slot frees first
      for (let i = 0; i < n; i++) {
        l.request(PREFIX + i, { signal: waiters.signal }, take).catch(() => { /* aborted: another slot won */ });
      }
    })().catch(e => finish(() => reject(e)));
  });
}
