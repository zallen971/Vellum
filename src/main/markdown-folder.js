'use strict';
// Every note as a Markdown file, in <data folder>/Markdown. The files can be
// read, edited, renamed, moved and added with any other app; sync() brings such
// changes into the notes and writes notes changed in Vellum out to their files.
//
// The store's own files stay the exact copy, because Markdown has no notation
// for a drawing, a transcript's timing or some formatting. Each file records
// fingerprints of what Vellum wrote (the "vellum" property), so an edit made in
// another app is told apart from a file that is merely behind, also on a second
// computer sharing the folder.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { NoteCore, newId } = require('../shared/note-core');
const { fmtTime, speakerName } = require('../shared/doc-export');
const { toLines, toDelta, toMarkdown, fromMarkdown, mergeEdit } = require('../shared/markdown');

const ATTACHMENTS = 'attachments';
const MARKER = '<!-- vellum:copy. Everything below is a copy; changes to it are not read back. -->';
const TYPES = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', webp: 'webp' };
const MAX_FILE = 10 * 1024 * 1024;
const UNKNOWN_WAIT = 10 * 60 * 1000;
const ELSEWHERE_WAIT = 60 * 1000;

const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');
const hash = (s) => sha(s).slice(0, 10);
const plain = (lines) => toDelta(lines).ops.map((op) => (typeof op.insert === 'string' ? op.insert : '')).join('').trim();

/** A name every system accepts as a file name. */
function safeName(name) {
  const clean = String(name || '')
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|#^[\]\x00-\x1f\s]+/g, ' ')
    .trim()
    .replace(/^[. ]+/, '')
    .slice(0, 100)
    .replace(/[. ]+$/, '');
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean) ? `_${clean}` : clean;
}

