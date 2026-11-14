'use strict';
// Speech models are downloaded once from the sherpa-onnx GitHub releases and
// kept in <userData>/models. Only the quantized files the app uses are kept.
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const BASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models';

const CATALOG = [
  { id: 'tiny.en', name: 'Tiny (English)', note: 'Fastest, lowest accuracy', downloadMB: 113, english: true },
  { id: 'base.en', name: 'Base (English)', note: 'Good balance for most computers', downloadMB: 199, english: true },
  { id: 'small.en', name: 'Small (English)', note: 'More accurate, slower', downloadMB: 606, english: true },
  { id: 'base', name: 'Base (multilingual)', note: 'Many languages, balanced', downloadMB: 198, english: false },
  { id: 'small', name: 'Small (multilingual)', note: 'Many languages, more accurate', downloadMB: 610, english: false },
  { id: 'turbo', name: 'Turbo (multilingual)', note: 'Most accurate; needs a fast computer', downloadMB: 538, english: false },
];

const VAD_FILE = 'silero_vad.onnx';

class ModelManager {
  constructor(dir, fetchImpl) {
    this.dir = dir;
    this.fetch = fetchImpl || fetch;
    this.active = new Map(); // id -> AbortController
    fs.mkdirSync(dir, { recursive: true });
  }

  modelDir(id) {
    if (!CATALOG.some((m) => m.id === id)) throw new Error(`Unknown model: ${id}`);
    return path.join(this.dir, id);
  }

  vadPath() {
    return path.join(this.dir, VAD_FILE);
  }

  isInstalled(id) {
    return fs.existsSync(path.join(this.modelDir(id), '.complete')) && fs.existsSync(this.vadPath());
  }

  list() {
    return CATALOG.map((m) => ({ ...m, installed: this.isInstalled(m.id), downloading: this.active.has(m.id) }));
  }

  remove(id) {
    fs.rmSync(this.modelDir(id), { recursive: true, force: true });
  }

  cancel(id) {
    const c = this.active.get(id);
    if (c) c.abort();
  }

  async _download(url, onBytes, signal) {
    const res = await this.fetch(url, { signal, redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${url}`);
    const total = Number(res.headers.get('content-length')) || 0;
    let done = 0;
    const src = Readable.fromWeb(res.body);
    src.on('data', (chunk) => {
      done += chunk.length;
      onBytes(done, total);
    });
    return src;
  }

  async install(id, onProgress = () => {}) {
    if (this.active.has(id)) return;
    const meta = CATALOG.find((m) => m.id === id);
    if (!meta) throw new Error(`Unknown model: ${id}`);
    const tar = require('tar');
    const bz2 = require('unbzip2-stream');
    const controller = new AbortController();
    this.active.set(id, controller);
    const dest = this.modelDir(id);
    try {
      if (!fs.existsSync(this.vadPath())) {
        const tmp = `${this.vadPath()}.part`;
        const src = await this._download(`${BASE}/${VAD_FILE}`, () => {}, controller.signal);
        await pipeline(src, fs.createWriteStream(tmp));
        fs.renameSync(tmp, this.vadPath());
      }
      fs.rmSync(dest, { recursive: true, force: true });
      fs.mkdirSync(dest, { recursive: true });
      let last = 0;
      const src = await this._download(
        `${BASE}/sherpa-onnx-whisper-${id}.tar.bz2`,
        (done, total) => {
          const now = Date.now();
          if (now - last > 200 || done === total) {
            last = now;
            onProgress({ id, done, total: total || meta.downloadMB * 1024 * 1024 });
          }
        },
        controller.signal,
      );
      await pipeline(
        src,
        bz2(),
        tar.x({
          cwd: dest,
          strip: 1,
          filter: (p) => /(-(encoder|decoder)\.int8\.onnx|-tokens\.txt)$/.test(p),
        }),
      );
      require('./engine').findModelFiles(dest); // throws if the archive was incomplete
      fs.writeFileSync(path.join(dest, '.complete'), new Date().toISOString());
    } catch (err) {
      fs.rmSync(dest, { recursive: true, force: true });
      if (controller.signal.aborted) throw new Error('Download cancelled');
      throw err;
    } finally {
      this.active.delete(id);
    }
  }
}

module.exports = { ModelManager, CATALOG };
