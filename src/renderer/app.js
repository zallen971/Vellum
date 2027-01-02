import { Recorder } from './recorder.js';
import { drawGraph } from './graph.js';
import { noteToMarkdown, noteToText, transcriptToText, setChecked, formatTime, summaryToDelta, speakerName } from './delta-md.js';

// On phones the back end starts asynchronously; the desktop provides it at once.
await (window.apiReady || Promise.resolve());
const api = window.api;
const $ = (id) => document.getElementById(id);

// On a narrow phone screen one pane is shown at a time: 'menu', 'list' or
// 'editor'. Wider screens (an unfolded foldable, a tablet) show several panes
// side by side; mobile.css decides from the window width. The current pane is
// remembered either way, so folding the device shows what was being worked on.
const isMobile = document.body.classList.contains('mobile');
const wide = window.matchMedia('(min-width: 600px)');
let contentPane = 'list';
// A phone has no room for the icon rail; its buttons go in the menu.
if (isMobile) {
  $('filters').before($('btn-record'));
  $('filters').append($('btn-canvases'), $('btn-trash'));
  $('filters').after($('btn-graph'));
  $('sidebar').append($('btn-settings'));
}
function setPane(name) {
  if (!isMobile) return;
  if (name !== 'menu') contentPane = name;
  document.body.dataset.pane = name;
  afterLayoutChange();
}
let afterLayoutChange = () => {};

// Notes are shown as a board of cards, or as a compact list. On a computer the
// board gives its place to a note while one is open; the list stays beside it.
let layout = 'board';
try {
  if (localStorage.getItem('layout') === 'list') layout = 'list';
} catch { /* storage unavailable: start with the board */ }
const fullBoard = () => layout === 'board' && !isMobile;
const closeMenu = () => setPane(contentPane);

const state = {
  filter: 'all',
  query: '',
  notes: [],
  folders: [],
  tags: [],
  note: null, // full note open in the editor
  dirty: false,
  saveTimer: null,
  settings: null,
  rec: { active: false, starting: false, noteId: null, startedAt: 0, recorder: null, timer: null },
  meeting: { zoomMeeting: false, zoomRunning: false, teamsRunning: false },
  loading: false, // true while the editor is being filled programmatically
};

// ------------------------------------------------------------------ helpers

function toast(message, { error = false, ms = 4500, action = null } = {}) {
  const el = document.createElement('div');
  el.className = `toast${error ? ' error' : ''}`;
  el.textContent = message;
  if (action) {
    const btn = document.createElement('button');
    btn.textContent = action.label;
    btn.onclick = () => {
      el.remove();
      action.run();
    };
    el.appendChild(btn);
  }
  $('toasts').appendChild(el);
  if ($('toasts').childElementCount > 3) $('toasts').firstElementChild.remove(); // never a pile over the note
  setTimeout(() => el.remove(), ms);
}

function errorText(err) {
  return String((err && err.message) || err)
    .replace(/^Error invoking remote method '[^']+': /, '')
    .replace(/^Error: /, '')
    .replace(/^[A-Z_]+: /, '');
}

function hasCode(err, code) {
  return String((err && err.message) || '').includes(`${code}:`);
}

function relativeDate(ts) {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const days = (now - d) / 86400000;
  if (days < 7) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}

// ------------------------------------------------------------------- editor

const quill = new window.Quill('#editor', {
  theme: 'snow',
  placeholder: 'Start writing…',
  modules: {
    toolbar: { handlers: { notelink: startLink }, container: [
      [{ header: [1, 2, 3, false] }],
      ['bold', 'italic', 'underline', 'strike'],
      [{ list: 'ordered' }, { list: 'bullet' }, { list: 'check' }],
      ['blockquote', 'code-block', 'link', 'notelink', 'image'],
      ['clean'],
    ] },
  },
});

// Pictures are stored inside the note, so large ones are scaled down first.
async function shrinkImage(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const png = file.type === 'image/png' && file.size < 400000;
  return canvas.toDataURL(png ? 'image/png' : 'image/jpeg', 0.85);
}

async function insertImages(files, index) {
  let at = index;
  for (const file of files) {
    if (!/^image\/(png|jpeg|gif|webp|bmp)$/.test(file.type)) continue;
    try {
      quill.insertEmbed(at, 'image', await shrinkImage(file), 'user');
      at += 1;
    } catch {
      toast('That picture could not be added.', { error: true });
    }
  }
  quill.setSelection(at, 0);
}

quill.getModule('toolbar').addHandler('image', () => {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/png,image/jpeg,image/gif,image/webp';
  input.multiple = true;
  input.onchange = () => {
    const range = quill.getSelection(true);
    insertImages([...input.files], range ? range.index : quill.getLength());
  };
  input.click();
});
// Pasted and dropped pictures go through the same scaling.
quill.getModule('uploader').options.handler = (range, files) => insertImages(files, range.index);

quill.on('text-change', () => {
  if (!state.loading) markDirty();
});
$('title').addEventListener('input', markDirty);
$('title').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    focusBody();
  }
});

function markDirty() {
  if (!state.note || state.note.trashed) return;
  state.dirty = true;
  keepTab(state.note.id, $('title').value);
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(save, 500);
}

// One save at a time: a second one started early would carry an outdated
// version and be mistaken for a clash with another computer.
let saving = null;
async function save() {
  clearTimeout(state.saveTimer);
  while (saving) await saving;
  if (!state.dirty || !state.note) return;
  saving = saveNow();
  await saving;
}

async function saveNow() {
  state.dirty = false;
  const id = state.note.id;
  const drawing = canvas;
  const patch = { title: $('title').value.trim() };
  if (drawing) {
    patch.canvas = drawing.scene();
    // The words also go where a text note keeps its text, for search and for older versions of the app.
    patch.text = drawing.text().trim();
    patch.content = { ops: [{ insert: `${patch.text}\n` }] };
  } else if (state.note.kind !== 'canvas') {
    patch.content = quill.getContents();
    patch.text = quill.getText().trim();
  }
  const note = state.note;
  Object.assign(note, patch);
  try {
    // The version this edit started from lets the app notice a clash with another computer.
    const meta = await api.notes.update(id, patch, note.rev || '');
    note.rev = meta.rev;
    note.updatedAt = meta.updatedAt;
    renderMeta();
    if (meta.conflictCopyId) {
      toast('This note was also changed on another computer. That version was kept as a separate note.', { ms: 9000 });
    }
    // Drawn after the save, so closing the app never waits for the picture.
    if (drawing) await api.notes.update(id, { thumb: await drawing.thumb() }).catch(() => {});
    await refreshList();
    refreshLinks().catch(() => {}); // not awaited: leaving the note should not wait for it
  } catch (err) {
    state.dirty = true;
    toast(`Could not save the note: ${errorText(err)}`, { error: true });
  } finally {
    saving = null;
  }
}

// -------------------------------------------------------------------- links

// [[Title]] in a note's text links to the note with that title. The text is
// left as typed; the browser only colors it, where it supports that.
const highlights = window.Highlight && CSS.highlights
  ? { notelink: new Highlight(), missinglink: new Highlight() }
  : null;
if (highlights) for (const [name, h] of Object.entries(highlights)) CSS.highlights.set(name, h);
let links = []; // the open note's links: { name, to }
let linkRanges = []; // where they are on screen: { name, range }

/** The editor's text with one character per picture, so positions match the editor's. */
const editorText = () => quill.getContents().ops.map((op) => (typeof op.insert === 'string' ? op.insert : '\uFFFC')).join('');

function markLinks() {
  linkRanges = [];
  if (!state.note || state.note.kind === 'canvas') return;
  for (const m of editorText().matchAll(/\[\[([^[\]\n]{1,300})\]\]/g)) {
    const [start, a] = quill.getLeaf(m.index + 1);
    const [end, b] = quill.getLeaf(m.index + m[0].length);
    if (!start || !end || start.domNode.nodeType !== 3 || end.domNode.nodeType !== 3) continue;
    const range = new Range();
    range.setStart(start.domNode, Math.max(0, a - 1));
    range.setEnd(end.domNode, b);
    linkRanges.push({ name: m[1], range });
  }
  if (!highlights) return;
  highlights.notelink.clear();
  highlights.missinglink.clear();
  for (const { name, range } of linkRanges) {
    const known = links.find((l) => l.name === name);
    highlights[known && !known.to ? 'missinglink' : 'notelink'].add(range);
  }
}

async function refreshLinks() {
  const note = state.note;
  if (!note) return;
  const graph = await api.notes.graph();
  if (state.note !== note) return;
  const titles = new Map(graph.nodes.map((n) => [n.id, n.title || 'Untitled']));
  links = graph.links.filter((l) => l.from === note.id);
  const from = [...new Set(graph.links.filter((l) => l.to === note.id && titles.has(l.from)).map((l) => l.from))];
  const row = $('link-row');
  row.textContent = '';
  const group = (label, ids) => {
    if (!ids.length) return;
    const head = document.createElement('span');
    head.className = 'head muted small';
    head.textContent = label;
    row.appendChild(head);
    for (const id of ids) {
      const chip = document.createElement('button');
      chip.className = 'chip';
      chip.textContent = titles.get(id);
      chip.onclick = () => openNote(id);
      row.appendChild(chip);
    }
  };
  group('Links to', [...new Set(links.filter((l) => l.to).map((l) => l.to))]);
  group('Linked from', from);
  // Said only in the side panel; above the text it would be in the way.
  row.classList.toggle('none', !row.childNodes.length);
  if (!row.childNodes.length) row.textContent = note.kind === 'canvas' ? 'No linked notes yet.' : 'No linked notes yet. Type [[ to link to one.';
  markLinks();
}

/** When the open note has a new title, links to it in other notes follow. */
async function relink() {
  const note = state.note;
  const from = state.linkTitle;
  if (!note || !note.title || note.title === from) return;
  state.linkTitle = note.title;
  await api.notes.renameLinks(note.id, from, note.title);
}
$('title').addEventListener('change', async () => {
  await save();
  await relink();
  await refreshList();
});

