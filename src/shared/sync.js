'use strict';
// Two-way sync between the notes on this device and a folder on Google Drive.
//
// Every note is one file named "<note id>.json"; folders are "folders.json".
// The device remembers, per file, what the Drive copy and the local copy
// looked like after the last sync. Comparing against that tells which side
// changed since:
//
//   only Drive changed   -> take Drive's version
//   only local changed   -> send the local version
//   both changed         -> keep the local version in place, keep Drive's as a
//                           separate "version from another device" note
//   gone from Drive      -> deleted on another device: delete here too
//   gone locally         -> deleted here: delete on Drive
const { NoteCore } = require('./note-core');

const NOTE_FILE = /^([a-f0-9-]{36})\.json$/;
const FOLDERS_FILE = 'folders.json';

// Fast, stable fingerprint of a string (cyrb53). Only used to notice changes.
function hash(str) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}.${str.length}`;
}

function emptyState() {
  return { folderId: '', files: {} };
}

/**
 * Runs one sync pass.
 * @param {{store: NoteCore, drive: object, state: object}} o  state is updated in place
 * @returns {Promise<{changedLocal: boolean, pulled: number, pushed: number, deleted: number, conflicts: number}>}
 */
async function syncOnce({ store, drive, state }) {
  const stats = { changedLocal: false, pulled: 0, pushed: 0, deleted: 0, conflicts: 0 };
  if (!state.files) state.files = {};
  if (!state.folderId) state.folderId = await drive.ensureFolder();

  let remoteList;
  try {
    remoteList = await drive.list(state.folderId);
  } catch (err) {
    if (err.code !== 'not_found') throw err;
    // The folder was removed from Drive: start over with a new one.
    state.folderId = await drive.ensureFolder();
    state.files = {};
    remoteList = await drive.list(state.folderId);
  }
  // If Drive ever holds two files with one name, the most recently changed wins.
  const remote = new Map();
  for (const f of remoteList.sort((a, b) => String(a.modifiedTime).localeCompare(String(b.modifiedTime)))) {
    remote.set(f.name, f);
  }

  const push = async (name, text) => {
    const existing = remote.get(name);
    const out = existing ? await drive.update(existing.id, text) : await drive.create(state.folderId, name, text);
    remote.set(name, { id: out.id, name, md5: out.md5 });
    state.files[name] = { fileId: out.id, md5: out.md5, local: hash(text) };
    stats.pushed += 1;
  };

  // ---- notes
  const local = new Map(store.all().map((n) => [`${n.id}.json`, n]));
  const names = new Set([...local.keys(), ...[...remote.keys()].filter((n) => NOTE_FILE.test(n)), ...Object.keys(state.files).filter((n) => NOTE_FILE.test(n))]);

  for (const name of names) {
    const id = name.slice(0, -5);
    const r = remote.get(name);
    const l = local.get(name);
    const known = state.files[name];
    const localText = l ? JSON.stringify(l) : null;
    const localChanged = l ? !known || known.local !== hash(localText) : !!known;
    const remoteChanged = r ? !known || known.md5 !== r.md5 || known.fileId !== r.id : !!known;

    if (!r && !l) {
      delete state.files[name]; // deleted on both sides
    } else if (r && !l) {
      if (known && !remoteChanged) {
        await drive.remove(r.id); // deleted here
        delete state.files[name];
        stats.deleted += 1;
      } else {
        const note = parseNote(await drive.download(r.id), id);
        if (!note) continue;
        store.importNote(note);
        state.files[name] = { fileId: r.id, md5: r.md5, local: hash(JSON.stringify(note)) };
        stats.pulled += 1;
        stats.changedLocal = true;
      }
    } else if (!r && l) {
      if (known && !localChanged) {
        store.remove(id); // deleted on another device
        delete state.files[name];
        stats.deleted += 1;
        stats.changedLocal = true;
      } else {
        await push(name, localText);
      }
    } else if (remoteChanged && localChanged) {
      const theirs = parseNote(await drive.download(r.id), id);
      if (theirs && !NoteCore.same(l, theirs)) {
        const copy = store.addConflictCopy(theirs, 'version from another device');
        await push(`${copy.id}.json`, JSON.stringify(copy));
        stats.conflicts += 1;
        stats.changedLocal = true;
      }
      await push(name, localText);
    } else if (remoteChanged) {
      const note = parseNote(await drive.download(r.id), id);
      if (!note) continue;
      // If the note was edited here while the download was in flight, leave it
      // alone: the next pass sees both sides changed and keeps both versions.
      const now = store.get(id);
      if (!now || hash(JSON.stringify(now)) !== hash(localText)) continue;
      store.importNote(note);
      state.files[name] = { fileId: r.id, md5: r.md5, local: hash(JSON.stringify(note)) };
      stats.pulled += 1;
      stats.changedLocal = true;
    } else if (localChanged) {
      await push(name, localText);
    }
  }

  // ---- folders (one small file; if both sides changed, the lists are merged)
  {
    const r = remote.get(FOLDERS_FILE);
    const known = state.files[FOLDERS_FILE];
    const localText = JSON.stringify(store.folders);
    const localChanged = known ? known.local !== hash(localText) : store.folders.length > 0;
    const remoteChanged = r ? !known || known.md5 !== r.md5 || known.fileId !== r.id : false;
    if (remoteChanged) {
      let theirs = [];
      try {
        theirs = JSON.parse(await drive.download(r.id));
      } catch {
        theirs = null;
      }
      if (Array.isArray(theirs)) {
        if (localChanged) {
          const byId = new Map(theirs.map((f) => [f.id, f]));
          for (const f of store.folders) byId.set(f.id, f);
          store.setFolders([...byId.values()]);
          await push(FOLDERS_FILE, JSON.stringify(store.folders));
        } else {
          store.setFolders(theirs);
          state.files[FOLDERS_FILE] = { fileId: r.id, md5: r.md5, local: hash(JSON.stringify(store.folders)) };
        }
        stats.changedLocal = true;
      }
    } else if (localChanged || (!r && store.folders.length)) {
      await push(FOLDERS_FILE, localText);
    }
  }
  return stats;
}

function parseNote(text, id) {
  try {
    const n = JSON.parse(text);
    return n && n.id === id ? n : null;
  } catch {
    return null; // a half-written file: leave it for the next pass
  }
}

module.exports = { syncOnce, emptyState, hash };
