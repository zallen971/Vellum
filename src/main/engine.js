'use strict';
// Speech engine: voice-activity detection + Whisper, both running on-device
// through sherpa-onnx. Audio in is 16 kHz mono Float32; out is timed text.
const fs = require('fs');
const path = require('path');

const SAMPLE_RATE = 16000;
const VAD_WINDOW = 512;

function findModelFiles(modelDir) {
  const files = fs.readdirSync(modelDir);
  const pick = (suffixes) => {
    for (const s of suffixes) {
      const f = files.find((n) => n.endsWith(s));
      if (f) return path.join(modelDir, f);
    }
    return null;
  };
  const encoder = pick(['-encoder.int8.onnx', '-encoder.onnx']);
  const decoder = pick(['-decoder.int8.onnx', '-decoder.onnx']);
  const tokens = pick(['-tokens.txt']);
  if (!encoder || !decoder || !tokens) {
    throw new Error(`Speech model files are missing in ${modelDir}`);
  }
  return { encoder, decoder, tokens };
}

class Engine {
  /**
   * @param {{modelDir: string, vadPath: string, language?: string, numThreads?: number}} opts
   */
  constructor(opts) {
    const sherpa = require('sherpa-onnx-node');
    const { encoder, decoder, tokens } = findModelFiles(opts.modelDir);
    const numThreads = opts.numThreads || 2;
    this.recognizer = new sherpa.OfflineRecognizer({
      featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
      modelConfig: {
        whisper: {
          encoder,
          decoder,
          language: opts.language && opts.language !== 'auto' ? opts.language : '',
          task: 'transcribe',
        },
        tokens,
        numThreads,
        provider: 'cpu',
        debug: 0,
      },
    });
    this.vad = new sherpa.Vad(
      {
        sileroVad: {
          model: opts.vadPath,
          threshold: 0.5,
          minSpeechDuration: 0.25,
          minSilenceDuration: 0.6,
          maxSpeechDuration: 20, // Whisper handles at most 30 s per pass
          windowSize: VAD_WINDOW,
        },
        sampleRate: SAMPLE_RATE,
        numThreads: 1,
        debug: 0,
      },
      120, // seconds of audio the detector may buffer
    );
    this.pending = new Float32Array(0);
  }

  /** Feed audio; returns the speech segments completed so far. */
  feed(samples) {
    let buf = samples;
    if (this.pending.length) {
      buf = new Float32Array(this.pending.length + samples.length);
      buf.set(this.pending, 0);
      buf.set(samples, this.pending.length);
    }
    let offset = 0;
    for (; offset + VAD_WINDOW <= buf.length; offset += VAD_WINDOW) {
      this.vad.acceptWaveform(buf.subarray(offset, offset + VAD_WINDOW));
    }
    this.pending = buf.slice(offset);
    return this._drain();
  }

  /** Call at end of recording to get whatever speech is still buffered. */
  finish() {
    if (this.pending.length) {
      const pad = new Float32Array(VAD_WINDOW);
      pad.set(this.pending);
      this.vad.acceptWaveform(pad);
      this.pending = new Float32Array(0);
    }
    this.vad.flush();
    const out = this._drain();
    this.vad.reset();
    return out;
  }

  _drain() {
    const out = [];
    while (!this.vad.isEmpty()) {
      const seg = this.vad.front(false);
      this.vad.pop();
      const stream = this.recognizer.createStream();
      stream.acceptWaveform({ samples: seg.samples, sampleRate: SAMPLE_RATE });
      this.recognizer.decode(stream);
      const text = cleanText(this.recognizer.getResult(stream).text);
      if (text) {
        out.push({
          start: seg.start / SAMPLE_RATE,
          duration: seg.samples.length / SAMPLE_RATE,
          text,
        });
      }
    }
    return out;
  }
}

// Whisper emits bracketed non-speech tags and a few stock phrases on noise.
function cleanText(text) {
  const t = String(text || '')
    .replace(/\[[^\]]*\]|\([^)]*(music|applause|laughter|silence|noise)[^)]*\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!/[\p{L}\p{N}]/u.test(t)) return '';
  return t;
}

module.exports = { Engine, SAMPLE_RATE, cleanText, findModelFiles };
