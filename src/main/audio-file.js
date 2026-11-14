'use strict';
// Writes a recording as 16 kHz mono 16-bit WAV, and serves saved recordings
// to the player with support for seeking (HTTP range requests).
const fs = require('fs');

const RATE = 16000;

function header(dataBytes) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + dataBytes, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(dataBytes, 40);
  return h;
}

class WavWriter {
  constructor(file) {
    this.file = file;
    this.fd = fs.openSync(file, 'w');
    this.bytes = 0;
    fs.writeSync(this.fd, header(0));
  }

  /** Mixes the given Float32 channels (same length) and appends them. */
  write(channels) {
    const live = channels.filter(Boolean);
    if (!live.length || this.fd === null) return;
    const n = live[0].length;
    const out = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) {
      let v = 0;
      for (const c of live) v += c[i] || 0;
      v = Math.max(-1, Math.min(1, v));
      out.writeInt16LE(Math.round(v * 32767), i * 2);
    }
    fs.writeSync(this.fd, out);
    this.bytes += out.length;
  }

  close() {
    if (this.fd === null) return;
    fs.writeSync(this.fd, header(this.bytes), 0, 44, 0);
    fs.closeSync(this.fd);
    this.fd = null;
  }
}

/** Builds a Response for a WAV file, honouring a Range header. */
function serveFile(file, rangeHeader) {
  let size;
  try {
    size = fs.statSync(file).size;
  } catch {
    return new Response('Not found', { status: 404 });
  }
  let start = 0;
  let end = size - 1;
  const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader || '');
  if (m) {
    if (m[1] === '' && m[2] !== '') start = Math.max(0, size - Number(m[2]));
    else {
      start = Number(m[1]);
      if (m[2] !== '') end = Math.min(end, Number(m[2]));
    }
    if (start > end || start >= size) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    }
  }
  const length = end - start + 1;
  const buf = Buffer.alloc(length);
  const fd = fs.openSync(file, 'r');
  fs.readSync(fd, buf, 0, length, start);
  fs.closeSync(fd);
  const headers = { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Content-Length': String(length), 'Cache-Control': 'no-store' };
  if (m) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  return new Response(buf, { status: m ? 206 : 200, headers });
}

module.exports = { WavWriter, serveFile, RATE };
