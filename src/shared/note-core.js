'use strict';
// Note logic shared by the desktop app and the phone app: searching, editing,
// folders, tags and conflict handling. Where the notes are kept (files on a
// computer, a database on a phone) is supplied by the subclass through
// _write, _unlink, _writeFolders and _fresh.

function newId() {
  return globalThis.crypto.randomUUID();
}

function newRev() {
  const b = new Uint8Array(6);
  globalThis.crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

const COLORS = ['', 'lilac', 'butter', 'mint', 'sky', 'rose'];

class NoteCore {
  static COLORS = COLORS;

  constructor() {
    this.notes = new Map();
    this.folders = [];
    this.conflicts = [];
  }

  /* eslint-disable no-unused-vars */
  _write(note) {}
  _unlink(id) {}
  _writeFolders() {}
  /** The newest stored version of a note (a subclass may re-read it from disk). */
  _fresh(id) {
    return this.notes.get(id) || null;
  }

  /** Conflict copies created since the last call: [{ id, copyId }]. */
  takeConflicts() {
    const out = this.conflicts;
    this.conflicts = [];
    return out;
  }

  static same(a, b) {
    const body = (n) => JSON.stringify([n.title, n.content, n.canvas, n.transcript || [], n.tags || [], !!n.trashed]);
    return body(a) === body(b);
  }

  /**
   * The first lines of a note for its card on the board. `i` is the line's
   * position in the note, so a checklist item can be ticked from the card.
   */
  static preview(content, max = 12) {
    const out = [];
    let text = '';
    let i = 0;
    for (const op of (content && Array.isArray(content.ops) && content.ops) || []) {
      if (typeof op.insert !== 'string') {
        if (op.insert && op.insert.image) text += '[Picture]';
        continue;
      }
      const parts = op.insert.split('\n');
      for (let p = 0; p < parts.length; p++) {
        text += parts[p];
        if (p === parts.length - 1) break;
        const { list = '', header = 0 } = op.attributes || {};
        if (text.trim() || list) out.push({ i, text: text.slice(0, 200), list, header: !!header });
        if (out.length === max) return out;
        text = '';
        i += 1;
      }
    }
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
      preview: NoteCore.preview(n.content),
      thumb: n.thumb || '', // a small picture of a canvas
      color: COLORS.includes(n.color) ? n.color : '',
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
      if (filter === 'canvases' && n.kind !== 'canvas') continue;
      if (filter === 'pinned' && !n.pinned) continue;
      if (filter.startsWith('folder:') && n.folderId !== filter.slice(7)) continue;
      if (filter.startsWith('tag:') && !(n.tags || []).includes(filter.slice(4))) continue;
      if (terms.length) {
        const hay = `${n.title}\n${(n.tags || []).map((t) => `#${t}`).join(' ')}\n${n.text || ''}\n${(n.transcript || [])
          .map((s) => s.text)
          .join(' ')}`.toLowerCase();
        if (!terms.every((t) => hay.includes(t))) continue;
      }
      out.push(NoteCore.meta(n));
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
      id: newId(),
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
    const edits = 'content' in patch || 'title' in patch || 'canvas' in patch;
    if (edits && base !== null && (note.rev || '') !== base) {
      const differs =
        ('content' in patch && JSON.stringify(patch.content) !== JSON.stringify(note.content)) ||
        ('canvas' in patch && JSON.stringify(patch.canvas) !== JSON.stringify(note.canvas)) ||
        ('title' in patch && patch.title !== note.title);
      if (differs) {
        const copy = {
          ...JSON.parse(JSON.stringify(note)),
          id: newId(),
          title: `${note.title || 'Untitled'} (version from another computer)`,
          pinned: false,
          meeting: note.meeting ? { ...note.meeting, hasAudio: false } : note.meeting,
        };
        this.notes.set(copy.id, copy);
        this._write(copy);
        this.conflicts.push({ id, copyId: copy.id });
      }
    }
    for (const k of ['title', 'content', 'text', 'canvas', 'thumb', 'pinned', 'trashed', 'meeting', 'transcript', 'kind', 'props']) {
      if (k in patch) note[k] = patch[k];
    }
    if ('folderId' in patch) note.folderId = this.validFolder(patch.folderId);
    if ('color' in patch) note.color = COLORS.includes(patch.color) ? patch.color : '';
    if ('tags' in patch) note.tags = NoteCore.cleanTags(patch.tags);
    if ('qa' in patch && Array.isArray(patch.qa)) note.qa = patch.qa.slice(-50);
    if (edits) note.rev = newRev();
    // Recolouring is not an edit, nor is a card's new picture: the card stays where it is on the board.
    if (touch && Object.keys(patch).some((k) => k !== 'color' && k !== 'thumb')) note.updatedAt = Date.now();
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
    this._unlink(id);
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

  // ---- links: [[Title of a note]] in a note's text

  /** Titles are compared without case, extra spaces or square brackets. */
  static linkKey(title) {
    return String(title || '').replace(/[[\]\s]+/g, ' ').trim().toLowerCase();
  }

  static linksIn(text) {
    return [...new Set([...String(text || '').matchAll(/\[\[([^[\]]{1,300})\]\]/g)].map((m) => m[1]))];
  }

  /**
   * All notes outside Trash, and every link: { from, name, to }. `to` is null
   * when no note has that title. If several do, the last edited one is meant.
   */
  graph() {
    const live = [...this.notes.values()].filter((n) => !n.trashed).sort((a, b) => a.updatedAt - b.updatedAt);
    const byTitle = new Map(live.map((n) => [NoteCore.linkKey(n.title), n.id]));
    byTitle.delete('');
    const links = [];
    for (const n of this.notes.values()) {
      for (const name of NoteCore.linksIn(n.text)) {
        const to = byTitle.get(NoteCore.linkKey(name)) || null;
        if (to !== n.id) links.push({ from: n.id, name, to });
      }
    }
    return { nodes: live.reverse().map((n) => ({ id: n.id, title: n.title, color: COLORS.includes(n.color) ? n.color : '' })), links };
  }

  /** After note `id` was renamed: points the links in other notes at its new title. */
  renameLinks(id, from, to) {
    const old = NoteCore.linkKey(from);
    const title = String(to || '').replace(/[[\]\s]+/g, ' ').trim();
    if (!old || !title) return;
    // Another note still has the old title, so the links may mean that one.
    if ([...this.notes.values()].some((n) => n.id !== id && !n.trashed && NoteCore.linkKey(n.title) === old)) return;
    const change = (text) => String(text || '').replace(/\[\[([^[\]]{1,300})\]\]/g, (all, name) => (NoteCore.linkKey(name) === old ? `[[${title}]]` : all));
    for (const { id: other, text } of [...this.notes.values()]) {
      if (other === id || change(text) === text) continue;
      const n = this._fresh(other);
      if (!n) continue;
      const patch = { text: change(n.text) };
      if (n.content && Array.isArray(n.content.ops)) {
        patch.content = { ...n.content, ops: n.content.ops.map((op) => (typeof op.insert === 'string' ? { ...op, insert: change(op.insert) } : op)) };
      }
      if (n.canvas) {
        patch.canvas = { ...n.canvas, elements: n.canvas.elements.map((el) => (el.type === 'text' ? { ...el, text: change(el.text), originalText: change(el.originalText) } : el)) };
      }
      this.update(other, patch, { touch: false });
    }
  }

  // ---- folders (a flat list; a note is in at most one folder)

  validFolder(id) {
    return this.folders.some((f) => f.id === id) ? id : null;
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
    const folder = { id: newId(), name: this._folderName(name) };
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

  // ---- used by Google Drive sync

  all() {
    return [...this.notes.values()];
  }

  /** Stores a note exactly as received from another device. */
  importNote(note) {
    (note.transcript || []).forEach((s, i) => {
      if (!s.id) s.id = `s${i}`;
    });
    this.notes.set(note.id, note);
    this._write(note);
  }

  /** Keeps `note` as a separate, clearly named note; returns the copy. */
  addConflictCopy(note, label) {
    const copy = {
      ...JSON.parse(JSON.stringify(note)),
      id: newId(),
      title: `${note.title || 'Untitled'} (${label})`,
      pinned: false,
      meeting: note.meeting ? { ...note.meeting, hasAudio: false } : note.meeting,
    };
    this.notes.set(copy.id, copy);
    this._write(copy);
    return copy;
  }

  setFolders(folders) {
    this.folders = folders.filter((x) => x && x.id && typeof x.name === 'string');
    this._writeFolders();
  }
}

module.exports = { NoteCore, newId, newRev };
