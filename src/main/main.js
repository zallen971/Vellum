'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const {
  app,
  BrowserWindow,
  ipcMain,
  session,
  desktopCapturer,
  dialog,
  shell,
  net,
  protocol,
  utilityProcess,
  systemPreferences,
  Notification,
  Menu,
  Tray,
  globalShortcut,
  nativeImage,
  nativeTheme,
} = require('electron');
const { NoteStore } = require('./store');
const { MarkdownFolder } = require('./markdown-folder');
const { Settings } = require('./settings');
const { ModelManager } = require('./models');
const { WavWriter, serveFile } = require('./audio-file');
const { parseVocabulary, applyVocabulary } = require('./vocab');
const { Calendar } = require('./calendar');
const { hasNotes, migrate, adoptLegacyFolder } = require('./data-dir');
const { SyncManager } = require('../shared/sync-manager');
const { Updates } = require('./updates');
const meetingDetect = require('./meeting-detect');

const RELEASES = { owner: 'zallen971', repo: 'Vellum' };
// Must equal "appId" in package.json: the installer gives the Start menu and
// taskbar shortcuts this ID, and Windows only shows the shortcut's icon (and
// groups the window with a pinned shortcut) when the running app uses it too.
const WINDOWS_APP_ID = 'com.noteapp.desktop';
const GLOBAL_SHORTCUT = 'CommandOrControl+Alt+R';

if (process.env.NOTEAPP_USER_DATA) app.setPath('userData', process.env.NOTEAPP_USER_DATA);
else {
  // Note App is now Vellum: bring the old data folder's contents across once.
  try {
    adoptLegacyFolder(path.join(app.getPath('appData'), 'Note App'), app.getPath('userData'));
  } catch {
    // leave everything where it is; the app starts fresh rather than not at all
  }
}
if (process.platform === 'win32') app.setAppUserModelId(WINDOWS_APP_ID);

if (!app.requestSingleInstanceLock()) app.quit();

const settings = new Settings(app.getPath('userData'));
// Hooks for automated tests; ignored in installed builds.
const testEnv = app.isPackaged ? {} : process.env;
const testSummary = testEnv.NOTEAPP_TEST_SUMMARY;
const testAnswer = testEnv.NOTEAPP_TEST_ANSWER;

// System-audio capture needs Chromium feature flags, set before the app is ready.
// macOS has two capture back ends; CoreAudio taps are the reliable one on macOS 15+.
(function enableLoopbackAudio() {
  const features = ['PulseaudioLoopbackForScreenShare', 'MacLoopbackAudioForScreenShare'];
  if (process.platform === 'darwin') {
    const darwinMajor = Number(os.release().split('.')[0]);
    const method = settings.all().macCaptureMethod;
    const useTap = method === 'coreaudio' || (method === 'auto' && darwinMajor >= 24);
    features.push(useTap ? 'MacCatapSystemAudioLoopbackCapture' : 'MacSckSystemAudioLoopbackOverride');
  }
  const existing = app.commandLine.getSwitchValue('enable-features');
  app.commandLine.appendSwitch('enable-features', [existing, ...features].filter(Boolean).join(','));
})();

// Saved recordings are played through this scheme: noteaudio://note/<note id>
protocol.registerSchemesAsPrivileged([
  { scheme: 'noteaudio', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } },
]);

let win = null;
let tray = null;
let store = null;
let models = null;
let quitting = false;

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// ------------------------------------------------------------ data folder

function dataDir() {
  return settings.all().dataDir || app.getPath('userData');
}

function audioFile(noteId) {
  if (!/^[a-f0-9-]{36}$/.test(noteId)) throw new Error('Invalid note id');
  return path.join(dataDir(), 'audio', `${noteId}.wav`);
}

let watcher = null;
let watchTimer = null;

