// Runs the engine's WebAssembly module outside an AudioWorklet: in the offline render worker
// and in Node (wasm/engine/test/compare.mjs). No DOM, no audio API.
import { CMD, M } from './engineProtocol.js';

/** Instantiates the compiled module. It asks for three console calls it never makes. */
export function instantiate(module) {
  const imports = {};
  for (const { module: from, name } of WebAssembly.Module.imports(module)) {
    imports[from] ??= {};
    imports[from][name] = () => 0;
  }
  const exports = new WebAssembly.Instance(module, imports).exports;
  exports._initialize?.();
  return exports;
}

export function createEngine(x, config) {
  const engine = x.sat_engine_create(
    config.sampleRate,
    config.maxBlock ?? 128,
    config.tracks,
    config.tunerPool ?? 0,
    config.echoPool ?? 0
  );
  if (!engine) throw new Error('The engine could not be created (out of memory or bad numbers).');
  return engine;
}

/** Copies one source into the engine's memory and marks it ready. */
export function writeSource(x, engine, slot, channels) {
  const frames = channels[0].length;
  const at = x.sat_engine_source_alloc(engine, slot, channels.length, frames);
  if (!at) throw new Error('Out of memory for audio.');
  const heap = new Float32Array(x.memory.buffer, at, frames * channels.length);
  channels.forEach((data, index) => heap.set(data, index * frames));
  x.sat_engine_push(engine, 0, CMD.sourceValid, slot, 0, 0, frames, 0, 0);
}

/**
 * Renders `frames` in blocks, feeding `commands` (sorted by frame) as the worklet does: each
 * command is pushed before the block that contains its frame. Returns the audio, the last
 * mirror, and (when `time` is given, a function returning milliseconds) every block's time.
 */
export function render(x, engine, commands, frames, { block = 128, time = null } = {}) {
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const a = x.sat_buffer_create(block);
  const b = x.sat_buffer_create(block);
  const heap = new Float32Array(x.memory.buffer);
  const micros = time ? new Float32Array(Math.ceil(frames / block)) : null;
  let next = 0;
  for (let done = 0, index = 0; done < frames; done += block, index += 1) {
    while (next < commands.length && commands[next][0] < done + block) {
      if (!x.sat_engine_push(engine, ...commands[next])) break;
      next += 1;
    }
    const n = Math.min(block, frames - done);
    const before = time ? time() : 0;
    x.sat_engine_process(engine, a, b, n);
    if (micros) micros[index] = (time() - before) * 1000;
    left.set(heap.subarray(a >> 2, (a >> 2) + n), done);
    right.set(heap.subarray(b >> 2, (b >> 2) + n), done);
  }
  x.sat_buffer_destroy(a);
  x.sat_buffer_destroy(b);
  const mirror = new Float64Array(
    x.memory.buffer.slice(
      x.sat_engine_mirror(engine),
      x.sat_engine_mirror(engine) + 8 * x.sat_engine_mirror_size()
    )
  );
  return { left, right, micros, mirror, latency: mirror[M.latency] };
}

/** p50, p95, p99 and max of an array of block times. */
export function blockTimes(micros) {
  const sorted = Float32Array.from(micros).sort();
  const at = (share) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: sorted[sorted.length - 1] };
}
