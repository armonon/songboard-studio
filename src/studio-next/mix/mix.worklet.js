// The mix on the audio thread: MixCore (mixCore.js) fed by messages. Vite bundles this file
// with its import (`?worker&url` in player.js).
//
// processorOptions: { bytes }
// In:  { type: 'sources', sources } | { type: 'plan', plan } | { type: 'play', frame }
//      { type: 'stop' } | { type: 'loop', on }
//      { type: 'models', models }   amp models by id: { head, weights, quick }
//      { type: 'close' }            this mix is replaced by another: stop for good
// Out: { type: 'ready' } | { type: 'error', message }
//      { type: 'state', playing, frame, tracks, peak, momentary, held }   about 20 times a second
//
// An amp model takes long to build (up to 60 ms measured, where a block lasts under 3), and
// this is the audio thread. So while the mix plays, the core builds a model only when the
// page has measured it as quick, and without its warm-up; everything else about models
// happens here when nothing plays: on Stop, at the song's end, and before the first Play.
// `held` in the state says that a change is waiting for that.
import { BLOCK, MixCore, modelData } from './mixCore.js';

const LOUDNESS = 11;
const TAIL = 4; // seconds of ringing out after the song's end

class SattariMixProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.core = null;
    this.playing = false;
    this.peak = 0;
    this.sinceReport = 0;
    this.port.onmessage = ({ data }) => this.receive(data);
    try {
      this.init(options.processorOptions);
    } catch (error) {
      this.port.postMessage({ type: 'error', message: String(error?.message || error) });
    }
  }

  init({ bytes }) {
    const module = new WebAssembly.Module(bytes);
    const imports = {};
    for (const { module: from, name } of WebAssembly.Module.imports(module)) {
      imports[from] ??= {};
      imports[from][name] = () => 0;
    }
    const x = new WebAssembly.Instance(module, imports).exports;
    x._initialize?.();
    this.x = x;
    this.core = new MixCore(x, sampleRate);
    this.meter = x.sat_rack_create(LOUDNESS);
    x.sat_rack_prepare(this.meter, sampleRate, BLOCK);
    this.meterL = x.malloc(BLOCK * 4);
    this.meterR = x.malloc(BLOCK * 4);
    this.viewL = new Float32Array(x.memory.buffer, this.meterL, BLOCK);
    this.viewR = new Float32Array(x.memory.buffer, this.meterR, BLOCK);
    this.port.postMessage({ type: 'ready' });
  }

  receive(data) {
    const { core } = this;
    if (!core) return;
    try {
      if (data.type === 'sources') core.setSources(data.sources);
      else if (data.type === 'plan') core.setPlan(data.plan);
      else if (data.type === 'models') {
        for (const [id, model] of Object.entries(data.models)) modelData.set(id, model);
        if (core.plan) core.setPlan(core.plan);
      } else if (data.type === 'loop') core.looping = data.on;
      else if (data.type === 'play') {
        core.seek(data.frame);
        this.playing = true;
        core.live = true;
      } else if (data.type === 'stop') this.rest();
      else if (data.type === 'close') {
        this.playing = false;
        this.closed = true;
        core.destroy();
      }
    } catch (error) {
      this.port.postMessage({ type: 'error', message: String(error?.message || error) });
    }
  }

  /** Nothing plays from here on: the time for what an amp model needs. */
  rest() {
    this.playing = false;
    this.core.settle();
  }

  process(_, outputs) {
    const { core } = this;
    if (this.closed) return false;
    if (!core?.plan) return true;
    const output = outputs[0];
    if (this.playing) {
      core.process(BLOCK);
      output[0].set(core.outL);
      if (output[1]) output[1].set(core.outR);
      this.viewL.set(core.outL);
      this.viewR.set(core.outR);
      this.x.sat_rack_process(
        this.meter,
        this.meterL,
        this.meterR,
        this.meterL,
        this.meterR,
        BLOCK
      );
      for (let i = 0; i < BLOCK; i += 1) {
        const a = Math.max(Math.abs(core.outL[i]), Math.abs(core.outR[i]));
        if (a > this.peak) this.peak = a;
      }
      const end = core.length + TAIL * sampleRate;
      if (!core.looping && core.pos >= end) {
        this.rest();
        core.seek(0);
      }
    }
    this.sinceReport += BLOCK;
    if (this.sinceReport >= sampleRate / 20) {
      this.sinceReport = 0;
      this.port.postMessage({
        type: 'state',
        playing: this.playing,
        frame: core.pos,
        tracks: core.meters(),
        peak: this.peak,
        momentary: this.x.sat_rack_get(this.meter, 0),
        held: core.held,
      });
      this.peak = 0;
    }
    return true;
  }
}

registerProcessor('sattari-mix', SattariMixProcessor);
