// One effect of the rack (wasm/dsp/src/fx_*) as an AudioWorklet, stereo in and out.
// This file stands alone: the browser loads it as it is, with no imports.
//
// Everything that allocates happens in the constructor or a message handler. process() copies
// the input in, calls the module once and copies 128 frames out.
//
// processorOptions: { bytes, type, values, bypass, transport }
// Messages in:  { type: 'param', id, value } | { type: 'bypass', on } | { type: 'reset' }
//               { type: 'transport', bpm, beat, playing }
// Messages out: { type: 'ready', latency } | { type: 'error', message }
//               { type: 'state', latency, readings }   about 20 times a second
const BLOCK = 128;

class SattariFxProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.x = null;
    this.port.onmessage = ({ data }) => this.receive(data);
    try {
      this.init(options.processorOptions);
    } catch (error) {
      this.port.postMessage({ type: 'error', message: String(error?.message || error) });
    }
  }

  init({ bytes, type, values = [], bypass = false, transport }) {
    const module = new WebAssembly.Module(bytes);
    const imports = {};
    for (const { module: from, name } of WebAssembly.Module.imports(module)) {
      imports[from] ??= {};
      imports[from][name] = () => 0;
    }
    const x = new WebAssembly.Instance(module, imports).exports;
    x._initialize?.();
    this.fx = x.sat_rack_create(type);
    if (!this.fx) throw new Error('The effect could not be made.');
    // Set before prepare, so the first sound starts at these settings and does not ramp to them.
    values.forEach((value, id) => x.sat_rack_set_param(this.fx, id, value));
    x.sat_rack_set_bypass(this.fx, bypass ? 1 : 0);
    if (transport)
      x.sat_rack_set_transport(this.fx, transport.bpm, transport.beat, transport.playing ? 1 : 0);
    x.sat_rack_prepare(this.fx, sampleRate, BLOCK);
    // The module's memory never grows, so these views stay good.
    this.pointers = [0, 1, 2, 3].map(() => x.malloc(BLOCK * 4));
    [this.inL, this.inR, this.outL, this.outR] = this.pointers.map(
      (at) => new Float32Array(x.memory.buffer, at, BLOCK)
    );
    this.readings = new Array(8).fill(0);
    this.sinceReport = 0;
    this.x = x;
    this.port.postMessage({ type: 'ready', latency: x.sat_rack_latency(this.fx) });
  }

  receive(data) {
    const { x, fx } = this;
    if (!x) return;
    if (data.type === 'param') x.sat_rack_set_param(fx, data.id, data.value);
    else if (data.type === 'bypass') x.sat_rack_set_bypass(fx, data.on ? 1 : 0);
    else if (data.type === 'transport')
      x.sat_rack_set_transport(fx, data.bpm, data.beat, data.playing ? 1 : 0);
    else if (data.type === 'reset') x.sat_rack_reset(fx);
  }

  process(inputs, outputs) {
    const { x } = this;
    if (!x) return true;
    const input = inputs[0];
    const output = outputs[0];
    const frames = output[0].length;
    if (input && input.length) {
      this.inL.set(input[0]);
      this.inR.set(input.length > 1 ? input[1] : input[0]);
    } else {
      // Nothing connected: keep running on silence, so echoes and reverb ring out.
      this.inL.fill(0);
      this.inR.fill(0);
    }
    const [l, r, ol, or] = this.pointers;
    x.sat_rack_process(this.fx, l, r, ol, or, frames);
    output[0].set(this.outL);
    if (output.length > 1) output[1].set(this.outR);
    this.sinceReport += frames;
    if (this.sinceReport >= sampleRate / 20) {
      this.sinceReport = 0;
      for (let i = 0; i < this.readings.length; i += 1)
        this.readings[i] = x.sat_rack_get(this.fx, i);
      this.port.postMessage({
        type: 'state',
        latency: x.sat_rack_latency(this.fx),
        readings: this.readings,
      });
    }
    return true;
  }
}

registerProcessor('sattari-fx', SattariFxProcessor);
