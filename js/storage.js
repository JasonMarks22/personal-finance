/* Where the data lives.
 * 1. Always: the browser's localStorage (instant, survives restarts).
 * 2. Optional: a JSON file on your disk, auto-saved on every change (Chrome / Edge).
 *    Put it in a OneDrive / Google Drive / Dropbox folder and it is backed up to the cloud too.
 * 3. Any time: download a backup file / restore from one.
 */
const Store = (() => {
  'use strict';
  const KEY = 'pfh:data:v1';
  const supportsFile = typeof window.showSaveFilePicker === 'function';
  let handle = null;
  let status = supportsFile ? 'none' : 'unsupported'; // none | linked | needs-permission | error | unsupported
  let lastWrite = null;
  let timer = null;
  let pending = null;

  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      console.error('Could not read saved data', e);
      return null;
    }
  }

  function save(state) {
    state.savedAt = new Date().toISOString();
    localStorage.setItem(KEY, JSON.stringify(state));
    pending = state;
    clearTimeout(timer);
    timer = setTimeout(flush, 300);
  }

  async function flush() {
    if (!pending || !handle || status !== 'linked') return;
    const data = JSON.stringify(pending, null, 2);
    pending = null;
    try {
      const w = await handle.createWritable();
      await w.write(data);
      await w.close();
      lastWrite = new Date();
    } catch (e) {
      console.error('Could not write data file', e);
      status = 'error';
    }
    document.dispatchEvent(new CustomEvent('store-status'));
  }

  // IndexedDB keeps the file handle between visits (localStorage cannot hold it).
  function db() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open('pfh', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  async function kvGet(k) {
    const d = await db();
    return new Promise(res => {
      const r = d.transaction('kv').objectStore('kv').get(k);
      r.onsuccess = () => res(r.result || null);
      r.onerror = () => res(null);
    });
  }
  async function kvSet(k, v) {
    const d = await db();
    return new Promise(res => {
      const t = d.transaction('kv', 'readwrite');
      t.objectStore('kv').put(v, k);
      t.oncomplete = () => res();
      t.onerror = () => res();
    });
  }

  async function readHandle() {
    const f = await handle.getFile();
    const text = await f.text();
    return text.trim() ? JSON.parse(text) : null;
  }

  // On start: ask the browser not to evict our data, and reopen the linked file if we may.
  async function init() {
    try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) { /* optional */ }
    if (!supportsFile) return null;
    try {
      handle = await kvGet('fileHandle');
      if (!handle) return null;
      const p = await handle.queryPermission({ mode: 'readwrite' });
      if (p === 'granted') { status = 'linked'; return await readHandle(); }
      status = 'needs-permission';
    } catch (e) {
      console.error(e);
      status = 'error';
    }
    return null;
  }

  async function reconnect() {
    if (!handle) return null;
    const p = await handle.requestPermission({ mode: 'readwrite' });
    if (p !== 'granted') return null;
    status = 'linked';
    return await readHandle();
  }

  const fileTypes = [{ description: 'Finance data (JSON)', accept: { 'application/json': ['.json'] } }];

  async function createFile(state) {
    handle = await window.showSaveFilePicker({ suggestedName: 'personal-finance-data.json', types: fileTypes });
    status = 'linked';
    await kvSet('fileHandle', handle);
    pending = state;
    await flush();
  }

  async function openFile() {
    const [h] = await window.showOpenFilePicker({ types: fileTypes });
    handle = h;
    status = 'linked';
    await kvSet('fileHandle', handle);
    return await readHandle();
  }

  async function unlink() {
    handle = null;
    status = supportsFile ? 'none' : 'unsupported';
    await kvSet('fileHandle', null);
  }

  function erase() {
    localStorage.removeItem(KEY);
  }

  return {
    load, save, init, reconnect, createFile, openFile, unlink, erase,
    status: () => status,
    fileName: () => (handle ? handle.name : null),
    lastWrite: () => lastWrite,
  };
})();
