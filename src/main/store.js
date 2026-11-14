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

  /** Reads everything from disk (also used to pick up changes synced from another computer). */
  load() {
    const dir = this.dir;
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
        if (n && n.id) {
          (n.transcript || []).forEach((s, i) => {
            if (!s.id) s.id = `s${i}`; // transcripts saved by version 1.0
          });
          this.notes.set(n.id, n);
        }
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

  update(id, patch, { touch = true } = {}) {
    const note = this.notes.get(id);
    if (!note) throw new Error('Note not found');
    for (const k of ['title', 'content', 'text', 'pinned', 'trashed', 'meeting', 'transcript', 'kind']) {
      if (k in patch) note[k] = patch[k];
    }
    if ('folderId' in patch) note.folderId = this.validFolder(patch.folderId);
    if ('tags' in patch) note.tags = NoteStore.cleanTags(patch.tags);
    if ('qa' in patch && Array.isArray(patch.qa)) note.qa = patch.qa.slice(-50);
    if (touch) note.updatedAt = Date.now();
    this._write(note);
    return note;
  }

  appendTranscript(id, segments) {
    const note = this.notes.get(id);
    if (!note) return null;
    note.transcript = (note.transcript || []).concat(segments).sort((a, b) => a.start - b.start);
    note.updatedAt = Date.now();
    this._write(note);
    return note;
  }

  removeSegments(id, segmentIds) {
    const note = this.notes.get(id);
    if (!note || !segmentIds.length) return;
    note.transcript = (note.transcript || []).filter((s) => !segmentIds.includes(s.id));
    this._write(note);
  }

  /** Changes one transcript line; an empty text removes the line. */
  editSegment(id, segmentId, text) {
    const note = this.notes.get(id);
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
