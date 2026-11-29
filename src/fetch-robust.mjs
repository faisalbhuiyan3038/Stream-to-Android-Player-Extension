// Robust byte fetching for the downloader (Engine A).
// Ported from vid-downloader: its ffmpeg network bridge "jsfetch" (offscreen/libav wasm.mjs,
// fetchWithRetry / jsfetch_read_js) and its fetch helper P() (bg:1725), adapted to whole-segment
// reads:
// - 408/425/429/5xx and network errors are retried with exponential backoff; Retry-After
//   (seconds or a date) is honoured; 404/410 are retried twice (CDN edges answer 404 for a
//   moment), 401/403 once; other 4xx fail at once. The final error carries `status`.
// - each attempt has a time limit for the response and a stall watchdog for the body.
// - a body cut off half way is resumed with `Range: bytes=<got>-` (accepted only as a 206 whose
//   Content-Range starts there); a server that ignores Range (200 with the whole file) still
//   gives the asked part, sliced from the body.
// - credentials: "include" first, "omit" when the browser refuses that (TypeError, CORS).
// - user:pass@ in the URL becomes an Authorization: Basic header.
// - an optional shared `gate` pauses every request after a 429/503 (rate limit).

export class HttpError extends Error {
  constructor(status, url) {
    super(`HTTP ${status} for ${url}`);
    this.status = status;
    this.url = url;
  }
}

const MAX_RETRY_AFTER_MS = 60000;

export function retryAfterMs(res, now = Date.now()) {
  const v = res && res.headers && res.headers.get && res.headers.get('retry-after');
  if (!v) return 0;
  const s = Number(v);
  const ms = Number.isFinite(s) ? s * 1000 : Date.parse(v) - now;
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, MAX_RETRY_AFTER_MS) : 0;
}

// Retries allowed for a status (beyond the first attempt)
function retriesFor(status, retries) {
  if (status === 408 || status === 425 || status === 429 || status >= 500) return retries;
  if (status === 404 || status === 410) return 2;
  if (status === 401 || status === 403) return 1;
  return 0;
}

// A rate gate shared by all requests of one download: a 429/503 pauses everyone.
export function createRateGate(delay = ms => new Promise(r => setTimeout(r, ms))) {
  let until = 0;
  return {
    pause(ms) { until = Math.max(until, Date.now() + ms); },
    async wait() { const ms = until - Date.now(); if (ms > 0) await delay(ms); },
    get pausedFor() { return Math.max(0, until - Date.now()); }
  };
}

function splitCredentials(url) {
  try {
    const u = new URL(url);
    if (!u.username && !u.password) return { url, auth: null };
    const auth = 'Basic ' + btoa(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`);
    u.username = '';
    u.password = '';
    return { url: u.href, auth };
  } catch {
    return { url, auth: null };
  }
}

const CONTENT_RANGE = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i;

// Reads a body, giving up when no bytes arrive for `stallMs`. Returns { chunks, got, error }:
// what arrived before a failure is kept so the next attempt can resume from there.
async function readBody(res, { stallMs, abort }) {
  const chunks = [];
  let got = 0;
  if (!res.body || typeof res.body.getReader !== 'function') {
    const b = new Uint8Array(await res.arrayBuffer());
    return { chunks: [b], got: b.length, error: null };
  }
  const reader = res.body.getReader();
  let timer = null;
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => abort(new Error('The download stalled')), stallMs); };
  try {
    arm();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      arm();
    }
    return { chunks, got, error: null };
  } catch (e) {
    return { chunks, got, error: e };
  } finally {
    clearTimeout(timer);
  }
}

function concat(chunks, total) {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

export async function fetchBytes(rawUrl, {
  start = 0, end = null, retries = 5, signal, fetchFn = globalThis.fetch,
  delay = ms => new Promise(r => setTimeout(r, ms)), gate = null,
  timeoutMs = 120000, stallMs = 30000, headers: extra = null
} = {}) {
  const { url, auth } = splitCredentials(rawUrl);
  const want = end == null ? null : end - start + 1; // bytes asked for (null: to the end)
  const parts = [];
  let got = 0; // bytes of the asked range in hand
  let credentials = 'include';
  let lastError = null;
  let attempt = 0;
  let failures = 0; // attempts that brought no new bytes
  const cancelled = () => signal && signal.aborted;

  while (true) {
    if (cancelled()) throw new Error('Cancelled');
    if (gate) await gate.wait();
    const from = start + got;
    const headers = { ...(extra || {}) };
    if (auth && !headers.Authorization) headers.Authorization = auth;
    if (from > 0 || end != null) headers.Range = `bytes=${from}-${end == null ? '' : end}`;

    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    let abortReason = null;
    const abort = (e) => { abortReason = e; ctl.abort(); };
    const timer = setTimeout(() => abort(new Error('The server did not answer in time')), timeoutMs);
    let res = null;
    let retryWait = 0;
    let status = 0;
    const before = got;
    try {
      res = await fetchFn(url, { headers, credentials, signal: ctl.signal });
      clearTimeout(timer);
      status = res.status;
      if (res.ok) {
        // Where does this body start, relative to `from`?
        let skip = 0;
        let take = Infinity;
        if (res.status === 206) {
          const m = CONTENT_RANGE.exec((res.headers && res.headers.get && res.headers.get('content-range')) || '');
          if (m && Number(m[1]) !== from) {
            // a range other than the one asked for: usable only if it covers `from`
            if (Number(m[1]) > from) throw new Error(`The server sent bytes ${m[1]}- instead of ${from}-`);
            skip = from - Number(m[1]);
          }
        } else if (from > 0 || end != null) {
          // Range ignored: the whole file came back
          skip = from;
        }
        if (want != null) take = want - got;
        const body = await readBody(res, { stallMs, abort });
        // keep only the asked part
        let pos = 0;
        for (const c of body.chunks) {
          const chunkStart = pos;
          pos += c.length;
          if (take <= 0) break;
          const s = Math.max(0, skip - chunkStart);
          if (s >= c.length) continue;
          const e = Math.min(c.length, s + take);
          const piece = s === 0 && e === c.length ? c : c.subarray(s, e);
          parts.push(piece);
          got += piece.length;
          take -= piece.length;
        }
        if (!body.error && (want == null || got >= want)) return concat(parts, got);
        lastError = body.error || abortReason || new Error('The connection closed early');
        if (!body.error && want != null && got < want) {
          // complete body, but shorter than the range asked for: the file is shorter
          if (got > before) return concat(parts, got);
        }
      } else {
        lastError = new HttpError(res.status, url);
        retryWait = retryAfterMs(res);
        if (gate && (res.status === 429 || res.status === 503)) gate.pause(retryWait || 2000 * Math.pow(2, Math.min(failures, 4)));
        // a 416 at a resumed offset means the file ended there
        if (res.status === 416 && got > 0) return concat(parts, got);
      }
    } catch (e) {
      clearTimeout(timer);
      if (cancelled()) throw new Error('Cancelled');
      lastError = abortReason || e;
      // a refused credentialed request (CORS): the same request without credentials
      if (e instanceof TypeError && credentials === 'include' && !res) {
        credentials = 'omit';
        if (signal) signal.removeEventListener('abort', onAbort);
        continue;
      }
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
    }
    if (cancelled()) throw new Error('Cancelled');
    attempt++;
    if (got > before) failures = 0; else failures++;
    const allowed = status ? retriesFor(status, retries) : retries;
    if (failures > allowed || attempt > retries + 6) throw lastError;
    await delay(retryWait || Math.min(500 * Math.pow(2, failures - 1), 15000));
  }
}
