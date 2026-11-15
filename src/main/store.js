'use strict';
// Notes are stored one JSON file per note in <userData>/notes.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class NoteStore {
  constructor(dir) {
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
    this.refresh();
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
    if (original && NoteStore._same(original, n)) {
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

  static _same(a, b) {
    const body = (n) => JSON.stringify([n.title, n.content, n.transcript || [], n.tags || [], !!n.trashed]);
    return body(a) === body(b);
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
  }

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

  /** Conflict copies created since the last call: [{ id, copyId }]. */
  takeConflicts() {
    const out = this.conflicts;
    this.conflicts = [];
    return out;
  }

  static meta(n) {
    return {
      id: n.id,
      title: n.title,
      snippet: (n.text || '').replace(/\s+/g, ' ').trim().slice(0, 140),
      createdAt: n.createdAt,
      updatedAt: n.updatedAt,
      rev: n.rev || '',
      pinned: !!n.pinned,
      trashed: !!n.trashed,
      kind: n.kind,
      folderId: n.folderId || null,
      tags: n.tags || [],
      hasAudio: !!(n.meeting && n.meeting.hasAudio),
      meeting: n.meeting || null,
      hasTranscript: !!(n.transcript && n.transcript.length),
    };
  }

  list({ query = '', filter = 'all' } = {}) {
    const q = query.trim().toLowerCase();
    const terms = q ? q.split(/\s+/) : [];
    const out = [];
    for (const n of this.notes.values()) {
      if (filter === 'trash' ? !n.trashed : n.trashed) continue;
      if (filter === 'meetings' && n.kind !== 'meeting') continue;
      if (filter === 'pinned' && !n.pinned) continue;
      if (filter.startsWith('folder:') && n.folderId !== filter.slice(7)) continue;
      if (filter.startsWith('tag:') && !(n.tags || []).includes(filter.slice(4))) continue;
      if (terms.length) {
        const hay = `${n.title}\n${(n.tags || []).map((t) => `#${t}`).join(' ')}\n${n.text || ''}\n${(n.transcript || [])
          .map((s) => s.text)
          .join(' ')}`.toLowerCase();
        if (!terms.every((t) => hay.includes(t))) continue;
      }
      out.push(NoteStore.meta(n));
    }
    out.sort((a, b) => b.pinned - a.pinned || b.updatedAt - a.updatedAt);
    return out;
  }

  get(id) {
    return this.notes.get(id) || null;
  }

  create(fields = {}) {
    const now = Date.now();
    const note = {
      id: crypto.randomUUID(),
      title: '',
      content: { ops: [{ insert: '\n' }] },
      text: '',
      kind: 'note',
      pinned: false,
      trashed: false,
      transcript: [],
      meeting: null,
      folderId: null,
      tags: [],
      qa: [],
      ...fields,
      createdAt: now,
      updatedAt: now,
    };
    note.folderId = this.validFolder(note.folderId);
    this.notes.set(note.id, note);
    this._write(note);
    return note;
  }

  /**
   * `base` is the revision (`rev`) of the version the editor started from; the
   * revision changes whenever a note's title or body is saved. If the
   * note on disk has moved on since then (edited on another computer) and the
   * two edits differ, the other version is kept as a separate note instead of
   * being overwritten.
   */
  update(id, patch, { touch = true, base = null } = {}) {
    const note = this._fresh(id);
    if (!note) throw new Error('Note not found');
    const edits = 'content' in patch || 'title' in patch;
    if (edits && base !== null && (note.rev || '') !== base) {
      const differs =
        ('content' in patch && JSON.stringify(patch.content) !== JSON.stringify(note.content)) ||
        ('title' in patch && patch.title !== note.title);
      if (differs) {
        const copy = {
          ...JSON.parse(JSON.stringify(note)),
          id: crypto.randomUUID(),
          title: `${note.title || 'Untitled'} (version from another computer)`,
          pinned: false,
          meeting: note.meeting ? { ...note.meeting, hasAudio: false } : note.meeting,
        };
        this.notes.set(copy.id, copy);
        this._write(copy);
        this.conflicts.push({ id, copyId: copy.id });
      }
    }
    for (const k of ['title', 'content', 'text', 'pinned', 'trashed', 'meeting', 'transcript', 'kind']) {
      if (k in patch) note[k] = patch[k];
    }
    if ('folderId' in patch) note.folderId = this.validFolder(patch.folderId);
    if ('tags' in patch) note.tags = NoteStore.cleanTags(patch.tags);
    if ('qa' in patch && Array.isArray(patch.qa)) note.qa = patch.qa.slice(-50);
    if (edits) note.rev = crypto.randomBytes(6).toString('hex');
    if (touch) note.updatedAt = Date.now();
    this._write(note);
    return note;
  }

  appendTranscript(id, segments) {
    const note = this._fresh(id);
    if (!note) return null;
    note.transcript = (note.transcript || []).concat(segments).sort((a, b) => a.start - b.start);
    note.updatedAt = Date.now();
    this._write(note);
    return note;
  }

  removeSegments(id, segmentIds) {
    const note = this._fresh(id);
    if (!note || !segmentIds.length) return;
    note.transcript = (note.transcript || []).filter((s) => !segmentIds.includes(s.id));
    this._write(note);
  }

  /** Changes one transcript line; an empty text removes the line. */
  editSegment(id, segmentId, text) {
    const note = this._fresh(id);
    if (!note) throw new Error('Note not found');
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) note.transcript = note.transcript.filter((s) => s.id !== segmentId);
    else {
      const seg = note.transcript.find((s) => s.id === segmentId);
      if (seg) seg.text = clean;
    }
    note.updatedAt = Date.now();
    this._write(note);
    return note.transcript;
  }

  remove(id) {
    if (!this.notes.has(id)) return;
    this.notes.delete(id);
    this.mtimes.delete(id);
    fs.rmSync(this._file(id), { force: true });
  }

  // ---- tags

  static cleanTags(tags) {
    const out = [];
    for (const t of Array.isArray(tags) ? tags : []) {
      const clean = String(t).replace(/^#+/, '').replace(/[\s,]+/g, '-').toLowerCase().slice(0, 30);
      if (clean && !out.includes(clean)) out.push(clean);
    }
    return out.slice(0, 20);
  }

  listTags() {
    const counts = new Map();
    for (const n of this.notes.values()) {
      if (n.trashed) continue;
      for (const t of n.tags || []) counts.set(t, (counts.get(t) || 0) + 1);
    }
    return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
  }

  // ---- folders (a flat list; a note is in at most one folder)

  validFolder(id) {
    return this.folders.some((f) => f.id === id) ? id : null;
  }

  _writeFolders() {
    const tmp = `${this.foldersFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.folders));
    fs.renameSync(tmp, this.foldersFile);
    this.foldersMtime = NoteStore._mtime(this.foldersFile);
  }

  _folderName(name, exceptId) {
    const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!clean) throw new Error('Enter a folder name.');
    if (this.folders.some((f) => f.id !== exceptId && f.name.toLowerCase() === clean.toLowerCase())) {
      throw new Error(`A folder named "${clean}" already exists.`);
    }
    return clean;
  }

  listFolders() {
    const counts = new Map();
    for (const n of this.notes.values()) {
      if (n.folderId && !n.trashed) counts.set(n.folderId, (counts.get(n.folderId) || 0) + 1);
    }
    return this.folders
      .map((f) => ({ ...f, count: counts.get(f.id) || 0 }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }

  createFolder(name) {
    const folder = { id: crypto.randomUUID(), name: this._folderName(name) };
    this.folders.push(folder);
    this._writeFolders();
    return folder;
  }

  renameFolder(id, name) {
    const folder = this.folders.find((f) => f.id === id);
    if (!folder) throw new Error('Folder not found');
    folder.name = this._folderName(name, id);
    this._writeFolders();
    return folder;
  }

  /** Deletes the folder only; its notes are kept and become unfiled. */
  deleteFolder(id) {
    this.folders = this.folders.filter((f) => f.id !== id);
    this._writeFolders();
    for (const n of this.notes.values()) {
      if (n.folderId === id) {
        n.folderId = null;
        this._write(n);
      }
    }
  }

  /** Deletes everything in Trash; returns the ids removed. */
  emptyTrash() {
    const ids = [...this.notes.values()].filter((n) => n.trashed).map((n) => n.id);
    for (const id of ids) this.remove(id);
    return ids;
  }
}

module.exports = { NoteStore };