/** Checks for notes changed by a sync service and tells the window if any were. */
function syncFromDisk() {
  try {
    if (store.refresh()) {
      send('data:changed');
      markdownSoon();
    }
  } catch {
    // folder temporarily unavailable
  }
}

function watchStore() {
  if (watcher) watcher.close();
  watcher = null;
  try {
    // Not every drive reports changes; the window's focus event is the fallback.
    watcher = fs.watch(store.dir, () => {
      clearTimeout(watchTimer);
      watchTimer = setTimeout(syncFromDisk, 1500);
    });
    watcher.on('error', () => {});
  } catch {
    watcher = null;
  }
}

function openStore() {
  let dir = dataDir();
  try {
    store = new NoteStore(path.join(dir, 'notes'));
  } catch {
    // The chosen folder is unavailable (for example an unplugged drive): fall back.
    dir = app.getPath('userData');
    settings.set({ dataDir: '' });
    store = new NoteStore(path.join(dir, 'notes'));
  }
  watchStore();
  markdown = new MarkdownFolder(store);
  store.onWrite = () => markdownSoon();
  markdownSoon();
}

// --------------------------------------------------- notes as Markdown files

let markdown = null;
let markdownTimer = null;
let markdownWatcher = null;

/** Exchanges changes between the notes and their Markdown files. */
function syncMarkdown(options) {
  clearTimeout(markdownTimer);
  markdownTimer = null;
  const folder = markdown;
  try {
    const { changed, pending } = folder.sync(options);
    if (changed) {
      send('data:changed');
      driveSync.schedule();
    }
    if (pending) markdownSoon(5000);
  } catch (err) {
    folder.error = err.message;
  }
  if (markdownWatcher && markdownWatcher.root === folder.root) return;
  if (markdownWatcher) markdownWatcher.close();
  markdownWatcher = null;
  try {
    // As in watchStore, the window's focus event is the fallback.
    markdownWatcher = fs.watch(folder.root, { recursive: true }, () => markdownSoon());
    markdownWatcher.root = folder.root;
    markdownWatcher.on('error', () => {});
  } catch {
    // not supported on this drive
  }
}

function markdownSoon(delay = 2000) {
  if (!markdownTimer) markdownTimer = setTimeout(syncMarkdown, delay);
}

