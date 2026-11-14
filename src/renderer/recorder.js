// Captures the microphone and the computer's audio output, mixes them to
// 16 kHz mono and streams the samples to the transcription engine.
const SAMPLE_RATE = 16000;

async function getMic(deviceId) {
  const audio = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
  };
  try {
    return await navigator.mediaDevices.getUserMedia({ audio });
  } catch (err) {
    if (deviceId) return navigator.mediaDevices.getUserMedia({ audio: true }); // saved device unplugged
    throw err;
  }
}

async function getSystemAudio() {
  // The main process answers this request with the system-audio loopback.
  // If the operating system never answers (a pending permission prompt), give
  // up after a while so the recording can start with the microphone alone.
  const request = navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
  let timedOut = false;
  const stream = await Promise.race([
    request,
    new Promise((_, reject) =>
      setTimeout(() => {
        timedOut = true;
        reject(new Error('Timed out waiting for computer audio'));
      }, 20000),
    ),
  ]).catch((err) => {
    if (timedOut) request.then((late) => late.getTracks().forEach((t) => t.stop())).catch(() => {});
    throw err;
  });
  for (const t of stream.getVideoTracks()) {
    t.stop();
    stream.removeTrack(t);
  }
  if (!stream.getAudioTracks().length) throw new Error('No system audio track was provided');
  return stream;
}

export class Recorder {
  constructor({ onAudio, onLevel }) {
    this.onAudio = onAudio;
    this.onLevel = onLevel;
    this.streams = [];
    this.ctx = null;
    this.sending = false;
  }

  /** Opens the audio sources. Returns which ones are live. */
  async open({ micDeviceId, captureSystemAudio }) {
    const result = { mic: false, system: false, micError: null, systemError: null };
    const [mic, sys] = await Promise.allSettled([
      getMic(micDeviceId),
      captureSystemAudio ? getSystemAudio() : Promise.reject(new Error('disabled')),
    ]);
    if (mic.status === 'fulfilled') {
      this.streams.push(mic.value);
      result.mic = true;
    } else {
      result.micError = mic.reason;
    }
    if (sys.status === 'fulfilled') {
      this.streams.push(sys.value);
      result.system = true;
    } else if (captureSystemAudio) {
      result.systemError = sys.reason;
    }
    if (!this.streams.length) {
      throw new Error('No audio source is available. Allow microphone access for Note App and try again.');
    }

    this.ctx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'playback' });
    await this.ctx.audioWorklet.addModule(new URL('./pcm-worklet.js', import.meta.url));
    const mix = this.ctx.createGain();
    for (const s of this.streams) this.ctx.createMediaStreamSource(s).connect(mix);
    this.node = new AudioWorkletNode(this.ctx, 'pcm-capture', { numberOfInputs: 1, numberOfOutputs: 1 });
    mix.connect(this.node);
    // The graph must end at the destination to keep running; a zero gain keeps it silent.
    const silent = this.ctx.createGain();
    silent.gain.value = 0;
    this.node.connect(silent).connect(this.ctx.destination);

    this.node.port.onmessage = (e) => {
      const samples = new Float32Array(e.data);
      let sum = 0;
      for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
      this.onLevel(Math.sqrt(sum / samples.length));
      if (this.sending) this.onAudio(e.data);
    };
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    return result;
  }

  begin() {
    this.sending = true;
  }

  async close() {
    this.sending = false;
    for (const s of this.streams) for (const t of s.getTracks()) t.stop();
    this.streams = [];
    if (this.node) this.node.port.onmessage = null;
    if (this.ctx) await this.ctx.close().catch(() => {});
    this.ctx = null;
  }
}