function linkAt(e) {
  return linkRanges.find(({ range }) => [...range.getClientRects()].some((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom));
}
quill.root.addEventListener('mousemove', (e) => { quill.root.style.cursor = linkAt(e) ? 'pointer' : ''; });
quill.root.addEventListener('click', async (e) => {
  const hit = linkAt(e);
  if (!hit || !getSelection().isCollapsed) return; // selecting text is not a click on the link
  await save();
  await refreshLinks();
  const link = links.find((l) => l.name === hit.name);
  if (link && link.to) openNote(link.to);
  else if (link) toast(`There is no note named "${hit.name}".`, { ms: 7000, action: { label: 'Create it', run: () => newNote({ title: hit.name }) } });
});

// Typing [[ offers the notes to link to.
let linkMenu = null; // { start, items, at }
function closeLinkMenu() {
  linkMenu = null;
  $('link-menu').hidden = true;
}

async function offerLinks() {
  const range = quill.getSelection();
  const typed = range && !range.length && /\[\[([^[\]\n]{0,80})$/.exec(editorText().slice(0, range.index));
  if (!typed) return closeLinkMenu();
  const { nodes } = await api.notes.graph();
  const now = quill.getSelection();
  if (!now || now.index !== range.index) return; // typing went on meanwhile
  const query = typed[1].trim().toLowerCase();
  const starts = (n) => n.title.toLowerCase().startsWith(query);
  const items = nodes
    .filter((n) => n.title && n.id !== state.note.id && n.title.toLowerCase().includes(query))
    .sort((a, b) => starts(b) - starts(a))
    .slice(0, 8);
  if (!items.length) return closeLinkMenu();
  linkMenu = { start: range.index - typed[1].length, length: typed[1].length, items, at: 0 };
  renderLinkMenu();
}

function renderLinkMenu() {
  const menu = $('link-menu');
  menu.replaceChildren(...linkMenu.items.map((n, i) => {
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(i === linkMenu.at));
    li.textContent = n.title;
    // Not "click": the editor must keep its cursor.
    li.onpointerdown = (e) => {
      e.preventDefault();
      pickLink(n);
    };
    return li;
  }));
  menu.hidden = false;
  const spot = quill.getBounds(linkMenu.start);
  const wrap = $('editor-wrap').getBoundingClientRect();
  const box = quill.container.getBoundingClientRect();
  const below = box.top - wrap.top + spot.bottom + 4;
  menu.style.left = `${Math.max(8, Math.min(spot.left, wrap.width - menu.offsetWidth - 8))}px`;
  menu.style.top = `${below + menu.offsetHeight > wrap.height ? Math.max(0, below - menu.offsetHeight - spot.height - 8) : below}px`;
}

function pickLink(n) {
  const { start, length } = linkMenu;
  const title = n.title.replace(/[[\]\s]+/g, ' ').trim();
  const closed = editorText().startsWith(']]', start + length);
  closeLinkMenu();
  quill.deleteText(start, length, 'user');
  quill.insertText(start, closed ? title : `${title}]]`, 'user');
  quill.setSelection(start + title.length + 2, 0, 'user');
}

/** The toolbar's [[ ]] button; on phones the brackets are hard to reach on the keyboard. */
function startLink() {
  const range = quill.getSelection(true);
  quill.insertText(range.index, '[[', 'user');
  quill.setSelection(range.index + 2, 0, 'user');
  offerLinks();
}
Object.assign(document.querySelector('.ql-notelink'), { textContent: '[[ ]]', title: 'Link to a note' });
document.querySelector('.ql-notelink').setAttribute('aria-label', 'Link to a note');

quill.on('text-change', (delta, old, source) => {
  if (!state.loading) markLinks();
  if (source === 'user') offerLinks();
});
quill.on('selection-change', () => linkMenu && offerLinks());
// Before the editor sees the key, so Enter picks a note instead of starting a new line.
$('editor-wrap').addEventListener('keydown', (e) => {
  if (!linkMenu || e.isComposing) return;
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (step) {
    linkMenu.at = (linkMenu.at + step + linkMenu.items.length) % linkMenu.items.length;
    renderLinkMenu();
  } else if (e.key === 'Enter' || e.key === 'Tab') pickLink(linkMenu.items[linkMenu.at]);
  else if (e.key === 'Escape') closeLinkMenu();
  else return;
  e.preventDefault();
  e.stopPropagation();
}, true);

$('btn-graph').addEventListener('click', async () => {
  await save();
  const graph = await api.notes.graph();
  $('graph').showModal();
  const linked = graph.links.some((l) => l.to);
  $('graph-hint').textContent = linked ? '' : 'No notes are linked yet. Type [[ in a note to link it to another one.';
  drawGraph($('graph-svg'), graph, {
    current: state.note && state.note.id,
    onOpen: (id) => {
      $('graph').close();
      if (isOpen(id)) setPane('editor');
      else openNote(id);
    },
  });
});

// ------------------------------------------------------------------- canvas

// The drawing surface is large, so it is loaded when the first canvas is opened.
let canvas = null; // the open canvas, once it is on screen
let canvasShown = Promise.resolve();
let canvasModule = null;

function loadCanvas() {
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = 'vendor/canvas/canvas.css';
  const styled = new Promise((resolve, reject) => {
    css.onload = resolve;
    css.onerror = () => reject(new Error('files are missing'));
  });
  document.head.appendChild(css);
  return Promise.all([import('./vendor/canvas/canvas.js'), styled]).then(([module]) => module);
}

async function showCanvas(note) {
  if (canvas) canvas.destroy();
  canvas = null;
  const isCanvas = !!note && note.kind === 'canvas';
  $('editor-wrap').hidden = isCanvas;
  $('canvas').hidden = !isCanvas;
  $('share-png').hidden = !isCanvas;
  if (!isCanvas) return;
  try {
    canvasModule = canvasModule || loadCanvas();
    const { mountCanvas } = await canvasModule;
    const opened = await mountCanvas($('canvas'), { scene: note.canvas, readOnly: !!note.trashed, onChange: markDirty });
    if (state.note === note) canvas = opened;
    else opened.destroy(); // another note was opened meanwhile
  } catch (err) {
    canvasModule = null;
    toast(`The canvas could not be opened: ${errorText(err)}`, { error: true });
  }
}

function focusBody() {
  if (state.note && state.note.kind === 'canvas') canvasShown.then(() => canvas && canvas.focus());
  else quill.focus();
}

// --------------------------------------------------------------------- list

async function refreshList() {
  state.notes = await api.notes.list({ query: state.query, filter: state.filter });
  renderList();
  updateTabTitles();
}

const COLORS = ['', 'lilac', 'butter', 'mint', 'sky', 'rose'];
const KINDS = { meeting: 'Meeting', canvas: 'Canvas' };
const ICONS = {
  color: 'M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z',
  pin: 'M9 3h6l-1 6 3 4H7l3-4zM12 13v8',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
  restore: 'M9 6L4 11l5 5M4 11h10a5 5 0 0 1 0 10h-2',
  board: 'M4 4h7v9H4zM13 4h7v5h-7zM13 11h7v9h-7zM4 15h7v5H4z',
  list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
};

function iconButton(act, icon, label) {
  const btn = document.createElement('button');
  btn.dataset.act = act;
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[icon]}"/></svg>`;
  return btn;
}

/** The note's first lines, as shown on its card. Checklist items can be ticked there. */
function previewEl(n) {
  const box = document.createElement('div');
  box.className = 's';
  if (n.kind === 'canvas') {
    if (n.thumb) {
      const img = document.createElement('img');
      img.src = n.thumb;
      img.alt = n.snippet ? `Drawing with the words: ${n.snippet}` : 'Drawing';
      box.appendChild(img);
    } else box.textContent = 'Empty canvas';
    return box;
  }
  let number = 0;
  for (const line of n.preview) {
    number = line.list === 'ordered' ? number + 1 : 0;
    const check = line.list === 'checked' || line.list === 'unchecked';
    const row = document.createElement(check ? 'label' : 'div');
    if (check) {
      row.className = 'check';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.dataset.line = line.i;
      input.checked = line.list === 'checked';
      input.disabled = n.trashed;
      row.appendChild(input);
    } else if (line.header) row.className = 'h';
    const text = document.createElement('span');
    text.textContent = `${line.list === 'bullet' ? '• ' : number ? `${number}. ` : ''}${line.text}`;
    row.appendChild(text);
    box.appendChild(row);
  }
  if (!n.preview.length) box.textContent = n.hasTranscript ? 'Transcript only' : 'No additional text';
  return box;
}

function cardEl(n) {
  const li = document.createElement('li');
  li.dataset.id = n.id;
  if (n.color) li.classList.add(`c-${n.color}`);
  const t = document.createElement('div');
  t.className = 't';
  const name = document.createElement('button');
  name.className = 'name';
  name.dataset.act = 'open';
  name.textContent = n.title || 'Untitled';
  t.appendChild(name);
  if (state.rec.active && state.rec.noteId === n.id) {
    const live = document.createElement('span');
    live.className = 'tag live';
    live.textContent = 'Recording';
    t.appendChild(live);
  }
  li.append(t, previewEl(n));
  if (n.tags.length) {
    const labels = document.createElement('div');
    labels.className = 'labels';
    for (const tag of n.tags) {
      const chip = document.createElement('button');
      chip.className = 'chip';
      chip.dataset.act = 'label';
      chip.dataset.label = tag;
      chip.textContent = tag;
      labels.appendChild(chip);
    }
    li.appendChild(labels);
  }
  const foot = document.createElement('div');
  foot.className = 'd';
  const when = document.createElement('span');
  when.textContent = [KINDS[n.kind], relativeDate(n.updatedAt)].filter(Boolean).join(' · ');
  foot.appendChild(when);
  if (n.trashed) foot.append(iconButton('restore', 'restore', 'Restore'), iconButton('forever', 'trash', 'Delete forever'));
  else {
    const pin = iconButton('pin', 'pin', n.pinned ? 'Unpin' : 'Pin');
    pin.classList.toggle('on', n.pinned);
    foot.append(iconButton('color', 'color', `Change color (now ${n.color || 'white'})`), pin, iconButton('trash', 'trash', 'Delete'));
  }
  li.appendChild(foot);
  return li;
}

/** Runs `render`, then puts the keyboard focus back on the same card control. */
function keepingFocus(render) {
  const el = document.activeElement;
  const li = el && el.closest('#note-list li');
  const { act, label, line } = li ? el.dataset : {};
  render();
  if (!li) return;
  const same = [...$('note-list').children].find((c) => c.dataset.id === li.dataset.id);
  const target = same && [...same.querySelectorAll('button, input')].find((c) => c.dataset.act === act && c.dataset.label === label && c.dataset.line === line);
  if (target) target.focus({ preventScroll: true });
}

function renderList() {
  keepingFocus(renderCards);
}

/** Cards too long to show in full fade out at the bottom. */
function fadeLongCards() {
  // Measure every card before changing any, or each change forces a new layout.
  const long = [...document.querySelectorAll('#note-list .s')].map((s) => [s, s.scrollHeight > s.clientHeight + 2]);
  for (const [s, cut] of long) s.classList.toggle('cut', cut);
}
// Also when the board appears or changes width: nothing can be measured while it is hidden.
new ResizeObserver(() => layout === 'board' && fadeLongCards()).observe($('list-scroll'));

function renderCards() {
  const ul = $('note-list');
  ul.textContent = '';
  if (layout === 'board') {
    ul.append(...state.notes.map(cardEl));
    fadeLongCards();
  }
  for (const n of layout === 'board' ? [] : state.notes) {
    const li = document.createElement('li');
    li.dataset.id = n.id;
    if (state.note && state.note.id === n.id) li.classList.add('active');
    const t = document.createElement('div');
    t.className = 't';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = n.title || 'Untitled';
    t.appendChild(name);
    if (state.rec.active && state.rec.noteId === n.id) {
      const tag = document.createElement('span');
      tag.className = 'tag live';
      tag.textContent = 'Recording';
      t.appendChild(tag);
    }
    const s = document.createElement('div');
    s.className = 's';
    s.textContent = n.snippet || (n.kind === 'canvas' ? 'Drawing' : n.hasTranscript ? 'Transcript only' : 'No additional text');
    const d = document.createElement('div');
    d.className = 'd';
    d.textContent = [relativeDate(n.updatedAt), KINDS[n.kind], n.pinned ? 'Pinned' : '', ...(n.tags || [])]
      .filter(Boolean)
      .join(' · ');
    li.append(t, s, d);
    ul.appendChild(li);
  }
  const empty = $('list-empty');
  empty.hidden = state.notes.length > 0;
  if (!state.notes.length) {
    empty.textContent = state.query
      ? 'No notes match your search.'
      : { all: 'No notes yet.', meetings: 'No meeting notes yet.', canvases: 'No canvases yet.', pinned: 'No pinned notes.', trash: 'Trash is empty.' }[state.filter] || (state.filter.startsWith('tag:') ? 'No notes with this label.' : 'This folder is empty.');
  }
  $('trash-bar').hidden = !(state.filter === 'trash' && state.notes.length);
  const folder = currentFolder();
  $('folder-bar').hidden = !folder && !fullBoard();
  $('folder-actions').hidden = !folder;
  $('folder-bar-name').textContent = folder ? folder.name : viewName();
  $('capture').hidden = state.filter === 'trash';
  for (const li of ul.children) li.classList.toggle('active', !!state.note && li.dataset.id === state.note.id);
}

/** What the list is showing, for its heading. */
function viewName() {
  const active = document.querySelector('#filters button.active, #rail [data-filter].active, #folders button.active .fname, #tags button.active .fname');
  return active ? active.textContent : 'Notes';
}

function showLayout() {
  document.body.classList.toggle('board', layout === 'board');
  const btn = iconButton('', layout === 'board' ? 'list' : 'board', layout === 'board' ? 'Show as a list' : 'Show as a board');
  $('btn-layout').replaceChildren(...btn.childNodes);
  $('btn-layout').title = btn.title;
  $('btn-layout').setAttribute('aria-label', btn.title);
}
showLayout();
$('btn-layout').addEventListener('click', () => {
  layout = layout === 'board' ? 'list' : 'board';
  try {
    localStorage.setItem('layout', layout);
  } catch { /* the choice lasts until the app closes */ }
  showLayout();
  renderList();
});

$('note-list').addEventListener('click', (e) => {
  const li = e.target.closest('li');
  if (!li || e.target.closest('label')) return;
  const id = li.dataset.id;
  const btn = e.target.closest('button');
  const act = btn ? btn.dataset.act : 'open';
  const n = state.notes.find((x) => x.id === id);
  const run = {
    open: () => openNote(id, { browse: layout === 'list' }),
    label: () => setFilter(`tag:${btn.dataset.label}`),
    color: () => recolor(n),
    pin: () => setPinned(id, !n.pinned),
    trash: () => trashNote(id),
    restore: () => restoreNote(id),
    forever: () => deleteForever(id),
  }[act];
  if (run) Promise.resolve(run()).catch((err) => toast(errorText(err), { error: true }));
});

async function recolor(n) {
  n.color = COLORS[(COLORS.indexOf(n.color) + 1) % COLORS.length];
  renderList();
  await api.notes.update(n.id, { color: n.color });
}

// Ticking a checklist item on a card. One at a time, so quick ticks on the same
// note each start from the version the previous one saved.
let ticking = Promise.resolve();
$('note-list').addEventListener('change', (e) => {
  const input = e.target.closest('input[data-line]');
  if (!input) return;
  const id = input.closest('li').dataset.id;
  const line = Number(input.dataset.line);
  const shown = input.nextSibling.textContent;
  const { checked } = input;
  ticking = ticking.then(() => tick(id, line, shown, checked)).catch(async (err) => {
    toast(errorText(err), { error: true });
    await refreshList();
  });
});

async function tick(id, line, shown, checked) {
  await save();
  const note = await api.notes.get(id);
  // The note may have changed on another device since the card was drawn.
  const card = state.notes.find((n) => n.id === id);
  const same = note && card && card.rev === (note.rev || '') && card.preview.some((l) => l.i === line && l.text === shown);
  const content = same && setChecked(note.content, line, checked);
  if (!content) throw new Error('This note has changed. Check the item again.');
  const meta = await api.notes.update(id, { content }, note.rev || '');
  Object.assign(card, meta);
  // The same note may be open beside the board on a wide phone or tablet.
  if (state.note && state.note.id === id && !state.dirty) {
    Object.assign(state.note, { content, rev: meta.rev, updatedAt: meta.updatedAt });
    quill.setContents(content, 'silent');
  }
}

let searchTimer = null;
$('search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.query = e.target.value;
    refreshList();
  }, 150);
});

