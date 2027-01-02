// One mono packet every 250 ms. No microphone or system audio is connected.
class ClipProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Int16Array(4000);
    this.used = 0;
  }
  process(inputs) {
    const channels = inputs[0];
    if (!channels.length) return true;
    for (let i = 0; i < channels[0].length; i++) {
      let sample = 0;
      for (const channel of channels) sample += channel[i];
      this.block[this.used++] = Math.round(32767 * Math.min(1, Math.max(-1, sample / channels.length)));
      if (this.used === this.block.length) {
        this.port.postMessage(this.block, [this.block.buffer]);
        this.block = new Int16Array(4000);
        this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor("class-clip", ClipProcessor);
