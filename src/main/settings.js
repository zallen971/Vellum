'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  modelId: 'base.en',
  language: 'auto',
  micDeviceId: '',
  captureSystemAudio: true,
  autoDetectMeetings: true,
  macCaptureMethod: 'auto', // auto | screencapturekit | coreaudio
  summaryModel: 'claude-opus-5-5',
  autoSummarize: false,
  saveAudio: false,
  vocabulary: '',
  dataDir: '', // empty = the app's own data folder
  calendarTitles: true,
  msClientId: '',
  msTenant: 'organizations',
  msAccount: '',
  googleClientId: '',
  globalShortcut: true,
  autoUpdate: true,
};

class Settings {
  constructor(dir) {
    this.file = path.join(dir, 'settings.json');
    this.dir = dir;
    this.keyFile = path.join(dir, 'api-key.bin');
    this.data = { ...DEFAULTS };
    try {
      Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch {
      // first run
    }
  }

  all() {
    return { ...this.data };
  }

  set(patch) {
    for (const k of Object.keys(DEFAULTS)) {
      if (k in patch && typeof patch[k] === typeof DEFAULTS[k]) this.data[k] = patch[k];
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
    return this.all();
  }

  // The API key is encrypted with the OS keychain (Keychain / DPAPI) and is
  // never sent to the renderer.
  // Other secrets (for example the Microsoft sign-in token) use the same encryption.
  setSecret(name, value) {
    const file = path.join(this.dir, `${name}.bin`);
    if (!value) return fs.rmSync(file, { force: true });
    const { safeStorage } = require('electron');
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Secure storage is not available on this computer.');
    }
    fs.writeFileSync(file, safeStorage.encryptString(value));
  }

  getSecret(name) {
    const { safeStorage } = require('electron');
    try {
      return safeStorage.decryptString(fs.readFileSync(path.join(this.dir, `${name}.bin`)));
    } catch {
      return null;
    }
  }

  hasApiKey() {
    return fs.existsSync(this.keyFile);
  }

  setApiKey(key) {
    const { safeStorage } = require('electron');
    if (!key) {
      fs.rmSync(this.keyFile, { force: true });
      return;
    }
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Secure storage is not available on this computer, so the key was not saved.');
    }
    fs.writeFileSync(this.keyFile, safeStorage.encryptString(key));
  }

  getApiKey() {
    const { safeStorage } = require('electron');
    if (!this.hasApiKey()) return null;
    try {
      return safeStorage.decryptString(fs.readFileSync(this.keyFile));
    } catch {
      return null;
    }
  }
}

module.exports = { Settings, DEFAULTS };
