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

test('tags, transcript editing and echo removal', () => {
  const dir = path.join(tmp(), 'notes');
  const store = new NoteStore(dir);
  const n = store.create({ title: 'Tagged' });
  store.update(n.id, { tags: ['#Work', 'work', 'Q4 plan', ''] });
  assert.deepEqual(store.get(n.id).tags, ['work', 'q4-plan']);
  assert.deepEqual(store.listTags(), [{ name: 'q4-plan', count: 1 }, { name: 'work', count: 1 }]);
  assert.equal(store.list({ filter: 'tag:work' }).length, 1);
  assert.equal(store.list({ query: '#q4' }).length, 1);

  store.appendTranscript(n.id, [{ id: 'b', start: 9, text: 'second' }, { id: 'a', start: 2, text: 'frist' }]);
  assert.deepEqual(store.get(n.id).transcript.map((s) => s.id), ['a', 'b']); // kept in time order
  store.editSegment(n.id, 'a', '  first  ');
  assert.equal(store.get(n.id).transcript[0].text, 'first');
  store.editSegment(n.id, 'b', '');
  store.removeSegments(n.id, ['zzz']);
  assert.equal(new NoteStore(dir).get(n.id).transcript.length, 1);

  const { isEcho } = require('../src/main/engine');
  assert.equal(isEcho('so we should ship on friday', 'So, we should ship it on Friday then.'), true);
  assert.equal(isEcho('I disagree with that plan', 'So we should ship on Friday'), false);
  assert.equal(isEcho('yes', 'yes'), false); // too short to judge
});

test('custom vocabulary', () => {
  const { parseVocabulary, applyVocabulary } = require('../src/main/vocab');
  const v = parseVocabulary('Kubernetes\ncooper netties = Kubernetes\nbob johnson => Bob Johnson\n\n = bad\n');
  assert.equal(applyVocabulary('we run kubernetes and cooper  netties, said bob johnson. kubernetesx', v), 'we run Kubernetes and Kubernetes, said Bob Johnson. kubernetesx');
  assert.deepEqual(v.terms, ['Kubernetes', 'Bob Johnson']);
  assert.equal(applyVocabulary('a.b (c)', parseVocabulary('a.b (c) = ok')), 'ok');
});

test('saved audio is a valid, seekable WAV', async () => {
  const { WavWriter, serveFile } = require('../src/main/audio-file');
  const file = path.join(tmp(), 'a.wav');
  const w = new WavWriter(file);
  w.write([new Float32Array([0.5, -0.5, 1]), new Float32Array([0.5, 0, 1])]);
  w.write([null, new Float32Array([0.25])]);
  w.close();
  const buf = fs.readFileSync(file);
  assert.equal(buf.length, 44 + 8);
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
  assert.equal(buf.readUInt32LE(40), 8);
  assert.equal(buf.readUInt32LE(24), 16000);
  assert.equal(buf.readInt16LE(44), 32767); // 0.5 + 0.5 mixed, clipped at full scale
  assert.equal(buf.readInt16LE(48), 32767);

  const whole = serveFile(file, null);
  assert.equal(whole.status, 200);
  const part = serveFile(file, 'bytes=44-47');
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 44-47/52');
  assert.equal(Buffer.from(await part.arrayBuffer()).length, 4);
  assert.equal(serveFile(file, 'bytes=900-').status, 416);
  assert.equal(serveFile(path.join(tmp(), 'missing.wav'), null).status, 404);
});

