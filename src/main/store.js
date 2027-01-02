'use strict';
// Desktop storage: one JSON file per note in <data folder>/notes. The note
// logic itself lives in ../shared/note-core.js.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { NoteCore } = require('../shared/note-core');

class NoteStore extends NoteCore {
  constructor(dir) {
    super();
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.load();
  }

  /** Reads everything from disk. */
  load() {
    this.notes = new Map();
    this.mtimes = new Map(); // note id -> fingerprint of the file as we last saw it
    this.foldersFile = path.join(this.dir, '..', 'folders.json');
    this.folders = [];
    this.foldersMtime = -1;
    this.conflicts = [];
    this.elsewhere = new Map(); // note id -> when a change by another computer arrived
    this.refresh();
    this.elsewhere.clear();
  }

  /** A fingerprint of the file's current state; changes whenever anyone rewrites it. */
  static _mtime(file) {
    try {
      const st = fs.statSync(file);
      return `${st.mtimeMs}:${st.size}:${st.ino}`;
    } catch {
      return null;
    }
  }

  static _parse(file) {
    const n = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!n || !n.id) return null;
    (n.transcript || []).forEach((s, i) => {
      if (!s.id) s.id = `s${i}`; // transcripts saved by version 1.0
    });
    return n;
  }

  /**
   * Picks up files changed by something other than this app, normally a sync
   * service bringing in edits from another computer. Returns true if anything
   * changed.
   */
  refresh() {
    let changed = false;
    const fm = NoteStore._mtime(this.foldersFile);
    if (fm !== this.foldersMtime) {
      this.foldersMtime = fm;
      try {
        const f = fm === null ? [] : JSON.parse(fs.readFileSync(this.foldersFile, 'utf8'));
        this.folders = Array.isArray(f) ? f.filter((x) => x && x.id && typeof x.name === 'string') : [];
        changed = true;
      } catch {
        // half-synced file: keep the folders we have and try again next time
        this.foldersMtime = -1;
      }
    }
    const seen = new Set();
    const strays = [];
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith('.json')) continue;
      const id = f.slice(0, -5);
      if (!/^[a-f0-9-]{36}$/.test(id)) {
        strays.push(f);
        continue;
      }
      seen.add(id);
      const file = path.join(this.dir, f);
      const mtime = NoteStore._mtime(file);
      if (this.notes.has(id) && this.mtimes.get(id) === mtime) continue;
      try {
        const n = NoteStore._parse(file);
        if (!n || n.id !== id) continue;
        this.notes.set(id, n);
        this.mtimes.set(id, mtime);
        this.elsewhere.set(id, Date.now());
        changed = true;
      } catch {
        // An unreadable (possibly half-synced) file is left untouched and skipped.
      }
    }
    for (const id of [...this.notes.keys()]) {
      if (!seen.has(id)) {
        this.notes.delete(id); // deleted on another computer
        this.mtimes.delete(id);
        changed = true;
      }
    }
    for (const f of strays) if (this._adoptStray(f)) changed = true;
    return changed;
  }

  /**
   * Sync services resolve their own conflicts by leaving a second file next to
   * the note, such as "<id>-LAPTOP.json" or "<id> (1).json". Turn such a file
   * into a separate, clearly named note so neither version is lost.
   */
  _adoptStray(name) {
    const file = path.join(this.dir, name);
    let n;
    try {
      n = NoteStore._parse(file);
    } catch {
      return false;
    }
    const original = n && this.notes.get(n.id);
    if (!n || !/^[a-f0-9-]{36}$/.test(n.id) || !name.startsWith(n.id)) return false; // not one of ours
    if (original && NoteCore.same(original, n)) {
      fs.rmSync(file, { force: true });
      return false;
    }
    // The new id is derived from the content, so two computers adopting the
    // same stray file produce the same note instead of two copies.
    const h = crypto.createHash('sha1').update(name).update(JSON.stringify(n)).digest('hex');
    const copy = {
      ...n,
      id: `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`,
      title: `${n.title || 'Untitled'} (conflict copy)`,
      pinned: false,
      meeting: n.meeting ? { ...n.meeting, hasAudio: false } : n.meeting,
    };
    this.notes.set(copy.id, copy);
    this._write(copy);
    fs.rmSync(file, { force: true });
    return true;
  }

  _file(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid note id');
    return path.join(this.dir, `${id}.json`);
  }

  _write(note) {
    const file = this._file(note.id);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(note));
    fs.renameSync(tmp, file);
    this.mtimes.set(note.id, NoteStore._mtime(file));
    this.elsewhere.delete(note.id);
    this.onWrite();
  }

  /** Called after every change made here; the app sets it. */
  onWrite() {}

  /** The note as it is on disk right now, in case another computer changed it. */
  _fresh(id) {
    if (!this.notes.has(id)) return null;
    const file = this._file(id);
    const mtime = NoteStore._mtime(file);
    if (mtime !== null && mtime !== this.mtimes.get(id)) {
      try {
        const n = NoteStore._parse(file);
        if (n && n.id === id) {
          this.notes.set(id, n);
          this.mtimes.set(id, mtime);
        }
      } catch {
        // half-synced: keep working from what we have
      }
    }
    return this.notes.get(id);
  }

  _unlink(id) {
    this.mtimes.delete(id);
    fs.rmSync(this._file(id), { force: true });
    this.onWrite();
  }

  _writeFolders() {
    const tmp = `${this.foldersFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.folders));
    fs.renameSync(tmp, this.foldersFile);
    this.foldersMtime = NoteStore._mtime(this.foldersFile);
    this.onWrite();
  }
}

module.exports = { NoteStore };
