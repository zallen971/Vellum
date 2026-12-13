'use strict';
// Google Drive access for sync. Runs on the desktop (Electron) and on phones
// (inside the app's web view), so it uses nothing but fetch.
//
// Sign-in uses Google's "TVs and Limited Input devices" flow: the app shows a
// short code, the person enters it at google.com/device, and the app receives
// a token. The same OAuth client works on every platform, with no redirect
// addresses or per-platform app registration.
//
// The scope is drive.file, which only lets the app see files it created
// itself: it cannot read anything else in the person's Drive.

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER_NAME = 'Vellum Sync';
// The folder's name before the app was renamed; an existing one keeps being
// used so devices that already sync stay together.
const LEGACY_FOLDER_NAME = 'Note App Sync';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

class DriveError extends Error {
  constructor(message, code, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

class GoogleDrive {
  /**
   * @param {{clientId: string, clientSecret: string, refreshToken?: string, fetch?: Function,
   *          authBase?: string, apiBase?: string, sleep?: Function}} o
   */
  constructor(o) {
    this.clientId = String(o.clientId || '').trim();
    this.clientSecret = String(o.clientSecret || '').trim();
    this.refreshToken = o.refreshToken || '';
    this.fetch = o.fetch || ((...a) => fetch(...a));
    this.authBase = (o.authBase || 'https://oauth2.googleapis.com').replace(/\/$/, '');
    this.apiBase = (o.apiBase || 'https://www.googleapis.com').replace(/\/$/, '');
    this.sleep = o.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.accessToken = '';
    this.expiresAt = 0;
  }

  async _form(path, params) {
    let res;
    try {
      res = await this.fetch(`${this.authBase}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params).toString(),
      });
    } catch {
      throw new DriveError('Could not reach Google. Check your internet connection.', 'network', 0);
    }
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, body };
  }

  // ------------------------------------------------------------- sign-in

  /** Step 1: returns { userCode, verificationUrl, deviceCode, interval, expiresIn }. */
  async startSignIn() {
    if (!this.clientId || !this.clientSecret) {
      throw new DriveError('Enter the Google client ID and client secret first.', 'config', 0);
    }
    const { ok, status, body } = await this._form('/device/code', { client_id: this.clientId, scope: SCOPE });
    if (!ok || !body.device_code) {
      const hint = body.error === 'invalid_client' ? ' Check the client ID, and that its type is "TVs and Limited Input devices".' : '';
      throw new DriveError(`Google did not start the sign-in (${body.error || status}).${hint}`, body.error || 'error', status);
    }
    return {
      deviceCode: body.device_code,
      userCode: body.user_code,
      verificationUrl: body.verification_url || body.verification_uri || 'https://www.google.com/device',
      interval: Number(body.interval) || 5,
      expiresIn: Number(body.expires_in) || 1800,
    };
  }

  /** Step 2: waits until the code has been entered; resolves to the refresh token. */
  async finishSignIn(start, { cancelled = () => false } = {}) {
    let interval = start.interval;
    const deadline = Date.now() + start.expiresIn * 1000;
    while (Date.now() < deadline) {
      await this.sleep(interval * 1000);
      if (cancelled()) throw new DriveError('Sign-in cancelled.', 'cancelled', 0);
      const { body } = await this._form('/token', {
        client_id: this.clientId,
        client_secret: this.clientSecret,
        device_code: start.deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      });
      if (body.access_token) {
        this.accessToken = body.access_token;
        this.expiresAt = Date.now() + (Number(body.expires_in) || 3600) * 1000;
        this.refreshToken = body.refresh_token || this.refreshToken;
        return this.refreshToken;
      }
      if (body.error === 'authorization_pending') continue;
      if (body.error === 'slow_down') {
        interval += 5;
        continue;
      }
      if (body.error === 'access_denied') throw new DriveError('Access was not granted in the Google sign-in.', 'denied', 0);
      if (body.error === 'expired_token') break;
      throw new DriveError(`Google sign-in failed (${body.error_description || body.error || 'unknown error'}).`, body.error || 'error', 0);
    }
    throw new DriveError('The sign-in code expired. Start again.', 'expired', 0);
  }

  async _token() {
    if (this.accessToken && Date.now() < this.expiresAt - 60000) return this.accessToken;
    if (!this.refreshToken) throw new DriveError('Not signed in to Google.', 'signed_out', 401);
    const { ok, status, body } = await this._form('/token', {
      client_id: this.clientId,
      client_secret: this.clientSecret,
      refresh_token: this.refreshToken,
      grant_type: 'refresh_token',
    });
    if (!ok || !body.access_token) {
      if (body.error === 'invalid_grant') {
        throw new DriveError('The Google sign-in has expired or was revoked. Sign in again.', 'signed_out', 401);
      }
      throw new DriveError(`Google refused to renew the sign-in (${body.error || status}).`, body.error || 'error', status);
    }
    this.accessToken = body.access_token;
    this.expiresAt = Date.now() + (Number(body.expires_in) || 3600) * 1000;
    return this.accessToken;
  }

  // ----------------------------------------------------------------- files

  async _api(method, path, { query, body, headers, raw } = {}) {
    const token = await this._token();
    const qs = query ? `?${new URLSearchParams(query)}` : '';
    let res;
    try {
      res = await this.fetch(`${this.apiBase}${path}${qs}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(headers || {}) },
        body,
      });
    } catch {
      throw new DriveError(`The Google Drive request failed (${method}). Tap Sync now to retry.`, 'network', 0);
    }
    if (res.status === 401) {
      this.accessToken = '';
      throw new DriveError('Google Drive rejected the sign-in. Sign in again.', 'signed_out', 401);
    }
    if (res.status === 404) throw new DriveError('Not found on Google Drive.', 'not_found', 404);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const msg = (err.error && err.error.message) || `HTTP ${res.status}`;
      throw new DriveError(`Google Drive error: ${msg}`, 'api', res.status);
    }
    if (raw) return res.text();
    if (res.status === 204) return null;
    return res.json().catch(() => null);
  }

  /** Finds the sync folder, creating it on first use. */
  async ensureFolder() {
    const q = `(name = '${FOLDER_NAME}' or name = '${LEGACY_FOLDER_NAME}') and mimeType = '${FOLDER_MIME}' and trashed = false`;
    const found = await this._api('GET', '/drive/v3/files', {
      query: { q, fields: 'files(id,name,createdTime)', orderBy: 'createdTime', spaces: 'drive' },
    });
    const files = (found && found.files) || [];
    const pick = files.find((f) => f.name === FOLDER_NAME) || files[0];
    if (pick) return pick.id;
    const made = await this._api('POST', '/drive/v3/files', {
      query: { fields: 'id' },
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: FOLDER_NAME, mimeType: FOLDER_MIME }),
    });
    return made.id;
  }

  /** All files in the folder: [{ id, name, md5 }]. */
  async list(folderId) {
    const out = [];
    let pageToken = '';
    do {
      const page = await this._api('GET', '/drive/v3/files', {
        query: {
          q: `'${folderId}' in parents and trashed = false`,
          fields: 'nextPageToken,files(id,name,md5Checksum,modifiedTime)',
          pageSize: '1000',
          spaces: 'drive',
          ...(pageToken ? { pageToken } : {}),
        },
      });
      for (const f of page.files || []) out.push({ id: f.id, name: f.name, md5: f.md5Checksum || '', modifiedTime: f.modifiedTime || '' });
      pageToken = page.nextPageToken || '';
    } while (pageToken);
    return out;
  }

  download(fileId) {
    return this._api('GET', `/drive/v3/files/${encodeURIComponent(fileId)}`, { query: { alt: 'media' }, raw: true });
  }

  /** Creates a file; returns { id, md5 }. */
  async create(folderId, name, text) {
    const boundary = `noteapp${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
    const meta = JSON.stringify({ name, parents: [folderId], mimeType: 'application/json' });
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n` +
      `--${boundary}\r\nContent-Type: application/json\r\n\r\n${text}\r\n--${boundary}--`;
    const f = await this._api('POST', '/upload/drive/v3/files', {
      query: { uploadType: 'multipart', fields: 'id,md5Checksum' },
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
    return { id: f.id, md5: f.md5Checksum || '' };
  }

  /** Replaces a file's content; returns { id, md5 }. */
  async update(fileId, text) {
    const f = await this._api('PATCH', `/upload/drive/v3/files/${encodeURIComponent(fileId)}`, {
      query: { uploadType: 'media', fields: 'id,md5Checksum' },
      headers: { 'Content-Type': 'application/json' },
      body: text,
    });
    return { id: f.id, md5: f.md5Checksum || '' };
  }

  async remove(fileId) {
    try {
      await this._api('DELETE', `/drive/v3/files/${encodeURIComponent(fileId)}`);
    } catch (err) {
      if (err.code !== 'not_found') throw err;
    }
  }
}

module.exports = { GoogleDrive, DriveError, SCOPE, FOLDER_NAME, LEGACY_FOLDER_NAME };
