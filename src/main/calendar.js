'use strict';
// Outlook calendar lookup through Microsoft Graph, so a recording can be named
// after the meeting it belongs to. Sign-in uses the standard OAuth
// authorization-code flow with PKCE: the system browser handles the login and
// redirects to a short-lived listener on this computer.
const http = require('http');
const crypto = require('crypto');

const SCOPES = 'offline_access User.Read Calendars.Read';

function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

class Calendar {
  /**
   * @param {{clientId: string, tenant?: string, fetch?: Function, authBase?: string, graphBase?: string}} o
   */
  constructor(o) {
    this.clientId = String(o.clientId || '').trim();
    this.tenant = String(o.tenant || '').trim() || 'organizations';
    this.fetch = o.fetch || fetch;
    this.authBase = (o.authBase || 'https://login.microsoftonline.com').replace(/\/$/, '');
    this.graphBase = (o.graphBase || 'https://graph.microsoft.com/v1.0').replace(/\/$/, '');
  }

  _endpoint(kind) {
    return `${this.authBase}/${encodeURIComponent(this.tenant)}/oauth2/v2.0/${kind}`;
  }

  async _token(params) {
    const res = await this.fetch(this._endpoint('token'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.clientId, scope: SCOPES, ...params }).toString(),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) {
      const err = new Error(body.error_description ? body.error_description.split('\r\n')[0] : `Microsoft sign-in failed (${res.status}).`);
      err.code = body.error || 'token_error';
      throw err;
    }
    return body;
  }

  /**
   * Interactive sign-in. `open(url)` must open the URL in the user's browser.
   * Resolves to { refreshToken, accessToken, account }.
   */
  signIn(open, { timeoutMs = 300000 } = {}) {
    if (!this.clientId) return Promise.reject(new Error('Enter the Application (client) ID first.'));
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));
    return new Promise((resolve, reject) => {
      let redirectUri = '';
      const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, 'http://localhost');
        if (url.pathname !== '/') {
          res.writeHead(404).end();
          return;
        }
        const page = (msg) => {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html><meta charset="utf-8"><title>Note App</title><body style="font:16px system-ui;margin:15vh auto;max-width:28em;text-align:center"><p>${msg}</p></body>`);
        };
        const finish = (fn, value) => {
          clearTimeout(timer);
          server.close();
          fn(value);
        };
        if (url.searchParams.get('state') !== state) {
          page('This sign-in link is not valid. Return to Note App and try again.');
          return;
        }
        if (url.searchParams.get('error')) {
          page('Sign-in was not completed. You can close this tab and return to Note App.');
          const desc = url.searchParams.get('error_description') || url.searchParams.get('error');
          finish(reject, new Error(String(desc).split('\r\n')[0]));
          return;
        }
        try {
          const tok = await this._token({
            grant_type: 'authorization_code',
            code: url.searchParams.get('code') || '',
            redirect_uri: redirectUri,
            code_verifier: verifier,
          });
          const account = await this.me(tok.access_token).catch(() => '');
          page('You are signed in. You can close this tab and return to Note App.');
          finish(resolve, { refreshToken: tok.refresh_token, accessToken: tok.access_token, account });
        } catch (err) {
          page('Sign-in failed. Return to Note App for details.');
          finish(reject, err);
        }
      });
      const timer = setTimeout(() => {
        server.close();
        reject(new Error('Sign-in timed out. Try again.'));
      }, timeoutMs);
      server.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      server.listen(0, '127.0.0.1', () => {
        redirectUri = `http://localhost:${server.address().port}`;
        const q = new URLSearchParams({
          client_id: this.clientId,
          response_type: 'code',
          redirect_uri: redirectUri,
          response_mode: 'query',
          scope: SCOPES,
          state,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          prompt: 'select_account',
        });
        Promise.resolve(open(`${this._endpoint('authorize')}?${q}`)).catch(() => {});
      });
    });
  }

  /** Exchanges a stored refresh token; returns { accessToken, refreshToken }. */
  async refresh(refreshToken) {
    const tok = await this._token({ grant_type: 'refresh_token', refresh_token: refreshToken });
    return { accessToken: tok.access_token, refreshToken: tok.refresh_token || refreshToken };
  }

  async _get(path, accessToken) {
    const res = await this.fetch(`${this.graphBase}${path}`, {
      headers: { Authorization: `Bearer ${accessToken}`, Prefer: 'outlook.timezone="UTC"' },
    });
    if (!res.ok) throw new Error(`Microsoft Graph request failed (${res.status}).`);
    return res.json();
  }

  async me(accessToken) {
    const me = await this._get('/me?$select=displayName,userPrincipalName,mail', accessToken);
    return me.mail || me.userPrincipalName || me.displayName || '';
  }

  /** The calendar event happening at `now` (or about to start), or null. */
  async currentMeeting(accessToken, now = new Date()) {
    const from = new Date(now.getTime() - 8 * 3600e3).toISOString();
    const to = new Date(now.getTime() + 15 * 60e3).toISOString();
    const q = new URLSearchParams({
      startDateTime: from,
      endDateTime: to,
      $select: 'subject,start,end,isAllDay,isCancelled,isOnlineMeeting,onlineMeetingProvider,onlineMeeting,location,attendees,organizer,bodyPreview',
      $orderby: 'start/dateTime',
      $top: '50',
    });
    const data = await this._get(`/me/calendarView?${q}`, accessToken);
    return pickEvent(data.value || [], now);
  }
}

function utc(dt) {
  return new Date(/Z$|[+-]\d\d:\d\d$/.test(dt) ? dt : `${dt}Z`);
}

/** Chooses the event a recording started at `now` most likely belongs to. */
function pickEvent(events, now = new Date()) {
  const t = now.getTime();
  let best = null;
  for (const e of events) {
    if (e.isCancelled || e.isAllDay || !e.start || !e.end) continue;
    const start = utc(e.start.dateTime).getTime();
    const end = utc(e.end.dateTime).getTime();
    if (start - t > 10 * 60e3 || t - end > 5 * 60e3) continue; // not started soon, or already over
    // Prefer meetings with a call link, then the one whose start is closest to now.
    const score = (e.isOnlineMeeting ? 0 : 1e9) + Math.abs(start - t);
    if (!best || score < best.score) best = { e, score, start, end };
  }
  if (!best) return null;
  const { e } = best;
  const text = `${(e.onlineMeeting && e.onlineMeeting.joinUrl) || ''} ${(e.location && e.location.displayName) || ''} ${e.bodyPreview || ''}`.toLowerCase();
  let source = null;
  if (/teams/i.test(e.onlineMeetingProvider || '') || text.includes('teams.microsoft.com')) source = 'Teams meeting';
  else if (text.includes('zoom.us')) source = 'Zoom meeting';
  const attendees = (e.attendees || [])
    .map((a) => a.emailAddress && (a.emailAddress.name || a.emailAddress.address))
    .filter(Boolean);
  return {
    subject: String(e.subject || '').trim(),
    source,
    attendees: [...new Set(attendees)].slice(0, 40),
    organizer: (e.organizer && e.organizer.emailAddress && e.organizer.emailAddress.name) || '',
    start: best.start,
    end: best.end,
  };
}

module.exports = { Calendar, pickEvent };