/** Views with their own button on the rail; the others belong to Notes. */
const ownView = (filter) => filter === 'canvases' || filter === 'trash';
$('btn-notes').classList.add('active');
$('btn-notes').addEventListener('click', () => (state.note && fullBoard() && !ownView(state.filter) ? backToList() : setFilter('all')));
$('btn-search').addEventListener('click', () => backToSearch());
$('rail').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-filter]');
  if (btn) setFilter(btn.dataset.filter);
});

async function setFilter(filter, { keepNote = false } = {}) {
  await save();
  state.filter = filter;
  for (const b of document.querySelectorAll('#filters button, #rail [data-filter], #folders button, #tags button')) {
    b.classList.toggle('active', b.dataset.filter === filter);
  }
  $('btn-notes').classList.toggle('active', !ownView(filter));
  await refreshList();
  $('pane-title').textContent = viewName();
  if (keepNote) return;
  // Beside the list, an open note stays in its tab.
  if (state.note && (fullBoard() || (isMobile && !state.notes.some((n) => n.id === state.note.id)))) showNote(null);
  setPane('list');
}

$('btn-menu').addEventListener('click', () => setPane('menu'));
$('btn-close-menu').addEventListener('click', closeMenu);
$('scrim').addEventListener('click', closeMenu);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.body.dataset.pane === 'menu') closeMenu();
});
// Unfolding with nothing open: fill the note side with the most recent note.
wide.addEventListener('change', () => {
  if (wide.matches && !state.note && state.notes.length && document.body.dataset.pane !== 'menu') {
    openNote(state.notes[0].id);
  }
});
async function backToList() {
  await save();
  if (fullBoard()) showNote(null);
  setPane('list');
}
$('btn-back').addEventListener('click', backToList);
$('btn-new-m').addEventListener('click', () => newNote());

/** What going back does now: close what is on top, then return to the list. */
function backAction() {
  const dialog = document.querySelector('dialog[open]');
  if (dialog) return closeTopDialog;
  const pane = document.body.dataset.pane;
  if (pane === 'menu') return closeMenu;
  if (pane === 'editor' && !wide.matches) return backToList;
}
const closeTopDialog = () => document.querySelector('dialog[open]').close('close');

// Android's Back button or gesture (MainActivity.java). False leaves the app.
if (isMobile) {
  window.appBack = () => {
    const action = backAction();
    if (action) action();
    return !!action;
  };
}

if (isMobile && window.Capacitor?.getPlatform() === 'ios') {
  document.body.classList.add('ios');
  let swipe;
  document.addEventListener('touchstart', (e) => {
    swipe = null;
    if (e.touches.length !== 1) return;
    // Leave alone the field being typed in (moving the cursor), lists that
    // open, and the editor's sideways-scrolling toolbar. A swipe from the edge
    // over any other field still goes back, as iOS's own back gesture does.
    // On a canvas the same movement draws.
    const field = e.target.closest('input, textarea, select, .ql-toolbar, #canvas, #graph-svg');
    if (field && (field === document.activeElement || field.matches('select, .ql-toolbar, #canvas, #graph-svg'))) return;
    const { clientX, clientY } = e.touches[0];
    const action = backAction();
    if (action && clientX <= 28) swipe = { x: clientX, y: clientY, action };
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!swipe) return;
    const { clientX, clientY } = e.touches[0];
    const dx = clientX - swipe.x;
    const dy = Math.abs(clientY - swipe.y);
    if (dy >= 12 && dy >= dx) swipe = null;
    else if (dx >= 12 && dx > 1.5 * dy && e.cancelable) e.preventDefault();
  }, { passive: false });
  document.addEventListener('touchend', (e) => {
    const start = swipe;
    swipe = null;
    if (!start || start.action !== backAction()) return;
    const { clientX, clientY } = e.changedTouches[0];
    const dx = clientX - start.x;
    if (dx < 65 || dx <= 1.5 * Math.abs(clientY - start.y)) return;
    if (e.cancelable) e.preventDefault();
    start.action();
  }, { passive: false });
  document.addEventListener('touchcancel', () => { swipe = null; }, { passive: true });
}

// ------------------------------------------------- iPhone Duo: fold and cameras
// The phone reports where the hardware reserves parts of the screen (see
// NoteDisplayPlugin.swift): the fold of the inner display while it is partly
// folded, and the front cameras. mobile.css then
//   - splits the list and the note exactly at a fold that runs top to bottom
//     (held like a book), and puts the transcript below a fold that runs
//     across (set down like a laptop), so nothing straddles the crease;
//   - on the outer display, and on the inner one in landscape, moves bars to
//     the side, below the camera, where iPhone Duo puts its own;
//   - keeps bar buttons clear of a camera that covers part of the screen.
// Phones that report nothing keep the usual layout.
if (isMobile && api.display) {
  const body = document.body;
  const rootStyle = document.documentElement.style;

  // Bars on the side show symbols; the words stay for VoiceOver.
  const symbols = {
    'btn-menu': 'M4 7h16M4 12h16M4 17h16',
    'btn-new-m': 'M12 5v14M5 12h14',
    'btn-back': 'M15 5l-7 7 7 7',
    'btn-pin': ICONS.pin,
    'btn-export': 'M12 15V3M8 7l4-4 4 4M7 11H5v10h14V11h-2',
    'btn-restore': ICONS.restore,
    'btn-delete': ICONS.trash,
  };
  for (const [id, path] of Object.entries(symbols)) {
    const label = document.createElement('span');
    label.className = 'label';
    label.append(...$(id).childNodes);
    $(id).append(label);
    $(id).insertAdjacentHTML('afterbegin', `<svg class="symbol" viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`);
  }
  $('btn-record-m-label').classList.add('label');
  const actions = document.querySelector('#note-header .actions');
  let rightSide = false;
  const px = (n) => `${Math.max(0, Math.round(n))}px`;
  let regions = null;

  // The safe-area insets, which the system already keeps content out of.
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none;'
    + 'padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
  body.append(probe);
  const insets = () => {
    const cs = getComputedStyle(probe);
    return { top: parseFloat(cs.paddingTop) || 0, left: parseFloat(cs.paddingLeft) || 0, right: parseFloat(cs.paddingRight) || 0 };
  };
  const overlaps = (a, b) => a.x < b.right && a.x + a.width > b.left && a.y < b.bottom && a.y + a.height > b.top;

  function layout() {
    const r = regions && regions.supported ? regions : null;
    const W = window.innerWidth;
    const H = window.innerHeight;
    const folds = (r && r.division) || [];
    const covers = ((r && r.occlusion) || []).filter((c) => c.active);
    // There is no direct way to ask which display is in use. The inner
    // display has a fold (even while flat); the outer one has a camera in a
    // corner rather than the Dynamic Island in the middle of an edge.
    const corner = covers.find((c) => {
      const cx = (c.x + c.width / 2) / W;
      const cy = (c.y + c.height / 2) / H;
      return (cx < 0.3 || cx > 0.7) && (cy < 0.3 || cy > 0.7);
    });
    const inner = folds.length > 0;
    const outer = !inner && !!corner;
    const fold = folds.find((f) => f.active);
    const foldV = !!fold && fold.height >= fold.width;
    body.classList.toggle('duo-inner', inner);
    body.classList.toggle('duo-outer', outer);
    body.classList.toggle('fold-v', foldV);
    body.classList.toggle('fold-h', !!fold && !foldV);
    if (fold) {
      rootStyle.setProperty('--fold-start', px(fold.x));
      rootStyle.setProperty('--fold-end', px(fold.x + fold.width));
      rootStyle.setProperty('--fold-top', px(fold.y));
      rootStyle.setProperty('--fold-bottom', px(fold.y + fold.height));
    }
    // Bars go on the side as the phone's own do: always when closed, and when
    // open in landscape. They share the strip the system keeps there, on the
    // camera's side. With two panes the list keeps its bar above it, and the
    // side holds the note's buttons.
    const inset = insets();
    const side = outer || (inner && W > H);
    if (corner) rightSide = corner.x + corner.width / 2 > W / 2;
    else if (inset.left !== inset.right) rightSide = inset.right > inset.left;
    const bar = px(Math.max(64, rightSide ? inset.right : inset.left));
    body.classList.toggle('side-bars', side);
    body.classList.toggle('bar-right', side && rightSide);
    rootStyle.setProperty('--bar-l', side && !rightSide ? bar : '0px');
    rootStyle.setProperty('--bar-r', side && rightSide ? bar : '0px');
    $('editor-topbar').classList.toggle('side-bar', side);
    document.querySelector('#list-pane .topbar').classList.toggle('side-bar', side && !wide.matches);
    const home = side ? $('editor-topbar') : $('note-header');
    if (actions.parentElement !== home) home.append(actions);

    const editorPane = $('editor-pane');
    rootStyle.setProperty('--editor-left', px(editorPane.getBoundingClientRect().left));

    // Bars and headers that a camera covers make room for it.
    for (const el of document.querySelectorAll('.topbar, #note-header')) {
      for (const k of ['--cover-top', '--cover-left', '--cover-right']) el.style.removeProperty(k);
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      for (const c of covers.filter((cv) => overlaps(cv, box))) {
        if (el.classList.contains('side-bar')) {
          el.style.setProperty('--cover-top', px(c.y + c.height));
        } else if (c.x + c.width / 2 < box.left + box.width / 2) {
          el.style.setProperty('--cover-left', px(c.x + c.width - Math.max(box.left, inset.left)));
        } else {
          el.style.setProperty('--cover-right', px(box.right - c.x));
        }
      }
    }
  }

  let queued = false;
  afterLayoutChange = () => {
    if (queued || !regions) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; layout(); });
  };
  api.display.onRegions((data) => { regions = data; afterLayoutChange(); });
  window.addEventListener('resize', () => afterLayoutChange());
}

