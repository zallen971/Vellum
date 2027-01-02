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
  assert.deepEqual(store.list({ filter: 'canvases' }), []);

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

// ------------------------------------------------------- Google Drive sync

async function driveRig() {
  const { startMockGoogle } = require('./mock-google');
  const { GoogleDrive } = require('../src/shared/gdrive');
  const google = await startMockGoogle();
  const drive = (refreshToken = 'refresh1') =>
    new GoogleDrive({ clientId: 'cid', clientSecret: 'sec', refreshToken, authBase: google.base, apiBase: google.base, sleep: () => Promise.resolve() });
  return { google, drive };
}

test('Google sign-in with a device code', async () => {
  const { google, drive } = await driveRig();
  try {
    const d = drive('');
    const start = await d.startSignIn();
    assert.deepEqual([start.userCode, start.verificationUrl], ['ABCD-EFGH', 'https://www.google.com/device']);
    setTimeout(() => (google.state.approved = true), 30);
    const sleeper = () => new Promise((r) => setTimeout(r, 10));
    d.sleep = sleeper;
    assert.equal(await d.finishSignIn(start), 'refresh1');
    assert.ok(google.state.polls >= 2, 'kept polling while the code was not entered yet');
    assert.ok(await d.ensureFolder());

    await assert.rejects(drive('revoked').ensureFolder(), (e) => e.code === 'signed_out');
    const { GoogleDrive } = require('../src/shared/gdrive');
    await assert.rejects(new GoogleDrive({ clientId: '', clientSecret: '' }).startSignIn(), /client ID/);
    await assert.rejects(new GoogleDrive({ clientId: 'wrong', clientSecret: 'sec', authBase: google.base }).startSignIn(), /Limited Input/);
    let cancel = false;
    google.state.approved = false;
    const d2 = drive('');
    d2.sleep = async () => (cancel = true);
    await assert.rejects(d2.finishSignIn(await d2.startSignIn(), { cancelled: () => cancel }), (e) => e.code === 'cancelled');
  } finally {
    google.close();
  }
});

