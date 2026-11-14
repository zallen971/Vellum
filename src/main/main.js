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
  utilityProcess,
  systemPreferences,
  Notification,
  Menu,
  nativeTheme,
} = require('electron');
const { NoteStore } = require('./store');
const { Settings } = require('./settings');
const { ModelManager } = require('./models');
const meetingDetect = require('./meeting-detect');

if (process.env.NOTEAPP_USER_DATA) app.setPath('userData', process.env.NOTEAPP_USER_DATA);

if (!app.requestSingleInstanceLock()) app.quit();

const settings = new Settings(app.getPath('userData'));
// Automated tests (unpackaged runs only) can supply a canned AI summary.
const testSummary = !app.isPackaged && process.env.NOTEAPP_TEST_SUMMARY;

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

let win = null;
let store = null;
let models = null;

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// ---------------------------------------------------------------- recording

const rec = { worker: null, noteId: null, active: false, stopping: null };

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
        if (msg.segments.length && rec.noteId) {
          store.appendTranscript(rec.noteId, msg.segments);
          send('rec:segments', { noteId: rec.noteId, segments: msg.segments });
        }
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

async function recStart({ noteId, source, folderId }) {
  if (rec.active) throw new Error('A recording is already in progress.');
  const s = settings.all();
  if (!models.isInstalled(s.modelId)) {
    throw new Error('NO_MODEL: The speech model has not been downloaded yet.');
  }
  if (process.platform === 'darwin' && !app.commandLine.hasSwitch('use-fake-device-for-media-stream')) {
    await systemPreferences.askForMediaAccess('microphone').catch(() => false);
  }
  const english = s.modelId.endsWith('.en');
  const worker = await startWorker({
    modelDir: models.modelDir(s.modelId),
    vadPath: models.vadPath(),
    language: english ? 'en' : s.language,
    numThreads: Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2))),
  });

  const startedAt = Date.now();
  let note = noteId ? store.get(noteId) : null;
  if (note && note.transcript && note.transcript.length) note = null; // never mix two meetings
  const meeting = { source: source || 'Meeting', startedAt, endedAt: null };
  if (!note) {
    const when = new Date(startedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    note = store.create({ title: `${meeting.source} — ${when}`, kind: 'meeting', meeting, folderId: folderId || null });
  } else {
    note = store.update(note.id, { kind: 'meeting', meeting });
  }
  Object.assign(rec, { worker, noteId: note.id, active: true, stopping: null });
  return { noteId: note.id, startedAt };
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
  const note = store.get(noteId);
  if (note) {
    store.update(noteId, { meeting: { ...(note.meeting || {}), endedAt: Date.now() } });
  }
  Object.assign(rec, { worker: null, noteId: null });
  return { noteId };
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
        body: 'Click to open Note App and start transcribing.',
      });
      n.on('click', () => {
        win.show();
        win.focus();
      });
      n.show();
    }
  }
  lastZoomMeeting = state.zoomMeeting;
}

// --------------------------------------------------------------------- IPC

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!win || event.sender !== win.webContents) throw new Error('Unauthorized');
    return fn(...args);
  });
}

function registerIpc() {
  handle('notes:list', (opts) => store.list(opts));
  handle('notes:get', (id) => store.get(id));
  handle('notes:create', (fields) =>
    store.create(fields && typeof fields === 'object' ? { title: String(fields.title || ''), folderId: fields.folderId || null } : {}),
  );
  handle('folders:list', () => store.listFolders());
  handle('folders:create', (name) => store.createFolder(name));
  handle('folders:rename', (id, name) => store.renameFolder(id, name));
  handle('folders:delete', (id) => store.deleteFolder(id));
  handle('notes:update', (id, patch) => NoteStore.meta(store.update(id, patch)));
  handle('notes:delete', (id) => store.remove(id));
  handle('notes:emptyTrash', () => store.emptyTrash());
  handle('notes:export', async (id, markdown) => {
    const note = store.get(id);
    if (!note) return false;
    const safe = (note.title || 'Untitled').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'Untitled';
    const res = await dialog.showSaveDialog(win, {
      defaultPath: `${safe}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }, { name: 'Text', extensions: ['txt'] }],
    });
    if (res.canceled || !res.filePath) return false;
    fs.writeFileSync(res.filePath, String(markdown));
    return true;
  });

  handle('settings:get', () => ({
    ...settings.all(),
    hasApiKey: settings.hasApiKey() || !!testSummary,
    platform: process.platform,
    version: app.getVersion(),
  }));
  handle('settings:set', (patch) => {
    const out = settings.set(patch || {});
    if ('autoDetectMeetings' in (patch || {})) pollMeetings();
    return out;
  });
  handle('settings:setApiKey', (key) => {
    settings.setApiKey(String(key || '').trim());
    return settings.hasApiKey();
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
  ipcMain.on('rec:audio', (event, buffer) => {
    if (!win || event.sender !== win.webContents) return;
    if (!rec.active || !rec.worker || !buffer) return;
    // Depending on the Electron version the payload arrives as ArrayBuffer or a view.
    const ab = buffer instanceof ArrayBuffer
      ? buffer
      : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    rec.worker.postMessage({ type: 'audio', buffer: ab });
  });

  handle('meeting:detect', () => meetingDetect.detect());

  handle('ai:summarize', async (id) => {
    const note = store.get(id);
    if (!note) throw new Error('Note not found');
    if (!note.transcript || !note.transcript.length) throw new Error('This note has no transcript to summarize.');
    if (testSummary) return JSON.parse(testSummary);
    const apiKey = settings.getApiKey();
    if (!apiKey) {
      throw new Error('NO_KEY: Add a Claude API key in Settings to use AI summaries.');
    }
    const { summarize } = require('./summarize');
    return summarize({
      apiKey,
      model: settings.all().summaryModel,
      transcript: note.transcript,
      userNotes: note.text,
      title: note.title,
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

// ------------------------------------------------------------------ window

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
        isMac ? { role: 'close' } : { role: 'quit' },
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
    { role: 'windowMenu' },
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
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#17181b' : '#ffffff',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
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
  win.on('close', (e) => {
    if (!rec.active) return;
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

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(() => {
  const userData = app.getPath('userData');
  store = new NoteStore(path.join(userData, 'notes'));
  models = new ModelManager(path.join(userData, 'models'), (url, init) => net.fetch(url, init));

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
  detectTimer = setInterval(pollMeetings, 5000);

  app.on('activate', () => {
    if (!win) createWindow();
  });
});

app.on('window-all-closed', () => {
  clearInterval(detectTimer);
  if (rec.worker) {
    try {
      rec.worker.kill();
    } catch {
      // ignore
    }
  }
  app.quit();
});