$('filters').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (btn) setFilter(btn.dataset.filter);
});

// ------------------------------------------------------------------ folders

function currentFolderId() {
  return state.filter.startsWith('folder:') ? state.filter.slice(7) : null;
}

function currentFolder() {
  const id = currentFolderId();
  return id ? state.folders.find((f) => f.id === id) || null : null;
}

async function refreshFolders() {
  state.folders = await api.folders.list();
  const nav = $('folders');
  nav.textContent = '';
  if (!state.folders.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No folders yet';
    nav.appendChild(empty);
  }
  for (const f of state.folders) {
    const btn = document.createElement('button');
    btn.dataset.filter = `folder:${f.id}`;
    btn.classList.toggle('active', state.filter === btn.dataset.filter);
    const name = document.createElement('span');
    name.className = 'fname';
    name.textContent = f.name;
    const count = document.createElement('span');
    count.className = 'count';
    count.textContent = f.count || '';
    btn.append(name, count);
    nav.appendChild(btn);
  }
  renderFolderSelect();
}

function renderFolderSelect() {
  const sel = $('folder-select');
  sel.textContent = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = 'No folder';
  sel.appendChild(none);
  for (const f of state.folders) {
    const o = document.createElement('option');
    o.value = f.id;
    o.textContent = f.name;
    sel.appendChild(o);
  }
  sel.value = (state.note && state.note.folderId) || '';
  if (sel.selectedIndex < 0) sel.value = '';
}

// --------------------------------------------------------------------- tags

async function refreshTags() {
  state.tags = await api.tags.list();
  const nav = $('tags');
  nav.textContent = '';
  $('tags-head').hidden = !state.tags.length;
  for (const t of state.tags) {
    const btn = document.createElement('button');
    btn.dataset.filter = `tag:${t.name}`;
    btn.classList.toggle('active', state.filter === btn.dataset.filter);
    const name = document.createElement('span');
    name.className = 'fname';
    name.textContent = t.name;
    const count = document.createElement('span');
    count.className = 'count';
    count.textContent = t.count;
    btn.append(name, count);
    nav.appendChild(btn);
  }
  if (state.filter.startsWith('tag:') && !state.tags.some((t) => `tag:${t.name}` === state.filter)) await setFilter('all', { keepNote: true });
}

$('tags').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (btn) setFilter(state.filter === btn.dataset.filter ? 'all' : btn.dataset.filter);
});

function renderNoteTags() {
  const box = $('tag-chips');
  box.textContent = '';
  const n = state.note;
  if (!n) return;
  for (const t of n.tags || []) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = t;
    if (!n.trashed) {
      const x = document.createElement('button');
      x.className = 'x';
      x.textContent = '×';
      x.title = `Remove label ${t}`;
      x.setAttribute('aria-label', x.title);
      x.onclick = () => setNoteTags(n.tags.filter((v) => v !== t));
      chip.appendChild(x);
    }
    box.appendChild(chip);
  }
  $('tag-input').hidden = !!n.trashed;
}

async function setNoteTags(tags) {
  if (!state.note) return;
  const meta = await api.notes.update(state.note.id, { tags });
  state.note.tags = meta.tags;
  renderNoteTags();
  await refreshTags();
  await refreshList();
}

function commitTagInput(e) {
  const value = e.target.value.trim();
  e.target.value = '';
  if (value && state.note) setNoteTags([...(state.note.tags || []), value]);
}
$('tag-input').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ',') return;
  e.preventDefault();
  commitTagInput(e);
});
$('tag-input').addEventListener('blur', commitTagInput);

$('folders').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (btn) setFilter(btn.dataset.filter);
});

/** Shows a text box in the sidebar; resolves with the typed name or null. */
function askFolderName(initial, replaceEl) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 60;
    input.placeholder = 'Folder name';
    input.value = initial || '';
    input.setAttribute('aria-label', 'Folder name');
    const nav = $('folders');
    const empty = nav.querySelector('.empty');
    if (empty) empty.remove();
    if (replaceEl) replaceEl.replaceWith(input);
    else nav.appendChild(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      resolve(value);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') finish(input.value.trim() || null);
      else if (e.key === 'Escape') finish(null);
    });
    input.addEventListener('blur', () => finish(input.value.trim() || null));
  });
}

$('btn-new-folder').addEventListener('click', async () => {
  if ($('folders').querySelector('input')) return;
  const name = await askFolderName('');
  let created = null;
  if (name) {
    try {
      created = await api.folders.create(name);
    } catch (err) {
      toast(errorText(err), { error: true });
    }
  }
  await refreshFolders();
  if (created) setFilter(`folder:${created.id}`);
});

$('btn-rename-folder').addEventListener('click', async () => {
  const folder = currentFolder();
  if (!folder || $('folders').querySelector('input')) return;
  const name = await askFolderName(folder.name, $('folders').querySelector('button.active'));
  if (name && name !== folder.name) {
    try {
      await api.folders.rename(folder.id, name);
    } catch (err) {
      toast(errorText(err), { error: true });
    }
  }
  await refreshFolders();
  renderList();
});

$('btn-delete-folder').addEventListener('click', async () => {
  const folder = currentFolder();
  if (!folder) return;
  const msg = folder.count
    ? `Delete the folder "${folder.name}"? Its ${folder.count} note(s) are kept and move to All notes.`
    : `Delete the folder "${folder.name}"?`;
  if (!window.confirm(msg)) return;
  await api.folders.remove(folder.id);
  if (state.note && state.note.folderId === folder.id) state.note.folderId = null;
  await refreshFolders();
  setFilter('all');
});

$('folder-select').addEventListener('change', async (e) => {
  if (!state.note) return;
  const folderId = e.target.value || null;
  state.note.folderId = folderId;
  await api.notes.update(state.note.id, { folderId });
  const target = state.folders.find((f) => f.id === folderId);
  toast(target ? `Moved to ${target.name}` : 'Removed from folder');
  await refreshFolders();
  await refreshList();
  if (!fullBoard() && !state.notes.some((n) => n.id === state.note.id)) showNote(null);
});

// --------------------------------------------------------------------- tabs

// The notes open on a computer, one of them on screen. Clicking through the
// list reuses one tab (`kept` is false) until its note is edited or its tab is
// clicked, so looking around does not fill the strip.
let tabs = []; // { id, title, kept, scroll }
const findTab = (id) => tabs.find((t) => t.id === id);

function addTab(note, browse) {
  if (isMobile) return;
  const open = findTab(note.id);
  if (open) {
    open.title = note.title;
    return;
  }
  const look = browse ? tabs.findIndex((t) => !t.kept) : -1;
  tabs.splice(look < 0 ? tabs.length : look, look < 0 ? 0 : 1, { id: note.id, title: note.title, kept: !browse });
}

function keepTab(id, title) {
  const t = findTab(id);
  if (!t || (t.kept && t.title === title)) return;
  Object.assign(t, { kept: true, title });
  renderTabs();
}

/** Notes can be renamed on another device, or by a summary. */
function updateTabTitles() {
  let changed = false;
  for (const n of state.notes) {
    const t = findTab(n.id);
    if (!t || t.title === n.title || (isOpen(n.id) && state.dirty)) continue;
    t.title = n.title;
    changed = true;
  }
  if (changed) renderTabs();
}

function renderTabs() {
  if (isMobile) return;
  const nav = $('tabs');
  const focused = nav.contains(document.activeElement) ? document.activeElement : null;
  nav.hidden = !tabs.length;
  const els = tabs.map(({ id, title, kept }) => {
    const el = document.createElement('div');
    el.className = 'note-tab';
    el.classList.toggle('active', isOpen(id));
    el.classList.toggle('look', !kept);
    el.dataset.id = id;
    const open = document.createElement('button');
    open.className = 'open';
    open.textContent = open.title = title || 'Untitled';
    if (isOpen(id)) open.setAttribute('aria-current', 'true');
    const close = document.createElement('button');
    close.className = 'close';
    close.textContent = '×';
    close.title = 'Close tab';
    close.setAttribute('aria-label', `Close ${title || 'Untitled'}`);
    el.append(open, close);
    return el;
  });
  nav.replaceChildren(...els);
  const active = els.find((el) => el.classList.contains('active'));
  showActiveTab();
  if (focused) {
    const same = els.find((el) => el.dataset.id === focused.parentElement.dataset.id);
    const target = same ? same.querySelector(`.${focused.className}`) : (active || els[0])?.firstChild;
    if (target) target.focus();
  }
  try {
    localStorage.setItem('tabs', JSON.stringify({ tabs, active: state.note && state.note.id }));
  } catch { /* the tabs last until the app closes */ }
}