/** Moves the notes to another folder (for example one synced by OneDrive). */
async function chooseDataDir() {
  if (rec.active) throw new Error('Stop the recording before moving your notes.');
  const res = await dialog.showOpenDialog(win, {
    title: 'Choose where Vellum keeps your notes',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || !res.filePaths[0]) return null;
  let target = res.filePaths[0];
  // Keep the app's files together instead of scattering them in the chosen folder.
  if (!['Vellum Data', 'Note App Data'].includes(path.basename(target)) && !hasNotes(target)) target = path.join(target, 'Vellum Data');
  return moveDataDir(target);
}

function moveDataDir(target) {
  const current = dataDir();
  if (path.resolve(target) === path.resolve(current)) return { dataDir: current, adopted: false };
  const { adopted } = migrate(current, target);
  settings.set({ dataDir: path.resolve(target) === path.resolve(app.getPath('userData')) ? '' : target });
  openStore();
  fs.rmSync(driveStateFile(), { force: true }); // a different set of files: compare afresh
  driveSync.schedule(3000);
  send('data:changed');
  return { dataDir: dataDir(), adopted, previous: current };
}

// ------------------------------------------------------- Google Drive sync

const driveStateFile = () => path.join(app.getPath('userData'), 'gdrive-state.json');

const driveSync = new SyncManager({
  getStore: () => store,
  config: () => ({
    clientId: settings.all().googleClientId,
    clientSecret: settings.getSecret('google-secret') || '',
    refreshToken: settings.getSecret('google-token') || '',
  }),
  saveToken: (token) => settings.setSecret('google-token', token),
  loadState: () => {
    try {
      return JSON.parse(fs.readFileSync(driveStateFile(), 'utf8'));
    } catch {
      return null;
    }
  },
  saveState: (state) => fs.writeFileSync(driveStateFile(), JSON.stringify(state)),
  onStatus: (status) => send('drive:status', status),
  onLocalChange: () => send('data:changed'),
  canRun: () => !rec.active, // a recording rewrites its note every few seconds
  fetch: (url, init) => net.fetch(url, init),
  bases: testEnv.NOTEAPP_GOOGLE_BASE ? { authBase: testEnv.NOTEAPP_GOOGLE_BASE, apiBase: testEnv.NOTEAPP_GOOGLE_BASE } : {},
});

// ---------------------------------------------------------------- calendar

function calendar() {
  const s = settings.all();
  return new Calendar({
    clientId: s.msClientId,
    tenant: s.msTenant,
    fetch: (url, init) => net.fetch(url, init),
    authBase: testEnv.NOTEAPP_MS_AUTH,
    graphBase: testEnv.NOTEAPP_MS_GRAPH,
  });
}

/** The calendar event for a recording starting now, or null. Never throws. */
async function lookupMeeting() {
  const s = settings.all();
  const refreshToken = settings.getSecret('ms-token');
  if (!s.calendarTitles || !s.msClientId || !refreshToken) return null;
  try {
    const cal = calendar();
    const work = (async () => {
      const tok = await cal.refresh(refreshToken);
      if (tok.refreshToken !== refreshToken) settings.setSecret('ms-token', tok.refreshToken);
      return cal.currentMeeting(tok.accessToken);
    })();
    work.catch(() => {});
    return await Promise.race([work, new Promise((resolve) => setTimeout(() => resolve(null), 6000))]);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- recording

const rec = { worker: null, noteId: null, active: false, stopping: null, wav: null, vocab: null };

function onSegments(msg) {
  if (!rec.noteId) return;
  if (msg.retract && msg.retract.length) store.removeSegments(rec.noteId, msg.retract);
  const segments = msg.segments.map((s) => ({ ...s, text: applyVocabulary(s.text, rec.vocab) }));
  if (segments.length) store.appendTranscript(rec.noteId, segments);
  if (segments.length || (msg.retract && msg.retract.length)) {
    send('rec:segments', { noteId: rec.noteId, segments, retract: msg.retract || [] });
  }
}

function startWorker(options) {
  return new Promise((resolve, reject) => {
    // The speech library ships as shared libraries that live outside the asar
    // archive; point the dynamic loader at them for platforms that need it.
    const env = { ...process.env };
    try {
      const plat = process.platform === 'win32' ? 'win' : process.platform;
      const libDir = path
        .dirname(require.resolve(`sherpa-onnx-${plat}-${process.arch}/package.json`))
        .replace('app.asar', 'app.asar.unpacked');
      const key = process.platform === 'darwin' ? 'DYLD_LIBRARY_PATH' : process.platform === 'win32' ? 'PATH' : 'LD_LIBRARY_PATH';
      env[key] = [libDir, env[key]].filter(Boolean).join(path.delimiter);
    } catch {
      // the worker reports a clear error if the library cannot be loaded
    }
    const worker = utilityProcess.fork(path.join(__dirname, 'transcriber-worker.js'), [], {
      serviceName: 'Transcription',
      stdio: 'ignore',
      env,
    });
    let ready = false;
    worker.on('message', (msg) => {
      if (msg.type === 'ready') {
        ready = true;
        resolve(worker);
      } else if (msg.type === 'segments' || msg.type === 'done') {
        onSegments(msg);
        if (msg.type === 'done' && rec.stopping) rec.stopping();
      } else if (msg.type === 'error') {
        if (!ready) reject(new Error(msg.message));
        else send('rec:error', { message: msg.message });
      }
    });
    worker.on('exit', (code) => {
      if (!ready) reject(new Error(`The transcription engine failed to start (exit code ${code}).`));
      else if (rec.worker === worker && rec.active) {
        send('rec:error', { message: 'The transcription engine stopped unexpectedly.', fatal: true });
      }
      if (rec.stopping) rec.stopping();
    });
    worker.postMessage({ type: 'start', options });
  });
}

async function recStart({ source, folderId, channels }) {
  if (rec.active) throw new Error('A recording is already in progress.');
  const s = settings.all();
  if (!models.isInstalled(s.modelId)) {
    throw new Error('NO_MODEL: The speech model has not been downloaded yet.');
  }
  if (process.platform === 'darwin' && !app.commandLine.hasSwitch('use-fake-device-for-media-stream')) {
    await systemPreferences.askForMediaAccess('microphone').catch(() => false);
  }
  const english = s.modelId.endsWith('.en');
  const live = ['me', 'others'].filter((c) => Array.isArray(channels) && channels.includes(c));
  const [worker, event] = await Promise.all([
    startWorker({
      modelDir: models.modelDir(s.modelId),
      vadPath: models.vadPath(),
      language: english ? 'en' : s.language,
      numThreads: Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2))),
      channels: live.length ? live : ['me'],
    }),
    lookupMeeting(),
  ]);

  const startedAt = Date.now();
  const meeting = {
    source: (event && event.source) || source || 'Meeting',
    startedAt,
    endedAt: null,
    attendees: event ? event.attendees : [],
    hasAudio: false,
  };
  const when = new Date(startedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  const note = store.create({
    title: event && event.subject ? event.subject : `${meeting.source} — ${when}`,
    kind: 'meeting',
    meeting,
    folderId: folderId || null,
  });
  let wav = null;
  if (s.saveAudio) {
    try {
      fs.mkdirSync(path.dirname(audioFile(note.id)), { recursive: true });
      wav = new WavWriter(audioFile(note.id));
      store.update(note.id, { meeting: { ...meeting, hasAudio: true } });
    } catch {
      wav = null; // transcription continues without saved audio
    }
  }
  Object.assign(rec, { worker, noteId: note.id, active: true, stopping: null, wav, vocab: parseVocabulary(s.vocabulary) });
  updateTray();
  return { noteId: note.id, startedAt, fromCalendar: !!(event && event.subject) };
}

async function recStop() {
  if (!rec.active) return null;
  rec.active = false;
  const { worker, noteId } = rec;
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 120000);
    rec.stopping = () => {
      clearTimeout(timer);
      resolve();
    };
    try {
      worker.postMessage({ type: 'stop' });
    } catch {
      resolve();
    }
  });
  rec.stopping = null;
  try {
    worker.kill();
  } catch {
    // already gone
  }
  if (rec.wav) rec.wav.close();
  const note = store.get(noteId);
  if (note) {
    store.update(noteId, { meeting: { ...(note.meeting || {}), endedAt: Date.now() } });
  }
  Object.assign(rec, { worker: null, noteId: null, wav: null });
  updateTray();
  driveSync.schedule(3000);
  return { noteId };
}

