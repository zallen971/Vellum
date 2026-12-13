'use strict';
// A small stand-in for Google's sign-in and Drive services, for tests.
const http = require('http');
const crypto = require('crypto');

function startMockGoogle() {
  const files = new Map(); // id -> { id, name, parents, mimeType, content, modifiedTime }
  const state = { approved: false, polls: 0, requests: [], seq: 0, clock: Date.now() };
  const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
  const view = (f) => ({ id: f.id, name: f.name, md5Checksum: f.mimeType.includes('folder') ? undefined : md5(f.content), modifiedTime: f.modifiedTime, createdTime: f.modifiedTime });
  const stamp = () => new Date((state.clock += 1000)).toISOString();

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const url = new URL(req.url, 'http://x');
      const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' };
      const json = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json', ...cors });
        res.end(obj === null ? '' : JSON.stringify(obj));
      };
      if (req.method === 'OPTIONS') return json(204, null);
      state.requests.push(`${req.method} ${url.pathname}`);

      // ---- sign-in
      if (url.pathname === '/device/code') {
        const p = new URLSearchParams(body);
        if (p.get('client_id') !== 'cid') return json(401, { error: 'invalid_client' });
        return json(200, { device_code: 'dev1', user_code: 'ABCD-EFGH', verification_url: 'https://www.google.com/device', expires_in: 600, interval: 1 });
      }
      if (url.pathname === '/token') {
        const p = new URLSearchParams(body);
        if (p.get('client_secret') !== 'sec') return json(401, { error: 'invalid_client' });
        if (p.get('grant_type') === 'refresh_token') {
          return p.get('refresh_token') === 'refresh1' ? json(200, { access_token: 'at1', expires_in: 3600 }) : json(400, { error: 'invalid_grant' });
        }
        state.polls += 1;
        if (!state.approved) return json(428, { error: 'authorization_pending' });
        return json(200, { access_token: 'at1', refresh_token: 'refresh1', expires_in: 3600 });
      }

      // ---- Drive
      if (req.headers.authorization !== 'Bearer at1') return json(401, { error: { message: 'bad token' } });
      const idMatch = /\/files\/([^/]+)$/.exec(url.pathname);
      if (url.pathname === '/drive/v3/files' && req.method === 'GET') {
        const q = url.searchParams.get('q') || '';
        const parent = /'([^']+)' in parents/.exec(q);
        const names = [...q.matchAll(/name = '([^']+)'/g)].map((m) => m[1]);
        if (parent && !files.has(parent[1])) return json(404, { error: { message: 'File not found' } });
        const out = [...files.values()].filter((f) => (parent ? f.parents.includes(parent[1]) : true) && (names.length ? names.includes(f.name) : true));
        return json(200, { files: out.map(view) });
      }
      if (url.pathname === '/drive/v3/files' && req.method === 'POST') {
        const meta = JSON.parse(body);
        const f = { id: `f${(state.seq += 1)}`, name: meta.name, parents: meta.parents || [], mimeType: meta.mimeType, content: '', modifiedTime: stamp() };
        files.set(f.id, f);
        return json(200, view(f));
      }
      if (url.pathname === '/upload/drive/v3/files' && req.method === 'POST') {
        const boundary = /boundary=(.+)$/.exec(req.headers['content-type'])[1];
        const parts = body.split(`--${boundary}`).filter((p) => p.includes('\r\n\r\n'));
        const payload = (p) => p.slice(p.indexOf('\r\n\r\n') + 4).replace(/\r\n$/, '');
        const meta = JSON.parse(payload(parts[0]));
        const f = { id: `f${(state.seq += 1)}`, name: meta.name, parents: meta.parents || [], mimeType: meta.mimeType, content: payload(parts[1]), modifiedTime: stamp() };
        files.set(f.id, f);
        return json(200, view(f));
      }
      if (idMatch && url.pathname.startsWith('/upload/') && req.method === 'PATCH') {
        const f = files.get(idMatch[1]);
        if (!f) return json(404, { error: { message: 'File not found' } });
        f.content = body;
        f.modifiedTime = stamp();
        return json(200, view(f));
      }
      if (idMatch && req.method === 'GET') {
        const f = files.get(idMatch[1]);
        if (!f) return json(404, { error: { message: 'File not found' } });
        res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
        return res.end(f.content);
      }
      if (idMatch && req.method === 'DELETE') {
        if (!files.delete(idMatch[1])) return json(404, { error: { message: 'File not found' } });
        return json(204, null);
      }
      json(404, { error: { message: 'unknown route' } });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      resolve({ base, files, state, close: () => server.close() });
    });
  });
}

module.exports = { startMockGoogle };
