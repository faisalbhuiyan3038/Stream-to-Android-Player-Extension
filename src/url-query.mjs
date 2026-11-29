// URL helpers shared by the downloader and the players' whole-video cache.

// `url` with the query parameters of `from` it lacks (tokens only on the master playlist's
// address; vid-downloader bg:4297 Co() / bg:438 dn()). '' when nothing would change.
export function addMissingQuery(url, from) {
  if (!from) return '';
  try {
    const u = new URL(url);
    const f = new URL(from);
    let added = false;
    for (const [k, v] of f.searchParams) {
      if (!u.searchParams.has(k)) { u.searchParams.append(k, v); added = true; }
    }
    return added ? u.href : '';
  } catch {
    return '';
  }
}
