'use strict';
// Runs the phone app's web content in a phone-sized browser and checks notes,
// navigation and Google Drive sync against a "desktop" copy of the notes.
// Build first:  (cd mobile && npm run build:dev)
const { chromium, devices } = require('playwright');
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startMockGoogle } = require('./mock-google');
const { NoteStore } = require('../src/main/store');
const { GoogleDrive } = require('../src/shared/gdrive');
const { syncOnce, emptyState } = require('../src/shared/sync');

const WWW = path.join(__dirname, '..', 'mobile', 'www');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

(async () => {
  const google = await startMockGoogle();
  const site = http.createServer((req, res) => {
    const file = path.join(WWW, new URL(req.url, 'http://x').pathname.replace(/^\/$/, '/index.html'));
    if (!file.startsWith(WWW) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${site.address().port}/?google=${encodeURIComponent(google.base)}`;

  // The "desktop": a real note store syncing with the same Drive.
  const desk = {
    store: new NoteStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'noteapp-m-')), 'notes')),
    drive: new GoogleDrive({ clientId: 'cid', clientSecret: 'sec', refreshToken: 'refresh1', authBase: google.base, apiBase: google.base }),
    state: emptyState(),
  };
  const work = desk.store.createFolder('Work');
  const meeting = desk.store.create({ title: 'Budget review', kind: 'meeting', folderId: work.id, meeting: { source: 'Teams meeting', startedAt: Date.now(), hasAudio: true } });
  desk.store.update(meeting.id, { content: { ops: [{ insert: 'Summary from the desktop\n' }] }, text: 'Summary from the desktop', tags: ['finance'] });
  desk.store.appendTranscript(meeting.id, [{ id: 't1', start: 4, duration: 2, text: 'We approved the budget.', speaker: 'others' }]);
  await syncOnce(desk);

  const browser = await chromium.launch();
  const context = await browser.newContext({ ...devices['iPhone 13'] });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('dialog', (d) => d.accept());
  const shot = (name) => process.env.NOTEAPP_TEST_SHOTS && page.screenshot({ path: path.join(process.env.NOTEAPP_TEST_SHOTS, name) });
  const visible = (sel) => page.locator(sel).isVisible();
  await page.goto(url);
  await page.waitForSelector('body[data-pane=list]');
  assert.equal(await visible('#sidebar'), false, 'one pane at a time');
  assert.equal(await visible('#btn-record'), false, 'recording is desktop-only');

  // write a note on the phone
  await page.click('#btn-new-m');
  await page.waitForSelector('body[data-pane=editor]');
  await page.fill('#title', 'Phone note');
  await page.click('.ql-editor');
  await page.keyboard.type('Typed on the phone');
  await page.click('#btn-back');
  await page.waitForSelector('#note-list li:has-text("Phone note")');
  assert.match(await page.textContent('#note-list li .s'), /Typed on the phone/);

  // connect Google Drive with a code
  await page.click('#btn-menu');
  await page.waitForSelector('body[data-pane=menu]');
  await page.click('#btn-settings');
  assert.equal(await visible('#model-list'), false, 'desktop-only settings are hidden');
  await page.fill('#set-g-client', 'cid');
  await page.fill('#set-g-secret', 'sec');
  await page.click('#btn-drive-signin');
  await page.waitForSelector('#drive-user-code:has-text("ABCD-EFGH")');
  await shot('mobile-signin.png');
  google.state.approved = true;
  await page.waitForSelector('#drive-status:has-text("Synced with Google Drive")', { timeout: 30000 });
  await page.click('#settings button[value=close]');

  // the desktop's meeting note, folder and tag arrived
  await page.waitForSelector('#folders button:has-text("Work")');
  await page.waitForSelector('#tags button:has-text("#finance")');
  await shot('mobile-menu.png');
  await page.click('#folders button:has-text("Work")');
  await page.waitForSelector('body[data-pane=list]');
  assert.equal(await page.textContent('#pane-title'), 'Work');
  await page.click('#note-list li:has-text("Budget review")');
  await page.waitForSelector('body[data-pane=editor]');
  assert.match(await page.textContent('.ql-editor'), /Summary from the desktop/);
  assert.match(await page.textContent('#transcript-body'), /Others\s*We approved the budget\./);
  assert.equal(await visible('#player'), false, 'audio stays on the computer');
  await shot('mobile-note.png');

  // edit it on the phone -> reaches the desktop; the phone's own note too
  await page.click('.ql-editor');
  await page.keyboard.press('Control+End');
  await page.keyboard.type('Added on the phone');
  await page.click('#btn-back');
  let r;
  for (let i = 0; i < 40; i++) {
    r = await syncOnce(desk);
    if (/Added on the phone/.test(desk.store.get(meeting.id).text)) break;
    await page.waitForTimeout(500);
  }
  assert.match(desk.store.get(meeting.id).text, /Added on the phone/);
  assert.ok(desk.store.list().some((n) => n.title === 'Phone note'));
  assert.equal(desk.store.get(meeting.id).transcript.length, 1);

  // a desktop change shows up on the phone
  const phoneNote = desk.store.list().find((n) => n.title === 'Phone note');
  desk.store.update(phoneNote.id, { title: 'Phone note (renamed on desktop)' });
  await syncOnce(desk);
  await page.click('#btn-menu');
  await page.click('[data-filter=all]');
  await page.click('#btn-menu');
  await page.click('#sync-status');
  await page.click('#btn-close-menu');
  await page.waitForSelector('#note-list li:has-text("Phone note (renamed on desktop)")', { timeout: 30000 });
  await shot('mobile-list.png');

  // notes survive closing and reopening the app
  await page.reload();
  await page.waitForSelector('#note-list li:has-text("Budget review")');
  assert.equal(await page.locator('#note-list li').count(), 2);

  assert.deepEqual(errors, []);
  await browser.close();
  site.close();
  google.close();
  console.log('MOBILE E2E OK');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
