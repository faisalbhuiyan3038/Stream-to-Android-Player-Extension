// "Save straight to a folder" remembered between downloads: whether the option is on, and the folder
// (a FileSystemDirectoryHandle, which IndexedDB can store). Normal windows keep it on disk; an incognito
// window's extension storage lives in memory, so there it lasts until the last private window closes.
// The database name is not "sap-download-…", so the clean-up of download databases leaves it alone.
const DB = 'sap-prefs';
const STORE = 'kv';
const KEY = 'folder';
const NONE = { on: false, dir: null };

function openDb(idb) {
  return new Promise((resolve, reject) => {
    const req = idb.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function run(idb, mode, fn) {
  return openDb(idb).then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(req.result); };
    tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
  }));
}

export async function loadFolderPref(idb = globalThis.indexedDB) {
  try {
    const v = await run(idb, 'readonly', s => s.get(KEY));
    return v && typeof v === 'object' ? { on: !!v.on, dir: v.dir || null } : { ...NONE };
  } catch {
    return { ...NONE };
  }
}

export async function saveFolderPref(pref, idb = globalThis.indexedDB) {
  try {
    await run(idb, 'readwrite', s => s.put({ on: !!pref.on, dir: pref.dir || null }, KEY));
  } catch {
    // not remembered; the option still works for this download
  }
}

// The saved folder when it may be written to: already allowed, or allowed now (a small browser prompt,
// so call it from a click). null when refused, gone, or not usable.
export async function usableFolder(dir) {
  if (!dir) return null;
  try {
    const opts = { mode: 'readwrite' };
    let p = typeof dir.queryPermission === 'function' ? await dir.queryPermission(opts) : 'granted';
    if (p !== 'granted' && typeof dir.requestPermission === 'function') p = await dir.requestPermission(opts);
    if (p !== 'granted') return null;
    // still there (a deleted or moved folder throws here)
    await dir.entries().next();
    return dir;
  } catch {
    return null;
  }
}
