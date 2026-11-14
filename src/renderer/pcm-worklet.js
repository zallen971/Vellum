// Collects audio into half-second mono blocks, one per source, and hands them
// to the page. Input 0 is the microphone, input 1 the computer's audio.
class PcmCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.live = (options.processorOptions && options.processorOptions.live) || [true, false];
    this.size = Math.ceil(sampleRate / 2 / 128) * 128; // whole render quanta
    this.n = 0;
    this.bufs = this.live.map((on) => (on ? new Float32Array(this.size) : null));
  }

  process(inputs) {
    const frames = 128;
    for (let k = 0; k < this.bufs.length; k++) {
      const buf = this.bufs[k];
      const input = inputs[k];
      if (!buf || !input || !input.length) continue; // silent or unconnected: zeros stay in place
      for (let i = 0; i < frames && this.n + i < this.size; i++) {
        let v = 0;
        for (let c = 0; c < input.length; c++) v += input[c][i] || 0;
        buf[this.n + i] = v / input.length;
      }
    }
    this.n += frames;
    if (this.n >= this.size) {
      const out = this.bufs.map((b) => (b ? b.buffer : null));
      this.port.postMessage(out, out.filter(Boolean));
      this.bufs = this.live.map((on) => (on ? new Float32Array(this.size) : null));
      this.n = 0;
    }
    return true;
  }
}
registerProcessor('pcm-capture', PcmCapture);