test('Google Drive sync between two devices', async () => {
  const { syncOnce, emptyState } = require('../src/shared/sync');
  const { google, drive } = await driveRig();
  const body = (t) => ({ ops: [{ insert: `${t}\n` }] });
  try {
    const desk = { store: new NoteStore(path.join(tmp(), 'notes')), drive: drive(), state: emptyState() };
    const phone = { store: new NoteStore(path.join(tmp(), 'notes')), drive: drive(), state: emptyState() };
    const sync = async (d) => syncOnce(d);

    // first sync uploads everything; the phone then receives it
    const work = desk.store.createFolder('Work');
    const a = desk.store.create({ title: 'Alpha', folderId: work.id });
    desk.store.update(a.id, { content: body('one'), text: 'one' });
    const b = desk.store.create({ title: 'Beta' });
    assert.deepEqual(await sync(desk), { changedLocal: false, pulled: 0, pushed: 3, deleted: 0, conflicts: 0 });
    let r = await sync(phone);
    assert.deepEqual([r.pulled, r.pushed, r.changedLocal], [2, 0, true]);
    assert.equal(phone.store.get(a.id).text, 'one');
    assert.equal(phone.store.listFolders()[0].name, 'Work');
    assert.equal(phone.store.list({ filter: `folder:${work.id}` }).length, 1);

    // nothing changed: a sync pass transfers nothing
    const before = google.state.requests.length;
    assert.deepEqual(await sync(desk), { changedLocal: false, pulled: 0, pushed: 0, deleted: 0, conflicts: 0 });
    assert.deepEqual(await sync(phone), { changedLocal: false, pulled: 0, pushed: 0, deleted: 0, conflicts: 0 });
    assert.ok(google.state.requests.slice(before).every((q) => q === 'GET /drive/v3/files'), 'only listings, no transfers');

    // an edit on the phone reaches the desktop, and the reverse
    phone.store.update(a.id, { content: body('two'), text: 'two' });
    assert.equal((await sync(phone)).pushed, 1);
    assert.equal((await sync(desk)).pulled, 1);
    assert.equal(desk.store.get(a.id).text, 'two');
    desk.store.update(b.id, { tags: ['x'], pinned: true });
    await sync(desk);
    await sync(phone);
    assert.deepEqual([phone.store.get(b.id).tags, phone.store.get(b.id).pinned], [['x'], true]);

    // a new note made on the phone, and a folder made on each side
    const c = phone.store.create({ title: 'From phone' });
    phone.store.createFolder('Phone folder');
    desk.store.createFolder('Desk folder');
    await sync(phone);
    await sync(desk);
    await sync(phone);
    assert.ok(desk.store.get(c.id));
    for (const d of [desk, phone]) assert.deepEqual(d.store.listFolders().map((f) => f.name), ['Desk folder', 'Phone folder', 'Work']);

    // the same note edited on both before syncing: both versions survive on both devices
    desk.store.update(a.id, { content: body('desk edit'), text: 'desk edit' });
    phone.store.update(a.id, { content: body('phone edit'), text: 'phone edit' });
    await sync(desk);
    r = await sync(phone);
    assert.equal(r.conflicts, 1);
    assert.equal(phone.store.get(a.id).text, 'phone edit');
    await sync(desk);
    for (const d of [desk, phone]) {
      const texts = d.store.list().filter((n) => n.title.startsWith('Alpha')).map((n) => d.store.get(n.id).text).sort();
      assert.deepEqual(texts, ['desk edit', 'phone edit']);
      assert.equal(d.store.list().filter((n) => /version from another device/.test(n.title)).length, 1);
    }
    assert.equal((await sync(phone)).conflicts, 0, 'a conflict is reported once');

    // deleting for good on one device removes it from the other; Trash is just a flag
    desk.store.update(b.id, { trashed: true });
    await sync(desk);
    await sync(phone);
    assert.equal(phone.store.list({ filter: 'trash' }).length, 1);
    phone.store.remove(b.id);
    assert.equal((await sync(phone)).deleted, 1);
    r = await sync(desk);
    assert.deepEqual([r.deleted, r.changedLocal], [1, true]);
    assert.equal(desk.store.get(b.id), null);
    await sync(phone);
    assert.equal([...google.files.values()].filter((f) => f.name === `${b.id}.json`).length, 0);

    // deleted on one device but edited on the other: the edit wins
    desk.store.remove(c.id);
    phone.store.update(c.id, { content: body('still needed'), text: 'still needed' });
    await sync(phone);
    await sync(desk);
    assert.equal(desk.store.get(c.id).text, 'still needed');

    // a brand-new device joins and gets everything
    const tablet = { store: new NoteStore(path.join(tmp(), 'notes')), drive: drive(), state: emptyState() };
    await sync(tablet);
    assert.equal(tablet.store.list().length, desk.store.list().length);
    // exactly one Drive file per note
    const names = [...google.files.values()].filter((f) => f.name.endsWith('.json')).map((f) => f.name);
    assert.equal(new Set(names).size, names.length);

    // the Drive folder is deleted by hand: the next sync rebuilds it without losing notes
    for (const id of [...google.files.keys()]) google.files.delete(id);
    await sync(desk);
    assert.equal([...google.files.values()].filter((f) => /^[a-f0-9-]{36}\.json$/.test(f.name)).length, desk.store.list().length + desk.store.list({ filter: 'trash' }).length);
  } finally {
    google.close();
  }
});

test('Windows icon and app ID are set up for the taskbar', () => {
  const root = path.join(__dirname, '..');
  const pkg = require(path.join(root, 'package.json'));
  const main = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
  const id = /const WINDOWS_APP_ID = '([^']+)'/.exec(main);
  assert.ok(id, 'main.js declares the Windows app ID');
  assert.equal(id[1], pkg.build.appId, 'app ID matches the one the installer gives the shortcuts');
  assert.match(main, /app\.setAppUserModelId\(WINDOWS_APP_ID\)/);

  // build/icon.ico (used for the program file and installer) and the copy the
  // window uses: every size the taskbar asks for, as plain bitmaps.
  for (const file of ['build/icon.ico', 'src/assets/icon.ico']) {
    const ico = fs.readFileSync(path.join(root, file));
    assert.equal(ico.readUInt16LE(2), 1, `${file} is an icon file`);
    const sizes = [];
    for (let i = 0; i < ico.readUInt16LE(4); i++) {
      const e = 6 + i * 16;
      const offset = ico.readUInt32LE(e + 12);
      sizes.push(ico[e] || 256);
      assert.notEqual(ico.subarray(offset, offset + 4).toString('latin1'), '\x89PNG', `${file}: ${ico[e] || 256}px frame is a bitmap`);
    }
    for (const want of [16, 24, 32, 48, 256]) assert.ok(sizes.includes(want), `${file} has a ${want}px icon`);
  }
  assert.ok(fs.statSync(path.join(root, 'src', 'assets', 'icon.png')).size > 1000);
});