function fingerprint(file) {
  try {
    const st = fs.statSync(file);
    return { key: `${st.mtimeMs}:${st.size}:${st.ino}`, mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return null;
  }
}

// -------------------------------------------------------------- properties

const quoteYaml = (s) => (/^[\p{L}_][\p{L}\p{N}_/-]*$/u.test(s) && !/^(true|false|yes|no|on|off|null)$/i.test(s) ? s : JSON.stringify(s));

function yamlText(raw) {
  const s = raw.trim();
  if (s.startsWith('"')) {
    try {
      return String(JSON.parse(s));
    } catch {
      return s.replace(/^"|"$/g, '');
    }
  }
  return s.startsWith("'") ? s.replace(/^'|'$/g, '').replace(/''/g, "'") : s;
}

/** Splits a file into its properties and text. Properties Vellum does not use are kept as they are. */
function parse(raw) {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const out = { tags: [], color: '', pinned: false, props: '', sign: [] };
  const m = /^---\n(?:([^]*?)\n)?---(?:\n|$)/.exec(text);
  let rest = text;
  if (m) {
    rest = text.slice(m[0].length);
    const groups = [];
    for (const line of (m[1] || '').split('\n')) {
      if (/^[^\s#-][^:]*:(\s|$)/.test(line) || !groups.length) groups.push([line]);
      else groups[groups.length - 1].push(line);
    }
    const other = [];
    for (const group of groups) {
      const [, key, value] = /^([^:]*):?(.*)$/.exec(group[0]);
      const v = yamlText(value);
      if (key === 'id' && /^[a-f0-9-]{36}$/.test(v)) out.id = v;
      else if (key === 'vellum') out.sign = v.split('.');
      else if (key === 'title') out.title = v;
      else if (key === 'pinned' && /^(true|false)$/.test(v)) out.pinned = v === 'true';
      else if (key === 'color' && NoteCore.COLORS.includes(v)) out.color = v;
      else if (key === 'updated') continue;
      else if (key === 'created' && !Number.isNaN(Date.parse(v))) out.created = Date.parse(v);
      else if (key === 'tags') {
        const items = group.length > 1 ? group.slice(1).map((l) => l.replace(/^\s*-\s*/, '')) : value.trim().replace(/^\[|\]$/g, '').split(',');
        out.tags = NoteCore.cleanTags(items.map(yamlText).filter(Boolean));
      } else if (group.join('').trim()) other.push(...group);
    }
    out.props = other.join('\n');
  }
  const cut = `\n${rest}`.search(/\n<!-- vellum:copy/);
  out.tail = cut < 0 ? '' : rest.slice(cut).split('\n').slice(1).join('\n').trim();
  out.body = (cut < 0 ? rest : rest.slice(0, cut).replace(/\n$/, '')).replace(/\n$/, '').replace(/\]\((?:\.\.\/)+attachments\//g, '](attachments/');
  out.bodyHash = hash(out.body);
  out.metaHash = hash(JSON.stringify([out.title === undefined ? null : out.title, out.tags, out.color, out.pinned, out.props]));
  return out;
}

// ------------------------------------------------------------------ folder

class MarkdownFolder {
  /** `quiet`: how long a file must be left alone before it is read, so that nobody is interrupted while typing. */
  constructor(store, { quiet = 10000 } = {}) {
    this.store = store;
    this.root = path.join(store.dir, '..', 'Markdown');
    this.quiet = quiet;
    this.files = new Map(); // path in the folder -> what we read there
    this.written = new Map(); // note id -> { key, rel, file } as of the last write
    this.images = new Map(); // note id -> names of its pictures
    this.mine = new Set(); // pictures written for notes since the app started
    this.known = new Set(); // ids of notes we have seen
    this.unknownSince = new Map();
    this.error = '';
  }

  /** Before the first use: a copy of all notes as they are now. */
  _prepare() {
    if (fs.existsSync(this.root)) return;
    if (this.store.notes.size) {
      const base = path.dirname(this.root);
      const backup = path.join(base, `Backup before Markdown ${new Date().toISOString().slice(0, 10)}`);
      if (!fs.existsSync(backup)) {
        const partial = `${backup}.partial`;
        fs.cpSync(this.store.dir, path.join(partial, 'notes'), { recursive: true });
        if (fs.existsSync(this.store.foldersFile)) fs.copyFileSync(this.store.foldersFile, path.join(partial, 'folders.json'));
        fs.renameSync(partial, backup);
      }
    }
    fs.mkdirSync(this.root, { recursive: true });
  }

  /**
   * Returns { changed, pending }: whether notes changed, and whether something
   * was left for later because a file is still being edited.
   */
  sync({ quiet = this.quiet } = {}) {
    this.changed = false;
    this.pending = false;
    this.error = '';
    if (!fs.existsSync(this.store.dir)) return { changed: false, pending: false }; // an unplugged drive
    this._prepare();
    this._scan();
    this.now = Date.now();
    this.quietNow = quiet;
    this.owner = new Map(); // path -> note id
    this.stale = [];
    this._read();
    this._write();
    this._tidy();
    for (const id of this.store.notes.keys()) this.known.add(id);
    return { changed: this.changed, pending: this.pending };
  }

  _try(what, fn) {
    try {
      return fn();
    } catch (err) {
      this.error = `${what}: ${err.message}`;
      return undefined;
    }
  }

  _scan() {
    const found = new Map();
    const walk = (dir, depth) => {
      for (const entry of fs.readdirSync(path.join(this.root, dir), { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const rel = dir ? `${dir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (depth < 8 && rel.toLowerCase() !== ATTACHMENTS) this._try(rel, () => walk(rel, depth + 1));
        } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
          const file = fingerprint(path.join(this.root, rel));
          if (!file || file.size > MAX_FILE) continue;
          const before = this.files.get(rel);
          if (before && before.file.key === file.key) found.set(rel, before);
          else this._try(rel, () => found.set(rel, { ...parse(fs.readFileSync(path.join(this.root, rel), 'utf8')), rel, file }));
        }
      }
    };
    walk('', 0);
    this.files = found;
  }

  _pathHash(rel) {
    return hash(rel.normalize('NFC'));
  }

  _pristine(f) {
    return f.sign[0] === f.bodyHash && f.sign[1] === f.metaHash && f.sign[2] === this._pathHash(f.rel);
  }

  _isQuiet(f) {
    // Either way: a network drive's clock may be ahead of ours.
    if (Math.abs(this.now - Math.floor(f.file.mtimeMs)) >= this.quietNow) return true;
    this.pending = true;
    return false;
  }

  // ---- from the files into the notes

  _read() {
    const { store } = this;
    const byNote = new Map();
    for (const f of this.files.values()) {
      if (!f.id || !store.notes.has(f.id)) this._try(f.rel, () => this._readUnknown(f));
      else byNote.set(f.id, [...(byNote.get(f.id) || []), f]);
    }
    const renamed = [];
    for (const [id, group] of byNote) {
      // Of several files for one note, the one Vellum wrote is the note's; the rest are copies somebody made.
      const last = (this.written.get(id) || {}).rel;
      const rank = (f) => (this._pristine(f) ? 2 : 0) + (f.rel === last ? 1 : 0);
      const [main, ...others] = group.sort((a, b) => rank(b) - rank(a) || (a.rel < b.rel ? -1 : 1));
      this.owner.set(main.rel, id);
      this.unknownSince.delete(main.rel);
      if (!this._pristine(main) && !main.read) {
        if (this._isQuiet(main)) {
          this._try(main.rel, () => {
            this._readEdit(main, store.notes.get(id), renamed);
            main.read = true;
          });
        }
      }
      for (const f of others) {
        if (this._pristine(f)) this.stale.push(f); // left behind when the note was renamed
        else if (this._isQuiet(f)) this._try(f.rel, () => this._adopt(f));
      }
    }
    for (const [id, from, to] of renamed) store.renameLinks(id, from, to);
  }

  _readUnknown(f) {
    if (f.id && this._pristine(f)) {
      if (this.known.has(f.id)) {
        this.stale.push(f); // the note was deleted
        return;
      }
      // Its note may still be on the way from another computer. If not, this is a restored file.
      const since = this.unknownSince.get(f.rel) || this.now;
      this.unknownSince.set(f.rel, since);
      if (this.now - since < UNKNOWN_WAIT) return;
      this.unknownSince.delete(f.rel);
    }
    if (this._isQuiet(f)) this._adopt(f);
  }

  /** Brings an edited file's changes into its note. */
  _readEdit(f, note, renamed) {
    const now = this._render(note, '').parsed;
    const [body, meta, where] = f.sign;
    const patch = {};
    if (f.bodyHash !== body && f.bodyHash !== now.bodyHash) {
      if (now.bodyHash === body && note.kind !== 'canvas') {
        const lines = mergeEdit(toLines(note.content), now.body, f.body);
        patch.content = toDelta(this._loadImages(lines, f.rel));
        patch.text = plain(lines);
      } else {
        // Changed in Vellum too (or a canvas, which has no text of its own): keep both.
        this._adopt({ ...f, tail: '' }, `${note.title || 'Untitled'} (edited in another app)`, note.folderId);
      }
    }
    if (f.metaHash !== meta && now.metaHash === meta) {
      if (f.title !== undefined && f.title !== now.title) patch.title = f.title;
      for (const k of ['tags', 'color', 'pinned', 'props']) if (JSON.stringify(f[k]) !== JSON.stringify(now[k])) patch[k] = f[k];
    }
    if (where && where !== this._pathHash(f.rel)) {
      const name = path.posix.basename(f.rel).slice(0, -3);
      if (patch.title === undefined && !this._names(note).includes(name.normalize('NFC'))) patch.title = name;
      const dir = this._dirIn(f.rel);
      if (dir !== this._dirOf(note)) patch.folderId = this._folderFor(dir);
    }
    if (!Object.keys(patch).length) return;
    const from = note.title;
    this.store.update(note.id, patch);
    if (patch.title !== undefined && patch.title !== from) renamed.push([note.id, from, patch.title]);
    this.changed = true;
  }

  /** Makes a new note from a file. */
  _adopt(f, title, folderId) {
    const { store } = this;
    const text = f.tail ? `${f.body}\n\n${f.tail}` : f.body;
    const lines = this._loadImages(fromMarkdown(text), f.rel);
    // The id follows from the file, so two computers sharing the folder make the same note of it.
    const h = sha(`${f.rel}\n${f.id || ''}\n${f.metaHash}\n${text}`);
    let id = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
    const before = store.notes.get(id);
    const hasFile = [...this.files.values()].some((x) => x.id === id) || [...this.owner.values()].includes(id);
    if (before && (before.trashed || before.text !== plain(lines) || (hasFile && !title))) id = newId();
    if (!store.notes.has(id)) {
      const note = store.create({
        id,
        title: title || (f.title !== undefined && (!f.id || f.sign[2] === this._pathHash(f.rel)) ? f.title : path.posix.basename(f.rel).slice(0, -3)),
        content: toDelta(lines),
        text: plain(lines),
        folderId: title ? folderId : this._folderFor(this._dirIn(f.rel)),
        tags: f.tags,
        color: f.color,
        pinned: title ? false : f.pinned,
        props: f.props,
      });
      note.createdAt = f.created || Math.min(note.createdAt, Math.floor(f.file.mtimeMs));
      note.updatedAt = Math.min(note.updatedAt, Math.floor(f.file.mtimeMs));
      store._write(note);
      this.changed = true;
    }
    if (!title) {
      this.owner.set(f.rel, id);
      f.read = true;
    }
  }

  /** Puts pictures the text refers to into the note. Anything else stays as the text it was. */
  _loadImages(lines, rel) {
    return lines.map((line) => ({
      ...line,
      ops: line.ops.map((op) => {
        const src = op.insert && op.insert.image;
        if (typeof src !== 'string' || src.startsWith('data:')) return op;
        return { insert: this._imageData(src, rel) || `![${op.alt || ''}](${src})` };
      }),
    }));
  }

  _imageData(src, rel) {
    const type = TYPES[path.extname(src).slice(1).toLowerCase()];
    if (!type || /^[a-z][a-z\d+.-]*:/i.test(src)) return null;
    try {
      const address = decodeURIComponent(src);
      const file = path.resolve(this.root, address.startsWith(`${ATTACHMENTS}/`) ? '.' : path.posix.dirname(rel), address);
      // Only from this folder: a file from elsewhere must not pull in, say, private pictures.
      const real = fs.realpathSync(file);
      if (!real.startsWith(fs.realpathSync(this.root) + path.sep) || fs.statSync(real).size > MAX_FILE) return null;
      return { image: `data:image/${type};base64,${fs.readFileSync(real).toString('base64')}` };
    } catch {
      return null;
    }
  }

  // ---- folders and names

  _dirName(folder) {
    const name = safeName(folder.name) || 'Folder';
    return name.toLowerCase() === ATTACHMENTS ? `${name} folder` : name;
  }

  _dirOf(note) {
    const folder = this.store.folders.find((f) => f.id === note.folderId);
    return folder ? this._dirName(folder) : '';
  }

  /** Vellum's folders have no folders inside them, so only the outermost counts. */
  _dirIn(rel) {
    return rel.includes('/') ? rel.split('/')[0].normalize('NFC') : '';
  }

  _folderFor(dir) {
    if (!dir) return null;
    const same = (f) => this._dirName(f).toLowerCase() === dir.toLowerCase();
    const folder = this.store.folders.find(same) || this.store.createFolder(dir);
    this.changed = true;
    return folder.id;
  }

  /** The file names a note may have; the second is for when another note has the first. */
  _names(note) {
    const name = safeName(note.title) || 'Untitled';
    return [name, `${name} ${note.id.slice(0, 6)}`];
  }

  // ---- from the notes into the files

  _render(note, rel) {
    const images = new Map();
    const up = rel.includes('/') ? '../' : '';
    const image = (url) => {
      const m = /^data:image\/(png|jpeg|gif|webp);base64,/.exec(url);
      if (!m) return url;
      const name = `${sha(url).slice(0, 16)}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
      images.set(name, url.slice(m[0].length));
      return `${up}${ATTACHMENTS}/${name}`;
    };
    const canvas = note.kind === 'canvas';
    const head = [`id: ${note.id}`];
    if (note.title !== (safeName(note.title) || 'Untitled')) head.push(`title: ${JSON.stringify(note.title || '')}`);
    head.push(`created: ${new Date(note.createdAt).toISOString()}`, `updated: ${new Date(note.updatedAt).toISOString()}`);
    if (note.tags && note.tags.length) head.push(`tags: [${note.tags.map(quoteYaml).join(', ')}]`);
    if (note.color) head.push(`color: ${note.color}`);
    if (note.pinned) head.push('pinned: true');
    if (note.props) head.push(note.props);
    const body = canvas ? '' : toMarkdown(toLines(note.content), image);

    const copy = [];
    if (canvas) {
      copy.push('This is a canvas. Edit it in Vellum.');
      if (note.thumb) copy.push(`![](${image(note.thumb)})`);
      if (note.text) copy.push(toMarkdown(toLines({ ops: [{ insert: `${note.text}\n` }] })));
    }
    const { startedAt, source, attendees } = note.meeting || {};
    if (startedAt) {
      const d = new Date(startedAt);
      const two = (n) => String(n).padStart(2, '0');
      copy.push(`${source || 'Meeting'}, ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`);
      if (attendees && attendees.length) copy.push(`Attendees: ${attendees.join(', ')}`);
    }
    if (note.transcript && note.transcript.length) {
      copy.push('## Transcript');
      for (const s of note.transcript) copy.push(`[${fmtTime(s.start)}] ${speakerName(s) ? `${speakerName(s)}: ` : ''}${s.text}`);
    }
    const rest = `${body}\n${copy.length ? `\n${MARKER}\n\n${copy.join('\n\n')}\n` : ''}`;
    const parsed = parse(`---\n${head.join('\n')}\n---\n${rest}`);
    const sign = `vellum: ${parsed.bodyHash}.${parsed.metaHash}.${this._pathHash(rel)}`;
    return { text: `---\n${head.join('\n')}\n${sign}\n---\n${rest}`, parsed, images };
  }

  _write() {
    const taken = new Map([...this.files.keys()].map((rel) => [rel.toLowerCase(), rel]));
    const current = new Map([...this.owner].map(([rel, id]) => [id, rel]));
    for (const note of this.store.all()) {
      const rel = current.get(note.id);
      const f = rel && this.files.get(rel);
      if (f && !f.read && !this._pristine(f)) continue; // never write over an edit that was not read
      if (note.trashed) {
        if (f) this.stale.push(f);
        this.written.delete(note.id);
        this.images.delete(note.id);
        continue;
      }
      const dir = this._dirOf(note);
      const key = `${this.store.mtimes.get(note.id)}|${dir}`;
      const before = this.written.get(note.id);
      if (before && f && before.key === key && before.rel === rel && before.file === f.file.key) continue;
      // The computer that changed the note writes its file; step in only if that does not arrive.
      if (this.now - (this.store.elsewhere.get(note.id) || 0) < ELSEWHERE_WAIT) {
        this.pending = true;
        continue;
      }
      this._try(note.title || 'Untitled', () => this._writeNote(note, f, dir, key, taken));
    }
  }

  _writeNote(note, f, dir, key, taken) {
    const at = (name) => (dir ? `${dir}/${name}.md` : `${name}.md`);
    const options = this._names(note).map(at);
    const full = (rel) => path.join(this.root, rel);
    let rel = f && options.find((o) => o === f.rel.normalize('NFC')) ? f.rel : null;
    if (!rel) {
      const free = (o) => {
        const user = taken.get(o.toLowerCase());
        return f && user === f.rel ? true : !user && !fs.existsSync(full(o));
      };
      rel = options.find(free);
      if (!rel) throw new Error('Another file has this name.');
    }
    const { text, images } = this._render(note, rel);
    for (const [name, data] of images) {
      const file = path.join(this.root, ATTACHMENTS, name);
      this.mine.add(name);
      if (fs.existsSync(file)) continue;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      this._save(file, Buffer.from(data, 'base64'));
    }
    fs.mkdirSync(path.dirname(full(rel)), { recursive: true });
    if (f) {
      const now = fingerprint(full(f.rel));
      if (!now || now.key !== f.file.key) {
        this.pending = true; // changed since we read it: look again first
        return;
      }
      if (rel !== f.rel) {
        fs.renameSync(full(f.rel), full(rel));
        taken.delete(f.rel.toLowerCase());
        this.files.delete(f.rel);
        this._dropEmpty(f.rel);
      }
    }
    if (!f || rel !== f.rel || fs.readFileSync(full(rel), 'utf8') !== text) this._save(full(rel), text);
    const file = fingerprint(full(rel));
    taken.set(rel.toLowerCase(), rel);
    this.files.set(rel, { ...parse(text), rel, file });
    this.images.set(note.id, new Set(images.keys()));
    this.written.set(note.id, { key, rel, file: file.key });
  }

  _save(file, data) {
    const tmp = path.join(path.dirname(file), `.${sha(file).slice(0, 12)}.tmp`);
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  }

  /** Removes what Vellum wrote for notes that are gone. Never a file somebody has edited. */
  _tidy() {
    for (const f of this.stale) {
      const file = path.join(this.root, f.rel);
      const now = fingerprint(file);
      if (!(f.read || this._pristine(f)) || !now || now.key !== f.file.key) continue;
      this._try(f.rel, () => fs.rmSync(file));
      this.files.delete(f.rel);
      this._dropEmpty(f.rel);
    }
    if (this.pending) return;
    for (const id of this.images.keys()) if (!this.store.notes.has(id)) this.images.delete(id);
    const used = new Set([...this.images.values()].flatMap((names) => [...names]));
    for (const name of this.mine) {
      if (used.has(name)) continue;
      this._try(name, () => fs.rmSync(path.join(this.root, ATTACHMENTS, name), { force: true }));
      this.mine.delete(name);
    }
  }

  _dropEmpty(rel) {
    try {
      if (rel.includes('/')) fs.rmdirSync(path.join(this.root, path.posix.dirname(rel))); // fails unless empty
    } catch {
      // still in use
    }
  }
}

module.exports = { MarkdownFolder, parse, safeName };
