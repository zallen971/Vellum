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
const { startMockAnthropic } = require('./mock-anthropic');
const { NoteStore } = require('../src/main/store');
const { GoogleDrive } = require('../src/shared/gdrive');
const { syncOnce, emptyState } = require('../src/shared/sync');

const WWW = path.join(__dirname, '..', 'mobile', 'www');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

(async () => {
  const google = await startMockGoogle();
  const claude = await startMockAnthropic({
    summary: { title: 'Budget review', summary: 'The budget was approved.', key_points: ['Budget approved'], decisions: ['Approve the budget'], action_items: [{ task: 'Send the final figures', owner: 'Sam' }] },
    answer: 'The budget was approved at 00:04.',
  });
  const site = http.createServer((req, res) => {
    const file = path.join(WWW, new URL(req.url, 'http://x').pathname.replace(/^\/$/, '/index.html'));
    if (!file.startsWith(WWW) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${site.address().port}/?google=${encodeURIComponent(google.base)}&anthropic=${encodeURIComponent(claude.base)}`;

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
  // Model the iOS native bridge and reject direct WebView access to the mock
  // service so this test fails if Google Drive falls back to patched fetch.
  await context.addInitScript((googleBase) => {
    const browserFetch = window.fetch.bind(window);
    window.fetch = (url, options) => {
      if (String(url).startsWith(`${googleBase}/`)) throw new Error('Use the native HTTP bridge');
      return browserFetch(url, options);
    };
    window.Capacitor = {
      getPlatform: () => 'ios',
      Plugins: {
        CapacitorHttp: {
          async request({ url, method, headers, data }) {
            const res = await browserFetch(url, { method, headers, body: data });
            const type = res.headers.get('content-type');
            return {
              status: res.status,
              headers: Object.fromEntries(res.headers),
              data: res.status !== 204 && type?.includes('application/json') ? await res.json() : await res.text(),
            };
          },
        },
        // Stand-ins for the phone's file and share-sheet plugins: they keep
        // what the app hands them so the test can check it.
        Filesystem: {
          async writeFile({ path, data, directory }) {
            (window.__files = window.__files || {})[`${directory}/${path}`] = data;
            return { uri: `file:///${directory}/${path}` };
          },
          async getUri({ path, directory }) {
            return { uri: `file:///${directory}/${path}` };
          },
        },
        Share: {
          async share(options) {
            (window.__shared = window.__shared || []).push(options);
            return {};
          },
        },
        // Stand-in for the app's speech plugin (Apple's recognizer on a real
        // iPhone): it "hears" one sentence after starting and one more on stop.
        NoteSpeech: {
          listeners: {},
          emit(event, data) {
            for (const fn of this.listeners[event] || []) fn(data);
          },
          async addListener(event, fn) {
            (this.listeners[event] = this.listeners[event] || []).push(fn);
            return { remove: async () => { this.listeners[event] = this.listeners[event].filter((f) => f !== fn); } };
          },
          async start(options) {
            window.__speechStart = options;
            setTimeout(() => {
              this.emit('level', { rms: 0.2 });
              this.emit('segment', { start: 1.2, duration: 2.1, text: 'we will ship on friday' });
            }, 300);
            return { onDevice: true };
          },
          async stop() {
            this.emit('segment', { start: 6.5, duration: 1.4, text: 'Sam writes the release notes.' });
            window.__speechStopped = true;
            return {};
          },
        },
      },
    };
  }, google.base);
  const page = await context.newPage();
  const touch = await context.newCDPSession(page);
  const swipe = async (x, y, dx, dy) => {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (const progress of [0.25, 0.5, 1]) {
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [{ x: x + dx * progress, y: y + dy * progress }],
      });
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(`${m.text()} ${m.location().url}`));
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
  const phoneEditor = await page.locator('.ql-editor').boundingBox();
  await swipe(12, phoneEditor.y + 30, 110, 5);
  await page.waitForSelector('body[data-pane=list]');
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
  const settingsDone = await page.locator('#settings button[value=close]').boundingBox();
  const settingsTitle = await page.locator('#settings h2').boundingBox();
  assert.ok(settingsDone.x < settingsTitle.x, 'Done sits on the left on iOS');
  await swipe(100, 185, 110, 0);
  await swipe(12, 185, 12, 110);
  assert.equal(await visible('#settings'), true, 'only a horizontal swipe from the edge closes Settings');
  await swipe(12, 185, 110, 5);
  await page.waitForSelector('#settings', { state: 'hidden' });
  assert.equal(await visible('#sidebar'), true, 'swiping out of Settings returns to the menu');

  // the desktop's meeting note, folder and tag arrived
  await page.waitForSelector('#folders button:has-text("Work")');
  await page.waitForSelector('#tags button:has-text("finance")');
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

  // AI on the phone: no key yet sends you to Settings; with one, Summarize
  // and Ask work through the same prompts as the desktop app.
  await page.click('#btn-summarize');
  await page.waitForSelector('#settings-hint:not([hidden])');
  await page.fill('#set-api-key', 'sk-ant-test');
  await page.click('#btn-save-key');
  await page.waitForSelector('#key-status:has-text("A key is saved")');
  await page.click('#settings button[value=close]');
  await page.evaluate(() => {
    window.__toasts = [];
    new MutationObserver((m) => m.forEach((r) => r.addedNodes.forEach((n) => window.__toasts.push(n.textContent)))).observe(document.getElementById('toasts'), { childList: true });
  });
  await page.click('#btn-summarize');
  await page
    .waitForFunction(() => document.querySelector('.ql-editor h2')?.textContent === 'Summary', null, { timeout: 30000 })
    .catch(async (err) => {
      throw new Error(`No summary. Messages shown: ${JSON.stringify(await page.evaluate(() => window.__toasts))}; requests: ${claude.requests.length}; ${err.message}`);
    });
  assert.match(await page.textContent('.ql-editor'), /The budget was approved\./);
  assert.match(await page.textContent('.ql-editor'), /Sam: Send the final figures/);
  assert.match(await page.textContent('.ql-editor'), /Summary from the desktop/, 'the earlier text is kept below the summary');
  const sent = claude.requests[0];
  assert.ok([sent.headers['x-api-key'], sent.headers.authorization].some((h) => h && h.endsWith('sk-ant-test')), 'the saved key is sent');
  assert.equal(sent.body.model, 'claude-opus-5-5');
  assert.match(JSON.stringify(sent.body.messages), /We approved the budget\./, 'the transcript is sent');
  assert.match(JSON.stringify(sent.body.messages), /Others: We approved the budget/, 'with speaker labels');
  await page.click('#ask-tab');
  await page.fill('#ask-input', 'Was the budget approved?');
  await page.click('#ask-send');
  await page.waitForSelector('#ask-log .a:has-text("The budget was approved at 00:04.")', { timeout: 30000 });
  assert.match(JSON.stringify(claude.requests[1].body.messages), /Was the budget approved\?/);
  await shot('mobile-ask.png');
  for (const sel of ['#btn-copy-transcript', '#ask-clear', '#ask-send', '#btn-summarize']) {
    const b = await page.locator(sel).boundingBox();
    assert.ok(b && b.x >= 0 && b.x + b.width <= page.viewportSize().width + 1, `${sel} fits on the screen`);
  }
  await page.click('#transcript-toggle');

  // Share: the phone offers Word, Markdown and plain text (in a browser the
  // file is downloaded; on a phone it goes to the share sheet).
  const shareAs = async (format) => {
    const before = await page.evaluate(() => (window.__shared || []).length);
    await page.click('#btn-export');
    await page.waitForSelector('#export-menu[open]');
    await page.click(`#export-menu button[value=${format}]`);
    await page.waitForFunction((n) => (window.__shared || []).length > n, before);
    const { shared, files } = await page.evaluate(() => ({ shared: window.__shared[window.__shared.length - 1], files: window.__files }));
    const uri = shared.files[0];
    const key = decodeURI(uri.replace('file:///', ''));
    assert.ok(key.startsWith('CACHE/'), 'written to the app cache, which the share sheet can read');
    return { name: key.slice('CACHE/'.length), data: Buffer.from(files[key], 'base64') };
  };
  const word = await shareAs('docx');
  assert.equal(word.name, 'Budget review.docx');
  const wordFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'noteapp-docx-')), 'note.docx');
  fs.writeFileSync(wordFile, word.data);
  const docXml = require('child_process').execFileSync('unzip', ['-p', wordFile, 'word/document.xml']).toString('utf8');
  for (const text of ['Budget review', 'The budget was approved.', 'Transcript', 'We approved the budget.']) {
    assert.ok(docXml.includes(text), `Word file contains "${text}"`);
  }
  const md = await shareAs('md');
  assert.equal(md.name, 'Budget review.md');
  assert.match(md.data.toString('utf8'), /^# Budget review\n[\s\S]*## Summary[\s\S]*## Transcript\n\n\[00:04\] Others: We approved the budget\./);
  const txt = await shareAs('txt');
  assert.match(txt.data.toString('utf8'), /^Budget review\n\nTeams meeting[\s\S]*Transcript\n\n\[00:04\] Others: We approved the budget\./);
  await page.click('#btn-export');
  await page.click('#export-menu button[value=""]');
  assert.equal(await visible('#export-menu'), false, 'Cancel closes the menu');

  // a canvas on the phone: draw with a finger, share it as a picture, back to its card
  await page.click('#btn-back');
  await page.fill('#capture-text', 'Phone sketch');
  await page.click('#btn-canvas');
  await page.waitForFunction(() => document.activeElement.closest('#canvas .excalidraw'));
  await shot('mobile-canvas.png');
  await page.keyboard.press('p');
  const sheet = await page.locator('#canvas').boundingBox();
  await swipe(8, sheet.y + 150, 150, 40); // from the edge, where a swipe otherwise goes back
  await page.waitForTimeout(200);
  assert.equal(await page.getAttribute('body', 'data-pane'), 'editor', 'drawing from the edge does not leave the canvas');
  const sketch = await shareAs('png');
  assert.equal(sketch.name, 'Phone sketch.png');
  assert.equal(sketch.data.subarray(1, 4).toString(), 'PNG');
  await page.click('#btn-back');
  await page.waitForSelector('#note-list li:has-text("Phone sketch") .s img');
  await shot('mobile-canvas-card.png');
  await page.click('#note-list li:has-text("Budget review") .name');
  assert.equal(await visible('#canvas'), false);

  // the toolbar's [[ ]] button and the graph, by touch
  await page.click('.ql-editor');
  await page.keyboard.press('Control+End');
  await page.click('.ql-notelink');
  await page.tap('#link-menu li:has-text("Phone sketch")');
  await page.waitForSelector('#link-row .chip:has-text("Phone sketch")');
  await shot('mobile-links.png');
  await page.click('#btn-back');
  await page.click('#btn-menu');
  await page.click('#btn-graph');
  await page.waitForSelector('#graph-svg line');
  await shot('mobile-graph.png');
  await page.locator('#graph-svg .node[aria-label^="Budget review"]').tap();
  await page.waitForSelector('body[data-pane=editor]');
  assert.equal(await page.inputValue('#title'), 'Budget review');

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
  await swipe(12, 185, 110, 5);
  await page.waitForSelector('body[data-pane=list]');
  await page.waitForSelector('#note-list li:has-text("Phone note (renamed on desktop)")', { timeout: 30000 });
  await shot('mobile-list.png');

  // notes survive closing and reopening the app
  await page.reload();
  await page.waitForSelector('#note-list li:has-text("Budget review")');
  assert.equal(await page.locator('#note-list li').count(), 3);
  const sketchOnDesk = desk.store.all().find((n) => n.title === 'Phone sketch');
  assert.deepEqual(sketchOnDesk.canvas.elements.map((el) => el.type), ['freedraw'], 'the drawing reaches the desktop');

  // Settings and the overlaid menu can still be dismissed with the gesture
  // when the iPhone is unfolded and the editor and list are both on screen.
  await page.setViewportSize({ width: 758, height: 626 });
  await page.click('#btn-menu');
  await page.click('#btn-settings');
  await page.waitForSelector('#settings[open]');
  await swipe(12, 185, 110, 5);
  await page.waitForSelector('#settings', { state: 'hidden' });
  assert.equal(await visible('#sidebar'), true);
  await swipe(12, 185, 110, 5);
  await page.waitForSelector('#sidebar', { state: 'hidden' });
  assert.equal(await visible('#editor-pane'), true);

  // ---- recording an in-person meeting on the iPhone
  await page.setViewportSize({ width: 390, height: 844 });
  const pane = await page.evaluate(() => document.body.dataset.pane);
  if (pane === 'editor') await page.click('#btn-back');
  if (pane === 'menu') await page.click('#btn-close-menu');
  await page.waitForSelector('body[data-pane=list]');
  await page.click('#btn-menu');
  await page.click('#btn-settings');
  await page.fill('#set-vocabulary', 'ship on friday = ship on Friday\nSam');
  await page.locator('#set-vocabulary').dispatchEvent('change');
  await page.click('#settings button[value=close]');
  await page.click('#btn-close-menu');
  await page.waitForSelector('body[data-pane=list]');
  assert.equal(await visible('#btn-record-m'), true, 'Record button on the iPhone');
  await page.click('#btn-record-m');
  await page.waitForSelector('#rec-bar:not([hidden])');
  await page.waitForSelector('body[data-pane=editor]');
  assert.match(await page.inputValue('#title'), /^Meeting — /);
  await page.waitForSelector('#transcript-body .seg:has-text("we will ship on Friday")', { timeout: 10000 });
  assert.deepEqual((await page.evaluate(() => window.__speechStart)).contextualStrings, ['ship on Friday', 'Sam'], 'names are passed to the recognizer');
  assert.equal(await page.textContent('#btn-record-m-label'), 'Stop');
  await shot('mobile-recording.png');
  await page.click('#rec-stop');
  await page.waitForSelector('#rec-bar', { state: 'hidden' });
  await page.waitForSelector('#transcript-body .seg:has-text("Sam writes the release notes.")');
  assert.equal(await page.locator('#transcript-body .seg').count(), 2);
  assert.equal(await page.evaluate(() => window.__speechStopped), true);
  assert.match(await page.textContent('#transcript-body .seg time'), /^00:01$/);
  // the recording syncs like any other note
  const recordedTitle = await page.inputValue('#title');
  for (let i = 0; i < 40 && !desk.store.list().some((n) => n.title === recordedTitle); i++) {
    await page.waitForTimeout(500);
    await syncOnce(desk);
  }
  const recorded = desk.store.list().find((n) => n.title === recordedTitle);
  assert.ok(recorded, 'the iPhone recording reached the desktop');
  assert.deepEqual(desk.store.get(recorded.id).transcript.map((t) => t.text), ['we will ship on Friday', 'Sam writes the release notes.']);
  assert.ok(desk.store.get(recorded.id).meeting.endedAt);

  // ---- foldable: one device folded (outer screen) and unfolded (inner screen),
  // resized in place the way the system resizes the app's window.
  // Sizes in points of the iPhone Duo's displays in Apple's simulator
  // (1398x2034 and 2007x2853 at 3x), plus a tablet-sized window.
  const FOLDED = { width: 466, height: 678 };
  const UNFOLDED = { width: 951, height: 669 };
  const UNFOLDED_TURNED = { width: 669, height: 951 };
  const TABLET = { width: 1180, height: 820 };
  const fold = await browser.newContext({ viewport: FOLDED, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const p2 = await fold.newPage();
  p2.on('pageerror', (e) => errors.push(String(e)));
  p2.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  p2.on('dialog', (d) => d.accept());
  const shown = (sel) => p2.locator(sel).isVisible();
  const panes = async () => [await shown('#sidebar'), await shown('#list-pane'), await shown('#editor-pane')];
  const box = (sel) => p2.locator(sel).boundingBox();
  const fshot = (name) => process.env.NOTEAPP_TEST_SHOTS && p2.screenshot({ path: path.join(process.env.NOTEAPP_TEST_SHOTS, name) });
  await p2.goto(url);
  await p2.waitForSelector('body[data-pane=list]');

  // folded: one pane at a time
  assert.deepEqual(await panes(), [false, true, false]);
  await p2.click('#btn-new-m');
  await p2.fill('#title', 'Second note');
  await p2.click('#btn-back');
  await p2.waitForSelector('#note-list li:has-text("Second note")');
  await p2.click('#btn-new-m');
  await p2.fill('#title', 'Folding test');
  await p2.click('.ql-editor');
  await p2.keyboard.type('Started while folded');
  assert.deepEqual(await panes(), [false, false, true]);
  await fshot('fold-1-folded.png');

  // unfold while typing: list and note side by side, the same note still open
  await p2.setViewportSize(UNFOLDED);
  await p2.waitForFunction(() => document.querySelector('#list-pane').offsetWidth > 0);
  assert.deepEqual(await panes(), [false, true, true]);
  assert.equal(await p2.inputValue('#title'), 'Folding test');
  assert.match(await p2.textContent('.ql-editor'), /Started while folded/);
  assert.equal(await shown('#btn-back'), false, 'no back button when both are visible');
  const list = await box('#list-pane');
  const editor = await box('#editor-pane');
  assert.ok(list.x + list.width <= editor.x + 1 && editor.width > list.width, 'list on the left, note gets the larger part');
  assert.ok(editor.x + editor.width <= UNFOLDED.width + 1, 'nothing runs off the screen');
  await p2.keyboard.type(' and finished unfolded');
  await p2.waitForSelector('#note-list li.active:has-text("Folding test")');
  await fshot('fold-2-unfolded.png');

  // the menu slides over and closes by tapping outside it
  await p2.click('#btn-menu');
  assert.equal(await shown('#sidebar'), true);
  await p2.mouse.click(UNFOLDED.width - 40, UNFOLDED.height / 2);
  assert.equal(await shown('#sidebar'), false);
  assert.deepEqual(await panes(), [false, true, true]);

  // choosing another note on the unfolded screen keeps the list in view
  await p2.click('#note-list li:has-text("Second note")');
  await p2.waitForFunction(() => document.querySelector('#title').value === 'Second note');
  assert.deepEqual(await panes(), [false, true, true]);

  // a checklist item ticked on the board shows in the same note open beside it
  await p2.fill('#capture-text', 'Packing');
  await p2.click('#btn-checklist');
  await p2.waitForFunction(() => document.querySelector('#title').value === 'Packing');
  await p2.keyboard.type('Charger');
  await p2.locator('#note-list li.active .check:has-text("Charger") input').click();
  await p2.waitForSelector('.ql-editor li[data-list=checked]:has-text("Charger")');
  await p2.click('.ql-editor');
  await p2.keyboard.press('Control+End');
  await p2.keyboard.type(' and cable'); // no clash with the version the tick saved
  await p2.waitForSelector('#note-list li.active .check:has-text("Charger and cable")');
  assert.equal(await p2.locator('#note-list li').count(), 3, 'no conflict copy');
  await p2.click('#note-list li.active [data-act=trash]');
  await p2.waitForFunction(() => document.querySelectorAll('#note-list li').length === 2);
  await p2.click('#note-list li:has-text("Second note")');
  await p2.waitForFunction(() => document.querySelector('#title').value === 'Second note');

  // rotated while unfolded: still two panes
  await p2.setViewportSize(UNFOLDED_TURNED);
  assert.deepEqual(await panes(), [false, true, true]);

  // fold again: the note being read stays on screen
  await p2.setViewportSize(FOLDED);
  assert.deepEqual(await panes(), [false, false, true]);
  assert.equal(await p2.inputValue('#title'), 'Second note');
  await p2.click('#btn-back');
  assert.deepEqual(await panes(), [false, true, false]);
  assert.match(await p2.textContent('#note-list'), /and finished unfolded/);

  // a wide window shows all three panes, like the desktop app
  await p2.setViewportSize(TABLET);
  await p2.waitForFunction(() => document.querySelector('#title').value !== '');
  assert.deepEqual(await panes(), [true, true, true]);
  assert.equal(await shown('#btn-new'), true);
  assert.equal(await shown('#btn-record'), false, 'recording stays desktop-only');
  await fshot('fold-3-tablet.png');

  // no sideways scrolling at any size
  for (const size of [FOLDED, UNFOLDED, UNFOLDED_TURNED, TABLET]) {
    await p2.setViewportSize(size);
    const over = await p2.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(over <= 1, `page wider than the screen at ${size.width}x${size.height}`);
  }
  await fold.close();

  // ---- iPhone Duo: the phone reports its fold and cameras (NoteDisplay
  // plugin) and the layout steers clear of them.
  const duo = await browser.newContext({ viewport: FOLDED, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  await duo.addInitScript(() => {
    const plugin = (extra) => ({
      listeners: {},
      emit(event, data) { for (const fn of this.listeners[event] || []) fn(data); },
      async addListener(event, fn) {
        (this.listeners[event] = this.listeners[event] || []).push(fn);
        return { remove: async () => {} };
      },
      ...extra,
    });
    window.Capacitor = {
      getPlatform: () => 'ios',
      Plugins: {
        NoteDisplay: plugin({ async getRegions() { return { supported: false }; } }),
        NoteSpeech: plugin({
          async start() {
            setTimeout(() => this.emit('segment', { start: 1, duration: 2, text: 'Folded like a laptop.' }), 200);
            return { onDevice: true };
          },
          async stop() { return {}; },
        }),
      },
    };
  });
  const p3 = await duo.newPage();
  p3.on('pageerror', (e) => errors.push(String(e)));
  p3.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  p3.on('dialog', (d) => d.accept());
  const dbox = (sel) => p3.locator(sel).boundingBox();
  const dshot = (name) => process.env.NOTEAPP_TEST_SHOTS && p3.screenshot({ path: path.join(process.env.NOTEAPP_TEST_SHOTS, name) });
  const report = async (size, division, occlusion) => {
    await p3.setViewportSize(size);
    await p3.evaluate((r) => window.Capacitor.Plugins.NoteDisplay.emit('regions', r),
      { supported: true, width: size.width, height: size.height, division, occlusion });
    await p3.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
  await p3.goto(url);
  await p3.waitForSelector('body[data-pane=list]');
  assert.equal(await p3.evaluate(() => document.body.classList.contains('side-bars')), false, 'nothing reported: usual layout');

  // outer display, camera in the top-left corner: the bar runs down that side
  const camera = { x: 12, y: 12, width: 44, height: 44, active: true };
  await report(FOLDED, [], [camera]);
  assert.equal(await p3.evaluate(() => document.body.className.includes('side-bars')), true);
  let bar = await dbox('#list-pane .topbar');
  assert.ok(bar.x < 2 && bar.width <= 80 && bar.height > FOLDED.height / 2, 'a bar down the left side');
  const menu = await dbox('#btn-menu');
  const add = await dbox('#btn-new-m');
  assert.ok(menu.y >= camera.y + camera.height, 'the first button sits below the camera');
  assert.ok(add.y > menu.y && Math.abs(add.x - menu.x) < 8, 'Menu, then New, top to bottom');
  assert.equal(await p3.locator('#btn-menu .symbol').isVisible(), true, 'symbols on the side');
  await p3.getByRole('button', { name: 'New', exact: true }).waitFor(); // still named for VoiceOver
  assert.ok((await dbox('#search')).x >= bar.x + bar.width, 'search is beside the bar, not under it');
  await p3.click('#btn-record-m');
  await p3.waitForSelector('body[data-pane=editor]');
  await p3.waitForSelector('#transcript-body .seg:has-text("Folded like a laptop.")');
  await p3.click('#rec-stop');
  await p3.waitForSelector('#rec-bar', { state: 'hidden' });
  bar = await dbox('#editor-topbar');
  assert.ok(bar.x < 2 && bar.width <= 80, 'the note has its bar on the side too');
  assert.ok((await dbox('#title')).x >= bar.x + bar.width);
  const tops = [];
  for (const id of ['#btn-back', '#btn-pin', '#btn-export', '#btn-delete']) {
    const b = await dbox(id);
    assert.ok(b.x >= bar.x && b.x + b.width <= bar.x + bar.width && b.width >= 44 && b.height >= 44, `${id} in the bar`);
    assert.equal(await p3.locator(`${id} .symbol`).isVisible(), true, `${id} shows its symbol`);
    tops.push(b.y);
  }
  assert.deepEqual(tops, [...tops].sort((a, b) => a - b), 'Back first, Delete last');
  await dshot('duo-1-outer.png');

  // the same with the camera on the right
  await report(FOLDED, [], [{ ...camera, x: FOLDED.width - 56 }]);
  bar = await dbox('#editor-topbar');
  assert.ok(bar.x + bar.width > FOLDED.width - 2, 'bar on the right, by the camera');
  const title = await dbox('#title');
  assert.ok(title.x + title.width <= bar.x + 1);

  // open and flat: inner display, list beside the note, bars on top
  const TURNED = UNFOLDED_TURNED;
  const bookFold = { x: TURNED.width / 2 - 2, y: 0, width: 4, height: TURNED.height };
  await report(TURNED, [{ ...bookFold, active: false }], []);
  assert.equal(await p3.evaluate(() => document.body.className.includes('side-bars')), false);
  assert.equal(await p3.evaluate(() => document.body.classList.contains('fold-v')), false, 'fully open: no fold to avoid');
  assert.equal(await p3.locator('#list-pane').isVisible(), true);

  // partly folded like a book: the split sits exactly on the fold
  await report(TURNED, [{ ...bookFold, active: true }], []);
  const listBox = await dbox('#list-pane');
  let note = await dbox('#editor-pane');
  assert.ok(Math.abs(listBox.x + listBox.width - bookFold.x) <= 1, `list ends at the fold (${listBox.x + listBox.width})`);
  assert.ok(Math.abs(note.x - (bookFold.x + bookFold.width)) <= 1, `note starts after the fold (${note.x})`);
  await p3.click('#btn-menu');
  const menuPane = await dbox('#sidebar');
  assert.ok(menuPane.x + menuPane.width <= bookFold.x + 1, 'the slide-over menu stays on one side');
  await p3.mouse.click(TURNED.width - 40, TURNED.height / 2);
  await p3.evaluate(() => {
    const t = document.createElement('div');
    t.className = 'toast'; t.textContent = 'Saved'; t.id = 'fold-toast';
    document.getElementById('toasts').append(t);
  });
  const toastBox = await dbox('#fold-toast');
  assert.ok(toastBox.x >= bookFold.x + bookFold.width, 'messages stay on one side of the fold');
  await p3.evaluate(() => document.getElementById('fold-toast').remove());
  await dshot('duo-2-book.png');
  await p3.click('#btn-menu');
  await p3.click('#btn-settings');
  await p3.waitForSelector('#settings[open]');
  const card = await dbox('#settings');
  assert.ok(card.x >= bookFold.x + bookFold.width - 1 && card.x + card.width <= TURNED.width + 1, 'Settings opens on one side of the fold');
  await p3.evaluate(() => document.getElementById('settings').close('close'));
  await p3.evaluate(() => window.appBack());

  // partly folded like a laptop: the note above the fold, its transcript below
  const laptopFold = { x: 0, y: UNFOLDED.height / 2 - 2, width: UNFOLDED.width, height: 4, active: true };
  await report(UNFOLDED, [laptopFold], []);
  note = await dbox('#editor-pane');
  const transcript = await dbox('#transcript');
  assert.ok(note.y + note.height <= laptopFold.y + 1, `note ends above the fold (${note.y + note.height})`);
  assert.ok(transcript.y >= laptopFold.y + laptopFold.height - 1, `transcript starts below it (${transcript.y})`);
  assert.ok(Math.abs(transcript.x - note.x) <= 1 && transcript.y + transcript.height <= UNFOLDED.height + 1);
  assert.equal(await p3.locator('#transcript-body .seg').count(), 1);
  await dshot('duo-3-laptop.png');

  // opened flat in landscape: the list keeps its bar above it, the note's
  // buttons go down the side; held like a book, the split is still on the fold
  await report(UNFOLDED, [{ ...laptopFold, active: false }], []);
  note = await dbox('#editor-pane');
  assert.ok(note.height > UNFOLDED.height - 2, 'the note uses the full height again');
  for (const active of [false, true]) {
    const spine = { x: UNFOLDED.width / 2 - 20, y: 0, width: 40, height: UNFOLDED.height, active };
    await report(UNFOLDED, [spine], []);
    bar = await dbox('#editor-topbar');
    const listBar = await dbox('#list-pane .topbar');
    const pin = await dbox('#btn-pin');
    note = await dbox('#editor-pane');
    const notes = await dbox('#list-pane');
    assert.ok(bar.height > UNFOLDED.height - 2 && bar.width <= 80, 'a bar down the side');
    assert.ok(pin.x >= bar.x && pin.x + pin.width <= bar.x + bar.width, 'with the note buttons in it');
    assert.ok(listBar.height < 80 && listBar.width > 200, 'the list keeps its own bar on top');
    const clear = (b) => b.x + b.width <= bar.x + 1 || b.x >= bar.x + bar.width - 1;
    assert.ok(clear(note) && clear(notes), 'neither pane is under the bar');
    if (active) {
      assert.ok(Math.abs(notes.x + notes.width - spine.x) <= 1 && Math.abs(note.x - (spine.x + spine.width)) <= 1, 'split on the fold');
    }
    await dshot(`duo-4-landscape-${active ? 'book' : 'flat'}.png`);
  }
  await report(TURNED, [{ ...bookFold, active: false }], []);
  const back = await p3.locator('#note-header .actions').count();
  assert.equal(back, 1, 'in portrait the buttons return to the note');
  for (const size of [FOLDED, UNFOLDED, TURNED]) {
    await report(size, [], [camera]);
    const over = await p3.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(over <= 1, `page wider than the screen at ${size.width}x${size.height}`);
  }
  await duo.close();

  // Excalidraw also listens for an old event that browsers no longer offer; the app does not rely on it.
  assert.deepEqual(errors.filter((t) => !/unload is not allowed in this document.*\/canvas\.js$/.test(t)), []);
  await browser.close();
  site.close();
  google.close();
  claude.close();
  console.log('MOBILE E2E OK');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
