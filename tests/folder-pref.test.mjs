// Unit tests for src/folder-pref.mjs. The IndexedDB round trip (a real FileSystemDirectoryHandle kept
// between download pages) is covered by the browser tests: tests/e2e/chromium.test.js and incognito.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFolderPref, saveFolderPref, usableFolder } from '../src/folder-pref.mjs';

function handle({ query = 'granted', request = 'granted', gone = false } = {}) {
  const calls = [];
  return {
    calls,
    name: 'Videos',
    async queryPermission() { calls.push('query'); return query; },
    async requestPermission() { calls.push('request'); return request; },
    entries() { return { next: async () => { if (gone) throw new DOMException('gone', 'NotFoundError'); return { done: true }; } }; }
  };
}

test('usableFolder: an allowed folder is used without asking', async () => {
  const h = handle();
  assert.equal(await usableFolder(h), h);
  assert.deepEqual(h.calls, ['query']);
});

test('usableFolder: otherwise asks once (the small browser prompt), and respects the answer', async () => {
  const yes = handle({ query: 'prompt' });
  assert.equal(await usableFolder(yes), yes);
  assert.deepEqual(yes.calls, ['query', 'request']);
  assert.equal(await usableFolder(handle({ query: 'prompt', request: 'denied' })), null);
});

test('usableFolder: a deleted folder, a throwing handle or none at all give null (the picker opens)', async () => {
  assert.equal(await usableFolder(handle({ gone: true })), null);
  assert.equal(await usableFolder({ queryPermission: async () => { throw new Error('x'); } }), null);
  assert.equal(await usableFolder(null), null);
});

test('loadFolderPref/saveFolderPref: without IndexedDB, defaults and no errors', async () => {
  assert.deepEqual(await loadFolderPref(undefined), { on: false, dir: null });
  await saveFolderPref({ on: true, dir: null }, undefined);
  const broken = { open: () => { throw new Error('SecurityError'); } };
  assert.deepEqual(await loadFolderPref(broken), { on: false, dir: null });
});