function showActiveTab() {
  const active = $('tabs').querySelector('.active');
  if (active) active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
new ResizeObserver(showActiveTab).observe($('tabs'));

function dropTab(id) {
  tabs = tabs.filter((t) => t.id !== id);
  renderTabs();
}

/** Closes a tab; the note itself stays. The one beside it takes its place. */
async function closeTab(id) {
  await save();
  const at = tabs.findIndex((t) => t.id === id);
  if (at < 0) return;
  dropTab(id);
  if (!isOpen(id)) return;
  const next = tabs[at] || tabs[at - 1];
  if (next) await openNote(next.id);
  else showNote(null);
}

function openTab(id) {
  keepTab(id, findTab(id).title);
  return openNote(id);
}

$('tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (btn) (btn.className === 'close' ? closeTab : openTab)(btn.parentElement.dataset.id);
});
$('tabs').addEventListener('auxclick', (e) => {
  const tab = e.target.closest('.note-tab');
  if (tab && e.button === 1) closeTab(tab.dataset.id);
});
// Before the editor or a canvas sees the key.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || !e.ctrlKey || !tabs.length || document.querySelector('dialog[open]')) return;
  e.preventDefault();
  e.stopPropagation();
  const at = tabs.findIndex((t) => isOpen(t.id));
  const to = e.shiftKey ? (at < 1 ? tabs.length : at) - 1 : (at + 1) % tabs.length;
  openTab(tabs[to].id);
}, true);

/** Reopens the tabs from last time. Returns the note that was on screen, if it is still there. */
function restoreTabs() {
  if (isMobile) return null;
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem('tabs'));
  } catch { /* unreadable: start without tabs */ }
  if (!saved || !Array.isArray(saved.tabs)) return null;
  tabs = saved.tabs.filter((t) => t && state.notes.some((n) => n.id === t.id));
  updateTabTitles();
  renderTabs();
  return findTab(saved.active) ? saved.active : null;
}

// --------------------------------------------------------------- note view

let opening = 0;
async function openNote(id, { focus = false, browse = false } = {}) {
  const turn = ++opening;
  if (isOpen(id)) return setPane('editor');
  await save();
  await relink(); // first, as it may change links in the note about to open
  const note = await api.notes.get(id);
  await save(); // anything typed in the old note meanwhile
  if (turn !== opening) return; // another note was chosen since
  if (!note) {
    dropTab(id);
    toast('That note no longer exists.');
  }
  showNote(note, { browse });
  if (focus && note && !note.title) $('title').focus();
  else if (focus) focusBody();
}

function showNote(note, { browse = false } = {}) {
  relink().catch(() => {});
  const left = state.note && findTab(state.note.id);
  if (left) left.scroll = quill.root.scrollTop;
  state.note = note;
  if (note) addTab(note, browse);
  renderTabs();
  showPanel();
  state.linkTitle = note ? note.title : '';
  closeLinkMenu();
  state.dirty = false;
  document.body.classList.toggle('note-open', !!note);
  $('empty-state').hidden = !!note;
  $('note-view').hidden = !note;
  if (note) setPane('editor');
  else if (document.body.dataset.pane === 'editor') setPane('list');
  for (const li of $('note-list').children) li.classList.toggle('active', !!note && li.dataset.id === note.id);
  canvasShown = showCanvas(note);
  if (!note) return;
  state.loading = true;
  $('title').value = note.title || '';
  quill.setContents(note.content && note.content.ops ? note.content : { ops: [{ insert: '\n' }] }, 'silent');
  links = [];
  markLinks(); // clickable at once; refreshLinks then finds out where they lead
  quill.history.clear();
  quill.root.scrollTop = (findTab(note.id) || {}).scroll || 0;
  state.loading = false;
  const readOnly = !!note.trashed;
  quill.enable(!readOnly);
  $('title').readOnly = readOnly;
  $('btn-restore').hidden = !readOnly;
  $('btn-pin').hidden = readOnly;
  $('folder-select').hidden = readOnly;
  renderFolderSelect();
  setLabel('btn-delete', readOnly ? 'Delete forever' : 'Delete');
  renderNoteTags();
  refreshLinks();
  renderMeta();
  renderTranscript();
  renderAsk();
  showTab('transcript', false);
}

/** A button's words; on iPhone Duo it may also hold a symbol. */
function setLabel(id, text) {
  ($(id).querySelector('.label') || $(id)).textContent = text;
}

function renderMeta() {
  const n = state.note;
  if (!n) return;
  setLabel('btn-pin', n.pinned ? 'Unpin' : 'Pin');
  $('btn-pin').classList.toggle('on', !!n.pinned);
  const parts = [];
  if (n.kind === 'meeting' && n.meeting) {
    parts.push(n.meeting.source || 'Meeting');
    if (n.meeting.startedAt) parts.push(new Date(n.meeting.startedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }));
    if (n.meeting.endedAt) parts.push(`${Math.max(1, Math.round((n.meeting.endedAt - n.meeting.startedAt) / 60000))} min`);
    const who = n.meeting.attendees || [];
    if (who.length) parts.push(`With ${who.slice(0, 4).join(', ')}${who.length > 4 ? ` and ${who.length - 4} more` : ''}`);
  } else {
    parts.push(`Edited ${new Date(n.updatedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`);
  }
  if (n.trashed) parts.push('In Trash');
  $('note-meta').textContent = parts.join(' · ');
  $('note-created').textContent = n.createdAt ? `Created ${new Date(n.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : '';
}

// The side panel holds the same details, labels and links that are otherwise
// above the note; styles.css places them, where the window is wide enough.
// A canvas needs the width for its tools, so it starts without the panel and
// remembers its own choice.
const panelOpen = { note: true, canvas: false };
try {
  Object.assign(panelOpen, JSON.parse(localStorage.getItem('panel')));
} catch { /* nothing readable saved: as above */ }
const panelFor = () => (state.note && state.note.kind === 'canvas' ? 'canvas' : 'note');

function showPanel() {
  const open = panelOpen[panelFor()];
  document.body.classList.toggle('side-panel', open);
  $('btn-panel').classList.toggle('on', open);
  $('btn-panel').setAttribute('aria-expanded', String(open));
}
$('btn-panel').addEventListener('click', () => {
  panelOpen[panelFor()] = !panelOpen[panelFor()];
  showPanel();
  try {
    localStorage.setItem('panel', JSON.stringify(panelOpen));
  } catch { /* the choice lasts until the app closes */ }
});

function segmentEl(s) {
  const row = document.createElement('div');
  row.className = 'seg';
  row.dataset.id = s.id;
  row.dataset.start = s.start;
  const time = document.createElement('time');
  time.textContent = formatTime(s.start);
  const line = document.createElement('div');
  const who = speakerName(s);
  if (who) {
    const tag = document.createElement('span');
    tag.className = `who ${s.speaker}`;
    tag.textContent = who;
    line.appendChild(tag);
  }
  const text = document.createElement('span');
  text.className = 'txt';
  text.textContent = s.text;
  text.spellcheck = false;
  line.appendChild(text);
  row.append(time, line);
  return row;
}

function canEditTranscript() {
  const n = state.note;
  return !!n && !n.trashed && !(state.rec.active && state.rec.noteId === n.id);
}

function syncTranscriptEditing() {
  const editable = canEditTranscript();
  const playable = !$('player').hidden;
  for (const row of $('transcript-body').querySelectorAll('.seg')) {
    row.classList.toggle('playable', playable);
    const txt = row.querySelector('.txt');
    if (editable) txt.setAttribute('contenteditable', 'plaintext-only');
    else txt.removeAttribute('contenteditable');
  }
}

// Click a time to hear that moment; edit a line's text to correct it.
$('transcript-body').addEventListener('click', (e) => {
  const time = e.target.closest('time');
  const player = $('player');
  if (!time || player.hidden) return;
  player.currentTime = Math.max(0, Number(time.parentElement.dataset.start) - 0.3);
  player.play().catch(() => {});
});
$('transcript-body').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.classList.contains('txt')) {
    e.preventDefault();
    e.target.blur();
  }
});
$('transcript-body').addEventListener('focusout', async (e) => {
  const txt = e.target;
  if (!txt.classList || !txt.classList.contains('txt') || !state.note) return;
  const row = txt.closest('.seg');
  const seg = (state.note.transcript || []).find((s) => s.id === row.dataset.id);
  const value = txt.textContent.replace(/\s+/g, ' ').trim();
  if (!seg || value === seg.text) return;
  try {
    state.note.transcript = await api.notes.editSegment(state.note.id, seg.id, value);
    if (!value) row.remove();
    else txt.textContent = value;
    updateTranscriptHeader();
  } catch (err) {
    txt.textContent = seg.text;
    toast(errorText(err), { error: true });
  }
});

function setupPlayer() {
  const n = state.note;
  const player = $('player');
  const live = state.rec.active && n && state.rec.noteId === n.id;
  const has = !!n && !!n.meeting && !!n.meeting.hasAudio && !live;
  const src = has ? `noteaudio://note/${n.id}` : '';
  if (player.dataset.src !== src) {
    player.pause();
    player.dataset.src = src;
    if (src) player.src = src;
    else player.removeAttribute('src');
    player.load();
  }
  player.hidden = !has;
  $('btn-delete-audio').hidden = !has || !!n.trashed;
}

$('btn-delete-audio').addEventListener('click', async () => {
  if (!state.note || !window.confirm('Delete the saved audio for this meeting? The transcript is kept.')) return;
  await api.notes.deleteAudio(state.note.id);
  state.note.meeting.hasAudio = false;
  setupPlayer();
  syncTranscriptEditing();
});

function showTab(name, focus = true) {
  const ask = name === 'ask';
  $('transcript').classList.remove('collapsed');
  $('transcript-body').hidden = ask;
  $('ask-body').hidden = !ask;
  $('ask-tab').classList.toggle('on', ask);
  $('transcript-toggle').classList.toggle('on', !ask);
  if (ask && focus) $('ask-input').focus();
}

function renderAsk() {
  const log = $('ask-log');
  log.textContent = '';
  const qa = (state.note && state.note.qa) || [];
  if (!qa.length) {
    const hint = document.createElement('div');
    hint.className = 'seg-empty';
    hint.textContent = 'Ask anything about this meeting. Answers come from its transcript and your notes.';
    log.appendChild(hint);
  }
  for (const item of qa) {
    const q = document.createElement('div');
    q.className = 'q';
    q.textContent = item.q;
    const a = document.createElement('div');
    a.className = 'a';
    a.textContent = item.a;
    log.append(q, a);
  }
  log.scrollTop = log.scrollHeight;
  $('ask-clear').hidden = !qa.length;
}

