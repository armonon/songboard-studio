// The AudioWorklet that hosts the Sattari engine (wasm/engine), the web DAW's mixer.
// This file must stand alone: the browser loads it as it is, with no imports.
//
// Everything that allocates happens in a message handler, between blocks: instantiating the
// module, creating the engine, allocating a source. process() pushes waiting commands, calls
// the engine once and copies 128 frames out.
//
// Messages in:
//   { type: 'init', module, bytes, config, shared }   shared = { commands, mirror } when the page is isolated
//   { type: 'commands', list }                        a Float64Array, 8 numbers per command (no shared memory)
//   { type: 'sourceBegin', slot, channels, frames }   allocate
//   { type: 'sourceChunk', slot, channel, offset, data }  copy one piece in
//   { type: 'sourceEnd', slot, frames, id }           make it playable; answered with 'sourceReady'
//   { type: 'sourceFree', slot }
//   { type: 'srcOpen', slot, channels, frames }       a source held in windows (chunks)
//   { type: 'srcChunk', slot, index, data: [Float32Array] }   fill one window and make it playable
//   { type: 'srcDrop', slot, index }                  give a window's memory back
//   { type: 'env', slot, points }                     a breakpoint curve (Float64Array of x, y)
//   { type: 'envFree', slot }
//   { type: 'rackCreate', handle, rackType, params: [[id, value]], bypass }   an effect of the rack
//   { type: 'rackFree', handle }
//   { type: 'rackModel', handle, head, weights }     an amp model (bytes, Float32Array) for effect 22;
//                                                     takes many blocks: only when nothing plays
//   { type: 'rackModelSpare', handle }               after a Play has used its spare copy
//   { type: 'dispose' }                              this engine is replaced: stop for good
//   { type: 'recordPrepare' }                        allow input and takes; answered by 'take'
//                                                     pieces and 'takeEnd' while recording
//   { type: 'capture', startFrame, frames }           record the engine's own output; answered with 'capture'
//   { type: 'clock', buffer } | { type: 'clockOff' }  a fine clock for timing single blocks
//   { type: 'measure', on }                           all timing off or on (default on)
//   { type: 'resetStats' }
// Messages out: 'ready', 'error', 'mirror' (no shared memory), 'stats' (twice a second),
//   'origin' (once: the context frame of engine frame 0), 'sourceReady', 'capture'.
const BLOCK = 128;
const RECORD = 8; // numbers in one command
const RING = 4096; // commands in the shared ring
const BINS = 96; // block times: 8 bins per doubling from 1 µs
const GAP_BINS = 128; // time between calls of process(): 1 ms bins
const SOURCE_VALID = 30;
const INST = 60; // SAT_CMD_INST
const SOURCE_VALID_INST = 50; // SAT_I_SOURCE_VALID
const REC_STATE = 25; // places in the mirror
const REC_FRAMES = 26;
const REC_LOST = 27;

class SatEngineProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.x = null;
    this.engine = 0;
    this.frame = 0;
    this.backlog = [];
    this.backlogAt = 0;
    this.sources = new Map();
    this.captureJob = null;
    this.measure = true;
    // Chrome's audio thread has no performance.now() and its Date.now() moves in whole
    // milliseconds. The page can share a buffer that a worker keeps writing the time into.
    this.fineClock = typeof globalThis.performance?.now === 'function';
    this.clock = this.fineClock ? () => globalThis.performance.now() : () => Date.now();
    this.histogram = new Uint32Array(BINS);
    this.callGaps = new Uint32Array(GAP_BINS);
    this.resetStats();
    this.port.onmessage = ({ data }) => this.receive(data);
  }

  resetStats() {
    this.histogram.fill(0);
    this.callGaps.fill(0);
    this.blocks = 0;
    this.sumMs = 0;
    this.maxMs = 0;
    this.overBudget = 0;
    this.lastCall = NaN;
    this.longCalls = []; // [frame, ms] for every wait of 15 ms or more between calls
    this.slow = []; // [frame, ms] for every block that took three quarters of its time or more
    this.longestCall = 0;
    this.startFrame = -1;
    this.startWall = 0;
    this.windowMin = Infinity;
    this.windowBlocks = 0;
    this.gaps = []; // each second: how far the audio clock is behind the wall clock, ms
    this.sinceReport = 0;
    this.sinceMirror = 0;
  }

  receive(data) {
    try {
      if (data.type === 'init') this.init(data);
      else if (data.type === 'commands') this.backlog.push(data.list);
      else if (data.type === 'srcOpen') {
        if (!this.x.sat_engine_source_open(this.engine, data.slot, data.channels, data.frames))
          throw new Error('Out of memory for audio.');
      } else if (data.type === 'srcChunk') this.srcChunk(data);
      else if (data.type === 'srcDrop')
        this.x?.sat_engine_source_chunk_drop(this.engine, data.slot, data.index);
      else if (data.type === 'env') this.env(data);
      else if (data.type === 'envFree') this.x?.sat_engine_env_free(this.engine, data.slot);
      else if (data.type === 'rackCreate') this.rackCreate(data);
      else if (data.type === 'rackModel') this.rackModel(data);
      else if (data.type === 'rackModelSpare')
        this.x?.sat_engine_rack_model_spare?.(this.engine, data.handle);
      else if (data.type === 'dispose') this.closed = true;
      else if (data.type === 'recordPrepare') this.recordPrepare();
      else if (data.type === 'watch') {
        this.watched = data.handles;
        this.meter = data.loudness;
      } else if (data.type === 'rackFree') this.x?.sat_engine_rack_free(this.engine, data.handle);
      else if (data.type === 'padSource') this.padSource(data);
      else if (data.type === 'padSourceFree')
        this.x?.sat_engine_inst_source_free(this.engine, data.instrument, data.slot);
      else if (data.type === 'sourceBegin') this.sourceBegin(data);
      else if (data.type === 'sourceChunk') this.sourceChunk(data);
      else if (data.type === 'sourceEnd') {
        if (!this.sources.has(data.slot)) {
          this.port.postMessage({ type: 'sourceFailed', id: data.id, slot: data.slot });
          return;
        }
        this.backlog.push(Float64Array.of(0, SOURCE_VALID, data.slot, 0, 0, data.frames, 0, 0));
        this.port.postMessage({ type: 'sourceReady', id: data.id, slot: data.slot });
      } else if (data.type === 'sourceFree') {
        this.x?.sat_engine_source_free(this.engine, data.slot);
        this.sources.delete(data.slot);
      } else if (data.type === 'capture') {
        this.captureJob = {
          startFrame: data.startFrame,
          left: new Float32Array(data.frames),
          right: new Float32Array(data.frames),
          at: 0,
        };
      } else if (data.type === 'clock') {
        const shared = new Float64Array(data.buffer);
        this.clock = () => shared[0];
        this.fineClock = true;
        this.resetStats();
      } else if (data.type === 'clockOff') {
        this.clock = () => Date.now();
        this.fineClock = false;
        this.resetStats();
      } else if (data.type === 'measure') {
        this.measure = !!data.on;
        this.resetStats();
      } else if (data.type === 'resetStats') this.resetStats();
    } catch (error) {
      this.port.postMessage({ type: 'error', message: String(error?.message || error) });
    }
  }

  init({ module, bytes, config, shared }) {
    const compiled = module instanceof WebAssembly.Module ? module : new WebAssembly.Module(bytes);
    const imports = {};
    for (const { module: from, name } of WebAssembly.Module.imports(compiled)) {
      imports[from] ??= {};
      imports[from][name] = () => 0;
    }
    const x = new WebAssembly.Instance(compiled, imports).exports;
    x._initialize?.();
    const engine = x.sat_engine_create(
      sampleRate,
      BLOCK,
      config.tracks,
      config.tunerPool || 0,
      config.echoPool || 0
    );
    const left = x.sat_buffer_create(BLOCK);
    const right = x.sat_buffer_create(BLOCK);
    if (!engine || !left || !right) throw new Error('Out of memory.');
    // Memory is fixed in size, so these views stay valid for good.
    this.heap = new Float32Array(x.memory.buffer);
    const mirrorAt = x.sat_engine_mirror(engine);
    this.mirrorSize = x.sat_engine_mirror_size();
    this.mirror = new Float64Array(x.memory.buffer, mirrorAt, this.mirrorSize);
    this.left = this.heap.subarray(left >> 2, (left >> 2) + BLOCK);
    this.right = this.heap.subarray(right >> 2, (right >> 2) + BLOCK);
    this.leftAt = left;
    this.rightAt = right;
    if (shared) {
      this.ringHead = new Int32Array(shared.commands, 0, 2); // [0] written by the page, [1] read here
      this.ring = new Float64Array(shared.commands, 16, RING * RECORD);
      this.sharedSeq = new Int32Array(shared.mirror, 0, 1);
      this.sharedMirror = new Float64Array(shared.mirror, 8, this.mirrorSize);
    }
    this.x = x;
    this.engine = engine;
    this.frame = 0;
    this.resetStats();
    this.port.postMessage({
      type: 'ready',
      abi: x.sat_engine_abi_version(),
      latency: x.sat_engine_latency(engine),
      engineBytes: x.sat_engine_memory_bytes(engine),
      memoryBytes: x.memory.buffer.byteLength,
      mirrorSize: this.mirrorSize,
      fineClock: this.fineClock,
      moduleArrived: module instanceof WebAssembly.Module,
      shared: !!shared,
      sampleRate,
    });
  }

  sourceBegin({ slot, channels, frames }) {
    this.sources.delete(slot); // the engine gives up what the slot held, whether or not this fits
    const at = this.x.sat_engine_source_alloc(this.engine, slot, channels, frames);
    if (!at) throw new Error('Out of memory for audio.');
    this.sources.set(slot, { at, frames, channels });
  }

  // A window past the engine's audio budget is not allocated: it plays as silence, counted.
  srcChunk({ slot, index, data }) {
    const at = this.x.sat_engine_source_chunk(this.engine, slot, index);
    if (!at) return;
    data.forEach((channel, c) => this.heap.set(channel, (at >> 2) + c * channel.length));
    this.x.sat_engine_source_chunk_ready(this.engine, slot, index);
  }

  env({ slot, points }) {
    const at = this.x.sat_engine_env_alloc(this.engine, slot, points.length / 2);
    if (!at) throw new Error('Out of memory for automation.');
    new Float64Array(this.x.memory.buffer, at, points.length).set(points);
  }

  // The buffers a take needs: the input goes into the engine through two of them, and the
  // take comes back out through a third, in pieces of a twentieth of a second.
  recordPrepare() {
    const { x, engine } = this;
    if (this.takeAt) return;
    if (!x.sat_engine_record_prepare(engine, 2)) throw new Error('Out of memory for recording.');
    this.inLeftAt = x.sat_buffer_create(BLOCK);
    this.inRightAt = x.sat_buffer_create(BLOCK);
    this.takeAt = x.sat_buffer_create(2 * BLOCK);
    if (!this.inLeftAt || !this.inRightAt || !this.takeAt)
      throw new Error('Out of memory for recording.');
    this.piece = Math.ceil(sampleRate / 20 / BLOCK) * BLOCK;
    this.pieceLeft = new Float32Array(this.piece);
    this.pieceRight = new Float32Array(this.piece);
    this.pieceUsed = 0;
    this.recording = false;
  }

  sendPiece() {
    if (!this.pieceUsed) return;
    const left = this.pieceLeft.slice(0, this.pieceUsed);
    const right = this.pieceRight.slice(0, this.pieceUsed);
    this.pieceUsed = 0;
    this.port.postMessage({ type: 'take', left, right }, [left.buffer, right.buffer]);
  }

  // After a block: whatever of the take the engine wrote, and its end when it has one.
  drainTake() {
    const { x, engine, heap } = this;
    let n;
    while ((n = x.sat_engine_record_read(engine, this.takeAt, BLOCK)) > 0) {
      if (this.pieceUsed + n > this.piece) this.sendPiece();
      const at = this.takeAt >> 2;
      this.pieceLeft.set(heap.subarray(at, at + n), this.pieceUsed);
      this.pieceRight.set(heap.subarray(at + BLOCK, at + BLOCK + n), this.pieceUsed);
      this.pieceUsed += n;
    }
    const state = this.mirror[REC_STATE];
    if (this.recording && state === 0) {
      this.sendPiece();
      const marksAt = x.sat_engine_record_marks(engine, this.takeAt, BLOCK);
      const marks = Array.from(new Float64Array(x.memory.buffer, this.takeAt, marksAt));
      this.port.postMessage({
        type: 'takeEnd',
        frames: this.mirror[REC_FRAMES],
        lost: this.mirror[REC_LOST],
        marks,
      });
    }
    this.recording = state !== 0;
  }

  // An effect of the rack: made, set and prepared here, between blocks. The command behind
  // this message puts it in a slot.
  rackCreate({ handle, rackType, params, bypass }) {
    const { x, engine } = this;
    if (!x.sat_engine_rack_create(engine, handle, rackType))
      throw new Error('Out of memory for an effect.');
    for (const [id, value] of params) x.sat_engine_rack_param(engine, handle, id, value);
    if (bypass) x.sat_engine_rack_param(engine, handle, -1, 1);
    if (!x.sat_engine_rack_prepare(engine, handle)) throw new Error('Out of memory for an effect.');
  }

  // An amp model for effect 22: its text and weights copied in, built, and the room given back.
  rackModel({ handle, head, weights }) {
    const { x, engine } = this;
    const text = x.sat_buffer_create(Math.ceil(head.length / 4) + 1);
    const at = x.sat_buffer_create(weights.length);
    let done = 0;
    if (text && at && x.sat_engine_rack_model) {
      new Uint8Array(x.memory.buffer).set(head, text);
      this.heap.set(weights, at >> 2);
      done = x.sat_engine_rack_model(engine, handle, text, head.length, at, weights.length, 0, 0);
    }
    if (text) x.sat_buffer_destroy(text);
    if (at) x.sat_buffer_destroy(at);
    if (done !== 1) this.port.postMessage({ type: 'modelFailed', handle });
  }

  // Audio for an instrument's pads; the command behind it makes it playable.
  padSource({ instrument, slot, channels, rate }) {
    const frames = channels[0].length;
    const at = this.x.sat_engine_inst_source_alloc(
      this.engine,
      instrument,
      slot,
      channels.length,
      frames,
      rate
    );
    if (!at) throw new Error('Out of memory for audio.');
    channels.forEach((channel, c) => this.heap.set(channel, (at >> 2) + c * frames));
    this.backlog.push(
      Float64Array.of(0, INST, instrument, SOURCE_VALID_INST, (slot + 1) * 4096, frames, 0, 0)
    );
  }

  sourceChunk({ slot, channel, offset, data }) {
    const source = this.sources.get(slot);
    if (!source || offset + data.length > source.frames || channel >= source.channels) return;
    this.heap.set(data, (source.at >> 2) + channel * source.frames + offset);
  }

  // Commands reach the C++ queue here, at the start of a block, in the order they were sent.
  feed() {
    const { x, engine } = this;
    while (this.backlog.length) {
      const list = this.backlog[0];
      while (this.backlogAt < list.length) {
        const i = this.backlogAt;
        if (
          !x.sat_engine_push(
            engine,
            list[i],
            list[i + 1],
            list[i + 2],
            list[i + 3],
            list[i + 4],
            list[i + 5],
            list[i + 6],
            list[i + 7]
          )
        )
          return;
        this.backlogAt += RECORD;
      }
      this.backlog.shift();
      this.backlogAt = 0;
    }
    if (!this.ring) return;
    const written = Atomics.load(this.ringHead, 0);
    let read = Atomics.load(this.ringHead, 1);
    const r = this.ring;
    while (read !== written) {
      const i = (read % RING) * RECORD;
      if (
        !x.sat_engine_push(
          engine,
          r[i],
          r[i + 1],
          r[i + 2],
          r[i + 3],
          r[i + 4],
          r[i + 5],
          r[i + 6],
          r[i + 7]
        )
      )
        break;
      read = (read + 1) | 0;
    }
    Atomics.store(this.ringHead, 1, read);
  }

  // Two views of whether audio kept up, both from the time at the start of each call:
  // the wait between calls (the device asks for audio in bursts; a long wait is a stall),
  // and, once a second, how far the audio clock has fallen behind the wall clock.
  watch(now) {
    if (!Number.isNaN(this.lastCall)) {
      const wait = now - this.lastCall;
      this.callGaps[Math.max(0, Math.min(GAP_BINS - 1, Math.round(wait)))] += 1;
      if (wait > this.longestCall) this.longestCall = wait;
      if (wait >= 15 && this.longCalls.length < 2000) this.longCalls.push(this.frame, wait);
    }
    this.lastCall = now;
    if (this.startFrame < 0) {
      this.startFrame = this.frame;
      this.startWall = now;
    }
    const behind = now - this.startWall - ((this.frame - this.startFrame) * 1000) / sampleRate;
    if (behind < this.windowMin) this.windowMin = behind;
    this.windowBlocks += 1;
    if (this.windowBlocks * BLOCK >= sampleRate) {
      if (this.gaps.length < 7200) this.gaps.push(this.windowMin);
      this.windowMin = Infinity;
      this.windowBlocks = 0;
    }
  }

  report() {
    this.port.postMessage({
      type: 'stats',
      frame: this.frame,
      blocks: this.blocks,
      sumMs: this.sumMs,
      maxMs: this.maxMs,
      overBudget: this.overBudget,
      fineClock: this.fineClock,
      measure: this.measure,
      histogram: this.histogram.slice(),
      callGaps: this.callGaps.slice(),
      longestCall: this.longestCall,
      longCalls: this.longCalls.slice(),
      slow: this.slow.slice(),
      gaps: this.gaps.slice(),
    });
  }

  process(inputs, outputs) {
    const out = outputs[0];
    const x = this.x;
    if (this.closed) return false;
    if (!x || !out?.[0] || out[0].length !== BLOCK) return true;
    if (!this.originSent) {
      this.originSent = true;
      this.port.postMessage({ type: 'origin', frame: currentFrame - this.frame });
    }
    const measure = this.measure;
    let before = 0;
    if (measure) {
      before = this.clock();
      this.watch(before);
    }

    this.feed();
    if (this.takeAt) {
      const input = inputs[0];
      const first = input?.[0];
      if (first) {
        this.heap.set(first, this.inLeftAt >> 2);
        this.heap.set(input[1] || first, this.inRightAt >> 2);
      }
      x.sat_engine_process_in(
        this.engine,
        first ? this.inLeftAt : 0,
        first ? this.inRightAt : 0,
        this.leftAt,
        this.rightAt,
        BLOCK
      );
      this.drainTake();
    } else x.sat_engine_process(this.engine, this.leftAt, this.rightAt, BLOCK);
    out[0].set(this.left);
    if (out[1]) out[1].set(this.right);

    const job = this.captureJob;
    if (job && this.frame + BLOCK > job.startFrame) {
      const skip = Math.max(0, job.startFrame - this.frame);
      const n = Math.min(BLOCK - skip, job.left.length - job.at);
      job.left.set(this.left.subarray(skip, skip + n), job.at);
      job.right.set(this.right.subarray(skip, skip + n), job.at);
      job.at += n;
      if (job.at >= job.left.length) {
        this.captureJob = null;
        this.port.postMessage(
          { type: 'capture', startFrame: job.startFrame, left: job.left, right: job.right },
          [job.left.buffer, job.right.buffer]
        );
      }
    }
    this.frame += BLOCK;

    // The watched effects' meters, about 20 times a second, and the loudness meter's eight.
    if ((this.watched?.length || this.meter !== undefined) && this.frame % (BLOCK * 16) === 0)
      this.port.postMessage({
        type: 'readings',
        values: (this.watched || []).map((handle) => x.sat_engine_rack_get(this.engine, handle, 0)),
        handles: this.watched || [],
        loudness:
          this.meter === undefined
            ? null
            : Array.from({ length: 8 }, (_, i) =>
                x.sat_engine_rack_get(this.engine, this.meter, i)
              ),
      });

    if (this.sharedMirror) {
      Atomics.add(this.sharedSeq, 0, 1); // odd: being written
      this.sharedMirror.set(this.mirror);
      Atomics.add(this.sharedSeq, 0, 1);
    } else {
      this.sinceMirror += 1;
      if (this.sinceMirror >= 12) {
        this.sinceMirror = 0;
        this.port.postMessage({ type: 'mirror', data: this.mirror.slice() });
      }
    }

    if (measure) {
      const took = this.clock() - before;
      this.blocks += 1;
      this.sumMs += took;
      if (took > this.maxMs) this.maxMs = took;
      if (took > (BLOCK * 1000) / sampleRate) this.overBudget += 1;
      if (took >= (BLOCK * 750) / sampleRate && this.slow.length < 4000)
        this.slow.push(this.frame - BLOCK, took);
      if (this.fineClock) {
        const bin = took <= 0.001 ? 0 : Math.min(BINS - 1, Math.floor(8 * Math.log2(took * 1000)));
        this.histogram[bin] += 1;
      }
    }
    this.sinceReport += BLOCK;
    if (this.sinceReport >= sampleRate / 2) {
      this.sinceReport = 0;
      this.report();
    }
    return true;
  }
}

registerProcessor('sattari-engine', SatEngineProcessor);