test('calendar: picks the meeting a recording belongs to', () => {
  const { pickEvent } = require('../src/main/calendar');
  const now = new Date('2026-03-02T15:02:00Z');
  const ev = (subject, start, end, extra = {}) => ({ subject, start: { dateTime: start }, end: { dateTime: end }, ...extra });
  const events = [
    ev('All hands', '2026-03-02T00:00:00.0000000', '2026-03-03T00:00:00.0000000', { isAllDay: true }),
    ev('Focus block', '2026-03-02T14:00:00.0000000', '2026-03-02T16:00:00.0000000'),
    ev('Earlier call', '2026-03-02T13:00:00.0000000', '2026-03-02T14:00:00.0000000', { isOnlineMeeting: true }),
    ev('Cancelled sync', '2026-03-02T15:00:00.0000000', '2026-03-02T15:30:00.0000000', { isOnlineMeeting: true, isCancelled: true }),
    ev('Pricing review', '2026-03-02T15:00:00.0000000', '2026-03-02T15:30:00.0000000', {
      isOnlineMeeting: true,
      onlineMeetingProvider: 'teamsForBusiness',
      attendees: [{ emailAddress: { name: 'Sam Lee', address: 's@x.com' } }, { emailAddress: { address: 'p@x.com' } }, { emailAddress: { name: 'Sam Lee' } }],
    }),
    ev('Later', '2026-03-02T16:00:00.0000000', '2026-03-02T17:00:00.0000000', { isOnlineMeeting: true }),
  ];
  const got = pickEvent(events, now);
  assert.equal(got.subject, 'Pricing review');
  assert.equal(got.source, 'Teams meeting');
  assert.deepEqual(got.attendees, ['Sam Lee', 'p@x.com']);
  assert.equal(pickEvent([events[1]], now).subject, 'Focus block'); // in-person meetings still count
  assert.equal(pickEvent([ev('Zoom', '2026-03-02T15:05:00', '2026-03-02T15:30:00', { location: { displayName: 'https://acme.zoom.us/j/1' } })], now).source, 'Zoom meeting');
  assert.equal(pickEvent([events[0], events[2], events[5]], now), null);
});