$('ask-tab').addEventListener('click', () => showTab('ask'));
$('ask-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const n = state.note;
  const question = $('ask-input').value.trim();
  if (!n || !question) return;
  if (!state.settings.hasApiKey) {
    openSettings('Add a Claude API key below to ask questions about meetings.');
    return;
  }
  $('ask-send').disabled = true;
  $('ask-send').textContent = 'Thinking…';
  try {
    const qa = await api.ai.ask(n.id, question);
    n.qa = qa;
    $('ask-input').value = '';
    if (state.note && state.note.id === n.id) renderAsk();
  } catch (err) {
    if (hasCode(err, 'NO_KEY')) openSettings('Add a Claude API key below to ask questions about meetings.');
    else toast(errorText(err), { error: true, ms: 8000 });
  } finally {
    $('ask-send').disabled = false;
    $('ask-send').textContent = 'Ask';
  }
});
$('ask-clear').addEventListener('click', async () => {
  if (!state.note) return;
  await api.ai.clearQuestions(state.note.id);
  state.note.qa = [];
  renderAsk();
});

function renderTranscript() {
  const n = state.note;
  const live = state.rec.active && n && state.rec.noteId === n.id;
  const show = !!n && (live || (n.transcript && n.transcript.length > 0));
  $('transcript').hidden = !show;
  if (!show) return;
  const body = $('transcript-body');
  body.textContent = '';
  for (const s of n.transcript || []) body.appendChild(segmentEl(s));
  setupPlayer();
  updateTranscriptHeader();
  body.scrollTop = body.scrollHeight;
}

function updateTranscriptHeader() {
  const n = state.note;
  if (!n) return;
  const live = state.rec.active && state.rec.noteId === n.id;
  const count = (n.transcript || []).length;
  const body = $('transcript-body');
  const placeholder = body.querySelector('.seg-empty');
  if (!count && live && !placeholder) {
    const p = document.createElement('div');
    p.className = 'seg-empty';
    p.textContent = 'Listening… text appears a few seconds after each sentence.';
    body.appendChild(p);
  } else if (count && placeholder) {
    placeholder.remove();
  }
  $('transcript-count').textContent = live ? 'Live' : `${count} ${count === 1 ? 'segment' : 'segments'}`;
  $('btn-summarize').disabled = live || !count || !!n.trashed;
  $('ask-tab').hidden = live || !count;
  syncTranscriptEditing();
}

$('transcript-toggle').addEventListener('click', () => {
  if (!$('ask-body').hidden) return showTab('transcript');
  const collapsed = $('transcript').classList.toggle('collapsed');
  $('transcript-toggle').setAttribute('aria-expanded', String(!collapsed));
});

$('btn-copy-transcript').addEventListener('click', async () => {
  if (!state.note) return;
  await navigator.clipboard.writeText(transcriptToText(state.note.transcript));
  toast('Transcript copied');
});

// ------------------------------------------------------------- note actions

async function createNote({ title = '', ...rest } = {}) {
  await save();
  // A new note gets the folder or label being viewed; from any other view, show All notes.
  const folderId = currentFolder() ? currentFolderId() : null;
  const label = state.filter.startsWith('tag:') ? state.filter.slice(4) : null;
  state.query = '';
  $('search').value = '';
  const canvases = state.filter === 'canvases' && rest.kind === 'canvas';
  if (!folderId && !label && !canvases && state.filter !== 'all') await setFilter('all');
  const note = await api.notes.create({ folderId, title });
  const patch = { ...rest, ...(label ? { tags: [label] } : {}) };
  if (Object.keys(patch).length) await api.notes.update(note.id, patch);
  await refreshAll();
  return api.notes.get(note.id);
}

async function refreshAll() {
  refreshLinks().catch(() => {}); // not awaited, as in saveNow
  await Promise.all([refreshFolders(), refreshTags()]);
  await refreshList();
}

async function newNote(fields) {
  showNote(await createNote(fields));
  $('title').focus();
}
$('btn-new').addEventListener('click', () => newNote());
$('btn-new-canvas').addEventListener('click', () => newNote({ kind: 'canvas' }));

// "Take a note" at the top of the board.
async function capture(fields, open) {
  const input = $('capture-text');
  const typed = input.value;
  input.value = ''; // at once, so a second Enter does not add it twice
  try {
    const note = await createNote(fields(typed.trim()));
    if (!open) return;
    showNote(note);
    focusBody();
  } catch (err) {
    input.value = typed;
    toast(`Could not add the note: ${errorText(err)}`, { error: true });
  }
}
$('capture').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!$('capture-text').value.trim()) return;
  // A short line is a title; anything longer reads better as the note itself.
  capture((text) => (text.length <= 80 ? { title: text } : { content: { ops: [{ insert: `${text}\n` }] }, text }));
});
$('btn-checklist').addEventListener('click', () =>
  capture((title) => ({ title, content: { ops: [{ insert: '\n', attributes: { list: 'unchecked' } }] } }), true));
$('btn-canvas').addEventListener('click', () => capture((title) => ({ title, kind: 'canvas' }), true));

// Used by both the cards and the open note.
async function setPinned(id, pinned) {
  await api.notes.update(id, { pinned });
  if (state.note && state.note.id === id) {
    state.note.pinned = pinned;
    renderMeta();
  }
  await refreshList();
}

const isOpen = (id) => !!state.note && state.note.id === id;

async function trashNote(id) {
  if (state.rec.active && state.rec.noteId === id) {
    toast('Stop the recording before deleting this note.', { error: true });
    return;
  }
  await save();
  await api.notes.update(id, { trashed: true });
  if (isOpen(id)) showNote(null);
  dropTab(id);
  toast('Moved to Trash', { ms: 7000, action: { label: 'Undo', run: () => restoreNote(id) } });
  await refreshAll();
}

async function restoreNote(id) {
  await api.notes.update(id, { trashed: false });
  if (isOpen(id)) showNote(null);
  dropTab(id);
  toast('Note restored');
  await refreshAll();
}

async function deleteForever(id) {
  if (!window.confirm('Delete this note permanently? This cannot be undone.')) return;
  await api.notes.remove(id);
  if (isOpen(id)) showNote(null);
  dropTab(id);
  await refreshAll();
}

$('btn-pin').addEventListener('click', () => state.note && setPinned(state.note.id, !state.note.pinned));

$('btn-delete').addEventListener('click', () => state.note && (state.note.trashed ? deleteForever : trashNote)(state.note.id));
$('btn-restore').addEventListener('click', () => state.note && restoreNote(state.note.id));

$('btn-empty-trash').addEventListener('click', async () => {
  if (!window.confirm(`Permanently delete ${state.notes.length} note(s) in Trash? This cannot be undone.`)) return;
  await api.notes.emptyTrash();
  showNote(null);
  for (const n of state.notes) dropTab(n.id);
  refreshList();
  refreshFolders();
});

async function exportNote() {
  if (!state.note) return;
  await save();
  const note = await api.notes.get(state.note.id);
  try {
    // A canvas is exported as a picture of itself, or as its words where only text fits.
    const picture = canvas ? await canvas.png() : '';
    if (note.kind === 'canvas' && !picture) return toast('This canvas is empty.');
    const content = {
      picture,
      markdown: noteToMarkdown(note),
      html: picture ? `<img src="${picture}">` : quill.getSemanticHTML(),
      text: noteToText(note, picture ? note.text : quill.getText()),
    };
    if (api.notes.shareFile) {
      // Phones: choose a format, then the system share sheet takes over.
      const menu = $('export-menu');
      menu.returnValue = '';
      menu.showModal();
      const format = await new Promise((resolve) => menu.addEventListener('close', () => resolve(menu.returnValue), { once: true }));
      if (format) await api.notes.shareFile(note.id, format, content);
      return;
    }
    if (await api.notes.exportFile(note.id, content)) toast('Note exported');
  } catch (err) {
    toast(`Export failed: ${errorText(err)}`, { error: true });
  }
}
$('btn-export').addEventListener('click', exportNote);

// ---------------------------------------------------------------- recording

function setBanner(text, actionLabel, onAction) {
  $('banner').hidden = !text;
  if (!text) return;
  $('banner-text').textContent = text;
  $('banner-action').textContent = actionLabel;
  $('banner-action').onclick = () => {
    setBanner(null);
    onAction();
  };
}
$('banner-dismiss').addEventListener('click', () => setBanner(null));

function meetingSource() {
  if (state.meeting.zoomMeeting) return 'Zoom meeting';
  if (state.meeting.teamsRunning && !state.meeting.zoomRunning) return 'Teams meeting';
  return 'Meeting';
}

function updateRecUi() {
  const { active, starting } = state.rec;
  $('btn-record').classList.toggle('recording', active);
  $('btn-record').disabled = starting;
  $('btn-record-label').textContent = starting ? 'Starting…' : active ? 'Stop recording' : 'Record meeting';
  $('btn-record-m').classList.toggle('recording', active);
  $('btn-record-m').disabled = starting;
  $('btn-record-m-label').textContent = starting ? '…' : active ? 'Stop' : 'Record';
  $('rec-bar').hidden = !active;
  renderList();
  if (state.note) updateTranscriptHeader();
}

// On iPhone the phone's own speech recognizer listens to the microphone, so
// there is no model to download and no audio to stream from the page.
function nativeRecorder() {
  let off = null;
  return {
    async open() {
      off = api.rec.onLevel((rms) => {
        $('rec-level').style.width = `${Math.min(100, Math.round(Math.sqrt(rms) * 160))}%`;
      });
      return { mic: true, system: false, native: true };
    },
    begin() {},
    async close() {
      if (off) off();
      off = null;
    },
  };
}

async function startRecording() {
  if (state.rec.active || state.rec.starting) return;
  const models = api.rec.native ? null : await api.models.list();
  if (models && !models.some((m) => m.id === state.settings.modelId && m.installed)) {
    openSettings('Download a speech model below, then click Record meeting again.');
    return;
  }
  state.rec.starting = true;
  updateRecUi();
  const recorder = api.rec.native ? nativeRecorder() : new Recorder({
    onAudio: (payload) => api.rec.sendAudio(payload),
    onLevel: (rms) => {
      $('rec-level').style.width = `${Math.min(100, Math.round(Math.sqrt(rms) * 160))}%`;
    },
  });
  try {
    await save();
    const sources = await recorder.open({
      micDeviceId: state.settings.micDeviceId,
      captureSystemAudio: state.settings.captureSystemAudio,
    });
    const channels = [sources.mic && 'me', sources.system && 'others'].filter(Boolean);
    const { noteId, startedAt } = await api.rec.start({ source: meetingSource(), folderId: currentFolderId(), channels });
    recorder.begin();
    Object.assign(state.rec, { active: true, noteId, startedAt, recorder });

    const label = $('rec-sources');
    label.classList.toggle('warn', !sources.mic || (state.settings.captureSystemAudio && !sources.system));
    if (sources.native) label.textContent = 'Microphone · transcribed on this phone';
    else if (sources.mic && sources.system) label.textContent = 'Microphone + computer audio';
    else if (sources.system) label.textContent = 'Computer audio only — microphone unavailable';
    else if (state.settings.captureSystemAudio) {
      label.textContent = 'Microphone only — computer audio unavailable, other participants may be missed';
      setBanner(
        state.settings.platform === 'darwin'
          ? 'Computer audio could not be captured. Allow Vellum under Screen & System Audio Recording, then restart the recording.'
          : 'Computer audio could not be captured, so only your microphone is being transcribed.',
        state.settings.platform === 'darwin' ? 'Open Privacy Settings' : 'OK',
        () => state.settings.platform === 'darwin' && api.app.openPrivacySettings('screen'),
      );
    } else label.textContent = 'Microphone only';

    state.rec.timer = setInterval(() => {
      $('rec-time').textContent = formatTime((Date.now() - state.rec.startedAt) / 1000);
    }, 500);
    $('rec-time').textContent = '00:00';
    state.query = '';
    $('search').value = '';
    if (['trash', 'pinned', 'canvases'].includes(state.filter)) await setFilter('all');
    await refreshFolders();
    await refreshList();
    state.note = null;
    await openNote(noteId);
  } catch (err) {
    await recorder.close();
    await api.rec.stop().catch(() => {});
    state.rec.active = false;
    if (hasCode(err, 'NO_MODEL')) openSettings('Download a speech model below, then click Record meeting again.');
    else toast(`Could not start recording: ${errorText(err)}`, { error: true, ms: 8000 });
  } finally {
    state.rec.starting = false;
    updateRecUi();
  }
}

