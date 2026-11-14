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

const CHANNELS = ['others', 'me']; // 'others' first so echoes of it can be dropped from 'me'

function words(text) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
}

/** True when `a` is mostly contained in `b` (the microphone re-hearing the speakers). */
function isEcho(a, b) {
  const wa = words(a);
  if (wa.length < 3) return false;
  const bag = new Map();
  for (const w of words(b)) bag.set(w, (bag.get(w) || 0) + 1);
  let hit = 0;
  for (const w of wa) {
    const n = bag.get(w) || 0;
    if (n > 0) {
      hit += 1;
      bag.set(w, n - 1);
    }
  }
  return hit / wa.length >= 0.6;
}

class Engine {
  /**
   * @param {{modelDir: string, vadPath: string, language?: string, numThreads?: number,
   *          channels?: string[]}} opts  channels: which of 'me' / 'others' are live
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
    const live = CHANNELS.filter((c) => (opts.channels || ['me']).includes(c));
    this.labelled = live.length > 1; // speaker labels only mean something with both sources
    this.channels = live.map((name) => ({
      name,
      pending: new Float32Array(0),
      vad: new sherpa.Vad(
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
      ),
    }));
    this.recent = []; // recent segments, for echo detection
    this.seq = 0;
    this.prefix = Date.now().toString(36);
  }

  /**
   * Feed audio: { me?: Float32Array, others?: Float32Array }.
   * Returns { segments, retract } where retract lists ids of earlier segments
   * that turned out to be echoes.
   */
  feed(audio) {
    const out = { segments: [], retract: [] };
    for (const ch of this.channels) {
      const samples = audio[ch.name];
      if (!samples || !samples.length) continue;
      let buf = samples;
      if (ch.pending.length) {
        buf = new Float32Array(ch.pending.length + samples.length);
        buf.set(ch.pending, 0);
        buf.set(samples, ch.pending.length);
      }
      let offset = 0;
      for (; offset + VAD_WINDOW <= buf.length; offset += VAD_WINDOW) {
        ch.vad.acceptWaveform(buf.subarray(offset, offset + VAD_WINDOW));
      }
      ch.pending = buf.slice(offset);
      this._drain(ch, out);
    }
    return out;
  }

  /** Call at end of recording to get whatever speech is still buffered. */
  finish() {
    const out = { segments: [], retract: [] };
    for (const ch of this.channels) {
      if (ch.pending.length) {
        const pad = new Float32Array(VAD_WINDOW);
        pad.set(ch.pending);
        ch.vad.acceptWaveform(pad);
        ch.pending = new Float32Array(0);
      }
      ch.vad.flush();
      this._drain(ch, out);
      ch.vad.reset();
    }
    return out;
  }

  _drain(ch, out) {
    while (!ch.vad.isEmpty()) {
      const seg = ch.vad.front(false);
      ch.vad.pop();
      const stream = this.recognizer.createStream();
      stream.acceptWaveform({ samples: seg.samples, sampleRate: SAMPLE_RATE });
      this.recognizer.decode(stream);
      const text = cleanText(this.recognizer.getResult(stream).text);
      if (!text) continue;
      const item = {
        id: `${this.prefix}-${(this.seq += 1)}`,
        start: seg.start / SAMPLE_RATE,
        duration: seg.samples.length / SAMPLE_RATE,
        text,
        speaker: this.labelled ? ch.name : null,
      };
      if (this.labelled) {
        const near = (o) => o.start < item.start + item.duration + 2 && item.start < o.start + o.duration + 2;
        this.recent = this.recent.filter((o) => o.start + o.duration > item.start - 60);
        if (ch.name === 'me') {
          if (this.recent.some((o) => o.speaker === 'others' && near(o) && isEcho(item.text, o.text))) continue;
        } else {
          for (const o of this.recent) {
            if (o.speaker === 'me' && near(o) && isEcho(o.text, item.text)) {
              out.retract.push(o.id);
              out.segments = out.segments.filter((s) => s.id !== o.id);
            }
          }
          this.recent = this.recent.filter((o) => !out.retract.includes(o.id));
        }
        this.recent.push(item);
      }
      out.segments.push(item);
    }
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

module.exports = { Engine, SAMPLE_RATE, cleanText, findModelFiles, isEcho };