function toArrayBuffer(b) {
  if (!b) return null;
  return b instanceof ArrayBuffer ? b : b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

// ------------------------------------------------------- meeting detection

let detectTimer = null;
let lastZoomMeeting = false;

async function pollMeetings() {
  if (!settings.all().autoDetectMeetings) return;
  const state = await meetingDetect.detect();
  send('meeting:state', state);
  if (state.zoomMeeting && !lastZoomMeeting && !rec.active) {
    send('meeting:detected', { source: 'Zoom' });
    if (Notification.isSupported() && win && !win.isFocused()) {
      const n = new Notification({
        title: 'Zoom meeting detected',
        body: 'Click to open Vellum and start transcribing.',
      });
      n.on('click', showWindow);
      n.show();
    }
  }
  lastZoomMeeting = state.zoomMeeting;
}

// ------------------------------------------------------------------ updates

const updates = new Updates({
  app,
  fetch: (...args) => net.fetch(...args),
  openPath: (file) => shell.openPath(file),
  repo: `${RELEASES.owner}/${RELEASES.repo}`,
  onState: (state) => {
    if (state.error) quitting = false; // installing did not go ahead
    send('update:status', state);
  },
});

// --------------------------------------------------------------------- IPC

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!win || event.sender !== win.webContents) throw new Error('Unauthorized');
    const out = await fn(...args);
    // Anything that may have changed a note or folder is followed by a sync.
    if (/^(notes|folders|ai):/.test(channel) && !/:(list|get|graph|export)$/.test(channel)) driveSync.schedule();
    return out;
  });
}

