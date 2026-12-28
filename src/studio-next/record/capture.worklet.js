// The microphone, sample by sample: levels all the time, and between `start` and `stop` the
// dry mono samples in chunks. It writes nothing to its output.
const METER_EVERY = 0.05; // seconds

class Capture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.size = Math.round(sampleRate * ((options.processorOptions?.chunkMs || 500) / 1000));
    this.from = null; // the context frame where keeping starts
    this.buffer = new Float32Array(this.size);
    this.used = 0;
    this.index = 0;
    this.frames = 0;
    this.gaps = 0;
    this.expect = null;
    this.peak = 0;
    this.metered = 0;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'start') {
        this.from = data.at;
        this.used = 0;
        this.index = 0;
        this.frames = 0;
        this.gaps = 0;
        this.expect = null;
      } else if (data.type === 'stop') {
        this.flush();
        this.from = null;
        this.port.postMessage({ type: 'done', frames: this.frames, gaps: this.gaps });
      }
    };
  }

  flush() {
    if (!this.used) return;
    const data = this.buffer.slice(0, this.used);
    this.port.postMessage({ type: 'chunk', i: this.index, data }, [data.buffer]);
    this.index += 1;
    this.used = 0;
  }

  process(inputs) {
    const channels = inputs[0];
    const length = channels[0]?.length || 128;
    if (this.expect !== null && currentFrame > this.expect) {
      this.gaps += 1;
      this.port.postMessage({ type: 'gap' });
    }
    this.expect = currentFrame + length;
    for (let i = 0; i < length; i += 1) {
      const value = channels[0]?.[i] || 0;
      this.peak = Math.max(this.peak, Math.abs(value));
      if (this.from !== null && currentFrame + i >= this.from) {
        this.buffer[this.used++] = value;
        this.frames += 1;
        if (this.used === this.size) this.flush();
      }
    }
    this.metered += length;
    if (this.metered >= sampleRate * METER_EVERY) {
      this.port.postMessage({ type: 'level', peak: this.peak });
      this.peak = 0;
      this.metered = 0;
    }
    return true;
  }
}
registerProcessor('songboard-capture', Capture);