test('calendar: sign-in, token refresh and lookup against a mock Microsoft service', async () => {
  const http = require('http');
  const { Calendar } = require('../src/main/calendar');
  const seen = {};
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const json = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      if (url.pathname === '/contoso/oauth2/v2.0/token') {
        const p = new URLSearchParams(body);
        seen[p.get('grant_type')] = Object.fromEntries(p);
        if (p.get('grant_type') === 'refresh_token' && p.get('refresh_token') !== 'r1') {
          return json(400, { error: 'invalid_grant', error_description: 'AADSTS70000: The token expired.\r\nTrace ID: 1' });
        }
        return json(200, { access_token: 'at', refresh_token: p.get('grant_type') === 'refresh_token' ? 'r2' : 'r1' });
      }
      if (req.headers.authorization !== 'Bearer at') return json(401, {});
      if (url.pathname === '/v1.0/me') return json(200, { mail: 'me@contoso.com' });
      if (url.pathname === '/v1.0/me/calendarView') {
        seen.view = url.searchParams;
        const start = new Date(Date.now() - 60e3).toISOString().replace('Z', '');
        const end = new Date(Date.now() + 1800e3).toISOString().replace('Z', '');
        return json(200, { value: [{ subject: 'Weekly sync', start: { dateTime: start }, end: { dateTime: end }, isOnlineMeeting: true, onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/1' } }] });
      }
      json(404, {});
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const cal = new Calendar({ clientId: 'cid', tenant: 'contoso', authBase: base, graphBase: `${base}/v1.0` });
  try {
    // The "browser": follow the authorize link by calling the redirect URI with a code.
    const out = await cal.signIn(async (authUrl) => {
      const u = new URL(authUrl);
      assert.equal(u.pathname, '/contoso/oauth2/v2.0/authorize');
      assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
      assert.match(u.searchParams.get('scope'), /Calendars\.Read/);
      const redirect = u.searchParams.get('redirect_uri');
      assert.match(redirect, /^http:\/\/localhost:\d+$/);
      const bad = await fetch(`${redirect}/?code=abc&state=wrong`);
      assert.match(await bad.text(), /not valid/);
      await fetch(`${redirect}/?code=abc&state=${u.searchParams.get('state')}`);
    });
    assert.deepEqual([out.refreshToken, out.account], ['r1', 'me@contoso.com']);
    assert.equal(seen.authorization_code.code, 'abc');
    assert.ok(seen.authorization_code.code_verifier.length >= 43);

    const tok = await cal.refresh('r1');
    assert.deepEqual(tok, { accessToken: 'at', refreshToken: 'r2' });
    const meeting = await cal.currentMeeting(tok.accessToken);
    assert.equal(meeting.subject, 'Weekly sync');
    assert.equal(meeting.source, 'Teams meeting');
    assert.ok(seen.view.get('startDateTime') && seen.view.get('endDateTime'));
    await assert.rejects(cal.refresh('stale'), /The token expired\.$/);
    await assert.rejects(new Calendar({ clientId: '' }).signIn(() => {}), /client\) ID/);
  } finally {
    server.close();
  }
});

test('Word and PDF export content', async () => {
  const { toDocx, toHtml, deltaLines } = require('../src/main/export');
  const note = {
    title: 'Plan <1>',
    tags: ['work'],
    meeting: { source: 'Teams meeting', startedAt: Date.now(), attendees: ['Sam'] },
    content: { ops: [{ insert: 'Head' }, { insert: '\n', attributes: { header: 2 } }, { insert: 'x ' }, { insert: 'b', attributes: { bold: true } }, { insert: '\ntodo' }, { insert: '\n', attributes: { list: 'unchecked' } }] },
    transcript: [{ start: 65, text: 'hi <there>', speaker: 'me' }],
  };
  assert.deepEqual(deltaLines(note.content).map((l) => [l.attrs.header || l.attrs.list || '', l.runs.map((r) => r.text).join('')]), [[2, 'Head'], ['', 'x b'], ['unchecked', 'todo']]);
  const buf = await toDocx(note, () => null);
  assert.equal(buf.subarray(0, 2).toString(), 'PK');
  assert.ok(buf.length > 5000);
  const html = toHtml(note, '<p>body</p>');
  assert.match(html, /Plan &lt;1&gt;/);
  assert.match(html, /<b>Me:<\/b> hi &lt;there&gt;/);
  assert.match(html, /Attendees: Sam/);
});

test('moving notes to another folder copies them and keeps the original', () => {
  const { migrate, hasNotes } = require('../src/main/data-dir');
  const a = tmp();
  const b = path.join(tmp(), 'OneDrive', 'Note App Data');
  let store = new NoteStore(path.join(a, 'notes'));
  const folder = store.createFolder('Work');
  const note = store.create({ title: 'Keep me', folderId: folder.id });
  fs.mkdirSync(path.join(a, 'audio'));
  fs.writeFileSync(path.join(a, 'audio', `${note.id}.wav`), 'x');

  assert.deepEqual(migrate(a, b), { adopted: false });
  store = new NoteStore(path.join(b, 'notes'));
  assert.equal(store.get(note.id).title, 'Keep me');
  assert.equal(store.listFolders()[0].count, 1);
  assert.ok(fs.existsSync(path.join(b, 'audio', `${note.id}.wav`)));
  assert.ok(hasNotes(a), 'original left in place');

  // A folder that already has notes (the second computer) is used as it is.
  const c = tmp();
  new NoteStore(path.join(c, 'notes')).create({ title: 'Other machine' });
  assert.deepEqual(migrate(c, b), { adopted: true });
  assert.equal(new NoteStore(path.join(b, 'notes')).list().length, 1);
});

test('edits from two computers: both versions are kept', () => {
  const dir = path.join(tmp(), 'notes');
  const a = new NoteStore(dir); // this computer
  const b = new NoteStore(dir); // the other computer, same synced folder
  const body = (t) => ({ ops: [{ insert: `${t}\n` }] });
  const note = a.create({ title: 'Plan' });
  const v1 = a.update(note.id, { content: body('first'), text: 'first' }, { base: '' });
  assert.equal(a.takeConflicts().length, 0);
  assert.ok(v1.rev);
  const opened = v1.rev; // both computers have this version open

  // The other computer saves; then this one saves a different edit from the same starting point.
  b.refresh();
  b.update(note.id, { content: body('from laptop'), text: 'from laptop' }, { base: opened });
  assert.equal(b.takeConflicts().length, 0);
  const mine = a.update(note.id, { content: body('from desktop'), text: 'from desktop' }, { base: opened });
  const [conflict] = a.takeConflicts();
  assert.ok(conflict, 'clash detected');
  assert.equal(a.get(note.id).text, 'from desktop'); // my edit stays where I was typing
  const copy = a.get(conflict.copyId);
  assert.equal(copy.text, 'from laptop');
  assert.match(copy.title, /^Plan \(version from another computer\)$/);
  assert.equal(new NoteStore(dir).list().length, 2);

  // Continuing to type afterwards is not a new clash.
  a.update(note.id, { content: body('from desktop!'), text: 'from desktop!' }, { base: mine.rev });
  assert.equal(a.takeConflicts().length, 0);

  // Things that are not edits to the text never count as a clash:
  // transcript lines arriving during a recording, pinning, tags, moving folders.
  const rev = a.get(note.id).rev;
  a.appendTranscript(note.id, [{ id: 'x', start: 1, text: 'hello' }]);
  a.update(note.id, { pinned: true });
  a.update(note.id, { tags: ['t'] });
  a.update(note.id, { content: body('typing during a meeting'), text: 't' }, { base: rev });
  assert.equal(a.takeConflicts().length, 0);

  // The same text saved on both sides is not a clash either.
  b.refresh();
  const same = a.get(note.id).rev;
  b.update(note.id, { content: body('identical'), text: 'identical' }, { base: same });
  a.update(note.id, { content: body('identical'), text: 'identical' }, { base: same });
  assert.equal(a.takeConflicts().length, 0);

  // A pin made elsewhere is merged with a text edit made here, not overwritten.
  b.refresh();
  const r2 = a.get(note.id).rev;
  b.update(note.id, { pinned: false, tags: ['remote'] });
  a.update(note.id, { content: body('local text'), text: 'local text' }, { base: r2 });
  assert.equal(a.takeConflicts().length, 0);
  assert.deepEqual([a.get(note.id).tags, a.get(note.id).pinned, a.get(note.id).text], [['remote'], false, 'local text']);
});

test('changes and conflict files left by a sync service are picked up', () => {
  const dir = path.join(tmp(), 'notes');
  const a = new NoteStore(dir);
  const b = new NoteStore(dir);
  const n = a.create({ title: 'Shared' });
  const gone = a.create({ title: 'Deleted elsewhere' });
  assert.equal(a.refresh(), false, 'own writes are not reported as outside changes');
  assert.equal(b.refresh(), true);
  assert.equal(b.list().length, 2);
  b.update(n.id, { title: 'Renamed elsewhere' });
  b.remove(gone.id);
  b.createFolder('From laptop');
  assert.equal(a.refresh(), true);
  assert.deepEqual(a.list().map((x) => x.title), ['Renamed elsewhere']);
  assert.equal(a.listFolders()[0].name, 'From laptop');

  // OneDrive / Google Drive style duplicates of one note
  const file = path.join(dir, `${n.id}.json`);
  const other = { ...JSON.parse(fs.readFileSync(file, 'utf8')), text: 'the other side', content: { ops: [{ insert: 'the other side\n' }] } };
  fs.writeFileSync(path.join(dir, `${n.id}-LAPTOP.json`), JSON.stringify(other));
  fs.copyFileSync(file, path.join(dir, `${n.id} (1).json`)); // identical duplicate: just removed
  fs.writeFileSync(path.join(dir, 'desktop.ini.json'), '{"not":"a note"}');
  assert.equal(a.refresh(), true);
  assert.deepEqual(a.list().map((x) => x.title).sort(), ['Renamed elsewhere', 'Renamed elsewhere (conflict copy)']);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes('LAPTOP') || f.includes('(1)')), []);
  assert.ok(fs.existsSync(path.join(dir, 'desktop.ini.json')), 'unrelated files are left alone');
  // Another computer adopting the same stray file ends up with the same note, not a third copy.
  fs.writeFileSync(path.join(dir, `${n.id}-LAPTOP.json`), JSON.stringify(other));
  b.refresh();
  assert.equal(new NoteStore(dir).list().length, 2);
});