function removeAudio(id) {
  try {
    fs.rmSync(audioFile(id), { force: true });
  } catch {
    // nothing to remove
  }
}

function aiContext(note) {
  return {
    transcript: note.transcript,
    userNotes: note.text,
    title: note.title,
    attendees: (note.meeting && note.meeting.attendees) || [],
    terms: parseVocabulary(settings.all().vocabulary).terms,
  };
}

function requireKey() {
  const apiKey = settings.getApiKey();
  if (!apiKey) throw new Error('NO_KEY: Add a Claude API key in Settings to use AI features.');
  return apiKey;
}

async function exportNote(id, { markdown, html, picture }) {
  const exporter = require('./export');
  const note = exporter.withPicture(store.get(id), picture);
  if (!note) return false;
  const safe = (note.title || 'Untitled').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'Untitled';
  const res = await dialog.showSaveDialog(win, {
    defaultPath: `${safe}.${picture ? 'png' : 'pdf'}`,
    filters: [
      ...(picture ? [{ name: 'Picture', extensions: ['png'] }] : []),
      { name: 'PDF', extensions: ['pdf'] },
      { name: 'Word document', extensions: ['docx'] },
      { name: 'Markdown', extensions: ['md'] },
      { name: 'Plain text', extensions: ['txt'] },
    ],
  });
  if (res.canceled || !res.filePath) return false;
  const ext = path.extname(res.filePath).toLowerCase();
  let data;
  if (ext === '.png' && picture) data = nativeImage.createFromDataURL(picture).toPNG();
  else if (ext === '.pdf') data = await exporter.toPdf(note, String(html || ''), BrowserWindow);
  else if (ext === '.docx') {
    data = await exporter.toDocx(note, (url) => {
      const size = nativeImage.createFromDataURL(url).getSize();
      return size.width ? size : null;
    });
  } else data = String(markdown);
  fs.writeFileSync(res.filePath, data);
  return true;
}

function publicSettings() {
  const s = settings.all();
  return {
    ...s,
    hasApiKey: settings.hasApiKey() || !!testSummary || !!testAnswer,
    msSignedIn: !!settings.getSecret('ms-token'),
    hasGoogleSecret: !!settings.getSecret('google-secret'),
    dataDir: dataDir(),
    dataDirIsDefault: !s.dataDir,
    markdownError: markdown.error,
    platform: process.platform,
    version: app.getVersion(),
    shortcutLabel: GLOBAL_SHORTCUT.replace('CommandOrControl', process.platform === 'darwin' ? 'Cmd' : 'Ctrl'),
  };
}