test('Vellum takes over the data folder left by Note App', () => {
  const { adoptLegacyFolder } = require('../src/main/data-dir');
  const appData = tmp();
  const legacy = path.join(appData, 'Note App');
  const current = path.join(appData, 'Vellum');
  const store = new NoteStore(path.join(legacy, 'notes'));
  const n = store.create({ title: 'From Note App' });
  fs.writeFileSync(path.join(legacy, 'settings.json'), JSON.stringify({ modelId: 'base.en' }));
  fs.mkdirSync(path.join(legacy, 'models', 'base.en'), { recursive: true });
  fs.writeFileSync(path.join(legacy, 'models', 'base.en', '.complete'), 'x');
  fs.mkdirSync(current); // Electron may already have created the new folder
  fs.mkdirSync(path.join(current, 'Local Storage'));

  assert.deepEqual(adoptLegacyFolder(legacy, current).sort(), ['models', 'notes', 'settings.json']);
  assert.equal(new NoteStore(path.join(current, 'notes')).get(n.id).title, 'From Note App');
  assert.ok(fs.existsSync(path.join(current, 'models', 'base.en', '.complete')));
  assert.match(fs.readFileSync(path.join(legacy, 'MOVED TO VELLUM.txt'), 'utf8'), /Vellum/);

  // Runs once: a set-up Vellum folder is never touched again.
  fs.writeFileSync(path.join(legacy, 'settings.json'), '{"stale":true}');
  assert.deepEqual(adoptLegacyFolder(legacy, current), []);
  assert.equal(JSON.parse(fs.readFileSync(path.join(current, 'settings.json'), 'utf8')).modelId, 'base.en');
  // Nothing to do without an old folder.
  assert.deepEqual(adoptLegacyFolder(path.join(appData, 'missing'), path.join(appData, 'Other')), []);
});

test('Google Drive sync keeps using a folder created before the rename', async () => {
  const { google, drive } = await driveRig();
  try {
    const old = { id: 'legacy1', name: 'Note App Sync', parents: [], mimeType: 'application/vnd.google-apps.folder', content: '', modifiedTime: new Date().toISOString() };
    google.files.set(old.id, old);
    assert.equal(await drive().ensureFolder(), 'legacy1', 'existing folder reused');
    google.files.delete('legacy1');
    const made = await drive().ensureFolder();
    assert.equal(google.files.get(made).name, 'Vellum Sync', 'new setups get the new name');
  } finally {
    google.close();
  }
});

test('board cards: preview lines, ticking an item, colors', async () => {
  const { setChecked } = await import('../src/renderer/delta-md.js');
  const content = { ops: [
    { insert: 'Shopping' }, { insert: '\n', attributes: { header: 2 } },
    { insert: '\n' }, { insert: { image: 'data:x' } }, { insert: '\nTape' }, { insert: '\n', attributes: { list: 'checked' } },
    { insert: 'Screws' }, { insert: '\n\n', attributes: { list: 'unchecked' } }, // one op ending two lines
    { insert: 'Done\n' },
  ] };
  const lines = NoteStore.preview(content);
  assert.deepEqual(lines.map((l) => [l.i, l.text, l.list, l.header]), [
    [0, 'Shopping', '', true], [2, '[Picture]', '', false], [3, 'Tape', 'checked', false],
    [4, 'Screws', 'unchecked', false], [5, '', 'unchecked', false], [6, 'Done', '', false],
  ]);
  const states = (c) => NoteStore.preview(c).filter((l) => l.list).map((l) => l.list);
  assert.deepEqual(states(setChecked(content, 4, true)), ['checked', 'checked', 'unchecked']);
  assert.deepEqual(states(setChecked(content, 5, true)), ['checked', 'unchecked', 'checked']);
  assert.deepEqual(states(setChecked(content, 3, false)), ['unchecked', 'unchecked', 'unchecked']);
  assert.equal(setChecked(content, 6, true), null, 'not a checklist item');
  assert.equal(NoteStore.preview(null).length, 0);

  const store = new NoteStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'noteapp-')), 'notes'));
  const n = store.create({ title: 'A' });
  store.update(n.id, { title: 'B' });
  const { updatedAt, rev } = store.get(n.id);
  await new Promise((r) => setTimeout(r, 5));
  const meta = NoteStore.meta(store.update(n.id, { color: 'mint' }));
  assert.deepEqual([meta.color, meta.updatedAt, meta.rev], ['mint', updatedAt, rev], 'recolouring does not reorder the board or look like an edit');
  assert.equal(store.update(n.id, { color: 'x" onclick' }).color, '');
});

