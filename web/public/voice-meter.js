// Measure energy, or hand fixed-size blocks to this page's echo model. Audio never leaves the page.
class VoiceMeter extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.hop = options?.processorOptions?.hop || 0;
    this.block = this.hop ? new Float32Array(this.hop) : null;
    this.filled = 0;
    this.stopped = false;
    this.port.onmessage = event => { if (event.data === "stop") this.stopped = true; };
    this.energy = 0;
    this.count = 0;
  }
  process(inputs) {
    if (this.stopped) return false;
    const channel = inputs[0]?.[0];
    if (!channel) return true; // The input may be muted while iOS switches audio routes.
    if (this.block) {
      for (let i = 0; i < channel.length; i++) {
        this.block[this.filled++] = channel[i];
        if (this.filled < this.hop) continue;
        const block = this.block;
        this.block = new Float32Array(this.hop);
        this.filled = 0;
        this.port.postMessage({ block, time: currentTime + (i + 1) / sampleRate }, [block.buffer]);
      }
      return true;
    }
    for (let i = 0; i < channel.length; i++) this.energy += channel[i] * channel[i];
    this.count += channel.length;
    if (this.count >= sampleRate * 0.016) {
      this.port.postMessage({ rms: Math.sqrt(this.energy / this.count), ms: currentTime * 1000 });
      this.energy = 0;
      this.count = 0;
    }
    return true;
  }
}
registerProcessor("zeus-voice-meter", VoiceMeter);