async function stopRecording() {
  if (!state.rec.active) return;
  const { recorder, noteId } = state.rec;
  clearInterval(state.rec.timer);
  $('btn-record').disabled = true;
  $('btn-record-label').textContent = 'Finishing…';
  $('rec-stop').disabled = true;
  try {
    await recorder.close();
    await api.rec.stop(); // resolves after the last words are transcribed
  } catch (err) {
    toast(errorText(err), { error: true });
  }
  $('rec-stop').disabled = false;
  Object.assign(state.rec, { active: false, noteId: null, recorder: null });
  updateRecUi();
  await refreshList();
  if (state.note && state.note.id === noteId) {
    await save();
    state.note = null;
    await openNote(noteId);
  }
  const done = await api.notes.get(noteId);
  toast(done && done.transcript.length ? 'Recording stopped. Transcript saved.' : 'Recording stopped. No speech was detected.');
  if (done && done.transcript.length && state.settings.autoSummarize && state.settings.hasApiKey) summarizeNote(noteId);
}

$('btn-record').addEventListener('click', () => (state.rec.active ? stopRecording() : startRecording()));
$('btn-record-m').addEventListener('click', () => (state.rec.active ? stopRecording() : startRecording()));
$('rec-stop').addEventListener('click', stopRecording);
$('rec-open').addEventListener('click', () => state.rec.noteId && openNote(state.rec.noteId));

api.rec.onSegments(({ noteId, segments, retract }) => {
  if (!state.note || state.note.id !== noteId) return;
  const body = $('transcript-body');
  const stick = body.scrollHeight - body.scrollTop - body.clientHeight < 60;
  state.note.transcript = (state.note.transcript || [])
    .filter((s) => !retract.includes(s.id))
    .concat(segments)
    .sort((a, b) => a.start - b.start);
  for (const row of [...body.querySelectorAll('.seg')]) if (retract.includes(row.dataset.id)) row.remove();
  $('transcript').hidden = false;
  for (const s of segments) {
    // The two speakers are transcribed separately, so lines can arrive slightly out of order.
    const after = [...body.querySelectorAll('.seg')].find((row) => Number(row.dataset.start) > s.start);
    body.insertBefore(segmentEl(s), after || null);
  }
  updateTranscriptHeader();
  if (stick) body.scrollTop = body.scrollHeight;
});

api.rec.onError(({ message, fatal }) => {
  toast(`Transcription problem: ${message}`, { error: true, ms: 8000 });
  if (fatal) stopRecording();
});

api.meeting.onState((m) => {
  state.meeting = m;
  const apps = [m.zoomMeeting ? 'Zoom meeting in progress' : m.zoomRunning ? 'Zoom is open' : '', m.teamsRunning ? 'Teams is open' : ''].filter(Boolean);
  $('meeting-status').textContent = apps.join(' · ');
});

api.meeting.onDetected(({ source }) => {
  if (state.rec.active || state.rec.starting) return;
  setBanner(`${source} meeting detected.`, 'Start transcribing', startRecording);
});

// ------------------------------------------------------------- AI summaries

async function summarizeNote(noteId) {
  if (!state.settings.hasApiKey) {
    openSettings('Add a Claude API key below to turn transcripts into summaries.');
    return;
  }
  const btn = $('btn-summarize');
  btn.disabled = true;
  btn.textContent = 'Summarizing…';
  try {
    await save();
    const summary = await api.ai.summarize(noteId);
    if (!state.note || state.note.id !== noteId) {
      // The user moved to another note while waiting: write straight to storage.
      const fresh = await api.notes.get(noteId);
      const ops = summaryToDelta(summary).ops.concat((fresh.content && fresh.content.ops) || []);
      const text = `${summary.summary}\n${fresh.text || ''}`;
      await api.notes.update(noteId, { content: { ops }, text });
      toast('Summary added to the meeting note');
    } else {
      quill.updateContents({ ops: summaryToDelta(summary).ops }, 'user');
      quill.setSelection(0, 0);
      if (summary.title && /^(Zoom meeting|Teams meeting|Meeting) — /.test($('title').value)) {
        $('title').value = summary.title;
      }
      markDirty();
      await save();
      toast('Summary added to the top of the note');
    }
  } catch (err) {
    if (hasCode(err, 'NO_KEY')) openSettings('Add a Claude API key below to turn transcripts into summaries.');
    else toast(errorText(err), { error: true, ms: 8000 });
  } finally {
    btn.textContent = 'Summarize';
    if (state.note) updateTranscriptHeader();
  }
}

$('btn-summarize').addEventListener('click', () => state.note && summarizeNote(state.note.id));

// ----------------------------------------------------------------- settings

const downloads = new Map(); // model id -> {done,total}

async function renderModels() {
  const models = await api.models.list();
  const list = $('model-list');
  list.textContent = '';
  for (const m of models) {
    const row = document.createElement('div');
    row.className = 'model';
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'model';
    radio.checked = state.settings.modelId === m.id;
    radio.disabled = !m.installed;
    radio.setAttribute('aria-label', `Use ${m.name}`);
    radio.addEventListener('change', async () => {
      state.settings = { ...state.settings, ...(await api.settings.set({ modelId: m.id })) };
      syncLanguageRow();
    });
    const info = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = m.name;
    const note = document.createElement('div');
    note.className = 'muted small';
    note.textContent = `${m.note} · ${m.downloadMB} MB download`;
    info.append(name, note);
    const ops = document.createElement('div');
    ops.className = 'ops';
    const p = downloads.get(m.id);
    if (m.downloading || p) {
      const bar = document.createElement('progress');
      bar.max = 1;
      if (p && p.total) bar.value = p.done / p.total;
      const pct = document.createElement('span');
      pct.className = 'muted small';
      pct.textContent = p && p.total ? (p.done >= p.total ? 'Unpacking…' : `${Math.floor((p.done / p.total) * 100)}%`) : 'Starting…';
      const cancel = document.createElement('button');
      cancel.className = 'link';
      cancel.textContent = 'Cancel';
      cancel.onclick = () => api.models.cancel(m.id);
      ops.append(bar, pct, cancel);
    } else if (m.installed) {
      const rm = document.createElement('button');
      rm.className = 'link danger';
      rm.textContent = 'Remove';
      rm.onclick = async () => {
        try {
          await api.models.remove(m.id);
        } catch (err) {
          toast(errorText(err), { error: true });
        }
        renderModels();
      };
      ops.append(rm);
    } else {
      const dl = document.createElement('button');
      dl.className = 'btn small-btn';
      dl.textContent = 'Download';
      dl.onclick = () => downloadModel(m.id);
      ops.append(dl);
    }
    row.append(radio, info, ops);
    list.appendChild(row);
  }
}

async function downloadModel(id) {
  downloads.set(id, { done: 0, total: 0 });
  renderModels();
  try {
    const models = await api.models.install(id);
    downloads.delete(id);
    // Select the new model if the current choice is not usable yet.
    if (!models.some((m) => m.id === state.settings.modelId && m.installed)) {
      state.settings = { ...state.settings, ...(await api.settings.set({ modelId: id })) };
      syncLanguageRow();
    }
    toast('Speech model ready');
    $('settings-hint').hidden = true;
  } catch (err) {
    downloads.delete(id);
    if (!/cancelled/i.test(errorText(err))) toast(`Model download failed: ${errorText(err)}`, { error: true, ms: 8000 });
  }
  renderModels();
}

let progressPaint = 0;
api.models.onProgress((p) => {
  if (!downloads.has(p.id)) return;
  downloads.set(p.id, p);
  const now = Date.now();
  if ($('settings').open && now - progressPaint > 300) {
    progressPaint = now;
    renderModels();
  }
});

function syncLanguageRow() {
  const english = state.settings.modelId.endsWith('.en');
  $('set-language').disabled = english;
  $('set-language').value = english ? 'en' : state.settings.language;
}

function syncKeyUi() {
  $('btn-remove-key').hidden = !state.settings.hasApiKey;
  $('set-api-key').placeholder = state.settings.hasApiKey ? 'Key saved' : 'sk-ant-…';
  $('key-status').textContent = state.settings.hasApiKey
    ? 'A key is saved, encrypted by this computer’s keychain.'
    : 'No key saved. Create one at platform.claude.com.';
}

async function fillMicList() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
  const sel = $('set-mic');
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications');
  sel.length = 1;
  devices.forEach((d, i) => {
    const o = document.createElement('option');
    o.value = d.deviceId;
    o.textContent = d.label || `Microphone ${i + 1}`;
    sel.appendChild(o);
  });
  sel.value = state.settings.micDeviceId;
  if (sel.selectedIndex < 0) sel.value = '';
}

async function openSettings(hint) {
  state.settings = await api.settings.get();
  $('settings-hint').hidden = !hint;
  $('settings-hint').textContent = hint || '';
  $('set-system-audio').checked = state.settings.captureSystemAudio;
  $('set-autodetect').checked = state.settings.autoDetectMeetings;
  $('set-summary-model').value = state.settings.summaryModel;
  $('set-mac-method').value = state.settings.macCaptureMethod;
  $('mac-method-row').hidden = $('mac-method-note').hidden = state.settings.platform !== 'darwin';
  $('set-save-audio').checked = state.settings.saveAudio;
  $('set-auto-summarize').checked = state.settings.autoSummarize;
  $('set-shortcut').checked = state.settings.globalShortcut;
  $('set-shortcut-label').textContent = `Start or stop recording from anywhere with ${state.settings.shortcutLabel}`;
  $('set-auto-update').checked = state.settings.autoUpdate;
  $('set-vocabulary').value = state.settings.vocabulary;
  $('set-calendar-titles').checked = state.settings.calendarTitles;
  $('set-ms-client').value = state.settings.msClientId;
  $('set-ms-tenant').value = state.settings.msTenant === 'organizations' ? '' : state.settings.msTenant;
  syncStorageUi();
  syncCalendarUi();
  $('set-g-client').value = state.settings.googleClientId || '';
  $('set-g-secret').value = '';
  $('set-g-secret').placeholder = state.settings.hasGoogleSecret ? 'Saved' : '';
  renderDrive(await api.drive.status());
  $('set-api-key').value = '';
  $('about').textContent = `Vellum ${state.settings.version}. Notes are stored on this ${isMobile ? 'device' : 'computer'}.`;
  syncLanguageRow();
  syncKeyUi();
  await Promise.all([renderModels(), fillMicList()]);
  if (!$('settings').open) $('settings').showModal();
}
$('btn-settings').addEventListener('click', () => openSettings());