test('canvas notes: drawings are kept safe and searchable', () => {
  const store = new NoteStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'noteapp-')), 'notes'));
  const { id } = store.create({ title: 'Login page' });
  const drawing = (x) => ({ elements: [{ id: 'a', type: 'rectangle', x }], files: {}, background: '#ffffff' });
  const first = store.update(id, { kind: 'canvas', canvas: drawing(1), text: 'Sign in' }, { base: '' }).rev;
  assert.ok(first);
  assert.deepEqual(store.list({ query: 'sign' }).map((n) => n.id), [id]);

  const { updatedAt } = store.get(id);
  const meta = NoteStore.meta(store.update(id, { thumb: 'data:image/png;base64,AA==' }));
  assert.deepEqual([meta.thumb, meta.rev, meta.updatedAt], ['data:image/png;base64,AA==', first, updatedAt], 'a new card picture is not an edit');

  // Drawn on two computers from the same version: both drawings are kept.
  store.update(id, { canvas: drawing(2) }, { base: first });
  store.update(id, { canvas: drawing(3) }, { base: first });
  const [conflict] = store.takeConflicts();
  assert.equal(store.get(id).canvas.elements[0].x, 3);
  assert.equal(store.get(conflict.copyId).canvas.elements[0].x, 2);
  assert.equal(NoteStore.same(store.get(id), store.get(conflict.copyId)), false);
});

test('updates on macOS: the right file is downloaded and checked', async () => {
  const { downloadMac } = require('../src/main/updates');
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'noteapp-')), 'update');
  const bytes = Buffer.from('a disk image');
  const sha = require('crypto').createHash('sha256').update(bytes).digest('hex');
  const run = (tag, digest, arch = 'arm64') => downloadMac({
    repo: 'o/r', current: '1.9.0', arch, dir, onProgress: () => {},
    fetch: async (url) => (url.endsWith('/latest')
      ? Response.json({ tag_name: tag, assets: [{ name: `Vellum-${tag.slice(1)}-arm64.dmg`, size: bytes.length, digest, browser_download_url: 'https://x/dmg' }] })
      : new Response(bytes)),
  });
  const got = await run('v1.10.0', `sha256:${sha}`);
  assert.equal(got.version, '1.10.0');
  assert.deepEqual(fs.readFileSync(got.file), bytes);
  assert.equal(await run('v1.9.0', `sha256:${sha}`), null, 'same version');
  assert.equal(await run('v1.10.0', `sha256:${sha}`, 'x64'), null, 'no file for this Mac yet');
  await assert.rejects(run('v1.10.0', `sha256:${'0'.repeat(64)}`), /damaged/);
  assert.deepEqual(fs.readdirSync(dir), [], 'a damaged file is not kept');
  await assert.rejects(run('v1.10.0', null), /verified/);
});

