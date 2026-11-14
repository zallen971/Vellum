'use strict';
// Notes are stored one JSON file per note in <userData>/notes.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class NoteStore {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.notes = new Map();
    this.foldersFile = path.join(dir, '..', 'folders.json');
    this.folders = [];
    try {
      const f = JSON.parse(fs.readFileSync(this.foldersFile, 'utf8'));
      if (Array.isArray(f)) this.folders = f.filter((x) => x && x.id && typeof x.name === 'string');
    } catch {
      // no folders yet
    }
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const n = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        if (n && n.id) this.notes.set(n.id, n);
      } catch {
        // An unreadable file is left on disk untouched and skipped.
      }
    }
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
  }

  static meta(n) {
    return {
      id: n.id,
      title: n.title,
      snippet: (n.text || '').replace(/\s+/g, ' ').trim().slice(0, 140),
      createdAt: n.createdAt,
      updatedAt: n.updatedAt,
      pinned: !!n.pinned,
      trashed: !!n.trashed,
      kind: n.kind,
      folderId: n.folderId || null,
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
      if (terms.length) {
        const hay = `${n.title}\n${n.text || ''}\n${(n.transcript || [])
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
      ...fields,
      createdAt: now,
      updatedAt: now,
    };
    note.folderId = this.validFolder(note.folderId);
    this.notes.set(note.id, note);
    this._write(note);
    return note;
  }

  update(id, patch, { touch = true } = {}) {
    const note = this.notes.get(id);
    if (!note) throw new Error('Note not found');
    for (const k of ['title', 'content', 'text', 'pinned', 'trashed', 'meeting', 'transcript', 'kind']) {
      if (k in patch) note[k] = patch[k];
    }
    if ('folderId' in patch) note.folderId = this.validFolder(patch.folderId);
    if (touch) note.updatedAt = Date.now();
    this._write(note);
    return note;
  }

  appendTranscript(id, segments) {
    const note = this.notes.get(id);
    if (!note) return null;
    note.transcript = (note.transcript || []).concat(segments);
    note.updatedAt = Date.now();
    this._write(note);
    return note;
  }

  remove(id) {
    if (!this.notes.has(id)) return;
    this.notes.delete(id);
    fs.rmSync(this._file(id), { force: true });
  }

  // ---- folders (a flat list; a note is in at most one folder)

  validFolder(id) {
    return this.folders.some((f) => f.id === id) ? id : null;
  }

  _writeFolders() {
    const tmp = `${this.foldersFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.folders));
    fs.renameSync(tmp, this.foldersFile);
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

  emptyTrash() {
    for (const n of [...this.notes.values()]) if (n.trashed) this.remove(n.id);
  }
}

module.exports = { NoteStore };
