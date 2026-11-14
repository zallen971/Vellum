// Captures the microphone and the computer's audio output as two separate
// 16 kHz mono streams ("me" and "others") for the transcription engine.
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
    const inputs = [null, null]; // [microphone, computer audio]
    if (mic.status === 'fulfilled') {
      inputs[0] = mic.value;
      result.mic = true;
    } else {
      result.micError = mic.reason;
    }
    if (sys.status === 'fulfilled') {
      inputs[1] = sys.value;
      result.system = true;
    } else if (captureSystemAudio) {
      result.systemError = sys.reason;
    }
    this.streams = inputs.filter(Boolean);
    if (!this.streams.length) {
      throw new Error('No audio source is available. Allow microphone access for Note App and try again.');
    }

    this.ctx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'playback' });
    await this.ctx.audioWorklet.addModule(new URL('./pcm-worklet.js', import.meta.url));
    this.node = new AudioWorkletNode(this.ctx, 'pcm-capture', {
      numberOfInputs: 2,
      numberOfOutputs: 1,
      processorOptions: { live: inputs.map(Boolean) },
    });
    inputs.forEach((s, i) => s && this.ctx.createMediaStreamSource(s).connect(this.node, 0, i));
    // The graph must end at the destination to keep running; a zero gain keeps it silent.
    const silent = this.ctx.createGain();
    silent.gain.value = 0;
    this.node.connect(silent).connect(this.ctx.destination);

    this.node.port.onmessage = (e) => {
      const [me, others] = e.data;
      let level = 0;
      for (const buf of e.data) {
        if (!buf) continue;
        const samples = new Float32Array(buf);
        let sum = 0;
        for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
        level = Math.max(level, Math.sqrt(sum / samples.length));
      }
      this.onLevel(level);
      if (this.sending) this.onAudio({ me, others });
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
