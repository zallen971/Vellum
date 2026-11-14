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
      ...fields,
      createdAt: now,
      updatedAt: now,
    };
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

  emptyTrash() {
    for (const n of [...this.notes.values()]) if (n.trashed) this.remove(n.id);
  }
}

module.exports = { NoteStore };
