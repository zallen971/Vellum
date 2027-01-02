'use strict';
// The phone app's back end. It offers the same `window.api` the desktop app's
// interface talks to, so the interface code is shared; here it is backed by a
// database on the phone and Google Drive sync instead of files and Electron.
const { NoteCore } = require('../../src/shared/note-core');
const { SyncManager } = require('../../src/shared/sync-manager');
const Anthropic = require('@anthropic-ai/sdk');
const { createAI } = require('../../src/shared/ai');
const { parseVocabulary, applyVocabulary } = require('../../src/main/vocab');
const { toDocx, withPicture } = require('../../src/shared/doc-export');

const FORMATS = {
  docx: { ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  md: { ext: 'md', mime: 'text/markdown' },
  txt: { ext: 'txt', mime: 'text/plain' },
  png: { ext: 'png', mime: 'image/png' },
};

function utf8Base64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function imageSize(url) {
  const img = new Image();
  img.src = url;
  await img.decode().catch(() => {});
  return img.naturalWidth ? { width: img.naturalWidth, height: img.naturalHeight } : null;
}

const DB_NAME = 'note-app';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('notes', { keyPath: 'id' });
      req.result.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx(db, store, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const out = fn(t.objectStore(store));
    t.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

/** Notes held in memory and written through to the phone's database. */
class PhoneStore extends NoteCore {
  constructor(db, notes, folders, onError) {
    super();
    this.db = db;
    this.onError = onError;
    for (const n of notes) this.notes.set(n.id, n);
    this.folders = folders || [];
  }

  _write(note) {
    tx(this.db, 'notes', 'readwrite', (s) => s.put(JSON.parse(JSON.stringify(note)))).catch(this.onError);
  }

  _unlink(id) {
    tx(this.db, 'notes', 'readwrite', (s) => s.delete(id)).catch(this.onError);
  }

  _writeFolders() {
    tx(this.db, 'kv', 'readwrite', (s) => s.put(this.folders, 'folders')).catch(this.onError);
  }
}

const SETTING_DEFAULTS = {
  googleClientId: '',
  modelId: '',
  language: 'auto',
  summaryModel: 'claude-opus-5-5',
  autoSummarize: false,
  vocabulary: '',
};

async function boot() {
  const db = await openDb();
  const kvGet = (key) => tx(db, 'kv', 'readonly', (s) => s.get(key));
  const kvSet = (key, value) => tx(db, 'kv', 'readwrite', (s) => s.put(value, key));
  const listeners = {};
  const emit = (name, payload) => (listeners[name] || []).forEach((fn) => fn(payload));
  const on = (name) => (fn) => {
    (listeners[name] = listeners[name] || []).push(fn);
    return () => (listeners[name] = listeners[name].filter((f) => f !== fn));
  };

  const [notes, folders, savedSettings, secrets] = await Promise.all([
    tx(db, 'notes', 'readonly', (s) => s.getAll()),
    kvGet('folders'),
    kvGet('settings'),
    kvGet('secrets'),
  ]);
  const settings = { ...SETTING_DEFAULTS, ...(savedSettings || {}) };
  // Kept in the app's private storage, which the phone's own encryption protects.
  const secret = { googleSecret: '', googleToken: '', claudeKey: '', ...(secrets || {}) };
  const store = new PhoneStore(db, notes || [], folders, (err) => emit('storage-error', err));

  const cap = window.Capacitor;
  const platform = cap && cap.getPlatform ? cap.getPlatform() : 'web';
  const query = new URLSearchParams(location.search);
  const test = window.NOTEAPP_DEV ? query.get('google') : null;
  const testClaude = window.NOTEAPP_DEV ? query.get('anthropic') : null; // a stand-in API for tests
  const nativeHttp = platform === 'ios' ? cap.Plugins?.CapacitorHttp : null;
  // Patched fetch sends GETs through a WKWebView URL-scheme proxy. Use the
  // native HTTP plugin directly so reads and writes both go through URLSession.
  const nativeFetch = nativeHttp && (async (url, init = {}) => {
    const { method = 'GET', body } = init;
    // Callers pass headers as a plain object or a Headers instance.
    const headers = Object.fromEntries(new Headers(init.headers || {}).entries());
    const { status, data, headers: responseHeaders } = await nativeHttp.request({ url: String(url), method, headers, data: body });
    const noBody = [204, 205, 304].includes(status);
    const text = typeof data === 'string' ? data : JSON.stringify(data);
    return new Response(noBody ? null : text, { status, headers: responseHeaders });
  });
  const driveFetch = nativeFetch;

  const sync = new SyncManager({
    getStore: () => store,
    config: () => ({ clientId: settings.googleClientId, clientSecret: secret.googleSecret, refreshToken: secret.googleToken }),
    saveToken: (token) => {
      secret.googleToken = token;
      return kvSet('secrets', secret);
    },
    loadState: () => kvGet('sync-state'),
    saveState: (state) => kvSet('sync-state', state),
    onStatus: (status) => emit('drive:status', status),
    onLocalChange: () => emit('data:changed'),
    fetch: driveFetch,
    bases: test ? { authBase: test, apiBase: test } : {},
  });

  // Claude, through the phone's own networking where the platform has it.
  function claude() {
    if (!secret.claudeKey) throw new Error('NO_KEY: Add a Claude API key in Settings to use AI features.');
    const client = new Anthropic({
      apiKey: secret.claudeKey,
      dangerouslyAllowBrowser: true, // the key is the person's own, kept on their phone
      ...(nativeFetch ? { fetch: nativeFetch } : {}),
      ...(testClaude ? { baseURL: testClaude } : {}),
      maxRetries: 1,
    });
    return createAI({ Anthropic, client, stream: false });
  }
  const aiContext = (note) => ({
    transcript: note.transcript,
    userNotes: note.text,
    title: note.title,
    attendees: (note.meeting && note.meeting.attendees) || [],
    terms: parseVocabulary(settings.vocabulary).terms,
  });

  // ---- parts of the screen the hardware reserves: the iPhone Duo's fold and
  // its front cameras (the NoteDisplay plugin in ios/App/App).
  const displayPlugin = platform === 'ios' && cap.Plugins && cap.Plugins.NoteDisplay;
  const display = {
    onRegions(fn) {
      if (!displayPlugin) return;
      displayPlugin.addListener('regions', fn);
      displayPlugin.getRegions().then(fn, () => {});
    },
  };

  // ---- recording in-person meetings with Apple's on-device speech recognition
  // (the NoteSpeech plugin in ios/App/App). Android has no such plugin yet.
  const speech = platform === 'ios' && cap.Plugins && cap.Plugins.NoteSpeech;
  const rec = { noteId: null, listeners: [], vocab: null, seq: 0 };
  const recorder = {
    native: true,
    async start({ folderId } = {}) {
      if (rec.noteId) throw new Error('A recording is already in progress.');
      const startedAt = Date.now();
      const when = new Date(startedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
      const meeting = { source: 'In-person meeting', startedAt, endedAt: null, attendees: [], hasAudio: false };
      rec.vocab = parseVocabulary(settings.vocabulary);
      const listen = async (event, fn) => rec.listeners.push(await speech.addListener(event, fn));
      await listen('segment', (s) => {
        if (!rec.noteId) return;
        const seg = {
          id: `p${startedAt.toString(36)}-${(rec.seq += 1)}`,
          start: Number(s.start) || 0,
          duration: Number(s.duration) || 0,
          text: applyVocabulary(String(s.text || '').trim(), rec.vocab),
          speaker: null,
        };
        if (!seg.text) return;
        store.appendTranscript(rec.noteId, [seg]);
        emit('rec:segments', { noteId: rec.noteId, segments: [seg], retract: [] });
      });
      await listen('level', (e) => emit('rec:level', Number(e.rms) || 0));
      await listen('notice', (e) => emit('rec:error', { message: String(e.message || '') }));
      const note = store.create({ title: `Meeting — ${when}`, kind: 'meeting', meeting, folderId: folderId || null });
      rec.noteId = note.id;
      try {
        await speech.start({
          locale: settings.language && settings.language !== 'auto' ? settings.language : navigator.language,
          contextualStrings: rec.vocab.terms,
        });
      } catch (err) {
        await recorder.stop().catch(() => {});
        store.remove(note.id);
        throw err;
      }
      return { noteId: note.id, startedAt };
    },
    async stop() {
      const noteId = rec.noteId;
      if (!noteId) return null;
      try {
        await speech.stop(); // resolves once the last words are in
      } finally {
        for (const l of rec.listeners.splice(0)) await Promise.resolve(l && l.remove && l.remove()).catch(() => {});
        rec.noteId = null;
        const note = store.get(noteId);
        if (note) store.update(noteId, { meeting: { ...(note.meeting || {}), endedAt: Date.now() } });
        sync.schedule(3000);
      }
      return { noteId };
    },
    state: async () => ({ active: !!rec.noteId, noteId: rec.noteId }),
    sendAudio: () => {},
    onSegments: on('rec:segments'),
    onError: on('rec:error'),
    onLevel: on('rec:level'),
  };

  const publicSettings = () => ({
    ...settings,
    hasApiKey: !!secret.claudeKey,
    hasGoogleSecret: !!secret.googleSecret,
    platform,
    mobile: true,
    canRecord: !!speech,
    version: window.NOTEAPP_VERSION || '',
    dataDirIsDefault: true,
    dataDir: '',
    shortcutLabel: '',
  });

  // Every change to a note is followed by a sync shortly after.
  const changing = (fn) => async (...args) => {
    const out = fn(...args);
    sync.schedule(4000);
    return out;
  };
  const reading = (fn) => async (...args) => fn(...args);
  const unavailable = () => Promise.reject(new Error('This feature is only available in the desktop app.'));
  const nothing = async () => null;
  const never = () => () => {};

  const openExternal = async (url) => {
    if (!/^https:\/\//.test(String(url))) return;
    const browser = cap && cap.Plugins && cap.Plugins.Browser;
    if (browser && platform !== 'web') await browser.open({ url });
    else window.open(url, '_blank', 'noopener');
  };

  window.api = {
    notes: {
      list: reading((opts) => store.list(opts)),
      get: reading((id) => {
        const n = store.get(id);
        // Recordings stay on the computer that made them.
        return n && n.meeting ? { ...n, meeting: { ...n.meeting, hasAudio: false } } : n;
      }),
      create: changing((fields) => store.create({ title: String((fields && fields.title) || ''), folderId: (fields && fields.folderId) || null })),
      update: changing((id, patch, base) => {
        const note = store.update(id, patch, { base: typeof base === 'string' ? base : null });
        const conflict = store.takeConflicts().find((c) => c.id === id);
        return { ...NoteCore.meta(note), conflictCopyId: conflict ? conflict.copyId : null };
      }),
      editSegment: changing((id, segmentId, text) => store.editSegment(id, String(segmentId), text)),
      remove: changing((id) => store.remove(id)),
      emptyTrash: changing(() => store.emptyTrash()),
      graph: reading(() => store.graph()),
      renameLinks: changing((id, from, to) => store.renameLinks(id, from, to)),
      exportFile: unavailable,
      /** Hands the note to the phone's share sheet as a Word, Markdown or text file. */
      shareFile: async (id, format, content = {}) => {
        const note = withPicture(store.get(id), content.picture);
        const kind = FORMATS[format];
        if (!note || !kind || (format === 'png' && !content.picture)) throw new Error('Nothing to share');
        const base = (note.title || 'Untitled').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'Untitled';
        const name = `${base}.${kind.ext}`;
        const data =
          format === 'docx'
            ? await toDocx(note, imageSize, { output: 'base64' })
            : format === 'png'
              ? content.picture.split(',')[1]
              : utf8Base64(String(format === 'md' ? content.markdown : content.text));
        if (platform === 'web') {
          // In a browser (used by the tests) the file is downloaded instead.
          const a = document.createElement('a');
          a.href = `data:${kind.mime};base64,${data}`;
          a.download = name;
          document.body.appendChild(a);
          a.click();
          a.remove();
          return true;
        }
        // The native plugins are reached through the bridge directly, like
        // CapacitorHttp above, so the app does not load a second copy of
        // Capacitor's JavaScript (which would re-detect the platform).
        const { Filesystem, Share } = cap.Plugins;
        await Filesystem.writeFile({ path: name, data, directory: 'CACHE' });
        const { uri } = await Filesystem.getUri({ path: name, directory: 'CACHE' });
        try {
          await Share.share({ title: note.title || 'Note', files: [uri] });
          return true;
        } catch (err) {
          if (/cancel/i.test(String((err && err.message) || err))) return false; // closed the share sheet
          throw err;
        }
      },
      deleteAudio: nothing,
    },
    folders: {
      list: reading(() => store.listFolders()),
      create: changing((name) => store.createFolder(name)),
      rename: changing((id, name) => store.renameFolder(id, name)),
      remove: changing((id) => store.deleteFolder(id)),
    },
    tags: { list: reading(() => store.listTags()) },
    data: { choose: unavailable, reset: unavailable, reveal: nothing, markdown: nothing, onChanged: on('data:changed') },
    drive: {
      status: async () => sync.getStatus(),
      signIn: async (creds) => {
        const c = creds || {};
        if (typeof c.clientId === 'string') {
          settings.googleClientId = c.clientId.trim();
          await kvSet('settings', settings);
        }
        if (typeof c.clientSecret === 'string' && c.clientSecret.trim()) {
          secret.googleSecret = c.clientSecret.trim();
          await kvSet('secrets', secret);
        }
        return sync.signIn();
      },
      cancel: async () => {
        sync.cancelSignIn();
        sync._set({ state: sync.signedIn() ? 'idle' : 'off', message: '' });
      },
      signOut: () => sync.signOut(),
      syncNow: () => sync.run(),
      onStatus: on('drive:status'),
    },
    calendar: { signIn: unavailable, signOut: nothing },
    update: { status: async () => ({ status: 'unsupported' }), check: nothing, install: nothing, onStatus: never },
    settings: {
      get: async () => publicSettings(),
      set: async (patch) => {
        for (const k of Object.keys(SETTING_DEFAULTS)) if (k in (patch || {})) settings[k] = patch[k];
        await kvSet('settings', settings);
        return publicSettings();
      },
      setApiKey: async (key) => {
        secret.claudeKey = String(key || '').trim();
        await kvSet('secrets', secret);
        return !!secret.claudeKey;
      },
    },
    display,
    models: { list: async () => [], install: unavailable, cancel: nothing, remove: unavailable, onProgress: never },
    rec: speech ? recorder : { start: unavailable, stop: nothing, state: async () => ({ active: false, noteId: null }), sendAudio: () => {}, onSegments: never, onError: never },
    meeting: { detect: async () => ({ zoomMeeting: false, zoomRunning: false, teamsRunning: false }), onDetected: never, onState: never },
    ai: {
      summarize: async (id) => {
        const note = store.get(id);
        if (!note) throw new Error('Note not found');
        if (!note.transcript || !note.transcript.length) throw new Error('This note has no transcript to summarize.');
        return claude().summarize({ model: settings.summaryModel, ...aiContext(note) });
      },
      ask: changing(async (id, question) => {
        const note = store.get(id);
        if (!note) throw new Error('Note not found');
        const q = String(question || '').trim().slice(0, 2000);
        if (!q) throw new Error('Type a question first.');
        const a = await claude().ask({ model: settings.summaryModel, question: q, history: (note.qa || []).slice(-10), ...aiContext(note) });
        const qa = (note.qa || []).concat({ q, a, at: Date.now() });
        store.update(id, { qa }, { touch: false });
        return qa;
      }),
      clearQuestions: changing((id) => store.update(id, { qa: [] }, { touch: false })),
    },
    app: { openExternal, openPrivacySettings: nothing, onMenu: never },
  };

  // Sync when the app comes back to the foreground, and regularly while open.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sync.run();
  });
  sync.start(90000);
}

// The interface waits for this before it starts.
window.apiReady = boot();