test('links between notes: resolving, renaming, graph', async () => {
  const store = new NoteStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'noteapp-')), 'notes'));
  const write = (title, text) => {
    const { id } = store.create({ title });
    store.update(id, { content: { ops: [{ insert: `${text}\n` }] }, text });
    return id;
  };
  const plan = write('Kitchen plan', 'See [[Paint]] and [[Nowhere]], and [[kitchen  PLAN]] itself');
  const paint = write('Paint', 'Back to [[Kitchen plan]] $& [not a link] [[]]');
  const bin = write('Old', '[[Paint]]');
  store.update(bin, { trashed: true });
  const named = (g) => g.links.filter((l) => l.from !== bin).map((l) => [l.from, l.name, l.to]);
  assert.deepEqual(named(store.graph()).sort(), [[plan, 'Paint', paint], [plan, 'Nowhere', null], [paint, 'Kitchen plan', plan]].sort());
  assert.deepEqual(store.graph().nodes.map((n) => n.id).sort(), [plan, paint].sort(), 'Trash is left out');

  const before = store.get(paint);
  const { updatedAt, rev } = before;
  store.update(plan, { title: 'Kitchen [2027] $& plan' });
  store.renameLinks(plan, 'Kitchen plan', 'Kitchen [2027] $& plan');
  const after = store.get(paint);
  assert.equal(after.text, 'Back to [[Kitchen 2027 $& plan]] $& [not a link] [[]]');
  assert.equal(after.content.ops[0].insert, `${after.text}\n`);
  assert.equal(after.updatedAt, updatedAt, 'following a rename does not reorder the board');
  assert.notEqual(after.rev, rev);
  assert.ok(named(store.graph()).some(([from, , to]) => from === paint && to === plan), 'the link still works');

  // Two notes called "Paint": links to it may mean the other one, so they stay.
  const second = write('Paint', '');
  store.update(second, { title: 'Varnish' });
  store.renameLinks(second, 'Paint', 'Varnish');
  assert.match(store.get(plan).text, /\[\[Paint\]\]/);

  const { layout } = await import('../src/renderer/graph.js');
  const at = layout(40, [[0, 39]]);
  const gap = (a, b) => Math.hypot(at[a].x - at[b].x, at[a].y - at[b].y);
  assert.ok(at.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
  assert.ok(gap(0, 39) < 150, 'linked notes end up close');
  for (let i = 0; i < 40; i++) for (let j = 0; j < i; j++) assert.ok(gap(i, j) > 10, 'no two notes on one spot');
  assert.deepEqual(layout(0, []), []);
});

