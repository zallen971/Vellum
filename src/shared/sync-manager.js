'use strict';
// Runs Google Drive sync in the background: sign-in, periodic and on-change
// passes, and status reporting. Shared by the desktop and phone apps; each
// supplies how secrets and sync state are stored.
const { GoogleDrive } = require('./gdrive');
const { syncOnce, emptyState } = require('./sync');

class SyncManager {
  /**
   * @param {{
   *   getStore: () => object,
   *   config: () => {clientId: string, clientSecret: string, refreshToken: string},
   *   saveToken: (token: string) => any,
   *   loadState: () => object|null, saveState: (state: object) => any,
   *   onStatus: (status: object) => void, onLocalChange: () => void,
   *   canRun?: () => boolean, fetch?: Function, bases?: {authBase?: string, apiBase?: string},
   * }} o
   */
  constructor(o) {
    this.o = o;
    this.running = null;
    this.again = false;
    this.timer = null;
    this.interval = null;
    this.pending = null; // sign-in in progress
    this.status = { state: 'off', message: '', lastSync: 0 };
  }

  _drive(extra = {}) {
    const c = this.o.config();
    return new GoogleDrive({ ...c, fetch: this.o.fetch, ...(this.o.bases || {}), ...extra });
  }

  signedIn() {
    return !!this.o.config().refreshToken;
  }

  _set(patch) {
    this.status = { ...this.status, ...patch, signedIn: this.signedIn(), signIn: this.pending ? this.pending.info : null };
    this.o.onStatus(this.status);
  }

  getStatus() {
    return { ...this.status, signedIn: this.signedIn(), signIn: this.pending ? this.pending.info : null };
  }

  /** Begins sign-in; returns { userCode, verificationUrl } to show the person. */
  async signIn() {
    this.cancelSignIn();
    const drive = this._drive({ refreshToken: '' });
    const start = await drive.startSignIn();
    const pending = { cancelled: false, info: { userCode: start.userCode, verificationUrl: start.verificationUrl } };
    this.pending = pending;
    this._set({ state: 'signing-in', message: '' });
    drive
      .finishSignIn(start, { cancelled: () => pending.cancelled })
      .then(async (token) => {
        if (this.pending !== pending) return;
        this.pending = null;
        await this.o.saveToken(token);
        await this.o.saveState(emptyState());
        this._set({ state: 'idle', message: 'Signed in' });
        this.run();
      })
      .catch((err) => {
        if (this.pending !== pending) return;
        this.pending = null;
        this._set({ state: err.code === 'cancelled' ? (this.signedIn() ? 'idle' : 'off') : 'error', message: err.code === 'cancelled' ? '' : err.message });
      });
    return pending.info;
  }

  cancelSignIn() {
    if (this.pending) this.pending.cancelled = true;
    this.pending = null;
  }

  async signOut() {
    this.cancelSignIn();
    await this.o.saveToken('');
    await this.o.saveState(emptyState());
    this._set({ state: 'off', message: '' });
  }

  /** Syncs now (or right after the pass already in progress). */
  run() {
    if (!this.signedIn()) {
      this._set({ state: 'off' });
      return Promise.resolve(null);
    }
    if (this.o.canRun && !this.o.canRun()) {
      this.schedule(15000);
      return Promise.resolve(null);
    }
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this._pass().finally(() => {
      this.running = null;
      if (this.again) {
        this.again = false;
        this.schedule(1000);
      }
    });
    return this.running;
  }

  async _pass() {
    this._set({ state: 'syncing', message: '' });
    const state = (await this.o.loadState()) || emptyState();
    try {
      const stats = await syncOnce({ store: this.o.getStore(), drive: this._drive(), state });
      await this.o.saveState(state);
      this._set({ state: 'idle', message: '', lastSync: Date.now() });
      if (stats.changedLocal) this.o.onLocalChange(stats);
      return stats;
    } catch (err) {
      await Promise.resolve(this.o.saveState(state)).catch(() => {}); // keep what did get through
      if (err.code === 'signed_out') {
        await this.o.saveToken('');
        this._set({ state: 'off', message: err.message });
      } else {
        this._set({ state: 'error', message: err.message || String(err) });
      }
      return null;
    }
  }

  /** Syncs after a short quiet period; call whenever a note changes locally. */
  schedule(delayMs = 6000) {
    if (!this.signedIn()) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.run(), delayMs);
  }

  start(everyMs = 120000) {
    this._set({ state: this.signedIn() ? 'idle' : 'off' });
    this.schedule(2500);
    clearInterval(this.interval);
    this.interval = setInterval(() => this.run(), everyMs);
  }

  stop() {
    clearTimeout(this.timer);
    clearInterval(this.interval);
    this.cancelSignIn();
  }
}

module.exports = { SyncManager };
