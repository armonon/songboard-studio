// The instruments' AudioWorklet: two beats ('beat' and 'chop'), bass, keys and a click on one
// transport. It stands in for the engine until the engine takes the instruments itself (see
// docs/web-daw/status/A3-instruments.md). This file must stand alone: no imports.
//
// Messages in: 'init', 'commands' { to, list: [[cmd,a,b,x,y,z]], tag }, 'transport' { playing,
// bpm, loop: [fromBeat, toBeat] | null, stopAt: beat | null, rewind, countIn: beats, click },
// 'sample' { to, slot, rate, channels, then }. A transport's `seq` comes back in each state after it.
// Messages out: 'ready', 'error', 'state' (about 30 times a second), and 'played' { tag, beat,
// playing, counting } for a command list that carried a tag: where the transport was when it
// took effect.
//
// The click is a synth on a one-bar loop, so it is placed like any other note. While counting
// in only the click runs, on its own count; then the transport starts.
const BLOCK = 128;
const TEMPO_BEGIN = 40;
const TEMPO_POINT = 41;
const TEMPO_END = 42;
const SOURCE_VALID = 50;
const NAMES = ['beat', 'bass', 'keys', 'chop', 'click'];
const PADS = ['beat', 'chop'];
const READ = { step: 0, hits: 2, voices: 3, peak: 8, pattern: 1 };

class SatInstProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.x = null;
    this.insts = {};
    this.position = 0;
    this.playing = false;
    this.bpm = 120;
    this.loop = null;
    this.stopAt = null;
    this.count = 0; // samples of count-in left
    this.counted = 0;
    this.click = true; // whether the click is heard (the count-in always is)
    this.ticks = 0;
    this.port.onmessage = ({ data }) => {
      try {
        this.receive(data);
      } catch (error) {
        this.port.postMessage({ type: 'error', message: String(error?.message || error) });
      }
    };
  }

  perBeat() {
    return (sampleRate * 60) / this.bpm;
  }

  sampleOf(beat) {
    return Math.floor(beat * this.perBeat() + 0.5);
  }

  command(to, c) {
    for (const name of to === 'all' ? NAMES : [to]) this.x.sat_inst_command(this.insts[name], ...c);
  }

  receive(data) {
    if (data.type === 'init') this.start(data);
    else if (!this.x) return;
    else if (data.type === 'commands') {
      for (const c of data.list) this.command(data.to, c);
      if (data.tag !== undefined)
        this.port.postMessage({
          type: 'played',
          tag: data.tag,
          beat: this.position / this.perBeat(),
          playing: this.playing && this.count === 0,
          counting: this.count / this.perBeat(),
        });
    } else if (data.type === 'transport') this.transport(data);
    else if (data.type === 'sample') this.sample(data);
  }

  start(data) {
    const module = data.module || new WebAssembly.Module(data.bytes);
    const imports = {};
    for (const { module: from, name } of WebAssembly.Module.imports(module)) {
      imports[from] ??= {};
      imports[from][name] = () => 0;
    }
    this.x = new WebAssembly.Instance(module, imports).exports;
    this.x._initialize?.();
    for (const name of NAMES) {
      const inst = this.x.sat_inst_create(PADS.includes(name) ? 0 : 1);
      if (!inst || !this.x.sat_inst_prepare(inst, sampleRate, BLOCK))
        throw new Error('The instruments could not start (out of memory).');
      this.insts[name] = inst;
    }
    this.left = this.x.sat_inst_buffer_create(BLOCK);
    this.right = this.x.sat_inst_buffer_create(BLOCK);
    this.port.postMessage({
      type: 'ready',
      latency: this.x.sat_inst_latency(this.insts.beat),
      memoryBytes: this.x.memory.buffer.byteLength,
    });
  }

  transport(data) {
    if (data.seq !== undefined) this.seq = data.seq;
    if (data.bpm && data.bpm !== this.bpm) {
      const beat = this.position / this.perBeat();
      this.bpm = data.bpm;
      this.position = this.sampleOf(beat);
      this.command('all', [TEMPO_BEGIN, 0, 0, 0, 0, 0]);
      this.command('all', [TEMPO_POINT, 0, 0, 0, this.bpm, 0]);
      this.command('all', [TEMPO_END, 0, 0, 0, 0, 0]);
    }
    if (data.loop !== undefined) this.loop = data.loop;
    if (data.stopAt !== undefined) this.stopAt = data.stopAt;
    if (data.rewind) this.position = 0;
    if (data.seek !== undefined) this.position = this.sampleOf(data.seek);
    if (data.click !== undefined) this.click = data.click;
    if (data.playing !== undefined) {
      this.playing = data.playing;
      if (!data.playing) this.count = 0;
    }
    if (data.countIn) {
      this.count = this.sampleOf(data.countIn);
      this.counted = 0;
    }
  }

  sample(data) {
    const inst = this.insts[data.to || 'beat'];
    const frames = data.channels[0].length;
    const at = this.x.sat_inst_source_alloc(
      inst,
      data.slot,
      data.channels.length,
      frames,
      data.rate
    );
    if (!at) throw new Error('Out of memory for audio.');
    const heap = new Float32Array(this.x.memory.buffer, at, frames * data.channels.length);
    data.channels.forEach((channel, i) => heap.set(channel, i * frames));
    this.x.sat_inst_command(inst, SOURCE_VALID, data.slot, 0, frames, 0, 0);
    for (const c of data.then || []) this.x.sat_inst_command(inst, ...c);
  }

  read(name, what) {
    return this.x.sat_inst_get(this.insts[name], what);
  }

  process(_, outputs) {
    const [left, right] = outputs[0];
    if (!this.x || !right) return true;
    let done = 0;
    while (done < left.length) {
      const from = this.loop ? this.sampleOf(this.loop[0]) : 0;
      const to = this.loop ? this.sampleOf(this.loop[1]) : 0;
      const stop = this.stopAt === null ? 0 : this.sampleOf(this.stopAt);
      let n = Math.min(BLOCK, left.length - done);
      const counting = this.playing && this.count > 0;
      const running = this.playing && !counting;
      if (counting) n = Math.min(n, this.count);
      else if (running && this.loop && to > from) {
        // A loop that got shorter while playing folds the position back inside it.
        if (this.position >= to) this.position = from + ((this.position - from) % (to - from));
        n = Math.min(n, to - this.position);
      } else if (running && stop > 0) {
        if (this.position >= stop) {
          this.playing = false;
          continue;
        }
        n = Math.min(n, stop - this.position);
      }
      const heap = new Float32Array(this.x.memory.buffer);
      for (const name of NAMES) {
        const own = counting && name === 'click';
        this.x.sat_inst_process(
          this.insts[name],
          this.left,
          this.right,
          n,
          own ? this.counted : this.position,
          own || running ? 1 : 0
        );
        if (name === 'click' && !own && !this.click) continue;
        const a = this.left >> 2;
        const b = this.right >> 2;
        for (let i = 0; i < n; i += 1) {
          left[done + i] += heap[a + i];
          right[done + i] += heap[b + i];
        }
      }
      done += n;
      if (counting) {
        this.count -= n;
        this.counted += n;
      } else if (running) {
        this.position += n;
        if (this.loop && this.position === to) this.position = from;
      }
    }
    for (let i = 0; i < left.length; i += 1) {
      left[i] = Math.max(-1, Math.min(1, left[i]));
      right[i] = Math.max(-1, Math.min(1, right[i]));
    }
    this.ticks += 1;
    if (this.ticks % 12 === 0) this.report();
    return true;
  }

  report() {
    const tracks = NAMES.slice(0, 4);
    this.port.postMessage({
      type: 'state',
      seq: this.seq,
      beat: this.position / this.perBeat(),
      playing: this.playing,
      counting: this.count / this.perBeat(), // beats of count-in left
      step: this.read('beat', READ.step),
      pattern: this.read('beat', READ.pattern),
      chopStep: this.read('chop', READ.step),
      hits: tracks.reduce((sum, name) => sum + this.read(name, READ.hits), 0),
      voices: tracks.reduce((sum, name) => sum + this.read(name, READ.voices), 0),
      peak: Math.max(...NAMES.map((name) => this.read(name, READ.peak))),
    });
  }
}

registerProcessor('sattari-inst', SatInstProcessor);
