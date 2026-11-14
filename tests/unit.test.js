'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { NoteStore } = require('../src/main/store');
const { parse } = require('../src/main/meeting-detect');
const { cleanText } = require('../src/main/engine');

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'noteapp-unit-'));
}

test('notes persist, search and trash', () => {
  const dir = tmp();
  let store = new NoteStore(dir);
  const a = store.create({ title: 'Alpha' });
  store.update(a.id, { text: 'budget review', content: { ops: [{ insert: 'budget review\n' }] } });
  const b = store.create({ title: 'Beta', kind: 'meeting' });
  store.appendTranscript(b.id, [{ start: 1, duration: 2, text: 'ship it on Friday' }]);

  store = new NoteStore(dir); // reload from disk
  assert.equal(store.list().length, 2);
  assert.deepEqual(store.list({ query: 'BUDGET' }).map((n) => n.title), ['Alpha']);
  assert.deepEqual(store.list({ query: 'friday ship' }).map((n) => n.title), ['Beta']);
  assert.deepEqual(store.list({ filter: 'meetings' }).map((n) => n.title), ['Beta']);

  store.update(a.id, { pinned: true });
  assert.equal(store.list()[0].title, 'Alpha');
  store.update(a.id, { trashed: true });
  assert.equal(store.list().length, 1);
  assert.equal(store.list({ filter: 'trash' }).length, 1);
  store.emptyTrash();
  assert.equal(new NoteStore(dir).list({ filter: 'trash' }).length, 0);
  assert.throws(() => store.update('../../etc/passwd', {}), /not found/i);
  assert.throws(() => store._file('../x'), /Invalid/);
});

test('folders hold notes and survive reload', () => {
  const dir = path.join(tmp(), 'notes');
  let store = new NoteStore(dir);
  const work = store.createFolder('  Work  ');
  assert.equal(work.name, 'Work');
  assert.throws(() => store.createFolder('work'), /already exists/);
  assert.throws(() => store.createFolder('   '), /Enter a folder name/);
  const a = store.create({ title: 'In folder', folderId: work.id });
  const b = store.create({ title: 'Loose', folderId: 'not-a-folder' });
  assert.equal(b.folderId, null);

  store = new NoteStore(dir);
  assert.deepEqual(store.listFolders().map((f) => [f.name, f.count]), [['Work', 1]]);
  assert.deepEqual(store.list({ filter: `folder:${work.id}` }).map((n) => n.title), ['In folder']);
  assert.equal(store.list().length, 2);
  store.update(b.id, { folderId: work.id });
  assert.equal(store.listFolders()[0].count, 2);
  store.update(a.id, { trashed: true });
  assert.equal(store.listFolders()[0].count, 1);
  store.renameFolder(work.id, 'Clients');
  assert.equal(new NoteStore(dir).listFolders()[0].name, 'Clients');

  store.deleteFolder(work.id);
  store = new NoteStore(dir);
  assert.equal(store.listFolders().length, 0);
  assert.equal(store.get(b.id).folderId, null); // notes are kept, just unfiled
  assert.equal(store.list().length, 1);
});

test('a corrupt note file does not break loading', () => {
  const dir = tmp();
  new NoteStore(dir).create({ title: 'ok' });
  fs.writeFileSync(path.join(dir, 'broken.json'), '{nope');
  assert.equal(new NoteStore(dir).list().length, 1);
});

test('meeting app detection', () => {
  const win = '"Zoom.exe","1","Console","1","1 K"\n"CptHost.exe","2","Console","1","1 K"\n"ms-teams.exe","3","Console","1","1 K"\n';
  assert.deepEqual(parse(win.toLowerCase()), { zoomMeeting: true, zoomRunning: true, teamsRunning: true });
  const mac = '/Applications/zoom.us.app/Contents/MacOS/zoom.us\n/Applications/zoom.us.app/Contents/Frameworks/CptHost.app/Contents/MacOS/CptHost\n';
  assert.deepEqual(parse(mac.toLowerCase()), { zoomMeeting: true, zoomRunning: true, teamsRunning: false });
  const idle = '/Applications/zoom.us.app/Contents/MacOS/zoom.us\n/Applications/Microsoft Teams.app/Contents/MacOS/MSTeams\n/usr/sbin/notcpthostd\n';
  assert.deepEqual(parse(idle.toLowerCase()), { zoomMeeting: false, zoomRunning: true, teamsRunning: true });
});

test('transcript text cleanup drops non-speech', () => {
  assert.equal(cleanText(' [BLANK_AUDIO] '), '');
  assert.equal(cleanText('(music playing)'), '');
  assert.equal(cleanText('...'), '');
  assert.equal(cleanText('  Hello   there. [laughs]'), 'Hello there.');
});

test('markdown export and summary formatting', async () => {
  const md = await import('../src/renderer/delta-md.js');
  const delta = {
    ops: [
      { insert: 'Plan' }, { insert: '\n', attributes: { header: 2 } },
      { insert: 'Some ' }, { insert: 'bold', attributes: { bold: true } }, { insert: ' text\nfirst' },
      { insert: '\n', attributes: { list: 'ordered' } }, { insert: 'second' }, { insert: '\n', attributes: { list: 'ordered' } },
      { insert: 'todo' }, { insert: '\n', attributes: { list: 'unchecked' } },
    ],
  };
  assert.equal(md.deltaToMarkdown(delta), '## Plan\nSome **bold** text\n1. first\n2. second\n- [ ] todo');
  assert.equal(md.formatTime(3725), '1:02:05');
  const out = md.noteToMarkdown({ title: 'T', content: delta, transcript: [{ start: 65, text: 'hi' }] });
  assert.match(out, /^# T\n/);
  assert.match(out, /## Transcript\n\n\[01:05\] hi/);
  const s = md.summaryToDelta({ summary: 'S', key_points: ['k'], decisions: [], action_items: [{ task: 'do', owner: 'Sam' }] });
  assert.match(md.deltaToMarkdown(s), /## Summary\nS\n## Key points\n- k\n## Action items\n- \[ \] Sam: do/);
});
