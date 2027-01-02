'use strict';
// Downloads new versions in the background, so that updating is one click.
//
// The app replaces itself (electron-updater). macOS only lets an app do that
// when it is signed with an Apple Developer ID. In a build that is not, the new
// version's disk image is downloaded and opened, and the user drags it to
// Applications.
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function newer(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map(Number);
  const pb = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

/** Whether `codesign -dv` describes an app signed with a developer's certificate. */
const isSigned = (description) => /^TeamIdentifier=(?!not set)\S/m.test(description);

/**
 * Downloads the disk image of the latest release if it is newer than `current`.
 * Returns { version, file }, or null if there is nothing newer.
 */
async function downloadMac({ fetch, repo, current, arch, dir, onProgress }) {
  const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error(`The release page answered ${res.status}.`);
  const release = await res.json();
  const version = String(release.tag_name || '').replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+$/.test(version) || !newer(version, current)) return null;
  const name = `Vellum-${version}-${arch}.dmg`;
  const asset = (release.assets || []).find((a) => a.name === name);
  if (!asset) return null; // still being uploaded
  const expected = /^sha256:([a-f0-9]{64})$/.exec(asset.digest || '');
  if (!expected) throw new Error('The download could not be verified.');

  onProgress(version, 0);
  fs.rmSync(dir, { recursive: true, force: true }); // an earlier update
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  const download = await fetch(asset.browser_download_url);
  if (!download.ok) throw new Error(`The download answered ${download.status}.`);
  const hash = crypto.createHash('sha256');
  const out = await fs.promises.open(file, 'w');
  try {
    let done = 0;
    for await (const chunk of download.body) {
      hash.update(chunk);
      await out.writeFile(chunk);
      done += chunk.length;
      onProgress(version, Math.floor((done / asset.size) * 100));
    }
  } finally {
    await out.close();
  }
  if (hash.digest('hex') !== expected[1]) {
    fs.rmSync(file, { force: true });
    throw new Error('The download was damaged.');
  }
  return { version, file };
}

/**
 * `state.status` is 'idle', 'checking', 'current', 'downloading', 'ready',
 * 'error' or 'unsupported' (not an installed copy). `state.manual` means the
 * user has to drag the new version to Applications. `onState` hears every change.
 */
class Updates {
  constructor({ app, fetch, openPath, repo, onState }) {
    Object.assign(this, { app, fetch, openPath, repo, onState });
    this.state = { status: 'idle' };
    this.updater = null;
    this.manual = false;
  }

  set(state) {
    this.state = state;
    this.onState(state);
  }

  _updater() {
    if (this.updater) return this.updater;
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = true;
    // A .deb asks for the password, which should not surprise anyone who only wanted to quit.
    autoUpdater.autoInstallOnAppQuit = process.platform !== 'linux' || !!process.env.APPIMAGE;
    autoUpdater.on('update-not-available', () => this.set({ status: 'current' }));
    autoUpdater.on('update-available', ({ version }) => this.set({ status: 'downloading', version, percent: 0 }));
    autoUpdater.on('download-progress', ({ percent }) => {
      const whole = Math.floor(percent);
      if (this.state.status === 'downloading' && whole !== this.state.percent) this.set({ ...this.state, percent: whole });
    });
    autoUpdater.on('update-downloaded', ({ version }) => this.set({ status: 'ready', version }));
    autoUpdater.on('error', (err) => this._failed(err));
    this.updater = autoUpdater;
    return autoUpdater;
  }

  _failed(err) {
    const { status, version } = this.state;
    const message = String((err && err.message) || err).split('\n')[0].slice(0, 200);
    // Installing failed or was cancelled: the download is still good to try again.
    this.set(status === 'ready' ? { status, version, error: message } : { status: 'error', error: message });
  }

  async check() {
    if (!this.app.isPackaged) this.set({ status: 'unsupported' });
    else if (!['checking', 'downloading', 'ready'].includes(this.state.status)) {
      this.set({ status: 'checking' });
      try {
        this.manual = process.platform === 'darwin' && !(await this._signed());
        if (this.manual) await this._checkMac();
        else {
          const found = await this._updater().checkForUpdates();
          // The 'error' event reports a failed download; this only stops it being reported twice.
          if (found && found.downloadPromise) found.downloadPromise.catch(() => {});
        }
      } catch (err) {
        this._failed(err);
      }
    }
    return this.state;
  }

  _signed() {
    const bundle = path.resolve(this.app.getPath('exe'), '../../..');
    return new Promise((resolve) => {
      execFile('/usr/bin/codesign', ['-dv', bundle], (err, stdout, stderr) => resolve(!err && isSigned(stderr)));
    });
  }

  async _checkMac() {
    const found = await downloadMac({
      fetch: this.fetch,
      repo: this.repo,
      current: this.app.getVersion(),
      arch: this.app.runningUnderARM64Translation ? 'arm64' : process.arch,
      dir: path.join(this.app.getPath('temp'), 'vellum-update'),
      onProgress: (version, percent) => {
        if (this.state.percent !== percent) this.set({ status: 'downloading', version, percent, manual: true });
      },
    });
    this.file = found && found.file;
    this.set(found ? { status: 'ready', version: found.version, manual: true } : { status: 'current' });
  }

  /** Restarts into the new version. If it has to be installed by hand: opens the disk image and quits, so the app can be replaced. */
  async install() {
    if (this.state.status !== 'ready') return;
    if (this.manual) {
      const problem = await this.openPath(this.file);
      if (problem) {
        this.set({ status: 'idle' }); // the file is gone: check again to download it again
        throw new Error(problem);
      }
      this.app.quit();
    } else this._updater().quitAndInstall(true, true);
  }
}

module.exports = { Updates, downloadMac, isSigned };
