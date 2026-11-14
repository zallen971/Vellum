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
      const out = engine.feed({
        me: msg.me ? new Float32Array(msg.me) : null,
        others: msg.others ? new Float32Array(msg.others) : null,
      });
      if (out.segments.length || out.retract.length) send({ type: 'segments', ...out });
    } else if (msg.type === 'stop') {
      const out = engine ? engine.finish() : { segments: [], retract: [] };
      engine = null;
      send({ type: 'done', ...out });
    }
  } catch (err) {
    send({ type: 'error', message: String((err && err.message) || err) });
  }
});