function registerIpc() {
  handle('notes:list', (opts) => store.list(opts));
  handle('notes:get', (id) => {
    const note = store.get(id);
    if (!note || !note.meeting || !note.meeting.hasAudio) return note;
    // Recordings stay on the computer that made them; other devices only get the transcript.
    return { ...note, meeting: { ...note.meeting, hasAudio: fs.existsSync(audioFile(id)) } };
  });
  handle('notes:create', (fields) =>
    store.create(fields && typeof fields === 'object' ? { title: String(fields.title || ''), folderId: fields.folderId || null } : {}),
  );
  handle('notes:update', (id, patch, base) => {
    const note = store.update(id, patch, { base: typeof base === 'string' ? base : null });
    const conflict = store.takeConflicts().find((c) => c.id === id);
    return { ...NoteStore.meta(note), conflictCopyId: conflict ? conflict.copyId : null };
  });
  handle('notes:graph', () => store.graph());
  handle('notes:renameLinks', (id, from, to) => store.renameLinks(id, from, to));
  handle('notes:editSegment', (id, segmentId, text) => store.editSegment(id, String(segmentId), text));
  handle('notes:delete', (id) => {
    store.remove(id);
    removeAudio(id);
  });
  handle('notes:emptyTrash', () => store.emptyTrash().forEach(removeAudio));
  handle('notes:export', (id, content) => exportNote(id, content || {}));
  handle('notes:deleteAudio', (id) => {
    const note = store.get(id);
    removeAudio(id);
    if (note && note.meeting) store.update(id, { meeting: { ...note.meeting, hasAudio: false } }, { touch: false });
  });
  handle('folders:list', () => store.listFolders());
  handle('folders:create', (name) => store.createFolder(name));
  handle('folders:rename', (id, name) => store.renameFolder(id, name));
  handle('folders:delete', (id) => store.deleteFolder(id));
  handle('tags:list', () => store.listTags());

  handle('settings:get', publicSettings);
  handle('settings:set', (patch) => {
    const p = { ...(patch || {}) };
    delete p.dataDir; // changed only through data:choose
    delete p.msAccount;
    settings.set(p);
    if ('autoDetectMeetings' in p) pollMeetings();
    if ('globalShortcut' in p) registerShortcut();
    return publicSettings();
  });
  handle('settings:setApiKey', (key) => {
    settings.setApiKey(String(key || '').trim());
    return settings.hasApiKey();
  });

  handle('data:choose', async () => {
    const out = await chooseDataDir();
    return out && { ...out, settings: publicSettings() };
  });
  handle('data:reset', () => ({ ...moveDataDir(app.getPath('userData')), settings: publicSettings() }));
  handle('data:reveal', () => shell.openPath(dataDir()));
  handle('data:markdown', () => {
    syncMarkdown();
    return shell.openPath(markdown.root);
  });

  handle('drive:status', () => driveSync.getStatus());
  handle('drive:signIn', async (creds) => {
    const c = creds || {};
    if (typeof c.clientId === 'string') settings.set({ googleClientId: c.clientId.trim() });
    if (typeof c.clientSecret === 'string' && c.clientSecret.trim()) settings.setSecret('google-secret', c.clientSecret.trim());
    const info = await driveSync.signIn();
    shell.openExternal(info.verificationUrl);
    return info;
  });
  handle('drive:cancel', () => {
    driveSync.cancelSignIn();
    driveSync._set({ state: driveSync.signedIn() ? 'idle' : 'off', message: '' });
  });
  handle('drive:signOut', () => driveSync.signOut());
  handle('drive:syncNow', () => driveSync.run());

  handle('calendar:signIn', async () => {
    const out = await calendar().signIn((url) => shell.openExternal(url));
    settings.setSecret('ms-token', out.refreshToken);
    settings.set({ msAccount: out.account || 'Signed in' });
    showWindow();
    return publicSettings();
  });
  handle('calendar:signOut', () => {
    settings.setSecret('ms-token', '');
    settings.set({ msAccount: '' });
    return publicSettings();
  });

  handle('models:list', () => models.list());
  handle('models:install', async (id) => {
    await models.install(id, (p) => send('models:progress', p));
    return models.list();
  });
  handle('models:cancel', (id) => models.cancel(id));
  handle('models:remove', (id) => {
    if (rec.active) throw new Error('Stop the recording before removing a model.');
    models.remove(id);
    return models.list();
  });

  handle('rec:start', (opts) => recStart(opts || {}));
  handle('rec:stop', () => recStop());
  handle('rec:state', () => ({ active: rec.active, noteId: rec.noteId }));
  ipcMain.on('rec:audio', (event, payload) => {
    if (!win || event.sender !== win.webContents) return;
    if (!rec.active || !rec.worker || !payload) return;
    const me = toArrayBuffer(payload.me);
    const others = toArrayBuffer(payload.others);
    if (rec.wav) {
      try {
        rec.wav.write([me && new Float32Array(me), others && new Float32Array(others)]);
      } catch {
        rec.wav = null; // disk problem: keep transcribing
      }
    }
    rec.worker.postMessage({ type: 'audio', me, others });
  });

  handle('meeting:detect', () => meetingDetect.detect());

  handle('ai:summarize', async (id) => {
    const note = store.get(id);
    if (!note) throw new Error('Note not found');
    if (!note.transcript || !note.transcript.length) throw new Error('This note has no transcript to summarize.');
    if (testSummary) return JSON.parse(testSummary);
    const apiKey = requireKey();
    const { summarize } = require('./summarize');
    return summarize({ apiKey, model: settings.all().summaryModel, ...aiContext(note) });
  });
  handle('ai:ask', async (id, question) => {
    const note = store.get(id);
    if (!note) throw new Error('Note not found');
    const q = String(question || '').trim().slice(0, 2000);
    if (!q) throw new Error('Type a question first.');
    let a;
    if (testAnswer) a = testAnswer;
    else {
      const apiKey = requireKey();
      const { ask } = require('./summarize');
      a = await ask({ apiKey, model: settings.all().summaryModel, question: q, history: (note.qa || []).slice(-10), ...aiContext(note) });
    }
    const qa = (note.qa || []).concat({ q, a, at: Date.now() });
    store.update(id, { qa }, { touch: false });
    return qa;
  });
  handle('ai:clearQuestions', (id) => {
    store.update(id, { qa: [] }, { touch: false });
  });

  handle('update:status', () => updates.state);
  handle('update:check', () => updates.check());
  handle('update:install', async () => {
    if (rec.active) throw new Error('Stop the recording before updating.');
    quitting = true;
    await updates.install().catch((err) => {
      quitting = false;
      throw err;
    });
  });

  handle('app:openExternal', (url) => {
    if (/^https:\/\//.test(String(url))) shell.openExternal(url);
  });
  handle('app:openPrivacySettings', (pane) => {
    if (process.platform === 'darwin') {
      const anchor = pane === 'microphone' ? 'Privacy_Microphone' : 'Privacy_ScreenCapture';
      shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${anchor}`);
    } else if (process.platform === 'win32') {
      shell.openExternal('ms-settings:privacy-microphone');
    }
  });
}

// ------------------------------------------------- window, tray, shortcuts

function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function toggleRecording() {
  if (!win) createWindow();
  send('menu', 'toggle-record');
}

function updateTray() {
  if (!tray) return;
  tray.setToolTip(rec.active ? 'Vellum — recording' : 'Vellum');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Vellum', click: showWindow },
      { label: rec.active ? 'Stop Recording' : 'Record Meeting', click: toggleRecording },
      { label: 'New Note', click: () => (showWindow(), send('menu', 'new-note')) },
      { type: 'separator' },
      { label: 'Quit Vellum', click: () => ((quitting = true), app.quit()) },
    ]),
  );
}

function createTray() {
  try {
    const assets = path.join(__dirname, '..', 'assets');
    const icon = nativeImage.createFromPath(path.join(assets, process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png'));
    if (icon.isEmpty()) return;
    tray = new Tray(icon);
    tray.on('click', showWindow);
    updateTray();
  } catch {
    tray = null; // some Linux desktops have no tray
  }
}

function registerShortcut() {
  globalShortcut.unregisterAll();
  if (settings.all().globalShortcut) {
    try {
      globalShortcut.register(GLOBAL_SHORTCUT, toggleRecording);
    } catch {
      // another app owns the shortcut
    }
  }
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Note', accelerator: 'CmdOrCtrl+N', click: () => send('menu', 'new-note') },
        { label: 'Record Meeting', accelerator: 'CmdOrCtrl+Shift+R', click: () => send('menu', 'toggle-record') },
        { type: 'separator' },
        { label: 'Export Note…', accelerator: 'CmdOrCtrl+E', click: () => send('menu', 'export') },
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => send('menu', 'settings') },
        { type: 'separator' },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => send('menu', 'close-tab') },
        isMac ? { role: 'close', accelerator: 'Cmd+Shift+W' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Search', accelerator: 'CmdOrCtrl+F', click: () => send('menu', 'search') },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'togglefullscreen' },
      ],
    },
    // Elsewhere the standard Window menu would take Ctrl+W to close the app.
    isMac ? { role: 'windowMenu' } : { label: 'Window', submenu: [{ role: 'minimize' }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 820,
    minHeight: 520,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#120e1b' : '#ffffff',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    // macOS takes the icon from the app bundle; Windows and Linux get it here
    // as well as from the program file, so the taskbar always has one.
    ...(process.platform === 'darwin'
      ? {}
      : { icon: path.join(__dirname, '..', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png') }),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false, // keep capturing audio while minimized
    },
  });
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) {
      e.preventDefault();
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
    }
  });
  // Notes synced from another computer show up when the window regains focus.
  win.on('focus', () => {
    syncFromDisk();
    // Whoever returns from another app has stopped typing there.
    setTimeout(() => syncMarkdown({ quiet: 1000 }), 300);
  });
  win.on('close', (e) => {
    if (!rec.active || quitting) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['Keep Recording', 'Stop and Quit'],
      defaultId: 0,
      cancelId: 0,
      message: 'A meeting is still being recorded.',
      detail: 'The transcript so far is already saved in the note.',
    });
    if (choice === 0) e.preventDefault();
  });
  win.on('closed', () => {
    win = null;
  });
}

app.on('second-instance', showWindow);

app.whenReady().then(() => {
  const userData = app.getPath('userData');
  // Test machines have no keychain; let automated tests store secrets anyway.
  if (testEnv.NOTEAPP_TEST_SECRETS && process.platform === 'linux') {
    require('electron').safeStorage.setUsePlainTextEncryption(true);
  }
  openStore();
  models = new ModelManager(path.join(userData, 'models'), (url, init) => net.fetch(url, init));

  protocol.handle('noteaudio', (request) => {
    try {
      const id = new URL(request.url).pathname.replace(/^\//, '');
      return serveFile(audioFile(id), request.headers.get('range'));
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });

  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, callback) => {
    callback(win && wc === win.webContents && (permission === 'media' || permission === 'display-capture'));
  });
  ses.setPermissionCheckHandler((wc, permission) => permission === 'media' || permission === 'display-capture');
  // getDisplayMedia() in the renderer resolves to the system-audio loopback
  // stream. A video source is mandatory, so the first screen is attached and
  // the renderer discards the video track immediately.
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      if (!sources.length) return callback({});
      callback({ video: sources[0], audio: 'loopback' });
    } catch {
      callback({});
    }
  });

  registerIpc();
  buildMenu();
  createWindow();
  createTray();
  registerShortcut();
  detectTimer = setInterval(pollMeetings, 5000);
  driveSync.start();
  const autoUpdate = () => settings.all().autoUpdate && updates.check();
  setTimeout(autoUpdate, 8000);
  setInterval(autoUpdate, 6 * 3600 * 1000); // the app often stays open in the tray for days

  app.on('activate', showWindow);
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (store) syncMarkdown({ quiet: 1000 });
  clearTimeout(markdownTimer);
});

app.on('window-all-closed', () => {
  clearInterval(detectTimer);
  if (rec.wav) rec.wav.close();
  if (rec.worker) {
    try {
      rec.worker.kill();
    } catch {
      // ignore
    }
  }
  app.quit();
});