test('Markdown: every kind of line survives being written and read', () => {
  const { toLines, toDelta, toMarkdown, fromMarkdown, mergeEdit } = require('../src/shared/markdown');
  const ops = [
    { insert: 'Plan' }, { insert: '\n', attributes: { header: 1 } },
    { insert: 'Some ' }, { insert: 'bold', attributes: { bold: true } }, { insert: ', ' }, { insert: 'both', attributes: { bold: true, italic: true } },
    { insert: 's', attributes: { italic: true } }, { insert: ' and ' }, { insert: 'a link', attributes: { link: 'https://a.b/c_(d)' } }, { insert: ' ' },
    { insert: 'x `y`', attributes: { code: true } }, { insert: ' ' }, { insert: 'u', attributes: { underline: true } },
    { insert: '\n\n# not a heading, 2 * 3 * 4, snake_case, _this_, C:\\Users\\me, [[Other note]] <u>\n1. typed, not a list\n- same\n' },
    { insert: 'One' }, { insert: '\n', attributes: { list: 'ordered' } }, { insert: 'Inner' }, { insert: '\n', attributes: { list: 'bullet', indent: 1 } },
    { insert: 'Two' }, { insert: '\n', attributes: { list: 'ordered' } }, { insert: 'Done' }, { insert: '\n', attributes: { list: 'checked' } },
    { insert: 'Open' }, { insert: '\n', attributes: { list: 'unchecked' } }, { insert: 'Said' }, { insert: '\n', attributes: { blockquote: true } },
    { insert: '  if (a) {\n```' }, { insert: '\n', attributes: { 'code-block': true } }, { insert: 'End\n' },
  ];
  const lines = toLines({ ops });
  const md = toMarkdown(lines);
  assert.match(md, /^# Plan\nSome \*\*bold\*\*, \*\*_?/);
  assert.match(md, /\[\[Other note\]\]/, 'links between notes stay readable');
  assert.deepEqual(toLines(toDelta(fromMarkdown(md))).map((l) => l.attrs.list || l.attrs.header || ''), lines.map((l) => l.attrs.list || l.attrs.header || ''));
  assert.equal(toMarkdown(fromMarkdown(md)), md);
  const words = (ls) => ls.map((l) => l.ops.map((o) => o.insert).join(''));
  assert.deepEqual(words(fromMarkdown(md)), words(lines));

  // What other apps write.
  const kinds = (t) => fromMarkdown(t).map((l) => [l.ops.map((o) => o.insert).join(''), l.attrs]);
  assert.deepEqual(kinds('* a\n  * b\n    1) c\n* d\n-\n---'), [['a', { list: 'bullet' }], ['b', { list: 'bullet', indent: 1 }], ['c', { list: 'ordered', indent: 2 }], ['d', { list: 'bullet' }], ['', { list: 'bullet' }], ['---', {}]]);
  assert.deepEqual(fromMarkdown('***x*** *y* __z__')[0].ops.filter((o) => o.attributes).map((o) => Object.keys(o.attributes).join()), ['bold,italic', 'italic', 'bold']);

  // Lines nobody touched keep what Markdown cannot say, here a color.
  const red = toLines({ ops: [{ insert: 'red', attributes: { color: '#f00' } }, { insert: '\nblue\nlast\n' }] });
  const before = toMarkdown(red);
  assert.deepEqual(toDelta(mergeEdit(red, before, before.replace('blue', '**green**'))).ops, [
    { insert: 'red', attributes: { color: '#f00' } }, { insert: '\n' }, { insert: 'green', attributes: { bold: true } }, { insert: '\nlast\n' },
  ]);
});

test('Markdown folder: edits, renames, moves, new files, conflicts, deletes', () => {
  const { MarkdownFolder } = require('../src/main/markdown-folder');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'noteapp-'));
  const store = new NoteStore(path.join(base, 'notes'));
  const root = path.join(base, 'Markdown');
  const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const work = store.createFolder('Work');
  const a = store.create({ title: 'Plan: A/B', folderId: work.id, tags: ['home', '2027'] });
  store.update(a.id, { content: { ops: [{ insert: 'First\nSecond\n' }, { insert: { image: `data:image/png;base64,${pixel}` } }, { insert: '\n' }] }, text: 'First\nSecond' });
  const b = store.create({ title: 'Other', text: 'See [[Plan: A/B]]', content: { ops: [{ insert: 'See [[Plan: A/B]]\n' }] } });
  const twin = store.create({ title: 'other' });
  store.create({ title: 'Call', kind: 'meeting', meeting: { source: 'Zoom meeting', startedAt: 1767312000000 }, transcript: [{ id: 's0', start: 4, speaker: 'me', text: 'Hello <!-- there' }] });
  const md = new MarkdownFolder(store, { quiet: 0 });
  const files = () => fs.readdirSync(root, { recursive: true }).map((f) => f.replace(/\\/g, '/')).filter((f) => /\.\w+$/.test(f)).sort();
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const write = (f, text) => (fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }), fs.writeFileSync(path.join(root, f), text));
  const sync = () => {
    const out = md.sync();
    assert.equal(md.error, '');
    return out;
  };
  const quietly = () => assert.deepEqual(md.sync(), { changed: false, pending: false });

  sync();
  const twinFile = files().find((f) => /^other [a-f0-9]{6}\.md$/i.test(f));
  const picture = files().find((f) => f.startsWith('attachments/'));
  assert.ok(twinFile && picture);
  assert.deepEqual(files(), ['Call.md', 'Other.md', 'Work/Plan A B.md', twinFile, picture].sort());
  assert.match(read('Work/Plan A B.md'), /title: "Plan: A\/B"[^]*tags: \[home, "2027"\][^]*First\nSecond\n!\[\]\(\.\.\/attachments\/\w+\.png\)\n$/);
  assert.match(read('Call.md'), /\[00:04\] Me: Hello/);
  const backup = fs.readdirSync(base).find((f) => f.startsWith('Backup before Markdown'));
  assert.equal(fs.readdirSync(path.join(base, backup, 'notes')).length, 4);
  quietly();

  // An edit made elsewhere; the picture and the rest stay as they were.
  write('Work/Plan A B.md', read('Work/Plan A B.md').replace('Second', 'Second, **edited**').replace('tags: [home, "2027"]', 'aliases:\n  - plan\ntags:\n  - home\n  - new').replace(/\n/g, '\r\n'));
  assert.equal(sync().changed, true);
  let n = store.get(a.id);
  assert.equal(n.text, 'First\nSecond, edited');
  assert.equal(n.title, 'Plan: A/B');
  assert.deepEqual(n.tags, ['home', 'new']);
  assert.equal(n.content.ops.find((o) => o.insert.image).insert.image, `data:image/png;base64,${pixel}`);
  assert.match(read('Work/Plan A B.md'), /aliases:\n {2}- plan/, 'properties of other apps are kept');
  quietly();

  // Renamed and moved: title, folder and links to it follow.
  write('Home/x.tmp.txt', '');
  fs.renameSync(path.join(root, 'Work/Plan A B.md'), path.join(root, 'Home/New plan.md'));
  sync();
  n = store.get(a.id);
  assert.equal(n.title, 'New plan');
  assert.equal(store.folders.find((f) => f.id === n.folderId).name, 'Home');
  assert.equal(store.get(b.id).text, 'See [[New plan]]');
  assert.match(read('Other.md'), /\[\[New plan\]\]/);
  quietly();

  // Renamed in Vellum: the file follows, and no second one is left.
  store.update(a.id, { title: 'Plan', folderId: null });
  sync();
  assert.ok(files().includes('Plan.md') && !files().includes('Home/New plan.md'));
  quietly();

  // Changed in both places: both are kept.
  write('Plan.md', read('Plan.md').replace('First', 'First, over there'));
  store.update(a.id, { content: { ops: [{ insert: 'First, in Vellum\n' }] }, text: 'First, in Vellum' });
  sync();
  assert.equal(store.get(a.id).text, 'First, in Vellum');
  assert.match(store.all().find((x) => x.title === 'Plan (edited in another app)').text, /^First, over there/);
  quietly();

  // New files, with a picture of their own, and a copied file.
  write('Recipes/pic one.png', Buffer.from(pixel, 'base64'));
  write('Recipes/Soup.md', '---\ntags: food\n---\nBoil it\n![s](pic%20one.png)\n![no](../../notes/secret.png)\n![web](https://a.b/c.png)');
  fs.copyFileSync(path.join(root, 'Other.md'), path.join(root, 'Other - Copy.md'));
  sync();
  const soup = store.all().find((x) => x.title === 'Soup');
  assert.deepEqual(soup.tags, ['food']);
  assert.equal(soup.content.ops.filter((o) => o.insert.image).length, 1);
  assert.match(soup.text, /!\[no\]\(\.\.\/\.\.\/notes\/secret\.png\)\n!\[web\]/, 'pictures outside the folder are not read');
  assert.equal(store.all().find((x) => x.title === 'Other - Copy').text, 'See [[New plan]]');
  assert.ok(store.all().every((x) => x.id === b.id || x.title !== 'Other'));
  quietly();

  // A deleted file comes back; a note deleted in Vellum takes its file with it, and Undo returns it.
  fs.rmSync(path.join(root, 'Other.md'));
  sync();
  assert.ok(files().includes('Other.md'));
  store.update(b.id, { trashed: true });
  sync();
  assert.ok(!files().includes('Other.md'));
  store.update(b.id, { trashed: false });
  sync();
  store.remove(b.id);
  sync();
  assert.ok(!files().includes('Other.md') && !store.get(b.id));
  quietly();

  // While a file is being typed in, it is left alone.
  md.quiet = 60000;
  write('Plan.md', read('Plan.md').replace('in Vellum', 'half a wo'));
  store.update(a.id, { pinned: true });
  assert.deepEqual(md.sync(), { changed: false, pending: true });
  assert.match(read('Plan.md'), /half a wo/);
  assert.equal(md.sync({ quiet: 0 }).changed, true);
  assert.equal(store.get(a.id).text, 'First, half a wo');
  assert.equal(store.get(a.id).pinned, true);
  md.quiet = 0;
  sync();

  // A second computer on the same folder changes nothing, and waits for the first to write its own changes.
  const store2 = new NoteStore(path.join(base, 'notes'));
  const md2 = new MarkdownFolder(store2, { quiet: 0 });
  const was = files().map((f) => read(f));
  assert.deepEqual(md2.sync(), { changed: false, pending: false });
  assert.deepEqual(files().map((f) => read(f)), was);
  store.update(twin.id, { title: 'Renamed' });
  store2.refresh();
  assert.deepEqual(md2.sync(), { changed: false, pending: true });
  sync();
  assert.deepEqual(md2.sync().changed, false);
  assert.equal(store2.all().length, store.all().length);
  assert.ok(files().includes('Renamed.md'));
});

test('updates on macOS: only an app signed by a developer replaces itself', () => {
  const { isSigned } = require('../src/main/updates');
  assert.equal(isSigned('Identifier=com.noteapp.desktop\nSignature=adhoc\nTeamIdentifier=not set\n'), false);
  assert.equal(isSigned('Identifier=com.noteapp.desktop\nTeamIdentifier=ABCDE12345\nSealed Resources version=2'), true);
  assert.equal(isSigned(''), false);
});