function bindSetting(id, key, read) {
  $(id).addEventListener('change', async (e) => {
    state.settings = { ...state.settings, ...(await api.settings.set({ [key]: read(e.target) })) };
  });
}
bindSetting('set-language', 'language', (el) => el.value);
bindSetting('set-mic', 'micDeviceId', (el) => el.value);
bindSetting('set-system-audio', 'captureSystemAudio', (el) => el.checked);
bindSetting('set-autodetect', 'autoDetectMeetings', (el) => el.checked);
bindSetting('set-summary-model', 'summaryModel', (el) => el.value);
bindSetting('set-mac-method', 'macCaptureMethod', (el) => el.value);
bindSetting('set-save-audio', 'saveAudio', (el) => el.checked);
bindSetting('set-auto-summarize', 'autoSummarize', (el) => el.checked);
bindSetting('set-shortcut', 'globalShortcut', (el) => el.checked);
bindSetting('set-auto-update', 'autoUpdate', (el) => el.checked);
bindSetting('set-vocabulary', 'vocabulary', (el) => el.value);
bindSetting('set-calendar-titles', 'calendarTitles', (el) => el.checked);
bindSetting('set-ms-client', 'msClientId', (el) => el.value.trim());
bindSetting('set-ms-tenant', 'msTenant', (el) => el.value.trim() || 'organizations');

// ------------------------------------------------------- Google Drive sync

let driveStatus = { state: 'off', signedIn: false, message: '', lastSync: 0, signIn: null };

function renderDrive(status) {
  if (status) driveStatus = status;
  const s = driveStatus;
  const when = s.lastSync ? new Date(s.lastSync).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  const text =
    s.state === 'syncing' ? 'Syncing…'
    : s.state === 'signing-in' ? 'Waiting for you to enter the code…'
    : s.state === 'error' ? `Sync problem: ${s.message}`
    : s.signedIn ? (when ? `Synced with Google Drive at ${when}` : 'Connected to Google Drive')
    : s.message || 'Not connected';
  $('drive-status').textContent = text;
  $('drive-code').hidden = !s.signIn;
  if (s.signIn) $('drive-user-code').textContent = s.signIn.userCode;
  $('btn-drive-signin').hidden = !!s.signIn;
  $('btn-drive-signin').textContent = s.signedIn ? 'Sign in again' : 'Sign in with Google';
  $('btn-drive-sync').hidden = !s.signedIn || !!s.signIn;
  $('btn-drive-sync').disabled = s.state === 'syncing';
  $('btn-drive-signout').hidden = !s.signedIn;
  // compact indicator in the sidebar
  const side = $('sync-status');
  side.hidden = !s.signedIn && s.state !== 'error';
  side.classList.toggle('problem', s.state === 'error');
  side.textContent = s.state === 'syncing' ? 'Syncing…' : s.state === 'error' ? 'Sync problem' : when ? `Synced ${when}` : 'Sync on';
  side.title = text;
}

api.drive.onStatus(renderDrive);
$('sync-status').addEventListener('click', () => (driveStatus.state === 'error' ? openSettings() : api.drive.syncNow()));
$('btn-drive-signin').addEventListener('click', async () => {
  const btn = $('btn-drive-signin');
  btn.disabled = true;
  try {
    await api.drive.signIn({ clientId: $('set-g-client').value.trim(), clientSecret: $('set-g-secret').value.trim() });
    $('set-g-secret').value = '';
    state.settings = await api.settings.get();
    $('set-g-secret').placeholder = state.settings.hasGoogleSecret ? 'Saved' : '';
  } catch (err) {
    toast(errorText(err), { error: true, ms: 10000 });
  }
  btn.disabled = false;
  renderDrive(await api.drive.status());
});
$('btn-drive-open').addEventListener('click', () => driveStatus.signIn && api.app.openExternal(driveStatus.signIn.verificationUrl));
$('btn-drive-copy').addEventListener('click', async () => {
  if (!driveStatus.signIn) return;
  await navigator.clipboard.writeText(driveStatus.signIn.userCode);
  toast('Code copied');
});
$('btn-drive-cancel').addEventListener('click', async () => {
  await api.drive.cancel();
  renderDrive(await api.drive.status());
});
$('btn-drive-sync').addEventListener('click', () => api.drive.syncNow());
$('btn-drive-signout').addEventListener('click', async () => {
  if (!window.confirm('Stop syncing with Google Drive on this device? Your notes stay here and in Drive.')) return;
  await api.drive.signOut();
  renderDrive(await api.drive.status());
});

function syncCalendarUi() {
  const s = state.settings;
  $('ms-status').textContent = s.msSignedIn ? `Signed in${s.msAccount ? ` as ${s.msAccount}` : ''}` : 'Not signed in';
  $('btn-ms-signout').hidden = !s.msSignedIn;
  $('btn-ms-signin').textContent = s.msSignedIn ? 'Sign in again' : 'Sign in to Microsoft';
}

$('btn-ms-signin').addEventListener('click', async () => {
  const btn = $('btn-ms-signin');
  btn.disabled = true;
  btn.textContent = 'Waiting for your browser…';
  try {
    // Save what is typed first; the change event may not have fired yet.
    await api.settings.set({ msClientId: $('set-ms-client').value.trim(), msTenant: $('set-ms-tenant').value.trim() || 'organizations' });
    state.settings = await api.calendar.signIn();
    toast('Signed in to Microsoft');
  } catch (err) {
    toast(`Microsoft sign-in failed: ${errorText(err)}`, { error: true, ms: 10000 });
  }
  btn.disabled = false;
  syncCalendarUi();
});
$('btn-ms-signout').addEventListener('click', async () => {
  state.settings = await api.calendar.signOut();
  syncCalendarUi();
});

function syncStorageUi() {
  $('data-dir').textContent = state.settings.dataDir;
  $('btn-data-reset').hidden = state.settings.dataDirIsDefault;
  $('markdown-error').hidden = !state.settings.markdownError;
  $('markdown-error').textContent = state.settings.markdownError ? `A Markdown file could not be updated. ${state.settings.markdownError}` : '';
}

async function afterDataMove(out) {
  if (!out) return;
  state.settings = out.settings;
  syncStorageUi();
  toast(out.adopted ? 'Now using the notes already in that folder.' : 'Notes moved. The old copy was left in place as a backup.', { ms: 7000 });
}
$('btn-data-choose').addEventListener('click', async () => {
  try {
    await save();
    await afterDataMove(await api.data.choose());
  } catch (err) {
    toast(`Could not move the notes: ${errorText(err)}`, { error: true, ms: 8000 });
  }
});
$('btn-data-reset').addEventListener('click', async () => {
  try {
    await save();
    await afterDataMove(await api.data.reset());
  } catch (err) {
    toast(`Could not move the notes: ${errorText(err)}`, { error: true, ms: 8000 });
  }
});
$('btn-data-reveal').addEventListener('click', () => api.data.reveal());
$('btn-data-markdown').addEventListener('click', () => api.data.markdown());

// The note files changed underneath us (folder moved, or synced from another computer).
api.data.onChanged(async () => {
  await Promise.all([refreshFolders(), refreshTags()]);
  await refreshList();
  if (!state.note || state.dirty || document.activeElement.closest('#transcript')) return;
  const fresh = await api.notes.get(state.note.id);
  if (!fresh) {
    dropTab(state.note.id);
    showNote(null);
  }
  else if ((fresh.rev || '') !== (state.note.rev || '') || (fresh.transcript || []).length !== (state.note.transcript || []).length) showNote(fresh);
  else refreshLinks();
  if (fresh && state.note && state.note.id === fresh.id) Object.assign(state.note, { pinned: fresh.pinned, folderId: fresh.folderId, tags: fresh.tags, updatedAt: fresh.updatedAt });
});

// New versions are downloaded in the background; the button then restarts into them.
function renderUpdate({ status, version, percent, error, manual }) {
  // `manual`: a Mac app that is not signed opens the new version's disk image instead.
  const btn = $('btn-update');
  btn.hidden = status !== 'downloading' && status !== 'ready';
  btn.disabled = status === 'downloading';
  btn.textContent = status === 'ready' ? (manual ? `Install ${version}` : 'Restart to update') : `Downloading update ${percent}%`;
  btn.title = manual && status === 'ready' ? 'Closes Vellum and opens the new version. Drag it to Applications, then open Vellum again.' : '';
  $('btn-check-update').disabled = ['checking', 'downloading', 'ready'].includes(status);
  $('update-status').textContent = {
    idle: '',
    checking: 'Checking…',
    current: 'You have the latest version.',
    downloading: `Downloading version ${version}…`,
    ready: `Version ${version} is ready. ${manual ? 'Click Install and drag Vellum to Applications.' : 'Restart to update.'}`,
    error: `Could not get the update: ${error}`,
    unsupported: 'Updates work in the installed app only.',
  }[status];
  if (status === 'ready' && error) toast(`The update was not installed: ${error}`, { error: true, ms: 9000 });
}
api.update.onStatus(renderUpdate);
$('btn-check-update').addEventListener('click', () => api.update.check());
$('btn-update').addEventListener('click', async () => {
  await save();
  api.update.install().catch((err) => toast(errorText(err), { error: true }));
});

$('btn-save-key').addEventListener('click', async () => {
  const key = $('set-api-key').value.trim();
  if (!key) return;
  try {
    state.settings.hasApiKey = await api.settings.setApiKey(key);
    $('set-api-key').value = '';
    $('settings-hint').hidden = true;
    toast('API key saved');
  } catch (err) {
    toast(errorText(err), { error: true });
  }
  syncKeyUi();
});
$('btn-remove-key').addEventListener('click', async () => {
  state.settings.hasApiKey = await api.settings.setApiKey('');
  syncKeyUi();
});

// --------------------------------------------------------------------- boot

async function backToSearch() {
  if (fullBoard() && state.note) await backToList();
  $('search').focus();
}

api.app.onMenu((cmd) => {
  if (cmd === 'new-note') newNote();
  else if (cmd === 'toggle-record') $('btn-record').click();
  else if (cmd === 'export') exportNote();
  else if (cmd === 'settings') openSettings();
  else if (cmd === 'search') backToSearch();
  else if (cmd === 'close-tab' && !document.querySelector('dialog[open]')) {
    if (state.note) closeTab(state.note.id);
    else window.close();
  }
});

window.addEventListener('beforeunload', () => {
  if (state.dirty) save();
});
window.addEventListener('blur', save);

(async function init() {
  state.settings = await api.settings.get();
  document.body.classList.toggle('mac', state.settings.platform === 'darwin');
  document.body.classList.toggle('can-record', !!state.settings.canRecord);
  state.meeting = await api.meeting.detect();
  await Promise.all([refreshFolders(), refreshTags()]);
  await refreshList();
  renderDrive(await api.drive.status());
  renderUpdate(await api.update.status());
  setPane('list');
  const last = restoreTabs();
  if (last) await openNote(last);
  else if (state.notes.length && (isMobile ? wide.matches : layout === 'list')) await openNote(state.notes[0].id, { browse: true });
})();
