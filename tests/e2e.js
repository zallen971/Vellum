'use strict';
// End-to-end check of the real app: notes, search, trash, and a live recording
// that is transcribed on-device. The microphone is replaced by a WAV file.
//
//   NOTEAPP_TEST_MODELS=<dir with tiny.en/ and silero_vad.onnx>  (optional)
//   NOTEAPP_TEST_WAV=<16 kHz speech wav>                          (optional)
// Without those two, the recording part is skipped.
const { _electron: electron } = require('playwright');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

(async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'noteapp-e2e-'));
  const modelsSrc = process.env.NOTEAPP_TEST_MODELS;
  const wav = process.env.NOTEAPP_TEST_WAV;
  const withAudio = !!(modelsSrc && wav);
  const { startMockGoogle } = require('./mock-google');
  const google = process.env.NOTEAPP_TEST_APP ? null : await startMockGoogle(); // test hooks are off in installed builds
  if (withAudio) {
    fs.cpSync(modelsSrc, path.join(userData, 'models'), { recursive: true });
    fs.writeFileSync(
      path.join(userData, 'settings.json'),
      JSON.stringify({ modelId: 'tiny.en', saveAudio: true, vocabulary: 'lovely child = Lovely Child' }),
    );
  }
  const args = [path.join(__dirname, '..'), '--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--password-store=basic'];
  if (withAudio) args.push(`--use-file-for-fake-audio-capture=${wav}%noloop`);
  const app = await electron.launch({
    args: process.env.NOTEAPP_TEST_APP ? args.slice(1) : args,
    executablePath: process.env.NOTEAPP_TEST_APP || require('electron'),
    env: { ...process.env, NOTEAPP_USER_DATA: userData, ...(google ? { NOTEAPP_GOOGLE_BASE: google.base, NOTEAPP_TEST_SECRETS: '1' } : {}) },
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.waitForSelector('#list-empty:has-text("No notes yet")');
  const shot = (name) => process.env.NOTEAPP_TEST_SHOTS && page.screenshot({ path: path.join(process.env.NOTEAPP_TEST_SHOTS, name) });

  // ---- the board: capture, checklist, tick, color, pin, label, delete and undo
  const count = (n) => page.waitForFunction((x) => document.querySelectorAll('#note-list li').length === x, n);
  const onDisk = (title) => fs.readdirSync(path.join(userData, 'notes')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(userData, 'notes', f), 'utf8'))).find((n) => n.title === title);
  const card = (title) => page.locator('#note-list li', { has: page.locator(`.name:text-is("${title}")`) });
  await page.fill('#capture-text', '<b>Call the plumber</b>');
  await page.keyboard.press('Enter');
  await count(1);
  assert.equal(await page.textContent('#note-list .name'), '<b>Call the plumber</b>');
  const long = 'A longer thought that would make a poor title, so it becomes the text of the note and the title stays empty.';
  await page.fill('#capture-text', long);
  await page.click('#capture [type=submit]');
  await page.waitForSelector(`#note-list .s:has-text("${long}")`);
  await page.fill('#capture-text', 'Hardware store');
  await page.click('#btn-checklist');
  await page.waitForFunction(() => document.querySelector('#title').value === 'Hardware store');
  assert.equal(await page.locator('#list-pane').isVisible(), false, 'an open note takes the place of the board');
  await page.keyboard.type('Tape');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Screws');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Filler');
  await page.fill('#tag-input', 'Shopping');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#tags button:has-text("shopping")');
  await page.click('#btn-notes');
  await count(3);
  assert.equal(await page.locator('#editor-topbar').isVisible(), false);
  await card('Hardware store').locator('.check input').nth(0).click();
  await card('Hardware store').locator('.check input').nth(2).click(); // straight after the first
  const lists = () => onDisk('Hardware store').content.ops.map((o) => o.attributes && o.attributes.list).filter(Boolean);
  for (let i = 0; i < 20 && lists().filter((l) => l === 'checked').length < 2; i++) await page.waitForTimeout(100);
  assert.deepEqual(lists(), ['checked', 'unchecked', 'checked']);
  await card('<b>Call the plumber</b>').locator('[data-act=color]').click();
  await page.waitForSelector('#note-list li.c-lilac');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.act), 'color', 'focus stays on the button');
  await card('<b>Call the plumber</b>').locator('[data-act=pin]').click();
  await page.waitForFunction(() => document.querySelector('#note-list li .name').textContent === '<b>Call the plumber</b>');
  assert.equal(onDisk('<b>Call the plumber</b>').color, 'lilac');
  await shot('board.png');
  await page.click('#note-list [data-act=label]');
  await count(1);
  assert.equal(await page.textContent('#folder-bar-name'), 'shopping');
  await page.fill('#capture-text', 'Garden center');
  await page.keyboard.press('Enter');
  await count(2);
  assert.deepEqual(onDisk('Garden center').tags, ['shopping'], 'a note added while viewing a label gets it');
  await page.click('[data-filter=all]');
  await count(4);
  await card('Garden center').locator('[data-act=trash]').click();
  await count(3);
  await page.click('.toast button:has-text("Undo")');
  await count(4);
  await page.evaluate(() => { window.confirm = () => true; });
  for (let left = 3; left >= 0; left--) {
    await page.locator('#note-list [data-act=trash]').first().click();
    await count(left);
  }
  await page.click('[data-filter=trash]');
  await count(4);
  assert.equal(await page.locator('#capture').isVisible(), false);
  await page.locator('#note-list [data-act=forever]').first().click();
  await count(3);
  await page.click('#btn-empty-trash');
  await count(0);
  await page.click('[data-filter=all]');
  assert.deepEqual(fs.readdirSync(path.join(userData, 'notes')), []);

  // ---- a canvas: draw, type, undo, card picture, export, reopen
  const requests = [];
  page.on('request', (r) => /^https?:/.test(r.url()) && requests.push(r.url()));
  await page.fill('#capture-text', 'Login page');
  await page.click('#btn-canvas');
  await page.waitForFunction(() => document.activeElement.closest('#canvas .excalidraw'));
  assert.equal(await page.getAttribute('#btn-panel', 'aria-expanded'), 'false', 'a canvas starts with the full width');
  const sheet = await page.locator('#canvas').boundingBox();
  const draw = async (key, [x1, y1], [x2, y2]) => {
    await page.keyboard.press(key);
    await page.mouse.move(sheet.x + x1, sheet.y + y1);
    await page.mouse.down();
    await page.mouse.move(sheet.x + x2, sheet.y + y2, { steps: 5 });
    await page.mouse.up();
  };
  const shapes = async (types) => {
    const now = () => ((onDisk('Login page') || {}).canvas || { elements: [] }).elements.map((el) => el.type);
    for (let i = 0; i < 50 && now().join() !== types.join(); i++) await page.waitForTimeout(100);
    assert.deepEqual(now(), types);
  };
  await draw('r', [330, 120], [480, 260]);
  await draw('a', [500, 190], [600, 190]);
  await shapes(['rectangle', 'arrow']);
  await page.keyboard.press('ControlOrMeta+z');
  await shapes(['rectangle']);
  await page.keyboard.press('t');
  await page.mouse.click(sheet.x + 560, sheet.y + 300);
  await page.waitForSelector('#canvas textarea');
  await page.keyboard.type('Sign in');
  await page.keyboard.press('Escape');
  await shapes(['rectangle', 'text']);
  for (const ext of ['md', 'png', 'pdf', 'docx']) {
    const file = path.join(userData, `login.${ext}`);
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
    await page.click('#btn-export');
    for (let i = 0; i < 100 && !fs.existsSync(file); i++) await page.waitForTimeout(100);
    if (ext === 'md') assert.match(fs.readFileSync(file, 'utf8'), /# Login page\s+Sign in/);
    else assert.ok(fs.statSync(file).size > 3000, `${ext} holds the drawing`);
  }
  await page.click('#btn-notes');
  await page.waitForSelector('#note-list .s img[src^="data:image/png"]');
  await page.fill('#search', 'sign in');
  await count(1);
  await page.fill('#search', '');
  const { rev } = onDisk('Login page');
  await page.click('#note-list .name');
  await page.waitForSelector('#canvas canvas.interactive');
  await page.waitForTimeout(1200); // longer than the autosave delay
  assert.equal(onDisk('Login page').rev, rev, 'opening a canvas does not change it');
  await shot('canvas.png');
  await page.click('#btn-delete');
  await page.click('[data-filter=trash]');
  await page.click('#btn-empty-trash');
  await count(0);
  await page.click('[data-filter=all]');
  assert.deepEqual(requests, [], 'the canvas loads nothing from the internet');

  // ---- links: pick from the menu, follow, back-link, rename, create a missing note, graph
  for (const title of ['Kitchen plan', 'Paint colors']) {
    await page.fill('#capture-text', title);
    await page.keyboard.press('Enter');
    await page.waitForSelector(`#note-list .name:text-is("${title}")`);
  }
  await card('Kitchen plan').locator('.name').click();
  await page.click('.ql-editor');
  await page.keyboard.type('Walls: [[pai');
  await page.waitForSelector('#link-menu li:has-text("Paint colors")');
  await shot('link-menu.png');
  await page.keyboard.press('Enter');
  await page.keyboard.type(' and [[Tiles]]');
  await page.waitForSelector('#link-row .chip:has-text("Paint colors")');
  const text = () => page.evaluate(() => document.querySelector('.ql-editor').innerText.trim());
  assert.equal(await text(), 'Walls: [[Paint colors]] and [[Tiles]]');
  const clickText = async (word) => {
    const at = await page.evaluate((w) => {
      const node = document.createTreeWalker(document.querySelector('.ql-editor'), NodeFilter.SHOW_TEXT).nextNode();
      const r = new Range();
      r.setStart(node, node.data.indexOf(w));
      r.setEnd(node, node.data.indexOf(w) + w.length);
      const b = r.getBoundingClientRect();
      return [b.x + b.width / 2, b.y + b.height / 2];
    }, word);
    await page.mouse.click(...at);
  };
  const opened = (title) => page.waitForFunction((t) => document.querySelector('#title').value === t, title);
  await shot('links.png');
  await clickText('Paint');
  await opened('Paint colors');
  await page.fill('#title', 'Wall colors');
  await page.click('#link-row .chip:has-text("Kitchen plan")'); // "Linked from"
  await opened('Kitchen plan');
  // the side panel: links beside the text, closed and remembered with one button
  const beside = () => page.evaluate(() => document.querySelector('#link-row').getBoundingClientRect().left >= document.querySelector('#editor-wrap').getBoundingClientRect().right);
  assert.equal(await beside(), true);
  await page.click('#btn-panel');
  assert.equal(await beside(), false);
  assert.equal(await page.locator('#link-row .chip').first().isVisible(), true, 'links stay above the note');
  await page.reload();
  await opened('Kitchen plan');
  await page.waitForSelector('#link-row .chip');
  assert.equal(await beside(), false);
  await page.click('#btn-panel');
  assert.equal(await page.getAttribute('#btn-panel', 'aria-expanded'), 'true');
  await page.evaluate(() => { window.confirm = () => true; });
  await page.waitForFunction(() => document.querySelector('.ql-editor').innerText.includes('[[Wall colors]]'), null, { timeout: 5000 });
  await clickText('Tiles');
  await page.click('.toast button:has-text("Create it")');
  await opened('Tiles');
  await page.click('#btn-graph');
  await page.waitForSelector('#graph-svg .current');
  assert.equal(await page.locator('#graph-svg .node').count(), 3);
  assert.equal(await page.locator('#graph-svg line').count(), 2);
  await shot('graph.png');
  await page.locator('#graph-svg .node[aria-label^="Kitchen plan, 2 linked"]').click();
  await opened('Kitchen plan');
  assert.equal(await page.locator('#graph').isVisible(), false);
  await page.click('#btn-notes');
  for (let left = 2; left >= 0; left--) {
    await page.locator('#note-list [data-act=trash]').first().click();
    await count(left);
  }
  await page.click('[data-filter=trash]');
  await page.click('#btn-empty-trash');
  await count(0);
  await page.click('[data-filter=all]');

  // ---- the list beside the note; the choice is remembered
  await page.click('#btn-layout');
  await page.reload();
  await page.waitForSelector('#list-empty:has-text("No notes yet")');
  assert.equal(await page.locator('#empty-state').isVisible(), true);
  assert.equal(await page.locator('#capture').isVisible(), false);

  // create and edit notes
  await page.click('#btn-new');
  await page.fill('#title', 'Grocery list');
  await page.click('.ql-editor');
  await page.keyboard.type('Apples and oranges');
  await page.click('#btn-new');
  await page.fill('#title', 'Quarterly plan');
  await page.click('.ql-editor');
  await page.keyboard.type('Ship the transcription feature');
  await page.waitForFunction(() => document.querySelectorAll('#note-list li').length === 2 && document.querySelector('#note-list li .s').textContent.includes('Ship'));

  // every note is a Markdown file; an edit to the file shows up in the open note
  const mdFile = path.join(userData, 'Markdown', 'Quarterly plan.md');
  const until = async (what, fn) => {
    for (let i = 0; i < 60; i++) {
      if (fn()) return;
      await page.waitForTimeout(250);
    }
    throw new Error(`Timed out: ${what}`);
  };
  await until('the note is written', () => fs.existsSync(mdFile) && /\nShip the transcription feature\n$/.test(fs.readFileSync(mdFile, 'utf8')));
  await page.waitForTimeout(1000); // longer than the autosave delay
  fs.writeFileSync(mdFile, fs.readFileSync(mdFile, 'utf8').replace('feature', 'feature\n- [ ] **Tell** everyone'));
  fs.utimesSync(mdFile, new Date(Date.now() - 60000), new Date(Date.now() - 60000)); // as if edited a minute ago
  await page.waitForSelector('.ql-editor li[data-list=unchecked]:has-text("Tell everyone")', { timeout: 15000 });
  assert.equal(await page.textContent('.ql-editor strong'), 'Tell');
  await page.click('.ql-editor li');
  await page.keyboard.press('End');
  await page.keyboard.type(' today');
  await until('the file follows', () => /\n- \[ \] \*\*Tell\*\* everyone today\n$/.test(fs.readFileSync(mdFile, 'utf8')));
  assert.equal(await page.locator('#note-list li').count(), 2, 'no conflict copies');

  // search hits body text
  await page.fill('#search', 'oranges');
  await page.waitForFunction(() => document.querySelectorAll('#note-list li').length === 1);
  assert.match(await page.textContent('#note-list li .name'), /Grocery/);
  await page.fill('#search', '');
  await page.waitForFunction(() => document.querySelectorAll('#note-list li').length === 2);

  // pin, trash, restore
  await page.click('#note-list li:has-text("Grocery")');
  await page.waitForFunction(() => document.querySelector('#title').value === 'Grocery list');
  assert.match(await page.textContent('.ql-editor'), /Apples and oranges/);
  await page.click('#btn-pin');
  await page.waitForFunction(() => document.querySelector('#note-list li .name').textContent === 'Grocery list');
  await page.click('#btn-delete');
  await page.waitForFunction(() => document.querySelectorAll('#note-list li').length === 1);
  await page.click('[data-filter=trash]');
  await page.waitForFunction(() => document.querySelectorAll('#note-list li').length === 1);
  await page.click('#note-list li');
  await page.click('#btn-restore');
  await page.click('[data-filter=all]');
  await page.waitForFunction(() => document.querySelectorAll('#note-list li').length === 2);
  await shot('notes.png');

  // tabs: looking through the list reuses one, an edited note keeps its own
  const tabs = (...titles) => page.waitForFunction((want) => [...document.querySelectorAll('.note-tab .open')].map((b) => b.textContent).join('|') === want, titles.join('|'));
  const showing = (title) => page.waitForFunction((t) => document.querySelector('#title').value === t && document.querySelector('.note-tab.active .open')?.textContent === t, title);
  const closeTabItem = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.flatMap((i) => i.submenu.items).find((i) => i.label === 'Close Tab').click());
  while (await page.locator('.note-tab').count()) {
    const left = (await page.locator('.note-tab').count()) - 1;
    await page.locator('.note-tab .close').first().click();
    await page.waitForFunction((n) => document.querySelectorAll('.note-tab').length === n, left);
  }
  await page.waitForSelector('#empty-state', { state: 'visible' });
  await page.click('#note-list li:has-text("Grocery")');
  await tabs('Grocery list');
  await page.click('#note-list li:has-text("Quarterly")');
  await tabs('Quarterly plan');
  await page.click('.ql-editor p');
  await page.keyboard.press('End');
  await page.keyboard.type(' by June');
  await page.click('#note-list li:has-text("Grocery")');
  await tabs('Quarterly plan', 'Grocery list');
  await page.fill('#title', 'Groceries');
  await tabs('Quarterly plan', 'Groceries');
  await page.fill('#title', 'Grocery list');
  await page.click('.ql-editor');
  await page.keyboard.press('End');
  await page.keyboard.type(' and pears');
  await page.keyboard.press('Control+Tab'); // at once, before the autosave
  await showing('Quarterly plan');
  await until('the note left behind is saved', () => /and pears/.test(onDisk('Grocery list').text));
  assert.match(onDisk('Quarterly plan').text, /by June/);
  await page.reload();
  await tabs('Quarterly plan', 'Grocery list');
  await showing('Quarterly plan');
  await closeTabItem();
  await tabs('Grocery list');
  await showing('Grocery list');
  assert.equal(await page.locator('#note-list li').count(), 2, 'closing a tab keeps the note');
  await page.click('#btn-canvases');
  await page.waitForSelector('#list-empty:has-text("No canvases yet")');
  await showing('Grocery list'); // stays beside the list
  await page.click('#btn-notes');
  await page.waitForFunction(() => document.querySelectorAll('#note-list li').length === 2);
  await page.evaluate(() => { window.confirm = () => true; });

  // folders: create, file a note, new note lands in the open folder, rename, delete
  page.on('dialog', (d) => d.accept());
  await page.click('#btn-new-folder');
  await page.fill('#folders input', 'Work');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#folders button.active:has-text("Work")');
  await page.waitForSelector('#list-empty:has-text("This folder is empty")');
  await page.click('[data-filter=all]');
  await page.click('#note-list li:has-text("Quarterly")');
  await page.waitForFunction(() => document.querySelector('#title').value === 'Quarterly plan');
  await page.selectOption('#folder-select', { label: 'Work' });
  await page.waitForFunction(() => document.querySelector('#folders button .count').textContent === '1');
  await page.click('#folders button:has-text("Work")');
  await page.waitForFunction(() => document.querySelectorAll('#note-list li').length === 1);
  await page.click('#btn-new');
  await page.fill('#title', 'Standup');
  await page.waitForFunction(() => document.querySelectorAll('#note-list li').length === 2 && document.querySelector('#folders button .count').textContent === '2');
  assert.equal(await page.locator('#folder-select option:checked').textContent(), 'Work');
  await shot('folders.png');
  await page.click('#btn-rename-folder');
  await page.fill('#folders input', 'Clients');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#folder-bar-name').textContent === 'Clients');
  await page.click('#btn-delete-folder');
  await page.waitForSelector('#folders .empty');
  await page.waitForFunction(() => document.querySelectorAll('#note-list li').length === 3);

  // tags: add, filter from the sidebar, find by search, remove
  await page.click('#note-list li:has-text("Quarterly")');
  await page.waitForFunction(() => document.querySelector('#title').value === 'Quarterly plan');
  await page.fill('#tag-input', 'Planning');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#tags button:has-text("planning")');
  await page.click('#tags button:has-text("planning")');
  await page.waitForFunction(() => document.querySelectorAll('#note-list li').length === 1);
  await page.click('#tags button:has-text("planning")');
  await page.fill('#search', '#plan');
  await page.waitForFunction(() => document.querySelectorAll('#note-list li').length === 1);
  await page.fill('#search', '');
  await page.waitForFunction(() => document.querySelectorAll('#note-list li').length === 3);
  await page.click('#tag-chips .x');
  await page.waitForFunction(() => !document.querySelector('#tags button'));

  // a picture can be put in a note (stored inside it, scaled down)
  await page.click('.ql-editor');
  await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 3200;
    c.height = 200;
    c.getContext('2d').fillRect(0, 0, 3200, 200);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], 'wide.png', { type: 'image/png' }));
    document.querySelector('.ql-editor').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForSelector('.ql-editor img');
  assert.equal(await page.evaluate(() => document.querySelector('.ql-editor img').naturalWidth), 1600);

  // conflict safety: the open note is changed "on another computer" while it has unsaved typing
  await page.click('#note-list li:has-text("Grocery")');
  await page.waitForFunction(() => document.querySelector('#title').value === 'Grocery list');
  const notesDir = path.join(userData, 'notes');
  const groceryFile = fs.readdirSync(notesDir).map((f) => path.join(notesDir, f)).find((f) => fs.readFileSync(f, 'utf8').includes('Grocery list'));
  const remote = JSON.parse(fs.readFileSync(groceryFile, 'utf8'));
  await page.click('.ql-editor');
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' and pears');
  Object.assign(remote, { content: { ops: [{ insert: 'Bananas from the laptop\n' }] }, text: 'Bananas from the laptop', rev: 'remote1', updatedAt: Date.now() });
  fs.writeFileSync(groceryFile, JSON.stringify(remote));
  await page.waitForSelector('.toast:has-text("another computer")');
  await page.waitForSelector('#note-list li:has-text("Grocery list (version from another computer)")');
  assert.match(await page.textContent('.ql-editor'), /and pears/); // my typing is untouched
  const saved = fs.readdirSync(notesDir).map((f) => JSON.parse(fs.readFileSync(path.join(notesDir, f), 'utf8')));
  assert.ok(saved.some((n) => /and pears/.test(n.text)) && saved.some((n) => n.text === 'Bananas from the laptop'));
  // a note that is not being edited simply updates in place
  const planFile = fs.readdirSync(notesDir).map((f) => path.join(notesDir, f)).find((f) => fs.readFileSync(f, 'utf8').includes('"title":"Quarterly plan"'));
  const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
  fs.writeFileSync(planFile, JSON.stringify({ ...plan, title: 'Quarterly plan v2', rev: 'remote2', updatedAt: Date.now() }));
  await page.waitForSelector('#note-list li:has-text("Quarterly plan v2")', { timeout: 15000 });
  await page.click('#note-list li:has-text("version from another computer")');
  await page.waitForFunction(() => document.querySelector('.ql-editor').textContent.includes('Bananas'));
  await page.click('#btn-delete');
  await page.click('[data-filter=trash]');
  await page.click('#btn-empty-trash');
  await page.waitForSelector('#list-empty:has-text("Trash is empty")');
  await page.click('[data-filter=all]');
  await page.waitForFunction(() => document.querySelectorAll('#note-list li').length === 3);

  // Google Drive sync: sign in with a code, notes upload, and a change made
  // "on the phone" (written straight to the mock Drive) arrives here
  if (google) {
    await app.evaluate(({ shell }) => {
      shell.openExternal = async () => {}; // do not launch a browser during the test
    });
    await page.click('#btn-settings');
    await page.fill('#set-g-client', 'cid');
    await page.fill('#set-g-secret', 'sec');
    await page.click('#btn-drive-signin');
    await page.waitForSelector('#drive-user-code:has-text("ABCD-EFGH"), .toast.error');
    assert.equal(await page.locator('.toast.error').allTextContents().then((t) => t.join(' | ')), '');
    google.state.approved = true;
    await page.waitForSelector('#drive-status:has-text("Synced with Google Drive")', { timeout: 30000 });
    await page.click('#settings button[value=close]');
    const driveNotes = () => [...google.files.values()].filter((f) => /^[a-f0-9-]{36}\.json$/.test(f.name));
    assert.equal(driveNotes().length, 3);
    const onDrive = driveNotes().find((f) => f.content.includes('"title":"Grocery list"'));
    const edited = JSON.parse(onDrive.content);
    Object.assign(edited, { title: 'Grocery list (from phone)', rev: 'phone1', updatedAt: Date.now() });
    onDrive.content = JSON.stringify(edited);
    onDrive.modifiedTime = new Date(Date.now() + 5000).toISOString();
    await page.click('#sync-status');
    await page.waitForSelector('#note-list li:has-text("Grocery list (from phone)")', { timeout: 30000 });
    // and a local edit goes up
    await page.click('#note-list li:has-text("Quarterly plan v2")');
    await page.waitForFunction(() => document.querySelector('#title').value === 'Quarterly plan v2');
    await page.fill('#title', 'Quarterly plan v3');
    await page.waitForFunction(() => document.querySelector('#note-list li.active .name').textContent === 'Quarterly plan v3');
    for (let i = 0; i < 40 && !driveNotes().some((f) => f.content.includes('Quarterly plan v3')); i++) await page.waitForTimeout(500);
    assert.ok(driveNotes().some((f) => f.content.includes('Quarterly plan v3')), 'local edit reached Drive');
  }

  // settings dialog lists models
  await page.click('#btn-settings');
  await page.waitForSelector('#model-list .model');
  assert.equal(await page.locator('#model-list .model').count(), 6);
  await shot('settings.png');
  await page.click('#settings button[value=close]');

  if (withAudio) {
    await page.click('#btn-record');
    await page.waitForSelector('#rec-bar:not([hidden])', { timeout: 30000 });
    console.log('sources:', await page.textContent('#rec-sources'));
    await page.waitForFunction(() => /lovely child/i.test(document.querySelector('#transcript-body').textContent), null, { timeout: 120000 });
    await shot('recording.png');
    await page.click('#rec-stop');
    await page.waitForSelector('#rec-bar', { state: 'hidden', timeout: 60000 });
    const text = (await page.textContent('#transcript-body')).toLowerCase();
    console.log('transcript:', text);
    assert.match(text, /lovely child/);
    assert.match(await page.inputValue('#title'), /^Meeting — /);
    // speaker label, custom vocabulary, saved audio with click-to-play
    // The test rig plays the same recording into the microphone and the computer
    // audio, so the echo filter must keep exactly one copy, credited to "Others".
    assert.equal(await page.textContent('#transcript-body .seg .who'), 'Others');
    assert.equal((await page.textContent('#transcript-body')).match(/dishonored bosom/gi).length, 1);
    assert.match(await page.textContent('#transcript-body'), /Lovely Child/);
    await page.waitForFunction(() => {
      const p = document.querySelector('#player');
      return !p.hidden && p.duration > 5 && Number.isFinite(p.duration);
    });
    await page.evaluate(() => {
      document.querySelector('#player').muted = true;
    });
    await page.click('#transcript-body .seg time');
    await page.waitForFunction(() => !document.querySelector('#player').paused);
    await page.evaluate(() => document.querySelector('#player').pause());
    // correct a transcript line by typing over it
    const line = page.locator('#transcript-body .seg .txt').first();
    await line.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' EDITED');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement.className !== 'txt');
    if (process.env.NOTEAPP_TEST_ANSWER) {
      await page.click('#ask-tab');
      await page.fill('#ask-input', 'What was decided?');
      await page.keyboard.press('Enter');
      await page.waitForSelector(`#ask-log .a:has-text("${process.env.NOTEAPP_TEST_ANSWER}")`);
      await page.click('#transcript-toggle');
    }
    // transcript is searchable and persisted
    await page.fill('#search', 'dishonored bosom');
    await page.waitForFunction(() => document.querySelectorAll('#note-list li').length === 1);
    const files = fs.readdirSync(path.join(userData, 'notes')).map((f) => JSON.parse(fs.readFileSync(path.join(userData, 'notes', f), 'utf8')));
    const meeting = files.find((n) => n.kind === 'meeting');
    assert.ok(meeting.transcript.length >= 1 && meeting.meeting.endedAt);
    assert.match(meeting.transcript[0].text, / EDITED/);
    assert.equal(meeting.transcript[0].speaker, 'others');
    const wav = fs.statSync(path.join(userData, 'audio', `${meeting.id}.wav`));
    assert.ok(wav.size > 16000 * 2 * 5, 'audio file holds the recording');
    await page.fill('#search', '');
    await page.click('#btn-summarize');
    if (process.env.NOTEAPP_TEST_SUMMARY) {
      // canned AI response: it lands at the top of the note and renames it
      await page.waitForFunction(() => document.querySelector('.ql-editor h2')?.textContent === 'Summary');
      assert.equal(await page.inputValue('#title'), 'Release planning');
      assert.equal(await page.locator('.ql-editor li[data-list=unchecked]').count(), 1);
      await page.waitForFunction(() => document.querySelector('#note-list li.active .s').textContent.includes('We agreed'));
    } else {
      // no key saved: summarize routes to settings
      await page.waitForSelector('#settings-hint:not([hidden])');
      await page.click('#settings button[value=close]');
    }
    await shot('meeting.png');
  }

  assert.deepEqual(errors, []);
  await app.close();
  if (google) google.close();
  // notes survived on disk
  assert.ok(fs.readdirSync(path.join(userData, 'notes')).length >= 2);
  fs.rmSync(userData, { recursive: true, force: true });
  console.log(`E2E OK${withAudio ? ' (with live transcription)' : ' (recording skipped)'}`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
