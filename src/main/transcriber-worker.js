'use strict';
// Runs in an Electron utility process so speech recognition never blocks the UI.
const { Engine } = require('./engine');

let engine = null;
const port = process.parentPort;

function send(msg) {
  port.postMessage(msg);
}

port.on('message', (e) => {
  const msg = e.data;
  try {
    if (msg.type === 'start') {
      engine = new Engine(msg.options);
      send({ type: 'ready' });
    } else if (msg.type === 'audio') {
      if (!engine) return;
      const samples = new Float32Array(msg.buffer);
      const segments = engine.feed(samples);
      if (segments.length) send({ type: 'segments', segments });
    } else if (msg.type === 'stop') {
      const segments = engine ? engine.finish() : [];
      engine = null;
      send({ type: 'done', segments });
    }
  } catch (err) {
    send({ type: 'error', message: String((err && err.message) || err) });
  }
});
